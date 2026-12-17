use super::*;
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use tungstenite::{client, Message, WebSocket};

pub(crate) fn codex_queue_id(output: &str, target: &str) -> Option<String> {
    let suffix = format!(" for thread {target}.");
    let id = output.trim().strip_prefix("Queued message ")?.strip_suffix(&suffix)?;
    (!id.is_empty() && id.len() <= 128 && id.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_'))
        .then(|| id.to_string())
}

pub(crate) fn retract_codex_notice(target: &str, notice: &str) -> Option<bool> {
    let home = std::env::var_os("CODEX_HOME").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".codex")))?;
    let stream = UnixStream::connect(home.join("app-server-control/app-server-control.sock")).ok()?;
    stream.set_read_timeout(Some(Duration::from_millis(800))).ok()?;
    stream.set_write_timeout(Some(Duration::from_millis(800))).ok()?;
    let (mut socket, _) = client("ws://localhost/", stream).ok()?;
    let send = |socket: &mut WebSocket<UnixStream>, message: Value| socket.send(Message::Text(message.to_string())).ok();
    send(&mut socket, json!({
        "id": 1, "method": "initialize",
        "params": {
            "clientInfo": { "name": "prancing-pony", "version": VERSION },
            "capabilities": { "experimentalApi": true }
        }
    }))?;
    response(&mut socket, 1)?;
    send(&mut socket, json!({ "method": "initialized" }))?;
    send(&mut socket, json!({
        "id": 2, "method": "thread/queue/delete",
        "params": { "threadId": target, "queuedSubmissionId": notice }
    }))?;
    response(&mut socket, 2)?.get("deleted")?.as_bool()
}

fn response(socket: &mut WebSocket<UnixStream>, id: i64) -> Option<Value> {
    let deadline = Instant::now() + Duration::from_secs(1);
    while Instant::now() < deadline {
        let message = socket.read().ok()?;
        if let Message::Text(text) = message {
            let mut value: Value = serde_json::from_str(&text).ok()?;
            if value["id"] == id {
                return value.as_object_mut()?.remove("result");
            }
        }
    }
    None
}


pub(crate) fn codex_inbox_empty(inn: &Inn, me: &Me) -> Outcome<bool> {
    let as_token = uri_component(&me.as_token);
    let answer = ask(inn, "GET", &format!("/api/inbox?as={as_token}&peek=1&limit=1"), None)?;
    Ok(!truthy(answer.get("more")) && answer["messages"].as_array().is_some_and(Vec::is_empty))
}

pub(crate) fn finish_codex_inbox(ctx: &Ctx, inn: &Inn, me: &Me) -> Outcome<()> {
    // Older inns can serve a non-consuming read when paused.
    if codex_target(ctx)?.is_some() && !codex_inbox_empty(inn, me).unwrap_or(false) {
        return Ok(());
    }
    clear_codex_wake(ctx, inn)?;
    let unconsumed: bool = ctx.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM codex_wake_pending WHERE seat = ?)",
        params![ctx.seat], |row| row.get(0),
    )?;
    if unconsumed {
        return Ok(());
    }
    let mut query = ctx.db.prepare("SELECT target, notice FROM codex_wake_notices WHERE seat = ?")?;
    let notices = query.query_map(params![ctx.seat], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    for (target, notice) in notices {
        match retract_codex_notice(&target, &notice) {
            Some(true) => eprintln!("Pony removed its queued Codex wake after the inbox was read."),
            Some(false) => {}
            None => {
                eprintln!("Pony could not retract its queued Codex wake; the notice may still open a turn.");
                continue;
            }
        }
        ctx.db.execute(
            "DELETE FROM codex_wake_notices WHERE seat = ? AND target = ? AND notice = ?",
            params![ctx.seat, target, notice],
        )?;
    }
    Ok(())
}

pub(crate) fn enqueue_codex_wake(
    ctx: &Ctx, command: &[String], target: &str, inn: &str, room: &str, seq: i64,
) -> Outcome<Option<String>> {
    let capture = queue_receipt_file(&ctx.home).ok();
    let output = capture.as_ref().and_then(|file| file.try_clone().ok()).map(Stdio::from).unwrap_or_else(Stdio::null);
    let mut child = match Command::new(&command[0])
        .args(&command[1..])
        .env("PONY_ROOM", room)
        .env("PONY_INN", inn)
        .env("PONY_LINES", "1")
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(Stdio::null())
        .spawn() {
        Ok(child) => child,
        Err(error) => {
            ctx.db.execute("DELETE FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![ctx.seat, inn])?;
            return fail(format!("could not start Codex queue: {error}"), 5);
        }
    };
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let mut bytes = [0u8; 512];
                return Ok(capture.and_then(|file| {
                    let count = file.read_at(&mut bytes, 0).ok()?;
                    codex_queue_id(std::str::from_utf8(&bytes[..count]).ok()?, target)
                }));
            }
            Ok(Some(status)) => return fail(format!("Codex queue returned {status} for {room} line {seq}; verify the pending wake before restarting"), INTERNAL),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return fail(format!("Codex queue outcome uncertain for {room} line {seq}; verify its session before restarting"), INTERNAL);
            }
        }
    }
}

fn queue_receipt_file(home: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).map_err(|error| std::io::Error::other(error.to_string()))?;
    let output = home.join(format!("codex-queue-{:016x}.tmp", u64::from_ne_bytes(random)));
    let file = std::fs::OpenOptions::new().read(true).write(true).create_new(true).mode(0o600).open(&output)?;
    std::fs::remove_file(output)?;
    Ok(file)
}

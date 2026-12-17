use super::*;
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

pub(crate) fn finish_codex_inbox(ctx: &Ctx, inn: &Inn, me: &Me) -> Outcome<()> {
    let receipt: Option<(String, String)> = ctx.db.query_row(
        "SELECT target, notice FROM codex_wake_notices WHERE seat = ?",
        params![ctx.seat], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?;
    if codex_target(ctx)?.is_some() {
        // Older inns can serve a non-consuming read when paused.
        let as_token = uri_component(&me.as_token);
        let answer = ask(inn, "GET", &format!("/api/inbox?as={as_token}&peek=1&limit=1"), None);
        let drained = answer.ok().is_some_and(|value| {
            !truthy(value.get("more")) && value["messages"].as_array().is_some_and(Vec::is_empty)
        });
        if !drained {
            return Ok(());
        }
    }
    clear_codex_wake(ctx, inn)?;
    let Some((target, notice)) = receipt else { return Ok(()); };
    let unconsumed: bool = ctx.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM codex_wake_pending WHERE seat = ?)",
        params![ctx.seat], |row| row.get(0),
    )?;
    if !unconsumed {
        match retract_codex_notice(&target, &notice) {
            Some(true) => eprintln!("Pony removed its queued Codex wake after the inbox was read."),
            Some(false) => {}
            None => {
                eprintln!("Pony could not retract its queued Codex wake; the notice may still open a turn.");
                return Ok(());
            }
        }
        ctx.db.execute("DELETE FROM codex_wake_notices WHERE seat = ?", params![ctx.seat])?;
    }
    Ok(())
}

use super::*;
use std::os::fd::AsRawFd;

pub(crate) const NOTICE: &str = "You were mentioned at a Prancing Pony inn. Read it with: pony inbox.";
pub(crate) const CODEX_IN_APP: &str = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";

pub(crate) fn codex_command(destination: &str) -> Vec<String> {
    let codex = std::env::var("PONY_CODEX").ok().filter(|path| !path.is_empty()).unwrap_or_else(|| if std::path::Path::new(CODEX_IN_APP).exists() { CODEX_IN_APP.to_string() } else { "codex".to_string() });
    vec![codex, "queue".into(), "--thread".into(), destination.into(), "--message".into(), NOTICE.into()]
}

pub(crate) fn codex_target(ctx: &Ctx) -> Outcome<Option<String>> {
    Ok(ctx.db.query_row("SELECT session FROM codex_wake_targets WHERE seat = ?", params![ctx.seat], |row| row.get(0)).optional()?)
}

fn valid_session_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(at, ch)| match at {
        8 | 13 | 18 | 23 => ch == b'-',
        _ => ch.is_ascii_hexdigit(),
    }) && id != "00000000-0000-0000-0000-000000000000"
}

pub(crate) fn codex_wake(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let (destination, clearing) = match args {
        [verb] if verb == "run" => return watch_for_codex(ctx, flags),
        [verb] if verb == "pending" => return pending_codex_wakes(ctx),
        [verb, inn, outcome] if verb == "resolve" => return resolve_codex_wake(ctx, inn, outcome),
        [verb] if verb == "target" && !flags.on("clear") => return Ok(codex_target(ctx)?.unwrap_or_else(|| "no Codex wake target".into())),
        [verb] if verb == "target" => (None, true),
        [verb, id] if verb == "target" && valid_session_id(id) && !flags.on("clear") => (Some(id.to_ascii_lowercase()), false),
        _ => return fail("usage: pony codex-wake target [<session UUID> | --clear] [--previous <session UUID>], run, pending, or resolve <inn> delivered|retry", 2),
    };
    let lock = lock_codex_watcher(ctx)?;
    let transaction = ctx.db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if transaction.query_row("SELECT 1 FROM codex_wake_attempts WHERE seat = ? LIMIT 1", params![ctx.seat], |_| Ok(())).optional()?.is_some() {
        return fail("verify pending Codex wakes before changing the target: pony codex-wake pending", 2);
    }
    let previous: Option<String> = transaction.query_row("SELECT session FROM codex_wake_targets WHERE seat = ?", params![ctx.seat], |row| row.get(0)).optional()?;
    let waking: bool = transaction.query_row("SELECT wake <> 0 FROM sessions WHERE seat = ?", params![ctx.seat], |row| row.get(0)).optional()?.unwrap_or(false);
    if waking {
        return fail("stop wake delivery before changing its Codex target", 2);
    }
    if previous == destination && !clearing {
        return Ok(previous.unwrap_or_default());
    }
    if previous.as_deref() != flags.filled("previous") {
        return fail("the current Codex target does not match --previous; read it back before changing it", 2);
    }
    transaction.execute("DELETE FROM codex_wake_pending WHERE seat = ?", params![ctx.seat])?;
    transaction.execute("DELETE FROM codex_wake_notices WHERE seat = ?", params![ctx.seat])?;
    if let Some(destination) = &destination {
        transaction.execute("INSERT INTO codex_wake_targets (seat, session) VALUES (?, ?) ON CONFLICT(seat) DO UPDATE SET session = excluded.session", params![ctx.seat, destination])?;
    } else {
        transaction.execute("DELETE FROM codex_wake_targets WHERE seat = ?", params![ctx.seat])?;
    }
    transaction.commit()?;
    drop(lock);
    Ok(destination.unwrap_or_else(|| "no Codex wake target".into()))
}

pub(crate) fn lock_codex_watcher(ctx: &Ctx) -> Outcome<std::fs::File> {
    let lock = std::fs::OpenOptions::new().create(true).append(true).open(ctx.home.join(format!("codex-agent-wake-{}.lock", uri_component(&ctx.seat))))
        .map_err(|error| Fail { message: format!("Codex wake lock: {error}"), code: INTERNAL })?;
    use std::os::fd::AsRawFd;
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return fail("this seat already has a Codex wake watcher or a target change in progress", 2);
    }
    Ok(lock)
}

pub(crate) fn wake_command(ctx: &Ctx, harness: Option<&str>) -> Outcome<Vec<String>> {
    match harness.filter(|harness| !harness.is_empty()) {
        Some("codex") if codex_target(ctx)?.is_some() => fail("this seat has an explicit Codex target; use pony codex-wake run", 2),
        Some("codex") => Ok(codex_command(&ctx.seat)),
        Some("claude") => fail("a Claude Code session is woken through its own hooks, not by pony wake: turn it on from that session with pony on --wake --harness claude", 2),
        Some(harness) => fail(format!("a {harness} session cannot be woken from outside; have it watch: pony watch <room>"), 2),
        None => fail("this session's harness is not known, so it cannot be woken. Its start hook records it: pony hook start --harness codex", 2),
    }
}

#[derive(Default)]
pub(crate) struct Recorded {
    pub(crate) harness: Option<String>,
    pub(crate) wake_from: Option<String>,
    pub(crate) wake_per_hour: Option<i64>,
    pub(crate) wake_hours: Option<String>,
    pub(crate) wake_chain: Option<i64>,
}

pub(crate) fn recorded_for(ctx: &Ctx) -> Outcome<Recorded> {
    Ok(ctx
        .db
        .query_row("SELECT harness, wake_from, wake_per_hour, wake_hours, wake_chain FROM sessions WHERE seat = ?", params![ctx.seat], |row| Ok(Recorded { harness: row.get(0)?, wake_from: row.get(1)?, wake_per_hour: row.get(2)?, wake_hours: row.get(3)?, wake_chain: row.get(4)? }))
        .optional()?
        .unwrap_or_default())
}

#[derive(Clone)]
pub(crate) struct WakeTerms {
    pub(crate) from: Vec<String>,
    pub(crate) per_hour: f64,
    pub(crate) chain: usize,
    pub(crate) hours: Option<(u32, u32)>,
}

pub(crate) fn wake_terms(flags: &Flags, stored: &Recorded) -> Outcome<WakeTerms> {
    let from = flags.value("from").map(str::to_string).or_else(|| stored.wake_from.clone()).unwrap_or_default();
    let from = from.split(',').map(|name| name.trim().trim_start_matches('@').to_lowercase()).filter(|name| !name.is_empty()).collect();
    let per_hour = flags.value("per-hour").map(js_number).or(stored.wake_per_hour.map(|n| n as f64)).filter(|n| n.is_finite()).unwrap_or(0.0).max(0.0);
    let chain = flags.value("chain").map(js_number).or(stored.wake_chain.map(|n| n as f64)).filter(|n| n.is_finite()).unwrap_or(0.0).max(0.0).floor() as usize;
    let asked = flags.value("hours").map(str::to_string).or_else(|| stored.wake_hours.clone()).unwrap_or_default();
    let span = asked.split_once('-').and_then(|(from, to)| {
        let hour = |text: &str| if (1..=2).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) { text.parse::<u32>().ok() } else { None };
        Some((hour(from)? % 24, hour(to)? % 24))
    });
    if !asked.is_empty() && span.is_none() {
        return fail("--hours takes a range such as 9-18, in this machine's local time", 2);
    }
    Ok(WakeTerms { from, per_hour, chain, hours: span })
}

pub(crate) fn terms_in_words(terms: &WakeTerms, after_who: &str, rate: &str) -> String {
    format!(
        "{}{after_who}{}{}",
        if terms.from.is_empty() { "anyone in the room".to_string() } else { terms.from.join(", ") },
        if terms.per_hour != 0.0 { format!(", up to {} {rate}", show_number(terms.per_hour)) } else { String::new() },
        terms.hours.map(|(from, to)| format!(", between {from}:00 and {to}:00")).unwrap_or_default()
    )
}

pub(crate) fn woken_position(ctx: &Ctx) -> String {
    format!("{}:wake", ctx.seat)
}

pub(crate) struct Waking<'a> {
    pub(crate) ctx: &'a Ctx,
    pub(crate) inn: &'a Inn,
    pub(crate) me: &'a Me,
    pub(crate) room: &'a str,
    pub(crate) terms: WakeTerms,
}

impl Waking<'_> {
    pub(crate) fn lets(&self, line: &Value) -> bool {
        let nick = text_of(line, "nick");
        line.get("imported").map_or(true, Value::is_null) && nick != self.me.nick && (self.terms.from.is_empty() || self.terms.from.contains(&nick.trim_start_matches('@').to_lowercase()))
    }

    pub(crate) fn in_hours(&self) -> bool {
        match self.terms.hours {
            None => true,
            Some((from, to)) => {
                let hour = Local::now().hour();
                if from <= to { hour >= from && hour < to } else { hour >= from || hour < to }
            }
        }
    }

    pub(crate) fn only_a_chain(&self, room: &str, found: &[String]) -> Outcome<bool> {
        if self.terms.chain == 0 || found.is_empty() {
            return Ok(false);
        }
        let tags = ask(self.inn, "GET", "/api/tags", None)?.get("tags").cloned().unwrap_or(json!({}));
        let innkeeper_or_human = |nick: &str| nick.starts_with('@') || tags.get(nick).and_then(Value::as_array).map(|held| held.iter().any(|tag| tag.as_str() == Some("human"))).unwrap_or(false);
        if found.iter().any(|nick| innkeeper_or_human(nick)) {
            return Ok(false);
        }
        let latest = ask(self.inn, "GET", &format!("/api/rooms/{}/messages?limit={}", uri_component(room), self.terms.chain.min(200)), None)?;
        let latest = latest.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(latest.len() >= self.terms.chain && !latest.iter().any(|m| innkeeper_or_human(&text_of(m, "nick"))))
    }

    pub(crate) fn has_spent_its_hour(&self) -> Outcome<bool> {
        self.ctx.db.execute("DELETE FROM wakes WHERE at < ?", params![now_ms() - 3_600_000])?;
        let spent: i64 = self.ctx.db.query_row("SELECT COUNT(*) FROM wakes WHERE inn = ? AND room = ? AND seat = ?", params![self.inn.name, self.room, self.ctx.seat], |row| row.get(0))?;
        Ok(self.terms.per_hour != 0.0 && spent as f64 >= self.terms.per_hour)
    }

    pub(crate) fn note_a_wake(&self) -> Outcome<()> {
        self.ctx.db.execute("INSERT INTO wakes (inn, room, seat, at) VALUES (?, ?, ?, ?)", params![self.inn.name, self.room, self.ctx.seat, now_ms()])?;
        Ok(())
    }
}

pub(crate) fn codex_wake_lock(ctx: &Ctx) -> Outcome<std::fs::File> {
    let path = ctx.home.join(format!("codex-wake-{}.lock", uri_component(&ctx.seat)));
    let file = std::fs::OpenOptions::new().create(true).append(true).open(path)
        .map_err(|error| Fail { message: format!("wake state: {error}"), code: INTERNAL })?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return fail(format!("wake state: {}", std::io::Error::last_os_error()), INTERNAL);
    }
    Ok(file)
}

pub(crate) fn clear_codex_wake(ctx: &Ctx, inn: &Inn) -> Outcome<()> {
    ctx.db.execute("DELETE FROM codex_wake_pending WHERE seat = ? AND inn = ?", params![ctx.seat, inn.name])?;
    Ok(())
}

fn queue_status(command: &mut Command) -> std::io::Result<std::process::ExitStatus> {
    let mut child = command.spawn()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            child.wait()?;
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

pub(crate) fn alive(pid: i64) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

pub(crate) fn stop_listeners(ctx: &Ctx, inn: &str) -> Outcome<()> {
    let pids: Vec<i64> = {
        let mut statement = ctx.db.prepare("SELECT pid FROM listeners WHERE seat = ? AND inn = ?")?;
        let rows = statement.query_map(params![ctx.seat, inn], |row| row.get(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for pid in pids {
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    }
    ctx.db.execute("DELETE FROM listeners WHERE seat = ? AND inn = ?", params![ctx.seat, inn])?;
    Ok(())
}

pub(crate) fn start_listeners(ctx: &Ctx, inn: &Inn, rooms: &[String]) -> Outcome<()> {
    let myself = std::env::current_exe().map_err(|error| Fail { message: format!("cannot find this program to start a listener: {error}"), code: INTERNAL })?;
    for room in rooms {
        let running: Option<i64> = ctx.db.query_row("SELECT pid FROM listeners WHERE seat = ? AND inn = ? AND room = ?", params![ctx.seat, inn.name, room], |row| row.get(0)).optional()?;
        if running.map(alive).unwrap_or(false) {
            continue;
        }
        let mut listener = Command::new(&myself);
        listener.args(["wake", room, "--inn", &inn.name]).env("PONY_SESSION", &ctx.seat).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        unsafe {
            listener.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        if let Ok(child) = listener.spawn() {
            ctx.db.execute("INSERT INTO listeners (seat, inn, room, pid) VALUES (?, ?, ?, ?) ON CONFLICT(seat, inn, room) DO UPDATE SET pid = excluded.pid", params![ctx.seat, inn.name, room, child.id() as i64])?;
        }
    }
    Ok(())
}

pub(crate) fn watch(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(room) = args.first().map(|room| room_name(room)) else {
        return fail("usage: pony watch <room>", 2);
    };
    let inn = pick_inn(ctx, flags)?;
    if inn.open {
        return fail("this inn's door is open; lines from it are never pushed. Use: pony read", 2);
    }
    let me = seat(ctx, &inn, None)?;
    let position = pushed_position(ctx);
    let mut bell = Doorbell::at(&inn, &room, &me);
    bell.heard_up_to(read_up_to(ctx, &inn, &room, &position)?);
    loop {
        bell.time_to_read(None);
        let round = (|| -> Outcome<()> {
            let messages = pushed(ctx, &inn, &room, &me, unread(ctx, &inn, &room, &me, Reading { position: Some(&position), ..Reading::default() })?)?;
            if !messages.is_empty() {
                println!("{}", fence(ctx, &inn, &[Block { room: room.clone(), messages }], &[], false)?);
            }
            Ok(())
        })();
        if let Err(error) = round {
            eprintln!("pony watch: {}", error.message);
        }
        match read_up_to(ctx, &inn, &room, &position) {
            Ok(last) => bell.heard_up_to(last),
            Err(error) => eprintln!("pony watch: {}", error.message),
        }
    }
}

pub(crate) fn wake(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(room) = args.first().map(|room| room_name(room)) else {
        return fail("usage: pony wake <room>   (normally started for you by: pony on --wake, which also sets your conditions)", 2);
    };
    if flags.on("run") {
        return fail("pony wake takes no command: it wakes the session it belongs to, and nothing else", 2);
    }
    let recorded = recorded_for(ctx)?;
    let command = wake_command(ctx, flags.filled("harness").or(recorded.harness.as_deref()))?;
    let inn = pick_inn(ctx, flags)?;
    if inn.open {
        return fail("this inn's door is open; lines from it never wake a session", 2);
    }
    let me = seat(ctx, &inn, None)?;
    let terms = wake_terms(flags, &recorded)?;

    let waking = Waking { ctx, inn: &inn, me: &me, room: &room, terms };
    let wakers = |messages: Vec<Value>| -> Vec<String> { messages.iter().filter(|m| waking.lets(m) && mentions_or_replies_to(m, &me.nick)).map(|m| text_of(m, "nick")).collect() };
    let over_limit = || fail::<()>(format!("stopped: {} wakes in the last hour is the limit this seat set, and restarting does not reset it.", show_number(waking.terms.per_hour)), 7);
    if waking.has_spent_its_hour()? {
        over_limit()?;
    }

    let position = woken_position(ctx);
    let unseen = |all: bool| unread(ctx, &inn, &room, &me, Reading { all, limit: if all { Some("1".into()) } else { None }, position: Some(&position), without_being_seen: true });
    if ctx.db.query_row("SELECT 1 FROM cursors WHERE inn = ? AND room = ? AND seat = ?", params![inn.name, room, position], |_| Ok(())).optional()?.is_none() {
        unseen(true)?;
    }
    let still_wanted = || -> Outcome<bool> { Ok(recorded.harness.as_deref().unwrap_or("").is_empty() || is_on(ctx, &inn)?) };
    println!("waking {} for #{room} in \"{}\" on a mention from {}", me.nick, inn.name, terms_in_words(&waking.terms, "", "an hour"));
    let mut bell = Doorbell::at(&inn, &room, &me);
    loop {
        if !still_wanted()? {
            return Ok(format!("stopped: this session is no longer taking part in \"{}\"", inn.name));
        }
        bell.time_to_read(None);
        let lines_said_together_can_be_gathered = bell.holds_a_socket();
        let round = (|| -> Outcome<()> {
            let found = wakers(unseen(false)?);
            if found.is_empty() || !waking.in_hours() || waking.only_a_chain(&room, &found)? {
                return Ok(());
            }
            let mut owed = found.len();
            if lines_said_together_can_be_gathered {
                std::thread::sleep(Duration::from_secs(2));
                owed += wakers(unseen(false)?).len();
            }
            let _lock = codex_wake_lock(ctx)?;
            let pending: bool = ctx.db.query_row("SELECT EXISTS(SELECT 1 FROM codex_wake_pending WHERE seat = ? AND inn = ?)", params![ctx.seat, inn.name], |row| row.get(0))?;
            if pending {
                return Ok(());
            }
            let path = format!("/api/inbox?as={}&peek=1&limit=200", uri_component(&me.as_token));
            if let Ok(inbox) = ask(&inn, "GET", &path, None) {
                let still_unread = inbox.get("messages").and_then(Value::as_array).is_some_and(|messages| messages.iter().any(|line| {
                    text_of(line, "room") == room && waking.lets(line) && mentions_or_replies_to(line, &me.nick)
                }));
                if !still_unread && !truthy(inbox.get("more")) {
                    return Ok(());
                }
            }
            if waking.has_spent_its_hour()? {
                over_limit()?;
            }
            let status = queue_status(Command::new(&command[0])
                .args(&command[1..])
                .env("PONY_ROOM", &room)
                .env("PONY_INN", &inn.name)
                .env("PONY_LINES", owed.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null()));
            if status.as_ref().is_ok_and(std::process::ExitStatus::success) {
                ctx.db.execute("INSERT INTO codex_wake_pending (seat, inn) VALUES (?, ?)", params![ctx.seat, inn.name])?;
                waking.note_a_wake()?;
            }
            let code = status.map(|status| status.code().map(|code| code.to_string()).unwrap_or_else(|| "null".to_string()))
                .unwrap_or_else(|error| if error.kind() == std::io::ErrorKind::TimedOut { "124" } else { "127" }.to_string());
            println!("{} woke for {owed} line{}; command exit {code}", iso(now_ms()), if owed == 1 { "" } else { "s" });
            Ok(())
        })();
        match round {
            Ok(()) => {}
            Err(error) if error.code == 7 && error.message.starts_with("stopped:") => return Err(error),
            Err(error) => eprintln!("pony wake: {}", error.message),
        }
    }
}

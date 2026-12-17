use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

const PAGE_SIZE: i64 = 100;
const QUEUE_WAIT: Duration = Duration::from_secs(12);
static RECONNECT_REQUEST: AtomicUsize = AtomicUsize::new(0);

extern "C" fn request_reconnect(_: libc::c_int) {
    RECONNECT_REQUEST.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn pending_codex_wakes(ctx: &Ctx) -> Outcome<String> {
    let mut query = ctx.db.prepare("SELECT inn, room, seq FROM codex_wake_attempts WHERE seat = ? ORDER BY inn")?;
    let rows = query.query_map(params![ctx.seat], |row| Ok(format!("{}/{} line {}", row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?)))?;
    let pending = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(if pending.is_empty() { "no pending Codex wakes".into() } else { pending.join("\n") })
}

pub(crate) fn resolve_codex_wake(ctx: &Ctx, inn: &str, outcome: &str) -> Outcome<String> {
    if !matches!(outcome, "delivered" | "retry") {
        return fail("verify the Codex queue first, then use: pony codex-wake resolve <inn> delivered|retry", 2);
    }
    let _lock = lock_codex_watcher(ctx)?;
    let _inbox_lock = codex_wake_lock(ctx)?;
    let transaction = ctx.db.unchecked_transaction()?;
    let pending: Option<(String, i64)> = transaction.query_row("SELECT room, seq FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![ctx.seat, inn], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
    let Some((room, seq)) = pending else { return fail("no pending Codex wake in that inn", 3); };
    if outcome == "delivered" {
        keep_cursor(&transaction, &ctx.seat, inn, &room, seq)?;
        if let Some(inn) = private_inns(ctx)?.into_iter().find(|item| item.name == inn) {
            if let Some(me) = seat_already_taken(ctx, &inn)? {
                if wake_line_unread(&inn, &me, &room, seq)? {
                    mark_pending(&transaction, &ctx.seat, &inn.name)?;
                }
            }
        }
        transaction.execute("INSERT INTO wakes (inn, room, seat, at) VALUES (?, ?, ?, ?)", params![inn, room, ctx.seat, now_ms()])?;
    }
    transaction.execute("DELETE FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![ctx.seat, inn])?;
    transaction.commit()?;
    Ok(format!("{inn}/{room} line {seq}: {outcome}"))
}

fn keep_cursor(db: &Connection, seat: &str, inn: &str, room: &str, seq: i64) -> Outcome<()> {
    db.execute("INSERT INTO cursors (inn, room, seat, last) VALUES (?, ?, ?, ?) ON CONFLICT(inn, room, seat) DO UPDATE SET last = MAX(last, excluded.last)", params![inn, room, format!("{seat}:codex-wake"), seq])?;
    Ok(())
}

pub(crate) fn watch_for_codex(ctx: &Ctx, flags: &Flags) -> Outcome<String> {
    let _lock = lock_codex_watcher(ctx)?;
    let target = codex_target(ctx)?.ok_or_else(|| Fail {
        code: 2,
        message: "bind the Codex session first: pony codex-wake target <session UUID>".into(),
    })?;
    let legacy: bool = ctx.db.query_row("SELECT wake <> 0 FROM sessions WHERE seat = ?", params![ctx.seat], |row| row.get(0)).optional()?.unwrap_or(false);
    if legacy {
        return fail("stop the legacy room listeners before starting the Codex watcher", 2);
    }
    let mut seats = Vec::new();
    for inn in private_inns(ctx)? {
        if is_on(ctx, &inn)? {
            if let Some(me) = seat_already_taken(ctx, &inn)? {
                seats.push((inn, me));
            }
        }
    }
    if seats.is_empty() {
        return fail("turn on this seat in a private inn before starting its watcher", 2);
    }
    let command = codex_command(&target);
    let terms = wake_terms(flags, &recorded_for(ctx)?)?;
    if unsafe { libc::signal(libc::SIGHUP, request_reconnect as libc::sighandler_t) } == libc::SIG_ERR {
        return fail("could not register the Codex watcher reconnect signal", INTERNAL);
    }
    println!("Codex wake: seat {}, session {}, {} inbox connection(s)", ctx.seat, target, seats.len());
    std::thread::scope(|scope| {
        let mut workers = Vec::new();
        for (inn, me) in seats {
            let (home, seat) = (ctx.home.clone(), ctx.seat.clone());
            let (command, target, terms) = (&command, &target, &terms);
            workers.push(scope.spawn(move || {
                let db = Connection::open(home.join("pony.db"))?;
                db.busy_timeout(Duration::from_secs(5))?;
                let ctx = Ctx { db, home, seat, exit_code: 0 };
                InboxWatcher { ctx: &ctx, inn: &inn, me: &me, command, target, terms }.watch()
            }));
        }
        let mut result = Ok(());
        for worker in workers {
            let outcome = worker.join().unwrap_or_else(|_| fail("a Codex inbox listener stopped unexpectedly", INTERNAL));
            if outcome.is_err() {
                result = outcome;
            }
        }
        result
    })?;
    Ok("Codex wake stopped".into())
}

struct InboxWatcher<'a> {
    ctx: &'a Ctx,
    inn: &'a Inn,
    me: &'a Me,
    command: &'a [String],
    target: &'a str,
    terms: &'a WakeTerms,
}

impl InboxWatcher<'_> {
    fn watch(&self) -> Outcome<()> {
        if self.ctx.db.query_row("SELECT 1 FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![self.ctx.seat, self.inn.name], |_| Ok(())).optional()?.is_some() {
            eprintln!("pony codex-wake ({}): verify the pending wake before restarting", self.inn.name);
            return fail(format!("verify the pending Codex wake in {} before restarting: pony codex-wake pending", self.inn.name), 2);
        }
        let mut bell = Doorbell::at_every_room(self.inn, self.me);
        let mut reconnected_for = RECONNECT_REQUEST.load(Ordering::Relaxed);
        let mut failures = 0;
        while is_on(self.ctx, self.inn)? {
            let requested = RECONNECT_REQUEST.load(Ordering::Relaxed);
            if requested != reconnected_for {
                reconnected_for = requested;
                bell = Doorbell::at_every_room(self.inn, self.me);
            }
            let result = match bell.inbox_event() {
                InboxEvent::Connected => {
                    println!("Codex wake connected to {}", self.inn.name);
                    let recovered = self.recover().map_err(|error| if error.code == INTERNAL { error } else {
                        Fail { code: error.code, message: format!("inbox recovery failed (code {})", error.code) }
                    });
                    if recovered.is_ok() {
                        failures = 0;
                    }
                    recovered
                }
                InboxEvent::Line(frame) if text_of(&frame, "type") == "message" => {
                    let room = text_of(&frame, "room");
                    match frame.get("message") {
                        Some(line) if !room.is_empty() => self.process(&room, line, true),
                        _ => Ok(()),
                    }
                }
                InboxEvent::Refused => fail("the inn refused this seat's inbox connection", code_for(401)),
                _ => Ok(()),
            };
            if let Err(error) = result {
                failures += 1;
                eprintln!("pony codex-wake ({}): {}", self.inn.name, error.message);
                if error.code == INTERNAL || error.code == code_for(401) || failures >= 3 {
                    return Err(error);
                }
                bell = Doorbell::at_every_room(self.inn, self.me);
                std::thread::sleep(Duration::from_secs(5));
            }
        }
        Ok(())
    }

    fn position(&self) -> String {
        format!("{}:codex-wake", self.ctx.seat)
    }

    fn recover(&self) -> Outcome<()> {
        let as_token = uri_component(&self.me.as_token);
        let rooms = ask(self.inn, "GET", &format!("/api/rooms?as={as_token}"), None)?;
        let inbox = ask(self.inn, "GET", &format!("/api/inbox?as={as_token}&peek=1&limit=200"), None)?;
        let named = inbox.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        if truthy(inbox.get("more")) {
            eprintln!("pony codex-wake ({}): an inbox page is full; unread broadcasts beyond it remain available in the inbox", self.inn.name);
        }
        let mut friends = None;
        for room in rooms.get("rooms").and_then(Value::as_array).into_iter().flatten() {
            let name = text_of(room, "name");
            let notify = text_of(room, "notify");
            if name.is_empty() {
                continue;
            }
            let prefix = format!("/api/rooms/{}/messages?as={as_token}&peek=1", uri_component(&name));
            let latest = ask(self.inn, "GET", &format!("{prefix}&limit=1"), None)?;
            let last = int_of(&latest, "last");
            let before_unread = named.iter().filter(|line| text_of(line, "room") == name).map(|line| int_of(line, "seq").saturating_sub(1)).min();
            let mut after = match read_up_to(self.ctx, self.inn, &name, &self.position())? {
                Some(at) => at,
                None => {
                    let legacy = read_up_to(self.ctx, self.inn, &name, &woken_position(self.ctx))?;
                    if legacy.zip(before_unread).is_some_and(|(old, unread)| unread < old) {
                        eprintln!("pony codex-wake ({}): unread lines before the old {name} wake cursor stay in the inbox without being replayed", self.inn.name);
                    }
                    legacy.or(before_unread).unwrap_or(last)
                }
            };
            if notify == "friends" && friends.is_none() {
                friends = Some(ask(self.inn, "GET", &format!("/api/friends?as={as_token}"), None)?);
            }
            while after < last && is_on(self.ctx, self.inn)? {
                let page = ask(self.inn, "GET", &format!("{prefix}&after={after}&limit={PAGE_SIZE}"), None)?;
                for line in page.get("messages").and_then(Value::as_array).into_iter().flatten() {
                    let seq = int_of(line, "seq");
                    if seq > last {
                        break;
                    }
                    let nick = text_of(line, "nick");
                    let direct = mentions_name(&text_of(line, "body"), &self.me.nick, false) || text_of(line, "re_nick") == self.me.nick;
                    let named_by_inn = named.iter().any(|candidate| text_of(candidate, "room") == name && int_of(candidate, "seq") == seq);
                    let allowed = match notify.as_str() {
                        "all" | "mentions" => direct || named_by_inn,
                        "friends" => (direct || named_by_inn) && friends.as_ref().and_then(|answer| answer.get("friends")).and_then(Value::as_array)
                            .is_some_and(|people| people.iter().any(|person| text_of(person, "name") == nick)),
                        _ => false,
                    };
                    self.process(&name, line, allowed && !truthy(line.get("deleted")))?;
                }
                let next = int_of(&page, "last").min(last);
                if next <= after {
                    return fail(format!("room {name} returned a page without advancing"), 5);
                }
                after = next;
                self.remember(&self.ctx.db, &name, after)?;
            }
            self.remember(&self.ctx.db, &name, after)?;
        }
        Ok(())
    }

    fn process(&self, room: &str, line: &Value, eligible: bool) -> Outcome<()> {
        let seq = int_of(line, "seq");
        if seq <= read_up_to(self.ctx, self.inn, room, &self.position())?.unwrap_or(0) || !is_on(self.ctx, self.inn)? {
            return Ok(());
        }
        let waking = Waking { ctx: self.ctx, inn: self.inn, me: self.me, room, terms: self.terms.clone() };
        let nick = text_of(line, "nick");
        let notify = eligible && waking.lets(line) && mentions_or_replies_to(line, &self.me.nick)
            && waking.in_hours() && !waking.has_spent_its_hour()? && !waking.only_a_chain(room, &[nick])?;
        if !notify {
            return self.remember(&self.ctx.db, room, seq);
        }
        let _lock = codex_wake_lock(self.ctx)?;
        if !is_on(self.ctx, self.inn)? || !wake_line_unread(self.inn, self.me, room, seq)? {
            return self.remember(&self.ctx.db, room, seq);
        }
        let uncertain = self.ctx.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM codex_wake_attempts WHERE seat = ?)",
            params![self.ctx.seat], |row| row.get::<_, bool>(0),
        )?;
        if uncertain {
            return fail("verify the pending Codex wake before queuing another", INTERNAL);
        }
        let pending: bool = self.ctx.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM codex_wake_pending WHERE seat = ?)",
            params![self.ctx.seat], |row| row.get(0),
        )?;
        if pending {
            let transaction = self.ctx.db.unchecked_transaction()?;
            mark_pending(&transaction, &self.ctx.seat, &self.inn.name)?;
            self.remember(&transaction, room, seq)?;
            transaction.commit()?;
            println!("Codex wake coalesced for {}/{} line {}", self.inn.name, room, seq);
            return Ok(());
        }
        self.ctx.db.execute("INSERT INTO codex_wake_attempts (seat, inn, room, seq) VALUES (?, ?, ?, ?)", params![self.ctx.seat, self.inn.name, room, seq])?;
        let notice = self.enqueue(room, seq)?;
        let transaction = self.ctx.db.unchecked_transaction()?;
        waking.note_a_wake()?;
        if let Some(notice) = notice {
            transaction.execute(
                "INSERT OR REPLACE INTO codex_wake_notices (seat, target, notice) VALUES (?, ?, ?)",
                params![self.ctx.seat, self.target, notice],
            )?;
        }
        mark_pending(&transaction, &self.ctx.seat, &self.inn.name)?;
        self.remember(&transaction, room, seq)?;
        transaction.execute("DELETE FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![self.ctx.seat, self.inn.name])?;
        transaction.commit()?;
        println!("Codex wake queued for {}/{} line {}", self.inn.name, room, seq);
        Ok(())
    }

    fn remember(&self, db: &Connection, room: &str, seq: i64) -> Outcome<()> {
        keep_cursor(db, &self.ctx.seat, &self.inn.name, room, seq)
    }

    fn enqueue(&self, room: &str, seq: i64) -> Outcome<Option<String>> {
        let child = Command::new(&self.command[0])
            .args(&self.command[1..])
            .env("PONY_ROOM", room)
            .env("PONY_INN", &self.inn.name)
            .env("PONY_LINES", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        let mut child = match child {
            Ok(child) => child,
            Err(error) => {
                self.ctx.db.execute("DELETE FROM codex_wake_attempts WHERE seat = ? AND inn = ?", params![self.ctx.seat, self.inn.name])?;
                return fail(format!("could not start Codex queue: {error}"), 5);
            }
        };
        let deadline = Instant::now() + QUEUE_WAIT;
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    let mut output = String::new();
                    return Ok(child.stdout.take().and_then(|stdout| {
                        stdout.take(512).read_to_string(&mut output).ok()?;
                        codex_queue_id(&output, self.target)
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
}

fn mark_pending(db: &Connection, seat: &str, inn: &str) -> Outcome<()> {
    db.execute("INSERT OR IGNORE INTO codex_wake_pending (seat, inn) VALUES (?, ?)", params![seat, inn])?;
    Ok(())
}

fn wake_line_unread(inn: &Inn, me: &Me, room: &str, seq: i64) -> Outcome<bool> {
    let as_token = uri_component(&me.as_token);
    let inbox = ask(inn, "GET", &format!("/api/inbox?as={as_token}&peek=1&limit=200"), None)?;
    Ok(truthy(inbox.get("more")) || inbox.get("messages").and_then(Value::as_array)
        .is_some_and(|lines| lines.iter().any(|line| text_of(line, "room") == room && int_of(line, "seq") == seq)))
}

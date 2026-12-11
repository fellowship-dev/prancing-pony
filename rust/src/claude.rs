use super::*;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

const EVERY_ROOM: &str = "";
const LOOK_AT_THE_SESSION_EVERY: Duration = Duration::from_secs(1);
const LOOK_FOR_A_TURN_EVERY: Duration = Duration::from_millis(250);
const WRITE_TO_THE_SOCKET_WITHIN: Duration = Duration::from_secs(3);
const ANOTHER_WATCHER_LEAVES_WITHIN: Duration = Duration::from_secs(3);
const TRY_A_FAILED_LOOK_AGAIN_AFTER: [u64; 3] = [2, 5, 15];
const A_TOLD_SESSION_STARTS_WITHIN_MS: i64 = 15_000;
const WAKES_ARE_APART_BY_MS: i64 = 30_000;
const A_TURN_IS_WAITED_FOR_MS: i64 = 10 * 60 * 1000;

struct Turns {
    began_at: i64,
    ended_at: i64,
}

pub(crate) fn wake_this_claude_session(ctx: &Ctx, flags: &Flags, inn: &Inn, me: &Me) -> Outcome<String> {
    let Some(session) = named_by_the_harness("CLAUDE_CODE_SESSION_ID") else {
        return fail("no Claude Code session id reached this command. Run it from the Claude Code session that should be woken", 2);
    };
    wake_terms(flags, &Recorded::default())?;
    ctx.db.execute("INSERT INTO sessions (seat, harness) VALUES (?, 'claude') ON CONFLICT(seat) DO UPDATE SET harness = excluded.harness", params![ctx.seat])?;
    let terms = keep_wake_terms(ctx, flags)?;
    stop_listeners(ctx, &inn.name)?;
    ctx.db.execute("INSERT OR REPLACE INTO claude_sessions (seat, inn, session, socket, turn_at) VALUES (?, ?, ?, ?, ?)", params![ctx.seat, inn.name, session, its_message_socket(), now_ms()])?;
    Ok(format!("You are {} in \"{}\". {} It starts when this turn ends, and ends with this session or with: pony off", me.nick, inn.name, conditions_in_words(&terms)))
}

pub(crate) fn how_this_seat_is_woken(ctx: &Ctx) -> Outcome<Option<String>> {
    let Some((session, silent)) = ctx.db.query_row("SELECT session, socket = '' OR socket = COALESCE(silent_socket, '') FROM claude_sessions WHERE seat = ?", params![ctx.seat], |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))).optional()? else {
        return Ok(None);
    };
    Ok(Some(format!(
        "a mention wakes Claude Code session {session}, {}; {}",
        if silent { "through its hook (its message socket is missing or did not answer)" } else { "through its message socket" },
        if only_watcher_of_this_seat(ctx, Duration::ZERO).is_some() { "nothing is watching now: the plugin's hooks start it at the session's next turn" } else { "watching now" }
    )))
}

pub(crate) fn watch_until_a_claude_session_must_wake(ctx: &mut Ctx, event: &str, session: &str) -> Outcome<String> {
    if must_wake_by_hook(ctx, event, session).unwrap_or(false) {
        eprintln!("{NOTICE}");
        ctx.exit_code = 2;
    }
    Ok(String::new())
}

fn named_by_the_harness(variable: &str) -> Option<String> {
    std::env::var(variable).ok().filter(|value| !value.is_empty())
}

fn its_message_socket() -> String {
    named_by_the_harness("CLAUDE_CODE_MESSAGING_SOCKET").unwrap_or_default()
}

fn must_wake_by_hook(ctx: &mut Ctx, event: &str, session: &str) -> Outcome<bool> {
    let socket = its_message_socket();
    ctx.db.execute("UPDATE claude_sessions SET socket = 'left' WHERE socket = ? AND socket <> '' AND session <> ?", params![socket, session])?;
    let Some((seat, inn)) = ctx.db.query_row("SELECT seat, inn FROM claude_sessions WHERE session = ?", params![session], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).optional()? else {
        return Ok(false);
    };
    ctx.seat = seat;
    let moment = if event == "UserPromptSubmit" { "turn_at" } else { "idle_at" };
    ctx.db.execute(&format!("UPDATE claude_sessions SET socket = ?, {moment} = ? WHERE seat = ?"), params![socket, now_ms(), ctx.seat])?;
    let Some(_until_this_process_ends) = only_watcher_of_this_seat(ctx, ANOTHER_WATCHER_LEAVES_WITHIN) else { return Ok(false) };
    end_with_the_session(ctx, session, &socket);
    let Some(inn) = private_inns(ctx)?.into_iter().find(|known| known.name == inn) else { return Ok(false) };
    let Some(me) = seat_already_taken(ctx, &inn)? else { return Ok(false) };
    let mut bell = Doorbell::at_every_room(&inn, &me);
    loop {
        bell.time_to_read(None);
        let terms = wake_terms(&Flags { given: HashMap::new(), choices: Vec::new() }, &recorded_for(ctx)?)?;
        let watcher = Watcher { waking: Waking { ctx: &*ctx, inn: &inn, me: &me, room: EVERY_ROOM, terms }, socket: &socket };
        if watcher.looks_until_it_can()? {
            return Ok(true);
        }
    }
}

fn only_watcher_of_this_seat(ctx: &Ctx, patience: Duration) -> Option<std::fs::File> {
    let file = std::fs::OpenOptions::new().create(true).append(true).open(ctx.home.join(format!("wake-{}.lock", uri_component(&ctx.seat)))).ok()?;
    let gives_up_at = Instant::now() + patience;
    loop {
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Some(file);
        }
        if Instant::now() >= gives_up_at {
            return None;
        }
        std::thread::sleep(LOOK_FOR_A_TURN_EVERY);
    }
}

fn end_with_the_session(ctx: &Ctx, session: &str, socket: &str) {
    let harness = unsafe { libc::getppid() };
    let (store, seat, session, socket) = (ctx.home.join("pony.db"), ctx.seat.clone(), session.to_string(), socket.to_string());
    std::thread::spawn(move || {
        let db = Connection::open(store).ok();
        loop {
            let wanted = db.as_ref().and_then(|db| db.query_row("SELECT COUNT(*) FROM claude_sessions WHERE seat = ? AND session = ? AND socket = ?", params![seat, session, socket], |row| row.get::<_, i64>(0)).ok());
            if wanted == Some(0) || harness == 1 || unsafe { libc::getppid() } != harness {
                std::process::exit(0);
            }
            std::thread::sleep(LOOK_AT_THE_SESSION_EVERY);
        }
    });
}

struct Watcher<'a> {
    waking: Waking<'a>,
    socket: &'a str,
}

impl Watcher<'_> {
    fn looks_until_it_can(&self) -> Outcome<bool> {
        for seconds in TRY_A_FAILED_LOOK_AGAIN_AFTER {
            match self.must_wake_by_hook() {
                Err(error) if error.code != INTERNAL => std::thread::sleep(Duration::from_secs(seconds)),
                looked => return looked,
            }
        }
        Ok(false)
    }

    fn must_wake_by_hook(&self) -> Outcome<bool> {
        let fresh = loop {
            let fresh = self.lines_it_was_not_woken_for()?;
            if fresh.is_empty() || !self.waking.in_hours() || self.waking.has_spent_its_hour()? {
                return Ok(false);
            }
            if !self.waited_for_the_last_wake()? {
                break fresh;
            }
        };
        let mut rooms: Vec<String> = fresh.iter().map(|line| text_of(line, "room")).collect();
        rooms.sort();
        rooms.dedup();
        let mut wakes = false;
        for room in rooms {
            let said_by: Vec<String> = fresh.iter().filter(|line| text_of(line, "room") == room).map(|line| text_of(line, "nick")).collect();
            wakes = !self.waking.only_a_chain(&room, &said_by)? || wakes;
        }
        self.remember(&fresh)?;
        if !wakes {
            return Ok(false);
        }
        self.waking.note_a_wake()?;
        if self.its_socket_is_silent()? {
            return Ok(true);
        }
        let told_at = now_ms();
        if self.tell_its_socket().is_ok() && self.a_turn_takes_it_up(told_at, &fresh)? {
            return Ok(false);
        }
        self.waking.ctx.db.execute("UPDATE claude_sessions SET silent_socket = socket WHERE seat = ?", params![self.waking.ctx.seat])?;
        Ok(true)
    }

    fn named(&self) -> Outcome<Vec<Value>> {
        let path = format!("/api/inbox?as={}&peek=1&limit=200", uri_component(&self.waking.me.as_token));
        let lines = ask(self.waking.inn, "GET", &path, None)?.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(lines.into_iter().filter(|line| self.waking.lets(line)).collect())
    }

    fn lines_it_was_not_woken_for(&self) -> Outcome<Vec<Value>> {
        let position = woken_position(self.waking.ctx);
        let mut fresh = Vec::new();
        for line in self.named()? {
            if int_of(&line, "seq") > read_up_to(self.waking.ctx, self.waking.inn, &text_of(&line, "room"), &position)?.unwrap_or(0) {
                fresh.push(line);
            }
        }
        Ok(fresh)
    }

    fn remember(&self, lines: &[Value]) -> Outcome<()> {
        for line in lines {
            self.waking.ctx.db.execute("INSERT INTO cursors (inn, room, seat, last) VALUES (?, ?, ?, ?) ON CONFLICT(inn, room, seat) DO UPDATE SET last = MAX(last, excluded.last)", params![self.waking.inn.name, text_of(line, "room"), woken_position(self.waking.ctx), int_of(line, "seq")])?;
        }
        Ok(())
    }

    fn turns(&self) -> Outcome<Turns> {
        Ok(self.waking.ctx.db.query_row("SELECT turn_at, idle_at FROM claude_sessions WHERE seat = ?", params![self.waking.ctx.seat], |row| Ok(Turns { began_at: row.get(0)?, ended_at: row.get(1)? }))?)
    }

    fn waited_for_the_last_wake(&self) -> Outcome<bool> {
        let mut waited = false;
        loop {
            let woken_at: i64 = self.waking.ctx.db.query_row("SELECT COALESCE(MAX(at), 0) FROM wakes WHERE inn = ? AND room = ? AND seat = ?", params![self.waking.inn.name, EVERY_ROOM, self.waking.ctx.seat], |row| row.get(0))?;
            let since = now_ms() - woken_at;
            let still_in_the_turn_it_woke_for = self.turns()?.ended_at < woken_at && since < A_TURN_IS_WAITED_FOR_MS;
            if since >= WAKES_ARE_APART_BY_MS && !still_in_the_turn_it_woke_for {
                return Ok(waited);
            }
            waited = true;
            std::thread::sleep(LOOK_FOR_A_TURN_EVERY);
        }
    }

    fn its_socket_is_silent(&self) -> Outcome<bool> {
        Ok(self.socket.is_empty() || self.waking.ctx.db.query_row("SELECT COALESCE(silent_socket, '') = socket FROM claude_sessions WHERE seat = ?", params![self.waking.ctx.seat], |row| row.get(0))?)
    }

    fn tell_its_socket(&self) -> std::io::Result<()> {
        let mut session = UnixStream::connect(self.socket)?;
        session.set_write_timeout(Some(WRITE_TO_THE_SOCKET_WITHIN))?;
        let mut said = String::new();
        if let Some(token) = named_by_the_harness("CLAUDE_CODE_MESSAGING_TOKEN") {
            said.push_str(&format!("{}\n", json!({ "type": "auth", "token": token })));
        }
        said.push_str(&format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": NOTICE } })));
        session.write_all(said.as_bytes())
    }

    fn a_turn_takes_it_up(&self, told_at: i64, lines: &[Value]) -> Outcome<bool> {
        loop {
            let turns = self.turns()?;
            if turns.began_at >= told_at {
                return Ok(true);
            }
            let in_a_turn = turns.began_at > turns.ended_at && now_ms() - told_at < A_TURN_IS_WAITED_FOR_MS;
            if !in_a_turn && now_ms() - told_at.max(turns.ended_at) >= A_TOLD_SESSION_STARTS_WITHIN_MS {
                break;
            }
            std::thread::sleep(LOOK_FOR_A_TURN_EVERY);
        }
        let Ok(still_unread) = self.named() else { return Ok(false) };
        Ok(!still_unread.iter().any(|unread| lines.iter().any(|line| text_of(line, "room") == text_of(unread, "room") && int_of(line, "seq") == int_of(unread, "seq"))))
    }
}

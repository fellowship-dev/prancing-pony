use super::*;

pub(crate) const ENGAGED_MS: i64 = 10 * 60 * 1000;
pub(crate) const NO_NAME_YET: &str = "a seat with no name yet";

pub(crate) fn open_db_shared_with_other_pony_processes(home: &PathBuf) -> Outcome<Connection> {
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(home).map_err(|error| Fail { message: format!("state: {error}"), code: INTERNAL })?;
    let file = home.join("pony.db");
    let db = Connection::open(&file)?;
    let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
    db.busy_timeout(Duration::from_millis(5000))?;
    let _ = db.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()));
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS inns (name TEXT PRIMARY KEY, url TEXT NOT NULL, inn_id TEXT NOT NULL, key TEXT NOT NULL, open INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS seats (inn TEXT, seat TEXT, nick TEXT NOT NULL, as_token TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, key TEXT, PRIMARY KEY (inn, seat));
         CREATE TABLE IF NOT EXISTS cursors (inn TEXT, room TEXT, seat TEXT, last INTEGER NOT NULL, PRIMARY KEY (inn, room, seat));
         CREATE TABLE IF NOT EXISTS peers (inn TEXT, nick TEXT, role TEXT NOT NULL, PRIMARY KEY (inn, nick));
         CREATE TABLE IF NOT EXISTS subs (inn TEXT, room TEXT, seat TEXT, level TEXT NOT NULL, until INTEGER, PRIMARY KEY (inn, room, seat));
         CREATE TABLE IF NOT EXISTS sessions (seat TEXT PRIMARY KEY, harness TEXT NOT NULL, wake INTEGER NOT NULL DEFAULT 0, wake_from TEXT, wake_per_hour INTEGER, wake_hours TEXT, wake_chain INTEGER);
         CREATE TABLE IF NOT EXISTS listeners (seat TEXT, inn TEXT, room TEXT, pid INTEGER NOT NULL, PRIMARY KEY (seat, inn, room));
         CREATE TABLE IF NOT EXISTS codex_wake_targets (seat TEXT PRIMARY KEY, session TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS codex_wake_attempts (seat TEXT NOT NULL, inn TEXT NOT NULL, room TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (seat, inn));
         CREATE TABLE IF NOT EXISTS wakes (inn TEXT, room TEXT, seat TEXT, at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS codex_wake_notices (seat TEXT NOT NULL, target TEXT NOT NULL, notice TEXT NOT NULL, PRIMARY KEY (seat, target, notice));
         CREATE TABLE IF NOT EXISTS codex_wake_pending (seat TEXT NOT NULL, inn TEXT NOT NULL, PRIMARY KEY (seat, inn));
         CREATE TABLE IF NOT EXISTS claude_sessions (seat TEXT PRIMARY KEY, inn TEXT NOT NULL, session TEXT NOT NULL, socket TEXT NOT NULL DEFAULT '', silent_socket TEXT, turn_at INTEGER NOT NULL DEFAULT 0, idle_at INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0, last_fault INTEGER NOT NULL DEFAULT 0, more_unread INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS engaged (inn TEXT, room TEXT, seat TEXT, until INTEGER NOT NULL, PRIMARY KEY (inn, room, seat));
         CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, inn TEXT, nick TEXT, ts INTEGER NOT NULL, text TEXT NOT NULL);",
    )?;
    for column in ["wake_from TEXT", "wake_per_hour INTEGER", "wake_hours TEXT", "wake_chain INTEGER"] {
        let _ = db.execute(&format!("ALTER TABLE sessions ADD COLUMN {column}"), []);
    }
    let _ = db.execute("ALTER TABLE seats ADD COLUMN key TEXT", []);
    let _ = db.execute("ALTER TABLE inns ADD COLUMN line_length INTEGER", []);
    db.execute("UPDATE seats SET key = (SELECT key FROM inns WHERE inns.name = seats.inn) WHERE key IS NULL", [])?;
    Ok(db)
}

pub(crate) fn inns_where(db: &Connection, seat: &str, condition: &str) -> Outcome<Vec<Inn>> {
    let mut statement = db.prepare(&format!("SELECT inns.name, inns.url, inns.inn_id, COALESCE(seats.key, inns.key), inns.open, COALESCE(seats.as_token, '') FROM inns LEFT JOIN seats ON seats.inn = inns.name AND seats.seat = ? {condition} ORDER BY inns.name"))?;
    let rows = statement.query_map(params![seat], |row| Ok(Inn { name: row.get(0)?, url: row.get(1)?, inn_id: row.get(2)?, key: row.get(3)?, open: row.get::<_, i64>(4)? != 0, as_token: row.get(5)? }))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub(crate) fn private_inns(ctx: &Ctx) -> Outcome<Vec<Inn>> {
    inns_where(&ctx.db, &ctx.seat, "WHERE inns.open = 0")
}

pub(crate) fn pick_inn(ctx: &Ctx, flags: &Flags) -> Outcome<Inn> {
    let inns = inns_where(&ctx.db, &ctx.seat, "")?;
    if inns.is_empty() {
        return fail("no inn yet: pony join <invitation link>", 4);
    }
    if let Some(name) = flags.filled("inn") {
        return match inns.into_iter().find(|inn| inn.name == name) {
            Some(inn) => Ok(inn),
            None => fail(format!("no inn called {name}; see: pony inns"), 3),
        };
    }
    if inns.len() > 1 {
        return fail(format!("several inns; add --inn <name>: {}", inns.iter().map(|inn| inn.name.as_str()).collect::<Vec<_>>().join(", ")), 2);
    }
    Ok(inns.into_iter().next().unwrap())
}

pub(crate) fn say_hello(ctx: &Ctx, inn: &Inn, wanted: Option<&str>, seat_name: &str) -> Outcome<Me> {
    let asked = match wanted.filter(|name| !name.is_empty()) {
        Some(name) => json!({ "name": name }),
        None => json!({}),
    };
    sit_as(ctx, inn, &ask(inn, "POST", "/api/hello", Some(&asked))?, seat_name)
}

pub(crate) fn sit_as(ctx: &Ctx, inn: &Inn, got: &Value, seat_name: &str) -> Outcome<Me> {
    let me = Me { nick: text_of(got, "nick"), as_token: text_of(got, "as") };
    ctx.db.execute("INSERT INTO seats (inn, seat, nick, as_token, key) VALUES (?, ?, ?, ?, ?) ON CONFLICT(inn, seat) DO UPDATE SET nick = excluded.nick, as_token = excluded.as_token, key = excluded.key", params![inn.name, seat_name, me.nick, me.as_token, inn.key])?;
    Ok(me)
}

pub(crate) fn seat_already_taken(ctx: &Ctx, inn: &Inn) -> Outcome<Option<Me>> {
    Ok(ctx.db.query_row("SELECT nick, as_token FROM seats WHERE inn = ? AND seat = ?", params![inn.name, ctx.seat], |row| Ok(Me { nick: row.get(0)?, as_token: row.get(1)? })).optional()?)
}

pub(crate) fn seat(ctx: &Ctx, inn: &Inn, wanted: Option<&str>) -> Outcome<Me> {
    let wanted = wanted.filter(|name| !name.is_empty());
    if let (Some(me), None) = (seat_already_taken(ctx, inn)?, wanted) {
        return Ok(me);
    }
    say_hello(ctx, inn, wanted, &ctx.seat)
}

pub(crate) fn seat_that_sends_nothing_on_a_dry_run(ctx: &Ctx, inn: &Inn, flags: &Flags) -> Outcome<Me> {
    match seat_already_taken(ctx, inn)? {
        Some(me) => Ok(me),
        None if flags.on("dry-run") => Ok(Me { nick: NO_NAME_YET.to_string(), as_token: String::new() }),
        None => say_hello(ctx, inn, None, &ctx.seat),
    }
}

pub(crate) fn sit_again_under_this_key(ctx: &Ctx, inn: &Inn, seat_name: &str, kept_nick: &str) -> Outcome<Me> {
    match say_hello(ctx, inn, Some(kept_nick.trim_start_matches('@')), seat_name) {
        Err(error) if error.code == 2 => say_hello(ctx, inn, None, seat_name),
        answered => answered,
    }
}

pub(crate) fn rooms_of(inn: &Inn) -> Outcome<Vec<Value>> {
    Ok(ask(inn, "GET", "/api/rooms", None)?.get("rooms").and_then(|rooms| rooms.as_array().cloned()).unwrap_or_default())
}

pub(crate) fn peers_of(db: &Connection, inn: &Inn, order: &str) -> Outcome<Vec<(String, String)>> {
    let mut statement = db.prepare(&format!("SELECT nick, role FROM peers WHERE inn = ? {order}"))?;
    let rows = statement.query_map(params![inn.name], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub(crate) fn note_of(inn: &Inn, room: &str) -> Outcome<Value> {
    ask(inn, "GET", &format!("/api/rooms/{}/note", uri_component(room)), None)
}

#[derive(Default)]
pub(crate) struct Reading<'a> {
    pub(crate) all: bool,
    pub(crate) limit: Option<String>,
    pub(crate) position: Option<&'a str>,
    pub(crate) without_being_seen: bool,
}

pub(crate) fn pushed_position(ctx: &Ctx) -> String {
    format!("{}:pushed", ctx.seat)
}

pub(crate) fn read_up_to(ctx: &Ctx, inn: &Inn, room: &str, position: &str) -> Outcome<Option<i64>> {
    let at = |seat: &str| -> Outcome<Option<i64>> { Ok(ctx.db.query_row("SELECT last FROM cursors WHERE inn = ? AND room = ? AND seat = ?", params![inn.name, room, seat], |row| row.get(0)).optional()?) };
    match at(position)? {
        None if position == pushed_position(ctx) => at(&ctx.seat),
        found => Ok(found),
    }
}

pub(crate) fn unread(ctx: &Ctx, inn: &Inn, room: &str, me: &Me, reading: Reading) -> Outcome<Vec<Value>> {
    let position = reading.position.unwrap_or(&ctx.seat);
    let last = read_up_to(ctx, inn, room, position)?;
    let asked = reading.limit.as_deref().map(js_number).filter(|n| n.is_finite() && *n != 0.0).unwrap_or(50.0);
    let size = asked.clamp(1.0, 200.0) as i64;
    let query = match last {
        Some(last) if !reading.all => format!("after={last}&limit={size}"),
        _ => format!("limit={size}"),
    };
    let path = format!("/api/rooms/{}/messages?{query}", uri_component(room));
    let data = if reading.without_being_seen { call(&inn.url, &inn.key, "GET", &path, None)? } else { ask(inn, "GET", &format!("{path}&as={}", uri_component(&me.as_token)), None)? };
    ctx.db.execute("INSERT INTO cursors (inn, room, seat, last) VALUES (?, ?, ?, ?) ON CONFLICT(inn, room, seat) DO UPDATE SET last = excluded.last", params![inn.name, room, position, int_of(&data, "last")])?;
    if position == ctx.seat {
        ctx.db.execute("INSERT INTO cursors (inn, room, seat, last) VALUES (?, ?, ?, ?) ON CONFLICT(inn, room, seat) DO UPDATE SET last = MAX(last, excluded.last)", params![inn.name, room, pushed_position(ctx), int_of(&data, "last")])?;
    }
    Ok(data.get("messages").and_then(|messages| messages.as_array().cloned()).unwrap_or_default())
}

pub(crate) fn subscription(ctx: &Ctx, inn: &Inn, room: &str) -> Outcome<(String, Option<i64>)> {
    let row: Option<(String, Option<i64>)> = ctx.db.query_row("SELECT level, until FROM subs WHERE inn = ? AND room = ? AND seat = ?", params![inn.name, room, ctx.seat], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
    match row {
        None => Ok(("mentions".to_string(), None)),
        Some((_, Some(until))) if until != 0 && until < now_ms() => {
            ctx.db.execute("DELETE FROM subs WHERE inn = ? AND room = ? AND seat = ?", params![inn.name, room, ctx.seat])?;
            Ok(("mentions".to_string(), None))
        }
        Some(row) => Ok(row),
    }
}

pub(crate) fn engage(ctx: &Ctx, inn: &Inn, room: &str) -> Outcome<()> {
    ctx.db.execute("INSERT INTO engaged (inn, room, seat, until) VALUES (?, ?, ?, ?) ON CONFLICT(inn, room, seat) DO UPDATE SET until = excluded.until", params![inn.name, room, ctx.seat, now_ms() + ENGAGED_MS])?;
    Ok(())
}

pub(crate) fn engaged_until(ctx: &Ctx, inn: &Inn, room: &str) -> Outcome<i64> {
    let until: Option<i64> = ctx.db.query_row("SELECT until FROM engaged WHERE inn = ? AND room = ? AND seat = ?", params![inn.name, room, ctx.seat], |row| row.get(0)).optional()?;
    Ok(until.filter(|until| *until > now_ms()).unwrap_or(0))
}

pub(crate) fn pushed(ctx: &Ctx, inn: &Inn, room: &str, me: &Me, messages: Vec<Value>) -> Outcome<Vec<Value>> {
    let (level, _) = subscription(ctx, inn, room)?;
    let others: Vec<Value> = messages.into_iter().filter(|m| text_of(m, "nick") != me.nick).collect();
    if level == "mute" {
        return Ok(Vec::new());
    }
    let named: Vec<Value> = others.iter().filter(|m| mentions_or_replies_to(m, &me.nick)).cloned().collect();
    if !named.is_empty() {
        engage(ctx, inn, room)?;
    }
    if level == "all" || engaged_until(ctx, inn, room)? != 0 {
        return Ok(others);
    }
    Ok(named)
}

pub(crate) fn is_on(ctx: &Ctx, inn: &Inn) -> Outcome<bool> {
    Ok(ctx.db.query_row("SELECT 1 FROM seats WHERE inn = ? AND seat = ? AND active = 1", params![inn.name, ctx.seat], |_| Ok(())).optional()?.is_some())
}

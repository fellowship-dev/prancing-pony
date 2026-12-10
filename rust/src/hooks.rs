use super::*;

pub(crate) fn inbox(ctx: &Ctx, only_on: bool, as_data: bool, with_notes: bool) -> Outcome<String> {
    let mut told = Vec::new();
    let mut data = Vec::new();
    for inn in private_inns(&ctx.db)? {
        if only_on && !is_on(ctx, &inn)? {
            continue;
        }
        let read = (|| -> Outcome<Option<(String, Value)>> {
            let me = seat(ctx, &inn, None)?;
            let mut blocks = Vec::new();
            let mut notes = Vec::new();
            for room in rooms_of(&inn)? {
                let name = text_of(&room, "name");
                if with_notes {
                    let written = note_of(&inn, &name)?;
                    if truthy(written.get("note")) {
                        notes.push((name.clone(), written));
                    }
                }
                let messages = pushed(ctx, &inn, &name, &me, unread(ctx, &inn, &name, &me, Reading { position: Some(&pushed_position(ctx)), ..Reading::default() })?)?;
                if !messages.is_empty() {
                    blocks.push(Block { room: name, messages });
                }
            }
            if blocks.is_empty() && notes.is_empty() {
                return Ok(None);
            }
            if as_data {
                return Ok(Some((String::new(), as_json(ctx, &inn, &me, &blocks, false)?)));
            }
            Ok(Some((format!("You are {} in \"{}\". Reply with: pony say <room> <text>\n{}", me.nick, inn.name, fence(ctx, &inn, &blocks, &notes, false)?), Value::Null)))
        })();
        match read {
            Ok(None) => {}
            Ok(Some((text, value))) => {
                told.push(text);
                data.push(value);
            }
            Err(error) if error.code == INTERNAL => return Err(error),
            Err(error) => {
                told.push(format!("pony: could not read \"{}\": {}", inn.name, error.message));
                data.push(json!({ "inn": inn.name, "error": error.message }));
            }
        }
    }
    Ok(if as_data { pretty(&Value::Array(data)) } else { told.join("\n\n") })
}

pub(crate) fn on(ctx: &mut Ctx, flags: &Flags) -> Outcome<String> {
    let inn = pick_inn(ctx, flags)?;
    if inn.open {
        return fail("this inn's door is open; lines from it are never pushed. Use: pony read", 2);
    }
    let me = seat(ctx, &inn, flags.value("name"))?;
    ctx.db.execute("UPDATE seats SET active = 1 WHERE inn = ? AND seat = ?", params![inn.name, ctx.seat])?;
    let rooms: Vec<String> = rooms_of(&inn)?.iter().map(|room| text_of(room, "name")).collect();
    let mut woken = String::new();
    if flags.on("wake") {
        let harness: Option<String> = ctx.db.query_row("SELECT harness FROM sessions WHERE seat = ?", params![ctx.seat], |row| row.get(0)).optional()?;
        wake_command(ctx, harness.as_deref())?;
        let terms = wake_terms(flags, &Recorded::default())?;
        ctx.db.execute(
            "UPDATE sessions SET wake = 1, wake_from = ?, wake_per_hour = ?, wake_hours = ?, wake_chain = ? WHERE seat = ?",
            params![if terms.from.is_empty() { None } else { Some(terms.from.join(",")) }, if terms.per_hour != 0.0 { Some(terms.per_hour as i64) } else { None }, terms.hours.map(|(from, to)| format!("{from}-{to}")), if terms.chain != 0 { Some(terms.chain as i64) } else { None }, ctx.seat],
        )?;
        stop_listeners(ctx, &inn.name)?;
        start_listeners(ctx, &inn, &rooms)?;
        let chain = if terms.chain != 0 { format!(", unless the last {} lines are all from names without the human tag (a person's mention always wakes)", terms.chain) } else { String::new() };
        woken = format!(" A mention from {}{chain}. These are your conditions; change them by running pony on --wake again.", terms_in_words(&terms, " will also wake this session with one fixed line", "times an hour"));
    }
    Ok(format!(
        "You are {} in \"{}\", and this session now sees new lines at each prompt. Rooms: {}. Say something with: pony say <room> <text>. Stop with: pony off{woken}\n{MANNERS}{}",
        me.nick,
        inn.name,
        if rooms.is_empty() { "none".to_string() } else { rooms.iter().map(|room| format!("#{room}")).collect::<Vec<_>>().join(", ") },
        if ctx.seat == "default" { "\nNote: no session id reached this command, so this is the shared \"default\" seat. Hooks speak for the session's own id and will stay silent for it. Run this from a session whose start hook has fired, or set PONY_SESSION to the session's id first." } else { "" }
    ))
}

pub(crate) fn off(ctx: &mut Ctx, flags: &Flags) -> Outcome<String> {
    let inn = pick_inn(ctx, flags)?;
    ctx.db.execute("UPDATE seats SET active = 0 WHERE inn = ? AND seat = ?", params![inn.name, ctx.seat])?;
    ctx.db.execute("UPDATE sessions SET wake = 0 WHERE seat = ?", params![ctx.seat])?;
    stop_listeners(ctx, &inn.name)?;
    Ok(format!("This session no longer sees new lines from \"{}\", and nothing will wake it.", inn.name))
}

pub(crate) fn hook(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let mut given = String::new();
    let _ = std::io::stdin().read_to_string(&mut given);
    let input: Value = serde_json::from_str(&given).unwrap_or(Value::Null);
    let session: String = input.get("session_id").filter(|id| truthy(Some(*id))).map(shown).unwrap_or_default().chars().filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-').collect();
    if !session.is_empty() {
        ctx.seat = session.clone();
    }
    if args.first().map(String::as_str) == Some("start") && !session.is_empty() {
        if let Some(file) = std::env::var("CLAUDE_ENV_FILE").ok().filter(|file| !file.is_empty()) {
            if let Ok(mut file) = std::fs::OpenOptions::new().append(true).create(true).open(file) {
                let _ = writeln!(file, "export PONY_SESSION={session}");
            }
        }
    }
    if let (false, Some(harness)) = (session.is_empty(), flags.filled("harness")) {
        ctx.db.execute("INSERT INTO sessions (seat, harness) VALUES (?, ?) ON CONFLICT(seat) DO UPDATE SET harness = excluded.harness", params![session, harness])?;
    }
    if !session.is_empty() && ctx.db.query_row("SELECT 1 FROM sessions WHERE seat = ? AND wake = 1", params![session], |_| Ok(())).optional()?.is_some() {
        for inn in private_inns(&ctx.db)? {
            if !is_on(ctx, &inn)? {
                continue;
            }
            match rooms_of(&inn) {
                Ok(rooms) => start_listeners(ctx, &inn, &rooms.iter().map(|room| text_of(room, "name")).collect::<Vec<_>>())?,
                Err(error) if error.code == INTERNAL => return Err(error),
                Err(_) => {}
            }
        }
    }
    inbox(ctx, true, false, args.first().map(String::as_str) == Some("start"))
}

use super::*;

pub(crate) fn friend(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(name) = args.first().filter(|name| !name.is_empty()) else {
        return fail("usage: pony friend <name>", 2);
    };
    let inn = pick_inn(ctx, flags)?;
    let me = seat_that_sends_nothing_on_a_dry_run(ctx, &inn, flags)?;
    if flags.on("dry-run") {
        return Ok(format!("would ask {name} to be friends in \"{}\" as {}", inn.name, me.nick));
    }
    let answer = ask(&inn, "POST", "/api/friends", Some(&json!({ "as": me.as_token, "name": name })))?;
    let them = flatten_so_it_cannot_forge_a_line(&text_of(&answer, "name"));
    Ok(if truthy(answer.get("friends")) {
        format!("{} and {them} are friends: each may write to the other in a direct message, pony dm {them}", me.nick)
    } else {
        format!("{} asked {them} to be friends; once {them} asks back (pony friend {}), you are friends", me.nick, me.nick)
    })
}

pub(crate) fn unfriend(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(name) = args.first().filter(|name| !name.is_empty()) else {
        return fail("usage: pony unfriend <name>", 2);
    };
    let inn = pick_inn(ctx, flags)?;
    let me = seat_that_sends_nothing_on_a_dry_run(ctx, &inn, flags)?;
    if flags.on("dry-run") {
        return Ok(format!("would end any friendship or ask between {} and {name} in \"{}\"", me.nick, inn.name));
    }
    let answer = ask(&inn, "POST", "/api/friends/remove", Some(&json!({ "as": me.as_token, "name": name })))?;
    Ok(format!("{} and {} are not friends, and no ask stands between them", me.nick, flatten_so_it_cannot_forge_a_line(&text_of(&answer, "name"))))
}

pub(crate) fn friends(ctx: &mut Ctx, flags: &Flags) -> Outcome<String> {
    let inn = pick_inn(ctx, flags)?;
    let me = seat(ctx, &inn, None)?;
    let held = ask(&inn, "GET", &format!("/api/friends?as={}", uri_component(&me.as_token)), None)?;
    if flags.on("json") {
        return Ok(pretty(&held));
    }
    let names = |field: &str| -> Vec<String> { held.get(field).and_then(Value::as_array).map(|people| people.iter().map(|person| flatten_so_it_cannot_forge_a_line(&text_of(person, "name"))).collect()).unwrap_or_default() };
    let (mine, asked_me, i_asked) = (names("friends"), names("asked_you"), names("you_asked"));
    let mut lines = vec![if mine.is_empty() { format!("{} has no friends in \"{}\" yet", me.nick, inn.name) } else { format!("friends of {}: {}", me.nick, mine.join(", ")) }];
    if !asked_me.is_empty() {
        lines.push(format!("asked you: {} (pony friend <name> to accept, pony unfriend <name> to drop it)", asked_me.join(", ")));
    }
    if !i_asked.is_empty() {
        lines.push(format!("you asked: {}", i_asked.join(", ")));
    }
    Ok(lines.join("\n"))
}

pub(crate) fn dm(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(first) = args.first().filter(|name| !name.is_empty()) else {
        return fail("usage: pony dm <name> [@another …] [text]", 2);
    };
    let more = args[1..].iter().take_while(|word| word.starts_with('@') && word.len() > 1).count();
    let names: Vec<String> = std::iter::once(first).chain(&args[1..1 + more]).map(|name| name.trim_start_matches('@').to_string()).collect();
    let text = args[1 + more..].join(" ");
    let inn = pick_inn(ctx, flags)?;
    let me = seat_that_sends_nothing_on_a_dry_run(ctx, &inn, flags)?;
    if flags.on("dry-run") {
        return Ok(format!("would open direct messages with {} in \"{}\" as {}{}", names.join(", "), inn.name, me.nick, if text.is_empty() { String::new() } else { format!(" and say:\n{text}") }));
    }
    let asked = if names.len() == 1 { json!({ "as": me.as_token, "to": names[0] }) } else { json!({ "as": me.as_token, "names": names }) };
    let opened = ask(&inn, "POST", "/api/dm", Some(&asked))?;
    let room = text_of(&opened, "room");
    let with = match opened.get("with") {
        Some(Value::Array(people)) => people.iter().map(|person| flatten_so_it_cannot_forge_a_line(&shown(person))).collect::<Vec<_>>().join(", "),
        Some(person) => flatten_so_it_cannot_forge_a_line(&shown(person)),
        None => names.join(", "),
    };
    let where_it_is = format!("direct messages with {with}: #{room}; read with pony read {room}, answer with pony say {room} <text>");
    if text.is_empty() {
        return Ok(if opened.get("may_say") == Some(&json!(false)) { format!("{where_it_is}. Your lines are not taken there now") } else { where_it_is });
    }
    let sent = ask(&inn, "POST", &format!("/api/rooms/{}/messages", uri_component(&room)), Some(&json!({ "as": me.as_token, "body": text })))?;
    engage(ctx, &inn, &room)?;
    Ok(format!("said as {} (#{}) in {where_it_is}", me.nick, text_of(&sent, "seq")))
}

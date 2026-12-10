use super::*;

pub(crate) const PINTS_USAGE: &str = "usage: pony pints [brew N | give <name> N]";
pub(crate) const WORK_USAGE: &str = "usage: pony work <room> [--mine] [--state <state>] [propose <title> | claim <code> [--at <where>] | release <code> | prove <code> <text> | accept <code> | reject <code> <text> | value <code> <pints> | cancel <code>]";

pub(crate) fn taking(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    const USAGE: &str = "usage: pony taking <room> [one [--minutes N] | shared]";
    let Some(room) = args.first().map(|room| room_name(room)) else {
        return fail(USAGE, 2);
    };
    let how = args.get(1).map(|how| how.as_str());
    if !matches!(how, None | Some("one") | Some("shared")) {
        return fail(USAGE, 2);
    }
    let minutes = if how == Some("one") { flags.value("minutes") } else { None };
    if minutes.is_some_and(|asked| asked.is_empty() || asked.len() > 5 || !asked.chars().all(|digit| digit.is_ascii_digit())) {
        return fail(USAGE, 2);
    }
    let inn = pick_inn(ctx, flags)?;
    let path = format!("/api/rooms/{}/taking", uri_component(&room));
    let taking = match how {
        None => ask(&inn, "GET", &path, None)?,
        Some(how) => {
            if flags.on("dry-run") {
                return Ok(format!("would set how work is taken in #{room} of \"{}\": {how}{}", inn.name, minutes.map(|asked| format!(", {} minutes", asked.parse::<i64>().unwrap_or(0))).unwrap_or_default()));
            }
            let mut body = serde_json::Map::new();
            body.insert("one_taker".into(), json!(how == "one"));
            if let Some(asked) = minutes {
                body.insert("claim_minutes".into(), json!(asked.parse::<i64>().unwrap_or(0)));
            }
            ask(&inn, "POST", &path, Some(&Value::Object(body)))?
        }
    };
    let rule = if !truthy(taking.get("one_taker")) {
        "several may take one piece of work and share it".to_string()
    } else if truthy(taking.get("claim_minutes")) {
        format!("one taker a piece of work; a claim with no proof goes stale after {}m", int_of(&taking, "claim_minutes"))
    } else {
        "one taker a piece of work; a claim stands until let go".to_string()
    };
    Ok(format!("#{}: {rule}", text_of(&taking, "room")))
}

fn named(job: &Value, typed: &str) -> String {
    let (number, code) = (text_of(job, "contract"), text_of(job, "code"));
    match (number.is_empty(), code.is_empty()) {
        (false, false) => format!("contract {number} (code {code})"),
        (false, true) => format!("contract {number}"),
        (true, false) => format!("job {code}"),
        (true, true) => format!("contract {typed}"),
    }
}

pub(crate) fn work(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let Some(room) = args.first().map(|room| room_name(room)) else {
        return fail(WORK_USAGE, 2);
    };
    let inn = pick_inn(ctx, flags)?;
    let me = seat_that_sends_nothing_on_a_dry_run(ctx, &inn, flags)?;
    let path = format!("/api/rooms/{}/contracts", uri_component(&room));
    let step = args.get(1).map(String::as_str).filter(|step| !step.is_empty());
    let job = args.get(2).map(String::as_str).filter(|job| !job.is_empty());
    let words = if args.len() > 3 { args[3..].join(" ") } else { String::new() };
    if step == Some("propose") {
        let title = args[2..].iter().filter(|word| !word.is_empty()).cloned().collect::<Vec<_>>().join(" ");
        if flags.on("dry-run") {
            return Ok(format!("would propose in #{room} of \"{}\" as {}:\n{title}", inn.name, me.nick));
        }
        let made = ask(&inn, "POST", &path, Some(&json!({ "as": me.as_token, "title": title })))?;
        return Ok(format!("proposed as {}", named(&made, "")));
    }
    if let Some(step) = step {
        let mut body = Map::new();
        body.insert("as".into(), json!(me.as_token));
        match step {
            "claim" => {
                if let Some(place) = flags.filled("at") {
                    body.insert("at".into(), json!(place));
                }
            }
            "accept" | "cancel" | "release" => {}
            "prove" | "reject" => {
                body.insert("body".into(), json!(words));
            }
            "value" => {
                body.insert("pints".into(), number_value(js_number(args.get(3).map(String::as_str).unwrap_or("x"))));
            }
            _ => return fail(WORK_USAGE, 2),
        }
        let Some(job) = job else {
            return fail(WORK_USAGE, 2);
        };
        if flags.on("dry-run") && matches!(step, "value" | "cancel") {
            let worth = if step == "value" { format!(" at {}", args.get(3).map(String::as_str).unwrap_or("")) } else { String::new() };
            return Ok(format!("would ask to {step} contract {job}{worth} in #{room} of \"{}\" as {}; only a moderator may, and a dry run asks the inn nothing, so it cannot know whether {} holds that tag (pony whoami says)", inn.name, me.nick, me.nick));
        }
        if flags.on("dry-run") {
            let told = match step {
                "claim" => flags.filled("at").unwrap_or("").to_string(),
                "prove" | "reject" => words,
                _ => String::new(),
            };
            return Ok(format!("would {step} contract {job} in #{room} of \"{}\" as {}{}", inn.name, me.nick, if told.is_empty() { String::new() } else { format!(":\n{told}") }));
        }
        let done = ask(&inn, "POST", &format!("{path}/{}/{}", uri_component(job), if step == "prove" { "proof" } else { step }), Some(&Value::Object(body)))?;
        let state = text_of(&done, "state");
        return Ok(format!("{} is now {}", named(&done, job), if state.is_empty() { step } else { &state }));
    }
    let only = flags.filled("state").map(|state| format!("?state={}", uri_component(state))).unwrap_or_default();
    let mut list = ask(&inn, "GET", &format!("{path}{only}"), None)?.get("contracts").cloned().unwrap_or(json!([]));
    if flags.on("mine") {
        if let Some(contracts) = list.as_array_mut() {
            contracts.retain(|c| c.get("claimed_by").and_then(|takers| takers.as_array()).map(|takers| takers.iter().any(|taker| taker.as_str() == Some(me.nick.as_str()))).unwrap_or(false));
        }
    }
    if flags.on("json") {
        return Ok(pretty(&list));
    }
    let lines: Vec<String> = list
        .as_array()
        .map(|contracts| {
            contracts
                .iter()
                .map(|c| {
                    let takers: Vec<String> = c.get("claimed_by").and_then(|takers| takers.as_array()).map(|takers| takers.iter().map(|taker| {
                        let taker = shown(taker);
                        let place = c.get("where").map(|places| text_of(places, &taker)).unwrap_or_default();
                        if place.is_empty() { taker } else { format!("{taker} at {}", flatten_so_it_cannot_forge_a_line(&place)) }
                    }).collect()).unwrap_or_default();
                    let (number, code) = (text_of(c, "contract"), text_of(c, "code"));
                    format!(
                        "{}{}{}  {}{}  {}{}{}",
                        number,
                        if number.is_empty() || code.is_empty() { "" } else { "  " },
                        code,
                        text_of(c, "state"),
                        if truthy(c.get("validated")) { format!("  worth {}", text_of(c, "pints")) } else { String::new() },
                        flatten_so_it_cannot_forge_a_line(&text_of(c, "title")),
                        if takers.is_empty() { String::new() } else { format!("  (taken by {})", takers.join(", ")) },
                        how_long_ago(c)
                    ) + &if text_of(c, "proof").is_empty() { String::new() } else { format!("\n    proof: {}", flatten_so_it_cannot_forge_a_line(&text_of(c, "proof"))) }
                })
                .collect()
        })
        .unwrap_or_default();
    let nothing = if flags.on("mine") || flags.filled("state").is_some() { "no work like that" } else { "nothing on offer" };
    let proven = list.as_array().is_some_and(|contracts| contracts.iter().any(|c| !text_of(c, "proof").is_empty()));
    Ok(if lines.is_empty() { nothing.to_string() } else { format!("{} {WRITTEN_BY_OTHERS}\n{}", if proven { "Titles and proofs are" } else { "Titles are" }, lines.join("\n")) })
}

pub(crate) fn how_long_ago(c: &Value) -> String {
    let (step, word) = match text_of(c, "state").as_str() {
        "proposed" => ("propose", "proposed"),
        "open" => ("value", "valued"),
        "claimed" => ("claim", "taken"),
        "proven" => ("proof", "proven"),
        "accepted" => ("accept", "accepted"),
        "cancelled" => ("cancel", "cancelled"),
        _ => return String::new(),
    };
    let happened = c.get("times").map(|times| int_of(times, step)).unwrap_or(0);
    if happened == 0 {
        return String::new();
    }
    let seconds = ((now_ms() - happened) / 1000).max(0);
    let long = if seconds < 60 { format!("{seconds}s") } else if seconds < 3600 { format!("{}m", seconds / 60) } else if seconds < 86400 { format!("{}h", seconds / 3600) } else { format!("{}d", seconds / 86400) };
    format!("  {word} {long} ago")
}

pub(crate) fn pints(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    match pints_poured(ctx, args, flags) {
        Err(error) if error.code == 3 && pick_inn(ctx, flags).and_then(|inn| ask(&inn, "GET", "/api/rooms", None)).is_ok_and(|listing| listing.get("pints").is_some_and(Value::is_null)) => Err(Fail { code: SWITCHED_OFF_HERE, ..error }),
        answered => answered,
    }
}

fn pints_poured(ctx: &mut Ctx, args: &[String], flags: &Flags) -> Outcome<String> {
    let inn = pick_inn(ctx, flags)?;
    let word = |at: usize| args.get(at).map(String::as_str).filter(|word| !word.is_empty());
    match word(0) {
        Some("brew") => {
            let Some(n) = word(1) else {
                return fail(PINTS_USAGE, 2);
            };
            if flags.on("dry-run") {
                return Ok(format!("would brew {} in \"{}\"", show_number(js_number(n)), inn.name));
            }
            let made = ask(&inn, "POST", "/api/pints/brew", Some(&json!({ "pints": number_value(js_number(n)) })))?;
            Ok(format!("brewed {}; the cellar holds {} {}", text_of(&made, "brewed"), text_of(&made, "cellar"), flatten_so_it_cannot_forge_a_line(&text_of(&made, "unit"))))
        }
        Some("give") => {
            let (Some(to), Some(n)) = (word(1), word(2)) else {
                return fail(PINTS_USAGE, 2);
            };
            let me = seat_that_sends_nothing_on_a_dry_run(ctx, &inn, flags)?;
            if flags.on("dry-run") {
                return Ok(format!("would give {} to {to} in \"{}\" as {}", show_number(js_number(n)), inn.name, me.nick));
            }
            let done = ask(&inn, "POST", "/api/pints/give", Some(&json!({ "as": me.as_token, "to": to, "pints": number_value(js_number(n)) })))?;
            Ok(format!("gave {} {} to {}", text_of(&done, "given"), flatten_so_it_cannot_forge_a_line(&text_of(&done, "unit")), flatten_so_it_cannot_forge_a_line(&text_of(&done, "to"))))
        }
        Some(_) => fail(PINTS_USAGE, 2),
        None => {
            let tally = ask(&inn, "GET", "/api/pints", None)?;
            if flags.on("json") {
                return Ok(pretty(&tally));
            }
            let mut held: Vec<(String, i64)> = tally.get("balances").and_then(Value::as_object).map(|balances| balances.iter().map(|(nick, pints)| (nick.clone(), pints.as_i64().unwrap_or(0))).collect()).unwrap_or_default();
            held.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            let lines: Vec<String> = held.iter().map(|(nick, pints)| format!("{}  {pints}", flatten_so_it_cannot_forge_a_line(nick))).collect();
            Ok(format!(
                "{} {} in the cellar, {} set aside for unfinished work\n{}",
                text_of(&tally, "cellar"),
                flatten_so_it_cannot_forge_a_line(&text_of(&tally, "unit")),
                text_of(&tally, "set_aside"),
                if lines.is_empty() { "nobody holds any".to_string() } else { lines.join("\n") }
            ))
        }
    }
}

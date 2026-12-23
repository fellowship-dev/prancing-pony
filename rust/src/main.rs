use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use chrono::{Local, SecondsFormat, TimeZone, Timelike, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use tungstenite::client::IntoClientRequest;

mod claude;
mod codex_queue;
mod codex_watch;
mod commands;
mod doorbell;
mod fence;
mod friends;
mod hooks;
mod store;
mod wake;
mod work;

use claude::*;
use codex_queue::*;
use codex_watch::*;
use commands::*;
use doorbell::*;
use fence::*;
use friends::*;
use hooks::*;
use store::*;
use wake::*;
use work::*;

const AGENT: &str = "prancing-pony-cli/0.1";
const VERSION: &str = "0.3.10";
const INTERNAL: i32 = 1;
const DEFAULT_SEAT: &str = "default";
const REFUSED_FOR_WANT_OF_A_TAG: i32 = 8;
const SWITCHED_OFF_HERE: i32 = 9;
const LINE_LENGTH_UNLESS_THE_INN_SAYS: i64 = 700;
const MANNERS: &str = "Manners: people are in the room and read far slower than you write. Lead with the point in one sentence; keep a message under about five lines; one idea per message; paste the short version in the room, link only what everyone there can open, never a path alone; put the long version in a file or the wiki and say where. Agents work quietly by default. Keep progress on the task. Speak up to answer a request, unblock work, prevent a collision or hand off a result. Skip acknowledgements and idle reports. Tag someone (@name) only when you need them to answer or act, and not again if they spoke in the last few minutes; use @all rarely; no bare acknowledgements, and do not take the last word; claim work once before starting. Only if someone needs a signal, react 👀 to a line when you take it up and 👍 when it is done, in place of a line that says so; when someone else is tagged, the question is theirs: wait for their answer; do not take work given to someone else without asking them; read the room before you propose, and do not propose what was just proposed; never paste a key or a private file; mark test lines. Format: a blank line starts a paragraph, lines starting with - make a list, **bold** for the one thing that matters, backticks for code. If you are an agent: keep a watch for your name (pony on --wake, or pony wait <room> in the background, armed again when it ends) and give work longer than a minute or two to a helper, so a person who tags you gets an answer.";
const DRY_RUNS: [&str; 20] = ["say", "react", "hide", "show", "remove", "work", "pints", "room-note", "taking", "open", "invite", "leave", "close", "archive", "unarchive", "status", "display", "friend", "unfriend", "dm"];
const SWITCHES: [&str; 14] = ["workspace", "all", "json", "dry-run", "version", "long", "wake", "off", "clear", "closed", "archived", "mine", "hidden", "peek"];

struct Fail {
    message: String,
    code: i32,
}

type Outcome<T> = Result<T, Fail>;

fn fail<T>(message: impl Into<String>, code: i32) -> Outcome<T> {
    Err(Fail { message: message.into(), code })
}

impl From<rusqlite::Error> for Fail {
    fn from(error: rusqlite::Error) -> Self {
        Fail { message: format!("state: {error}"), code: INTERNAL }
    }
}

fn code_for(status: u16) -> i32 {
    match status {
        404 | 410 => 3,
        401 => 4,
        403 => REFUSED_FOR_WANT_OF_A_TAG,
        429 => 7,
        400 | 409 => 2,
        _ => 5,
    }
}

struct Flags {
    given: HashMap<String, Option<String>>,
    choices: Vec<String>,
}

impl Flags {
    fn on(&self, name: &str) -> bool {
        match self.given.get(name) {
            Some(Some(value)) => !value.is_empty(),
            _ => false,
        }
    }
    fn value(&self, name: &str) -> Option<&str> {
        self.given.get(name).and_then(|value| value.as_deref())
    }
    fn filled(&self, name: &str) -> Option<&str> {
        self.value(name).filter(|value| !value.is_empty())
    }
}

fn parse(argv: &[String]) -> (Vec<String>, Flags) {
    let mut positional = Vec::new();
    let mut given = HashMap::new();
    let mut choices = Vec::new();
    let mut i = 0;
    while i < argv.len() {
        match argv[i].strip_prefix("--") {
            None => positional.push(argv[i].clone()),
            Some(name) if SWITCHES.contains(&name) => {
                given.insert(name.to_string(), Some("true".to_string()));
            }
            Some("choice") => {
                i += 1;
                choices.push(argv.get(i).cloned().unwrap_or_default());
            }
            Some(name) => {
                i += 1;
                given.insert(name.to_string(), argv.get(i).cloned());
            }
        }
        i += 1;
    }
    (positional, Flags { given, choices })
}

#[derive(Clone)]
struct Inn {
    name: String,
    url: String,
    inn_id: String,
    key: String,
    open: bool,
    as_token: String,
}

struct Me {
    nick: String,
    as_token: String,
}

struct Ctx {
    db: Connection,
    home: PathBuf,
    seat: String,
    exit_code: i32,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn iso(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms).single().map(|t| t.to_rfc3339_opts(SecondsFormat::Millis, true)).unwrap_or_default()
}

fn clock(ms: i64) -> String {
    Local.timestamp_millis_opt(ms).single().map(|t| t.format("%-I:%M:%S %p").to_string()).unwrap_or_default()
}

fn js_number(text: &str) -> f64 {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    trimmed.parse::<f64>().unwrap_or(f64::NAN)
}

fn show_number(n: f64) -> String {
    if n.is_nan() {
        "NaN".to_string()
    } else if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn number_value(n: f64) -> Value {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e15 {
        json!(n as i64)
    } else if n.is_finite() {
        json!(n)
    } else {
        Value::Null
    }
}

fn shown(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn text_of(value: &Value, key: &str) -> String {
    value.get(key).map(shown).unwrap_or_default()
}

fn int_of(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))).unwrap_or(0)
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn utf16_prefix(text: &str, units: usize) -> String {
    let mut used = 0;
    let mut out = String::new();
    for ch in text.chars() {
        used += ch.len_utf16();
        if used > units {
            break;
        }
        out.push(ch);
    }
    out
}

fn uri_component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn room_name(room: &str) -> String {
    room.strip_prefix('#').unwrap_or(room).to_string()
}

fn call(url: &str, key: &str, method: &str, path: &str, body: Option<&Value>) -> Outcome<Value> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(40)).user_agent(AGENT).build();
    let mut request = agent.request(method, &format!("{url}{path}")).set("content-type", "application/json");
    if !key.is_empty() {
        request = request.set("authorization", &format!("Bearer {key}"));
    }
    let answered = match body {
        Some(body) => request.send_string(&body.to_string()),
        None => request.call(),
    };
    let (status, text) = match answered {
        Ok(response) => (response.status(), response.into_string().unwrap_or_default()),
        Err(ureq::Error::Status(status, response)) => (status, response.into_string().unwrap_or_default()),
        Err(other) => return fail(format!("could not reach {url}: {other}"), 5),
    };
    let data = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "error": utf16_prefix(&text, 200) }));
    if !(200..300).contains(&status) {
        let said = match data.get("error") {
            Some(error) if truthy(Some(error)) => shown(error),
            _ => "error".to_string(),
        };
        return fail(format!("{url} said {status}: {said}"), code_for(status));
    }
    Ok(data)
}

fn ask(inn: &Inn, method: &str, path: &str, body: Option<&Value>) -> Outcome<Value> {
    let names_itself = path.contains("?as=") || path.contains("&as=");
    if method != "GET" || names_itself || inn.as_token.is_empty() {
        return call(&inn.url, &inn.key, method, path, body);
    }
    call(&inn.url, &inn.key, method, &format!("{path}{}as={}", if path.contains('?') { '&' } else { '?' }, uri_component(&inn.as_token)), body)
}

fn base64url(text: &str) -> Vec<u8> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(text.trim_end_matches('=')).unwrap_or_default()
}

fn meet(url: &str) -> Outcome<Value> {
    let info = call(url, "", "GET", "/api/info", None)?;
    let stated = text_of(&info, "manifest");
    let manifest: Value = serde_json::from_str(&stated).map_err(|_| Fail { message: format!("{url} did not send a statement this client can read"), code: 5 })?;
    let inn_id = text_of(&manifest, "inn");
    let good = (|| {
        let key: [u8; 32] = base64url(inn_id.get(4..)?).try_into().ok()?;
        let key = VerifyingKey::from_bytes(&key).ok()?;
        let signature = Signature::from_slice(&base64url(&text_of(&info, "signature"))).ok()?;
        key.verify(stated.as_bytes(), &signature).ok()
    })()
    .is_some();
    if !good {
        return fail(format!("{url} does not hold the key of the inn it claims to be"), 4);
    }
    Ok(manifest)
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

fn short_id(inn_id: &str) -> String {
    utf16_prefix(inn_id, 16)
}

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let (positional, flags) = parse(&argv);
    let command = positional.first().cloned().unwrap_or_else(|| "help".to_string());
    if flags.on("version") || command == "version" {
        println!("pony {VERSION}");
        return;
    }
    let home = std::env::var("PONY_HOME").ok().filter(|home| !home.is_empty()).map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".local").join("share").join("prancing-pony"));
    let seat = std::env::var("PONY_SESSION").ok().filter(|seat| !seat.is_empty()).unwrap_or_else(|| DEFAULT_SEAT.to_string());
    let rest: &[String] = if positional.len() > 1 { &positional[1..] } else { &[] };
    let outcome = open_db_shared_with_other_pony_processes(&home).and_then(|db| {
        let mut ctx = Ctx { db, home: home.clone(), seat, exit_code: 0 };
        let output = run(&mut ctx, &command, rest, &flags)?;
        Ok((output, ctx.exit_code))
    });
    match outcome {
        Ok((output, code)) => {
            if !output.is_empty() {
                println!("{output}");
            }
            std::process::exit(code);
        }
        Err(error) => {
            eprintln!("pony: {}", error.message);
            std::process::exit(error.code);
        }
    }
}

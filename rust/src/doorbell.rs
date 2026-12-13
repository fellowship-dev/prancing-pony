use super::*;

pub(crate) const LOOK_ANYWAY_EVERY: Duration = Duration::from_secs(5 * 60);
pub(crate) const READ_AGAIN_WITHOUT_A_SOCKET_NO_SOONER_THAN: Duration = Duration::from_secs(120);
pub(crate) const MOST_SECONDS_A_READ_STAYS_FOR_A_LINE: f64 = 25.0;
const SHORTEST_STAY_ON_THE_SOCKET: Duration = Duration::from_millis(1);
const A_SOCKET_HAS_HELD_AFTER: Duration = Duration::from_secs(10);
const ASK_A_QUIET_WATCH_IF_IT_IS_THERE_EVERY: Duration = Duration::from_secs(60);
const CATCHING_UP_COMES_WITHIN: Duration = Duration::from_secs(3);

type Socket = tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>;

fn stay_at_most(socket: &mut Socket, stay: Duration) {
    let _ = match socket.get_mut() {
        tungstenite::stream::MaybeTlsStream::Plain(wire) => wire.set_read_timeout(Some(stay)),
        tungstenite::stream::MaybeTlsStream::Rustls(wire) => wire.sock.set_read_timeout(Some(stay)),
        _ => Ok(()),
    };
}

fn frame_of(message: &tungstenite::Message) -> Option<Value> {
    match message {
        tungstenite::Message::Text(text) => serde_json::from_str(text).ok(),
        _ => None,
    }
}

fn line_number_in(frame: &Value) -> Option<i64> {
    (text_of(frame, "type") == "message").then(|| frame.get("message").map(|line| int_of(line, "seq"))).flatten()
}

fn wait_after_failing(times_before: u32) -> Duration {
    Duration::from_secs(1u64 << times_before.min(8)).min(LOOK_ANYWAY_EVERY)
}

pub(crate) struct Doorbell {
    address: String,
    offers: String,
    socket: Option<Socket>,
    heard_up_to: Option<i64>,
    failures: u32,
    try_again_at: Instant,
    told: bool,
    read_since_the_socket_opened: bool,
    socket_opened_at: Instant,
    sockets_closed_soon_in_a_row: u32,
    read_at: Option<Instant>,
    asks_if_it_is_there_every: Option<Duration>,
    socket_refused: bool,
}

pub(crate) enum InboxEvent {
    Connected,
    Line(Value),
    Idle,
    Refused,
}

impl Doorbell {
    pub(crate) fn at(inn: &Inn, room: &str, me: &Me) -> Doorbell {
        Doorbell::at_path(inn, &format!("/api/rooms/{}/ws", uri_component(room)), me)
    }

    pub(crate) fn at_every_room(inn: &Inn, me: &Me) -> Doorbell {
        Doorbell { told: true, asks_if_it_is_there_every: Some(ASK_A_QUIET_WATCH_IF_IT_IS_THERE_EVERY), ..Doorbell::at_path(inn, "/api/watch", me) }
    }

    fn at_path(inn: &Inn, path: &str, me: &Me) -> Doorbell {
        let address = format!("{}{path}?as={}", inn.url.replacen("http", "ws", 1), uri_component(&me.as_token));
        Doorbell { address, offers: format!("pony.v1, pony.key.{}", inn.key), socket: None, heard_up_to: None, failures: 0, try_again_at: Instant::now(), told: false, read_since_the_socket_opened: false, socket_opened_at: Instant::now(), sockets_closed_soon_in_a_row: 0, read_at: None, asks_if_it_is_there_every: None, socket_refused: false }
    }

    pub(crate) fn heard_up_to(&mut self, last: Option<i64>) {
        self.heard_up_to = last;
    }

    fn nothing_missed_since(&mut self, after: i64) -> bool {
        let Some(socket) = self.socket.as_mut() else { return false };
        stay_at_most(socket, CATCHING_UP_COMES_WITHIN);
        match socket.read().ok().as_ref().and_then(frame_of) {
            Some(frame) if text_of(&frame, "type") == "catching_up" => int_of(&frame, "last") <= after && !truthy(frame.get("read_first")),
            _ => false,
        }
    }

    pub(crate) fn listening(&mut self) -> bool {
        if self.socket.is_some() {
            return true;
        }
        if Instant::now() < self.try_again_at {
            return false;
        }
        let address = match self.heard_up_to {
            Some(after) => format!("{}&after={after}", self.address),
            None => self.address.clone(),
        };
        let knock = address.as_str().into_client_request().and_then(|mut request| {
            let offers = tungstenite::http::HeaderValue::from_str(&self.offers).map_err(|error| tungstenite::Error::HttpFormat(error.into()))?;
            request.headers_mut().insert("sec-websocket-protocol", offers);
            Ok(request)
        });
        match knock.and_then(|request| tungstenite::connect(request)) {
            Ok((socket, _)) => {
                self.socket_refused = false;
                self.socket = Some(socket);
                self.failures = 0;
                self.read_since_the_socket_opened = false;
                self.socket_opened_at = Instant::now();
                if let Some(after) = self.heard_up_to {
                    self.read_since_the_socket_opened = self.nothing_missed_since(after);
                }
                true
            }
            Err(error) => {
                self.socket_refused = matches!(&error, tungstenite::Error::Http(response) if matches!(response.status().as_u16(), 401 | 403));
                if !self.told {
                    self.told = true;
                    eprintln!("pony: the socket to the room could not open ({error}); reading no more often than every two minutes and trying again later");
                }
                self.try_again_at = Instant::now() + wait_after_failing(self.failures);
                self.failures += 1;
                false
            }
        }
    }

    fn next(&mut self, give_up_at: Option<Instant>) {
        let Some(socket) = self.socket.as_mut() else { return };
        let stay = give_up_at.map(|at| at.saturating_duration_since(Instant::now())).unwrap_or(LOOK_ANYWAY_EVERY).clamp(SHORTEST_STAY_ON_THE_SOCKET, LOOK_ANYWAY_EVERY);
        let stays_until = Instant::now() + stay;
        let heard_up_to = self.heard_up_to;
        let mut asked_if_it_is_there = false;
        let dropped = loop {
            let left = stays_until.saturating_duration_since(Instant::now()).max(SHORTEST_STAY_ON_THE_SOCKET);
            stay_at_most(socket, self.asks_if_it_is_there_every.map_or(left, |every| every.min(left)));
            match socket.read() {
                Ok(tungstenite::Message::Pong(_)) => asked_if_it_is_there = false,
                Ok(message) if frame_of(&message).as_ref().and_then(line_number_in).zip(heard_up_to).is_some_and(|(line, heard)| line <= heard) => continue,
                Ok(message) => break message.is_close(),
                Err(tungstenite::Error::Io(error)) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {
                    if asked_if_it_is_there {
                        break true;
                    }
                    if self.asks_if_it_is_there_every.is_none() || Instant::now() >= stays_until {
                        break false;
                    }
                    if socket.send(tungstenite::Message::Ping(Vec::new())).is_err() {
                        break true;
                    }
                    asked_if_it_is_there = true;
                }
                Err(_) => break true,
            }
        };
        self.account_for_socket(dropped);
    }

    fn account_for_socket(&mut self, dropped: bool) {
        let held = self.socket_opened_at.elapsed() >= A_SOCKET_HAS_HELD_AFTER;
        if held {
            self.sockets_closed_soon_in_a_row = 0;
        }
        if dropped {
            self.socket = None;
            self.try_again_at = Instant::now();
            if !held {
                self.try_again_at += wait_after_failing(self.sockets_closed_soon_in_a_row);
                self.sockets_closed_soon_in_a_row += 1;
            }
        }
    }

    pub(crate) fn holds_a_socket(&self) -> bool {
        self.socket.is_some()
    }

    pub(crate) fn inbox_event(&mut self) -> InboxEvent {
        if self.socket.is_none() {
            if self.listening() {
                return InboxEvent::Connected;
            }
            if self.socket_refused {
                return InboxEvent::Refused;
            }
            std::thread::sleep(Duration::from_secs(1));
            return InboxEvent::Idle;
        }
        let socket = self.socket.as_mut().unwrap();
        stay_at_most(socket, Duration::from_secs(15));
        match socket.read() {
            Ok(message) if !message.is_close() => {
                if matches!(message, tungstenite::Message::Pong(_)) {
                    self.read_since_the_socket_opened = false;
                }
                frame_of(&message).map(InboxEvent::Line).unwrap_or(InboxEvent::Idle)
            }
            Err(tungstenite::Error::Io(error)) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut)
                && !self.read_since_the_socket_opened && socket.send(tungstenite::Message::Ping(Vec::new())).is_ok() => {
                self.read_since_the_socket_opened = true;
                InboxEvent::Idle
            }
            _ => {
                self.account_for_socket(true);
                InboxEvent::Idle
            }
        }
    }

    pub(crate) fn time_to_read(&mut self, give_up_at: Option<Instant>) -> bool {
        loop {
            if give_up_at.is_some_and(|at| Instant::now() >= at) {
                return false;
            }
            let floor_ends_at = self.read_at.map(|at| at + READ_AGAIN_WITHOUT_A_SOCKET_NO_SOONER_THAN).filter(|at| Instant::now() < *at);
            if self.listening() {
                let sockets_keep_closing_soon = self.sockets_closed_soon_in_a_row > 1;
                let waits_for_the_floor = !self.read_since_the_socket_opened && sockets_keep_closing_soon && floor_ends_at.is_some();
                if self.read_since_the_socket_opened || waits_for_the_floor {
                    self.next(if waits_for_the_floor { [floor_ends_at, give_up_at].into_iter().flatten().min() } else { give_up_at });
                    if self.socket.is_none() {
                        continue;
                    }
                }
                self.read_since_the_socket_opened = true;
                self.read_at = Some(Instant::now());
                return true;
            }
            let now = Instant::now();
            if floor_ends_at.is_none() {
                self.read_at = Some(now);
                return true;
            }
            let rest_until = [floor_ends_at, give_up_at, Some(self.try_again_at)].into_iter().flatten().min().unwrap_or(now);
            std::thread::sleep(rest_until.saturating_duration_since(now));
        }
    }
}

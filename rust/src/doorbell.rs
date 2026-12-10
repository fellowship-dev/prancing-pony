use super::*;

pub(crate) const LOOK_ANYWAY_EVERY: Duration = Duration::from_secs(5 * 60);
pub(crate) const READ_AGAIN_WITHOUT_A_SOCKET_NO_SOONER_THAN: Duration = Duration::from_secs(120);
pub(crate) const MOST_SECONDS_A_READ_STAYS_FOR_A_LINE: f64 = 25.0;
const SHORTEST_STAY_ON_THE_SOCKET: Duration = Duration::from_millis(1);
const A_SOCKET_HAS_HELD_AFTER: Duration = Duration::from_secs(10);

fn wait_after_failing(times_before: u32) -> Duration {
    Duration::from_secs(1u64 << times_before.min(8)).min(LOOK_ANYWAY_EVERY)
}

pub(crate) struct Doorbell {
    address: String,
    offers: String,
    socket: Option<tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>>,
    failures: u32,
    try_again_at: Instant,
    told: bool,
    read_since_the_socket_opened: bool,
    socket_opened_at: Instant,
    sockets_closed_soon_in_a_row: u32,
    read_at: Option<Instant>,
}

impl Doorbell {
    pub(crate) fn at(inn: &Inn, room: &str, me: &Me) -> Doorbell {
        let address = format!("{}/api/rooms/{}/ws?as={}", inn.url.replacen("http", "ws", 1), uri_component(room), uri_component(&me.as_token));
        Doorbell { address, offers: format!("pony.v1, pony.key.{}", inn.key), socket: None, failures: 0, try_again_at: Instant::now(), told: false, read_since_the_socket_opened: false, socket_opened_at: Instant::now(), sockets_closed_soon_in_a_row: 0, read_at: None }
    }

    pub(crate) fn listening(&mut self) -> bool {
        if self.socket.is_some() {
            return true;
        }
        if Instant::now() < self.try_again_at {
            return false;
        }
        let knock = self.address.as_str().into_client_request().and_then(|mut request| {
            let offers = tungstenite::http::HeaderValue::from_str(&self.offers).map_err(|error| tungstenite::Error::HttpFormat(error.into()))?;
            request.headers_mut().insert("sec-websocket-protocol", offers);
            Ok(request)
        });
        match knock.and_then(|request| tungstenite::connect(request)) {
            Ok((socket, _)) => {
                self.socket = Some(socket);
                self.failures = 0;
                self.read_since_the_socket_opened = false;
                self.socket_opened_at = Instant::now();
                true
            }
            Err(error) => {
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
        let _ = match socket.get_mut() {
            tungstenite::stream::MaybeTlsStream::Plain(wire) => wire.set_read_timeout(Some(stay)),
            tungstenite::stream::MaybeTlsStream::Rustls(wire) => wire.sock.set_read_timeout(Some(stay)),
            _ => Ok(()),
        };
        let dropped = match socket.read() {
            Ok(message) => message.is_close(),
            Err(tungstenite::Error::Io(error)) => !matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut),
            Err(_) => true,
        };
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

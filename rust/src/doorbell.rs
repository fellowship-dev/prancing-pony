use super::*;

pub(crate) const LOOK_ANYWAY_EVERY: Duration = Duration::from_secs(5 * 60);

pub(crate) struct Doorbell {
    address: String,
    offers: String,
    socket: Option<tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>>,
    failures: u32,
    try_again_at: Instant,
    told: bool,
}

impl Doorbell {
    pub(crate) fn at(inn: &Inn, room: &str, me: &Me) -> Doorbell {
        let address = format!("{}/api/rooms/{}/ws?as={}", inn.url.replacen("http", "ws", 1), uri_component(room), uri_component(&me.as_token));
        Doorbell { address, offers: format!("pony.v1, pony.key.{}", inn.key), socket: None, failures: 0, try_again_at: Instant::now(), told: false }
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
            Ok((mut socket, _)) => {
                let _ = match socket.get_mut() {
                    tungstenite::stream::MaybeTlsStream::Plain(wire) => wire.set_read_timeout(Some(LOOK_ANYWAY_EVERY)),
                    tungstenite::stream::MaybeTlsStream::Rustls(wire) => wire.sock.set_read_timeout(Some(LOOK_ANYWAY_EVERY)),
                    _ => Ok(()),
                };
                self.socket = Some(socket);
                self.failures = 0;
                true
            }
            Err(error) => {
                if !self.told {
                    self.told = true;
                    eprintln!("pony: the socket to the room could not open ({error}); reading the slow way and trying again later");
                }
                self.try_again_at = Instant::now() + Duration::from_secs(1u64 << self.failures.min(8)).min(LOOK_ANYWAY_EVERY);
                self.failures += 1;
                false
            }
        }
    }

    pub(crate) fn next(&mut self) {
        let Some(socket) = self.socket.as_mut() else { return };
        let dropped = match socket.read() {
            Ok(message) => message.is_close(),
            Err(tungstenite::Error::Io(error)) => !matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut),
            Err(_) => true,
        };
        if dropped {
            self.socket = None;
            self.try_again_at = Instant::now();
        }
    }
}

pub(crate) fn slow_way(listening: bool) -> Option<String> {
    if listening { None } else { Some("25".into()) }
}

use crate::{
    config::Config,
    query::{self, OverlayKind},
    snapshot_pool::SnapshotPool,
    tile_engine::{TileAddress, TileEngine, TileQuality},
    visibility::ALL_VIS_MASK,
    ApiError,
};
use chip_display::ColorTheme;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const MAX_HEADERS: usize = 16 * 1024;
const MAX_BODY: usize = 256 * 1024;
const MAX_TARGET: usize = 8 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

pub struct App {
    pub snapshots: SnapshotPool,
    pub tiles: TileEngine,
}

impl App {
    pub fn new(config: &Config) -> anyhow::Result<Self> {
        Ok(Self {
            snapshots: SnapshotPool::new(
                &config.storage_root,
                config.max_open_snapshots,
                config.snapshot_idle_ttl,
                config.index_workers,
            )?,
            tiles: TileEngine::new(
                config.tile_cache_max_bytes,
                config.tile_cache_dir.as_deref(),
            )?,
        })
    }

    /// Processes exactly one HTTP request. The listener supplies a reader
    /// with a deadline and closes the connection after the response.
    pub fn handle_http(&self, input: impl Read, output: impl Write) -> io::Result<()> {
        let response = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            read_request(input).and_then(|request| self.route(request))
        }))
        .unwrap_or_else(|_| Err(ApiError::internal()));
        response.unwrap_or_else(Response::error).write(output)
    }

    fn route(&self, request: Request) -> Result<Response, ApiError> {
        let (path, raw_params) = request
            .target
            .split_once('?')
            .unwrap_or((&request.target, ""));
        let path = decode(path, false)?;
        let route = Route::from_path(&path)?;
        if request.method != route.method() {
            return Ok(Response::error(ApiError::new(405, "method not allowed"))
                .header("Allow", route.method()));
        }
        if request.method == "GET" && !request.body.is_empty() {
            return Err(ApiError::bad("GET request body is not allowed"));
        }
        let params = Params::parse(raw_params, route.params())?;
        match route {
            Route::Health => Ok(Response::json(json!({
                "status": "ok", "openSnapshots": self.snapshots.open_count(),
                "cachedTiles": self.tiles.cached_tiles()
            }))),
            Route::Meta => {
                let theme = params.theme()?;
                let entry = self.snapshots.get(params.required("manifest")?)?;
                Ok(Response::json(query::meta(&entry, theme)))
            }
            Route::Tile(address) => {
                let layer = params.number("layer")?;
                let vis = params.visibility()?;
                let theme = params.theme()?;
                let entry = self.snapshots.get(params.required("manifest")?)?;
                let tile = self.tiles.render_with_visibility(
                    &self.snapshots,
                    &entry,
                    theme,
                    layer,
                    address,
                    vis,
                )?;
                Ok(Response {
                    status: 200,
                    content_type: "image/png",
                    headers: Vec::new(),
                    body: tile.png,
                }
                .header("X-Ecc-Tile-Quality", tile.quality.as_str())
                .header(
                    "X-Ecc-Layer-Ready",
                    if tile.layer_ready { "true" } else { "false" },
                )
                // The URL is a mutable manifest alias. Only the internal cache
                // knows the immutable snapshot fingerprint.
                .header(
                    "Cache-Control",
                    if tile.quality == TileQuality::Preview {
                        "no-store"
                    } else {
                        "private, no-cache"
                    },
                ))
            }
            Route::HitTest => {
                let vis = params.visibility()?;
                let (x, y, tolerance) = (
                    params.number("x")?,
                    params.number("y")?,
                    params.number("tolerance")?,
                );
                if !(0..=query::MAX_TOLERANCE).contains(&tolerance) {
                    return Err(ApiError::bad("invalid tolerance"));
                }
                let layers = params
                    .required("layers")?
                    .split(',')
                    .take(query::MAX_HIT_LAYERS + 1)
                    .map(parse_number)
                    .collect::<Result<Vec<u16>, _>>()?;
                if layers.len() > query::MAX_HIT_LAYERS {
                    return Err(ApiError::bad("too many layers"));
                }
                let entry = self.snapshots.get(params.required("manifest")?)?;
                Ok(Response::json(query::hit_test_with_visibility(
                    &self.snapshots,
                    &entry,
                    x,
                    y,
                    tolerance,
                    &layers,
                    vis.unwrap_or(crate::visibility::DEFAULT_VIS_MASK),
                )?))
            }
            Route::NetShapes => {
                let net = params.required("net")?;
                let limit = params
                    .optional("limit")
                    .map(parse_number)
                    .transpose()?
                    .unwrap_or(1000);
                if net.trim().is_empty()
                    || net.chars().count() > 256
                    || !(1..=2000).contains(&limit)
                {
                    return Err(ApiError::bad("invalid net or limit"));
                }
                let entry = self.snapshots.get(params.required("manifest")?)?;
                Ok(Response::json(query::net_shapes(&entry, net, limit)))
            }
            Route::Search => {
                let limit = params
                    .optional("limit")
                    .map(parse_number)
                    .transpose()?
                    .unwrap_or(25);
                let term = params.required("q")?;
                query::validate_search(term, limit)?;
                let entry = self.snapshots.get(params.required("manifest")?)?;
                Ok(Response::json(query::search(&entry, term, limit)?))
            }
            Route::Overlays => {
                let kind = match params.required("kind")? {
                    "drc" => OverlayKind::Drc,
                    "macros" => OverlayKind::Macros,
                    "clock_tree" => OverlayKind::ClockTree,
                    _ => return Err(ApiError::bad("unknown overlay kind")),
                };
                let entry = self.snapshots.get(params.required("manifest")?)?;
                Ok(Response::json(query::overlays(&entry, kind)?))
            }
            Route::Sta => {
                if !request.json {
                    return Err(ApiError::new(415, "expected application/json"));
                }
                let request: StaRequest = serde_json::from_slice(&request.body)
                    .map_err(|_| ApiError::bad("invalid STA request body"))?;
                let parts = query::endpoint_parts(&request.endpoints)?;
                let entry = self.snapshots.get(&request.manifest)?;
                Ok(Response::json(query::sta_endpoints(
                    &entry,
                    &request.endpoints,
                    &parts,
                )))
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StaRequest {
    manifest: String,
    endpoints: Vec<String>,
}

enum Route {
    Health,
    Meta,
    Tile(TileAddress),
    HitTest,
    NetShapes,
    Search,
    Overlays,
    Sta,
}

impl Route {
    fn from_path(path: &str) -> Result<Self, ApiError> {
        Ok(match path {
            "/health" => Self::Health,
            "/internal/meta" => Self::Meta,
            "/internal/hit-test" => Self::HitTest,
            "/internal/net-shapes" => Self::NetShapes,
            "/internal/search" => Self::Search,
            "/internal/overlays" => Self::Overlays,
            "/internal/overlays/sta-endpoints" => Self::Sta,
            _ if path.starts_with("/internal/tiles/") => {
                let suffix = path.trim_start_matches("/internal/tiles/");
                let mut parts = suffix.split('/');
                let invalid = || ApiError::bad("expected /internal/tiles/z/x/y.png");
                let z = parse_number(parts.next().ok_or_else(invalid)?)?;
                let x = parse_number(parts.next().ok_or_else(invalid)?)?;
                let y = parse_number(
                    parts
                        .next()
                        .and_then(|part| part.strip_suffix(".png"))
                        .ok_or_else(invalid)?,
                )?;
                if parts.next().is_some() {
                    return Err(invalid());
                }
                Self::Tile(TileAddress::new(z, x, y)?)
            }
            _ => return Err(ApiError::new(404, "route not found")),
        })
    }

    fn method(&self) -> &'static str {
        if matches!(self, Self::Sta) {
            "POST"
        } else {
            "GET"
        }
    }

    fn params(&self) -> &'static [&'static str] {
        match self {
            Self::Health | Self::Sta => &[],
            Self::Meta => &["manifest", "theme"],
            Self::Tile(_) => &["manifest", "theme", "layer", "vis"],
            Self::HitTest => &["manifest", "x", "y", "tolerance", "layers", "vis"],
            Self::Search => &["manifest", "q", "limit"],
            Self::NetShapes => &["manifest", "net", "limit"],
            Self::Overlays => &["manifest", "kind"],
        }
    }
}

struct Params(HashMap<String, String>);

impl Params {
    fn parse(query: &str, allowed: &[&str]) -> Result<Self, ApiError> {
        let mut items = HashMap::new();
        for part in query.split('&').filter(|_| !query.is_empty()) {
            let (key, value) = part
                .split_once('=')
                .ok_or_else(|| ApiError::bad("invalid query parameter"))?;
            let key = decode(key, true)?;
            let value = decode(value, true)?;
            if !allowed.contains(&key.as_str()) || items.insert(key, value).is_some() {
                return Err(ApiError::bad("unknown or duplicate query parameter"));
            }
        }
        Ok(Self(items))
    }

    fn required(&self, key: &str) -> Result<&str, ApiError> {
        self.optional(key)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| ApiError::bad("missing required query parameter"))
    }

    fn optional(&self, key: &str) -> Option<&str> {
        self.0.get(key).map(String::as_str)
    }

    fn number<T: std::str::FromStr>(&self, key: &str) -> Result<T, ApiError> {
        parse_number(self.required(key)?)
    }

    fn visibility(&self) -> Result<Option<u32>, ApiError> {
        self.optional("vis")
            .map(|value| parse_number::<u32>(value).map(|mask| mask & ALL_VIS_MASK))
            .transpose()
    }

    fn theme(&self) -> Result<ColorTheme, ApiError> {
        match self.optional("theme").unwrap_or("foundry") {
            "foundry" => Ok(ColorTheme::Foundry),
            "classic" => Ok(ColorTheme::Classic),
            "vivid" => Ok(ColorTheme::Vivid),
            "die-shot" | "die_shot" | "dieshot" => Ok(ColorTheme::DieShot),
            "playful" => Ok(ColorTheme::Playful),
            "cyber" => Ok(ColorTheme::Cyber),
            _ => Err(ApiError::bad("unknown color theme")),
        }
    }
}

fn parse_number<T: std::str::FromStr>(value: &str) -> Result<T, ApiError> {
    let digits = value.strip_prefix('-').unwrap_or(value);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ApiError::bad("invalid numeric parameter"));
    }
    value
        .parse()
        .map_err(|_| ApiError::bad("numeric parameter out of range"))
}

fn decode(value: &str, plus: bool) -> Result<String, ApiError> {
    fn hex(value: u8) -> Option<u8> {
        Some(match value {
            b'0'..=b'9' => value - b'0',
            b'a'..=b'f' => value - b'a' + 10,
            b'A'..=b'F' => value - b'A' + 10,
            _ => return None,
        })
    }
    let mut bytes = value.bytes();
    let mut decoded = Vec::with_capacity(value.len());
    while let Some(byte) = bytes.next() {
        decoded.push(match byte {
            b'%' => {
                let high = bytes
                    .next()
                    .and_then(hex)
                    .ok_or_else(|| ApiError::bad("invalid percent encoding"))?;
                let low = bytes
                    .next()
                    .and_then(hex)
                    .ok_or_else(|| ApiError::bad("invalid percent encoding"))?;
                high * 16 + low
            }
            b'+' if plus => b' ',
            byte => byte,
        });
    }
    let text =
        String::from_utf8(decoded).map_err(|_| ApiError::bad("invalid UTF-8 in request target"))?;
    if text.chars().any(char::is_control) {
        return Err(ApiError::bad("control character in request target"));
    }
    Ok(text)
}

struct Request {
    method: String,
    target: String,
    body: Vec<u8>,
    json: bool,
}

fn token(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

fn read_request(mut input: impl Read) -> Result<Request, ApiError> {
    let mut raw = Vec::new();
    let mut chunk = [0; 4096];
    let header_end = loop {
        let previously_read = raw.len();
        let count = read_chunk(&mut input, &mut chunk)?;
        raw.extend_from_slice(&chunk[..count]);
        if let Some(offset) = raw[previously_read.saturating_sub(3)..]
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
        {
            break previously_read.saturating_sub(3) + offset + 4;
        }
        if raw.len() >= MAX_HEADERS {
            return Err(ApiError::new(431, "request headers exceed size limit"));
        }
    };
    if header_end > MAX_HEADERS {
        return Err(ApiError::new(431, "request headers exceed size limit"));
    }
    let bad = || ApiError::bad("malformed HTTP request");
    let header = std::str::from_utf8(&raw[..header_end - 4]).map_err(|_| bad())?;
    let mut lines = header.split("\r\n");
    let mut request = lines.next().ok_or_else(bad)?.split(' ');
    let method = request
        .next()
        .filter(|value| !value.is_empty() && value.bytes().all(token))
        .ok_or_else(bad)?;
    let target = request
        .next()
        .filter(|value| {
            value.starts_with('/')
                && !value.starts_with("//")
                && !value.contains('#')
                && value.bytes().all(|byte| (33..=126).contains(&byte))
        })
        .ok_or_else(bad)?;
    let version = request.next().ok_or_else(bad)?;
    if request.next().is_some() {
        return Err(bad());
    }
    if target.len() > MAX_TARGET {
        return Err(ApiError::new(414, "request target exceeds size limit"));
    }
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Err(ApiError::new(505, "unsupported HTTP version"));
    }
    let mut length = None;
    let mut content_type = None;
    let mut host = None;
    for line in lines {
        let (name, value) = line.split_once(':').ok_or_else(bad)?;
        if name.is_empty()
            || !name.bytes().all(token)
            || value
                .bytes()
                .any(|byte| byte.is_ascii_control() && byte != b'\t')
        {
            return Err(bad());
        }
        let value = value.trim_matches([' ', '\t']);
        if name.eq_ignore_ascii_case("host") {
            if value.is_empty()
                || value
                    .bytes()
                    .any(|byte| !byte.is_ascii_graphic() || b",/\\@#?".contains(&byte))
                || host.replace(value).is_some()
            {
                return Err(bad());
            }
        } else if name.eq_ignore_ascii_case("content-length") {
            if value.is_empty()
                || !value.bytes().all(|byte| byte.is_ascii_digit())
                || length.is_some()
            {
                return Err(bad());
            }
            length = Some(
                value
                    .parse::<usize>()
                    .map_err(|_| ApiError::new(413, "request body exceeds size limit"))?,
            );
        } else if name.eq_ignore_ascii_case("content-type") {
            if content_type.replace(value).is_some() {
                return Err(bad());
            }
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(ApiError::bad("transfer encoding is unsupported"));
        } else if name.eq_ignore_ascii_case("expect") {
            return Err(ApiError::new(417, "request expectation is unsupported"));
        }
    }
    if version == "HTTP/1.1" && host.is_none() {
        return Err(bad());
    }
    if method == "POST" && length.is_none() {
        return Err(ApiError::new(411, "Content-Length is required"));
    }
    let length = length.unwrap_or(0);
    if length > MAX_BODY {
        return Err(ApiError::new(413, "request body exceeds size limit"));
    }
    let json = content_type
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    let mut request = Request {
        method: method.into(),
        target: target.into(),
        json,
        body: raw[header_end..].iter().copied().take(length).collect(),
    };
    while request.body.len() < length {
        let maximum = (length - request.body.len()).min(chunk.len());
        let size = read_chunk(&mut input, &mut chunk[..maximum])?;
        request.body.extend_from_slice(&chunk[..size]);
    }
    Ok(request)
}

struct DeadlineReader<'a> {
    stream: &'a TcpStream,
    start: Instant,
}

impl Read for DeadlineReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let remaining = REQUEST_TIMEOUT.saturating_sub(self.start.elapsed());
        if remaining.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(remaining))?;
        self.stream.read(buffer)
    }
}

fn read_chunk(input: &mut impl Read, chunk: &mut [u8]) -> Result<usize, ApiError> {
    loop {
        match input.read(chunk) {
            Ok(0) => return Err(ApiError::bad("incomplete HTTP request")),
            Ok(count) => return Ok(count),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(ApiError::new(408, "request timed out"));
            }
            Err(_) => return Err(ApiError::bad("could not read HTTP request")),
        }
    }
}

struct Response {
    status: u16,
    content_type: &'static str,
    headers: Vec<(&'static str, &'static str)>,
    body: Vec<u8>,
}

impl Response {
    fn json(value: Value) -> Self {
        Self {
            status: 200,
            content_type: "application/json",
            headers: vec![("Cache-Control", "no-store")],
            body: value.to_string().into_bytes(),
        }
    }

    fn error(error: ApiError) -> Self {
        Self {
            status: error.status,
            ..Self::json(json!({"error": error.message}))
        }
    }

    fn header(mut self, name: &'static str, value: &'static str) -> Self {
        self.headers.push((name, value));
        self
    }

    fn write(self, mut stream: impl Write) -> io::Result<()> {
        let reason = match self.status {
            200 => "OK",
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            408 => "Request Timeout",
            411 => "Length Required",
            413 => "Content Too Large",
            414 => "URI Too Long",
            415 => "Unsupported Media Type",
            417 => "Expectation Failed",
            422 => "Unprocessable Content",
            431 => "Request Header Fields Too Large",
            500 => "Internal Server Error",
            503 => "Service Unavailable",
            505 => "HTTP Version Not Supported",
            _ => "Error",
        };
        let mut head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n",
            self.status, reason, self.content_type, self.body.len(),
        );
        for (name, value) in self.headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes())?;
        stream.write_all(&self.body)
    }
}

/// Accepts one request per connection, draining admitted work on shutdown.
/// The queue bounds file descriptors and refuses overload rather than growing.
pub fn serve(
    listener: TcpListener,
    app: Arc<App>,
    workers: usize,
    shutdown: &AtomicBool,
) -> io::Result<()> {
    if workers == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "HTTP workers must be positive",
        ));
    }
    listener.set_nonblocking(true)?;
    let (sender, receiver) = mpsc::sync_channel::<TcpStream>(workers.saturating_mul(2));
    let receiver = Arc::new(Mutex::new(receiver));
    thread::scope(|scope| {
        for index in 0..workers {
            let app = Arc::clone(&app);
            let receiver = Arc::clone(&receiver);
            let spawn = thread::Builder::new()
                .name(format!("tile-http-{index}"))
                .spawn_scoped(scope, move || loop {
                    let stream = receiver.lock().unwrap().recv();
                    let Ok(stream) = stream else {
                        break;
                    };
                    if stream.set_nonblocking(false).is_err()
                        || stream.set_write_timeout(Some(REQUEST_TIMEOUT)).is_err()
                    {
                        continue;
                    }
                    let reader = DeadlineReader {
                        stream: &stream,
                        start: Instant::now(),
                    };
                    let _ = app.handle_http(reader, &stream);
                });
            if let Err(error) = spawn {
                drop(sender);
                return Err(error);
            }
        }
        let mut last_cleanup = Instant::now();
        let result = loop {
            if shutdown.load(Ordering::Relaxed) {
                break Ok(());
            }
            if last_cleanup.elapsed() >= Duration::from_secs(1) {
                app.snapshots.open_count();
                last_cleanup = Instant::now();
            }
            match listener.accept() {
                Ok((stream, _)) => match sender.try_send(stream) {
                    Ok(()) => {}
                    Err(mpsc::TrySendError::Full(mut stream)) => {
                        if stream.set_nonblocking(true).is_ok() {
                            let _ = Response::error(ApiError::new(503, "server is busy"))
                                .header("Retry-After", "1")
                                .write(&mut stream);
                        }
                    }
                    Err(mpsc::TrySendError::Disconnected(_)) => {
                        break Err(io::Error::other("HTTP workers stopped"))
                    }
                },
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2))
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::Interrupted | io::ErrorKind::ConnectionAborted
                    ) => {}
                Err(error) => break Err(error),
            }
        };
        drop(listener);
        drop(sender);
        result
    })
}

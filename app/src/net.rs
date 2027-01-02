use std::{
    collections::VecDeque,
    net::{IpAddr, Ipv4Addr},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

use iroh::{
    endpoint::{
        presets, BindOpts, Builder, Connection, Controller, ControllerFactory, ControllerMetrics, InvalidSocketAddr, QuicTransportConfig, QuicTransportConfigBuilder,
        RecvStream, RttEstimator, SendStream,
    },
    Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, SecretKey, TransportAddr, Watcher,
};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tokio::{
    sync::{Mutex, Notify, Semaphore},
    task::{JoinHandle, JoinSet},
    time::{sleep, timeout},
};

use crate::way::{self, Way};

const ALPN: &[u8] = b"duo-cats/4";
const MAX_FRAME: usize = 64 * 1024;
const MAX_PARTS: u8 = 64;
const MAX_OUTBOX: usize = 256;
const BEAT: Duration = Duration::from_secs(2);
const SILENCE: Duration = Duration::from_secs(15);
// Far apart, and with a relay on another continent, one round trip takes a second or more, and some packets go twice.
const STEP: Duration = Duration::from_secs(12);
const DIAL: Duration = Duration::from_secs(25);
const ABC: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FULL: u32 = 1;
const TIE: u32 = 2;
const WRONG: u32 = 3;
const STRANGER: u32 = 4;
const QUEUE: usize = 1500;

fn tidy(code: &str) -> Option<String> {
    let s: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect();
    (s.len() == 12 && s.bytes().all(|b| ABC.contains(&b))).then_some(s)
}

fn identity(code: &str) -> SecretKey {
    let mut h: [u8; 32] = Sha256::digest(format!("duo-cats pairing v1 {code}")).into();
    for _ in 0..200_000 {
        h = Sha256::digest(h).into();
    }
    SecretKey::from_bytes(&h)
}

fn proof(conn: &Connection, called: &SecretKey) -> Option<String> {
    let mut mix = [0u8; 32];
    conn.export_keying_material(&mut mix, b"duo-cats proof", called.public().as_bytes()).ok()?;
    let sum = Sha256::new().chain_update(ALPN).chain_update(mix).chain_update(called.to_bytes()).finalize();
    Some(sum.iter().map(|b| format!("{b:02x}")).collect())
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[derive(Debug, Clone)]
struct Steady {
    window: u64,
    looked: std::time::Instant,
}
impl Steady {
    const MUCH: u64 = 200;
    const LITTLE: u64 = 40;
    const START: u64 = 40_000;
    fn window_for(rate: u64, way: Duration) -> u64 {
        rate * (way.as_millis() as u64 + 30) + 2400
    }
}
impl ControllerFactory for Steady {
    fn build(self: Arc<Self>, now: std::time::Instant, _mtu: u16) -> Box<dyn Controller> {
        Box::new(Steady { looked: now, ..*self })
    }
}
impl Controller for Steady {
    fn on_ack(&mut self, now: std::time::Instant, sent: std::time::Instant, _bytes: u64, _pn: u64, _idle: bool, rtt: &RttEstimator) {
        if sent < self.looked {
            return;
        }
        self.looked = now;
        let (way, took) = (rtt.min(), rtt.get());
        let queued = took.saturating_sub(way) > Duration::from_millis(40).max(way / 3);
        let next = if queued { self.window.saturating_mul(way.as_millis() as u64) / (took.as_millis() as u64).max(1) } else { self.window.saturating_mul(17) / 16 };
        self.window = next.clamp(Self::window_for(Self::LITTLE, way), Self::window_for(Self::MUCH, way));
    }
    fn on_congestion_event(&mut self, _: std::time::Instant, _: std::time::Instant, broken: bool, _: bool, _: u64, _: u64) {
        if broken {
            self.window = self.initial_window();
        }
    }
    fn on_mtu_update(&mut self, _: u16) {}
    fn window(&self) -> u64 {
        self.window
    }
    fn metrics(&self) -> ControllerMetrics {
        let mut m = ControllerMetrics::default();
        m.congestion_window = self.window;
        m.pacing_rate = Some(10_000_000);
        m
    }
    fn clone_box(&self) -> Box<dyn Controller> {
        Box::new(self.clone())
    }
    fn initial_window(&self) -> u64 {
        Self::START
    }
    fn into_any(self: Box<Self>) -> Box<dyn std::any::Any> {
        self
    }
}
fn config() -> QuicTransportConfigBuilder {
    let steady = Steady { window: Steady::START, looked: std::time::Instant::now() };
    QuicTransportConfig::builder().datagram_send_buffer_size(QUEUE).congestion_controller_factory(Arc::new(steady))
}

fn kind(text: &str) -> u8 {
    if text.starts_with("{\"t\":\"w\"") {
        1
    } else if text.starts_with("{\"t\":\"p\"") {
        2
    } else {
        0
    }
}

#[derive(Default)]
struct Outbox {
    list: Mutex<VecDeque<(u8, String)>>,
    more: Notify,
}
impl Outbox {
    async fn push(&self, text: String) {
        let kind = kind(&text);
        let mut list = self.list.lock().await;
        match list.iter_mut().find(|(k, _)| kind > 0 && *k == kind) {
            Some(old) => old.1 = text,
            None => {
                if kind == 0 && list.iter().filter(|(k, _)| *k == 0).count() >= MAX_OUTBOX {
                    if let Some(pos) = list.iter().position(|(k, _)| *k == 0) {
                        list.remove(pos);
                    }
                }
                list.push_back((kind, text));
            }
        }
        drop(list);
        self.more.notify_one();
    }
    async fn next(&self) -> Option<String> {
        self.list.lock().await.pop_front().map(|(_, text)| text)
    }
}

fn cut(text: &str, most: usize, n: u8) -> impl Iterator<Item = Vec<u8>> + '_ {
    let size = most.saturating_sub(3).max(500);
    let of = text.len().div_ceil(size) as u8;
    text.as_bytes().chunks(size).enumerate().map(move |(i, part)| [&[n, i as u8, of], part].concat())
}

#[derive(Default)]
struct Parts {
    n: u8,
    bytes: usize,
    got: Vec<Option<Vec<u8>>>,
}
impl Parts {
    fn add(&mut self, packet: &[u8]) -> Option<String> {
        let [n, i, of, part @ ..] = packet else { return None };
        if *of == 0 || *of > MAX_PARTS || *i >= *of || part.len() > MAX_FRAME {
            return None;
        }
        if *of == 1 {
            return String::from_utf8(part.to_vec()).ok();
        }
        if self.n != *n || self.got.len() != *of as usize {
            *self = Parts { n: *n, bytes: 0, got: vec![None; *of as usize] };
        }
        let prev = self.got.get(*i as usize)?.as_ref().map_or(0, Vec::len);
        let next_bytes = self.bytes.checked_sub(prev)?.checked_add(part.len())?;
        if next_bytes > MAX_FRAME {
            *self = Parts::default();
            return None;
        }
        self.bytes = next_bytes;
        self.got[*i as usize] = Some(part.to_vec());
        if self.got.iter().any(Option::is_none) {
            return None;
        }
        let merged = std::mem::take(&mut self.got).into_iter().flatten().flatten().collect();
        self.bytes = 0;
        String::from_utf8(merged).ok()
    }
}

struct Link {
    conn: Connection,
    peer_id: String,
    out: Arc<Outbox>,
    quick: Arc<Outbox>,
    turn: u64,
}

struct Shared {
    page: Channel<String>,
    link: Mutex<Option<Link>>,
    freed: Notify,
    turn: std::sync::atomic::AtomicU64,
    far: Option<SecretKey>,
    me: SecretKey,
    friend: Mutex<Option<EndpointId>>,
    door: Semaphore,
    side: Vec<(Ipv4Addr, u8)>,
}
impl Shared {
    fn news(&self, text: String) {
        let _ = self.page.send(format!("n{text}"));
    }

    // Serialize delivery with link replacement, including the up/down events.
    async fn emit_current(&self, turn: u64, event: String) -> bool {
        let link = self.link.lock().await;
        link.as_ref().is_some_and(|l| l.turn == turn) && self.page.send(event).is_ok()
    }
}

pub struct Net {
    shared: Arc<Shared>,
    endpoint: Endpoint,
    tasks: Vec<JoinHandle<()>>,
}

impl Net {
    pub async fn start(code: &str, far: Option<&str>, friend: Option<&str>, page: Channel<String>) -> Result<Net, String> {
        let code = tidy(code).ok_or("bad code")?;
        let far = match far {
            Some(f) => Some(tidy(f).ok_or("bad code")?),
            None => None,
        };
        let (me, far) = tokio::task::spawn_blocking(move || (identity(&code), far.map(|f| identity(&f)))).await.map_err(|e| e.to_string())?;
        let relayed = std::env::var_os("DUO_RELAY_ONLY").is_some();
        let way = if relayed { None } else { way::find().await };
        let own: Option<RelayUrl> = std::env::var("DUO_RELAY").ok().and_then(|u| u.parse().ok());
        let builder = || {
            let b = Endpoint::builder(presets::N0).secret_key(me.clone()).alpns(vec![ALPN.to_vec()]).transport_config(config().build());
            own.iter().fold(b, |b, u| b.relay_mode(RelayMode::custom([u.clone()])))
        };
        let endpoint = match &way {
            Some(w) => match by_way(builder(), w).map(|b| b.bind()) {
                Ok(e) => match e.await {
                    Err(_) => builder().bind().await,
                    fine => fine,
                },
                Err(_) => builder().bind().await,
            },
            None if relayed => builder().clear_ip_transports().bind().await,
            None => builder().bind().await,
        }
        .map_err(|e| format!("{e:#}"))?;
        let to = far.as_ref().map(|f| f.public());
        let friend = Mutex::new(friend.and_then(|f| f.parse().ok()));
        let shared = Arc::new(Shared { page, link: Mutex::new(None), freed: Notify::new(), turn: Default::default(), far, me, friend, door: Semaphore::new(4), side: way.as_ref().map(|w| w.side.clone()).unwrap_or_default() });

        let mut tasks = vec![];
        tasks.push(tokio::spawn(monitor_online(shared.clone(), endpoint.clone())));
        tasks.push(tokio::spawn(listen(endpoint.clone(), shared.clone())));
        if let Some(to) = to {
            let (ep, sh) = (endpoint.clone(), shared.clone());
            tasks.push(tokio::spawn(async move { call(ep, sh, to.into()).await }));
        }
        // A manually bound socket needs rebinding when its selected card changes.
        // With system routing Iroh already tracks network changes on macOS.
        if cfg!(windows) && !relayed {
            tasks.push(tokio::spawn(watch(shared.clone(), endpoint.clone(), way)));
        }
        Ok(Net { shared, endpoint, tasks })
    }

    pub async fn send(&self, text: String, peer_id: &str) -> Result<(), ()> {
        if text.len() > MAX_FRAME {
            return Err(());
        }
        // A delayed IPC request must never enter a new partner's outbox.
        let link = self.shared.link.lock().await;
        let l = link.as_ref().ok_or(())?;
        if l.peer_id != peer_id || l.conn.close_reason().is_some() {
            return Err(());
        }
        if kind(&text) > 0 { &l.quick } else { &l.out }.push(text).await;
        Ok(())
    }

    pub async fn stop(self) {
        for t in &self.tasks {
            t.abort();
        }
        for t in self.tasks {
            let _ = t.await;
        }
        if let Some(l) = self.shared.link.lock().await.take() {
            l.conn.close(0u32.into(), b"bye");
        }
        let _ = timeout(Duration::from_millis(600), self.endpoint.close()).await;
    }
}

async fn monitor_online(sh: Arc<Shared>, ep: Endpoint) {
    // Sample Iroh's local status without sending a probe. A relay can disappear
    // briefly while switching networks even when the peer stays connected.
    let mut relays = ep.home_relay_status();
    let mut seen = Instant::now();
    let mut last = None;
    loop {
        let online = relays.get().iter().any(|r| r.is_connected());
        if online {
            seen = Instant::now();
        }
        if last != Some(online) && (online || seen.elapsed() >= Duration::from_secs(20)) {
            sh.news(format!("{{\"online\":{online}}}"));
            last = Some(online);
        }
        // macOS monotonic timers can pause during sleep. A long wall-clock gap
        // hints at a resume. Let Iroh recheck routes without tearing down QUIC.
        let tick = SystemTime::now();
        sleep(Duration::from_secs(4)).await;
        if tick.elapsed().is_ok_and(|gap| gap >= Duration::from_secs(12)) {
            ep.network_change().await;
        }
    }
}

fn by_way(b: Builder, w: &Way) -> Result<Builder, InvalidSocketAddr> {
    let mut b = b;
    for (ip, size) in &w.side {
        b = b.bind_addr_with_opts((*ip, w.port), BindOpts::default().set_prefix_len(*size).set_is_required(false).set_is_default_route(false))?;
    }
    if let Some(six) = w.six {
        b = b.bind_addr_with_opts((six, w.port), BindOpts::default().set_is_required(false))?;
    }
    let b = b.bind_addr((w.card, w.port))?;
    Ok(w.seen.iter().fold(b, |b, a| b.external_addr(*a)))
}

async fn watch(sh: Arc<Shared>, ep: Endpoint, way: Option<Way>) {
    let (mut other, mut n) = (0, 0u32);
    loop {
        sleep(Duration::from_secs(4)).await;
        n += 1;
        let joined = sh.link.lock().await.as_ref().map(|l| relayed(&l.conn));
        let now = way::cards().map(|c| c.0);
        let Some(w) = &way else {
            if now.is_some() && n % 20 == 0 && joined.is_none() && way::find().await.is_some() {
                break;
            }
            continue;
        };
        let moved = now.is_some_and(|c| c != w.card || joined != Some(false) && way::six(c) != w.six);
        other = if moved { other + 1 } else { 0 };
        if other >= 2 {
            break;
        }
        if joined == Some(true) && n % 3 == 0 {
            if let Some(first) = w.seen.first() {
                ep.remove_external_addr(first).await;
                sleep(Duration::from_millis(300)).await;
                ep.add_external_addr(*first).await;
            }
        }
    }
    sh.news("{\"moved\":true}".into());
}
fn relayed(conn: &Connection) -> bool {
    conn.paths().iter().any(|p| p.is_selected() && p.is_relay())
}

fn narrow(conn: &Connection) -> bool {
    conn.paths().iter().find(|p| p.is_selected()).is_some_and(|p| {
        let s = p.stats();
        p.is_relay() || s.cwnd < Steady::MUCH / 2 * s.rtt.as_millis() as u64
    })
}

fn road(to: &TransportAddr, side: &[(Ipv4Addr, u8)]) -> &'static str {
    let TransportAddr::Ip(to) = to else { return "relay" };
    let IpAddr::V4(ip) = to.ip() else { return "direct" };
    let within = |(net, size): &&(Ipv4Addr, u8)| (u32::from(ip) ^ u32::from(*net)).checked_shr(32 - *size as u32).unwrap_or(0) == 0;
    match side.iter().find(within) {
        Some((net, 10)) if net.octets()[0] == 100 => "tail",
        Some(_) => "side",
        None if ip.is_private() => "near",
        None => "direct",
    }
}

async fn listen(ep: Endpoint, sh: Arc<Shared>) {
    // Cancelling the listener also cancels pending handshakes and inbound sessions.
    let mut sessions = JoinSet::new();
    loop {
        let incoming = tokio::select! {
            _ = sessions.join_next(), if !sessions.is_empty() => continue,
            item = ep.accept() => match item { Some(incoming) => incoming, None => break },
        };
        if sessions.len() >= 16 { continue; }
        let sh = sh.clone();
        sessions.spawn(async move {
            if let Ok(Ok(conn)) = timeout(DIAL, async { incoming.await }).await {
                answer(sh, conn).await;
            }
        });
    }
}

async fn answer(sh: Arc<Shared>, conn: Connection) {
    let who = conn.remote_id();
    let Ok(waiting) = sh.door.try_acquire() else { return conn.close(FULL.into(), b"busy") };
    let Ok(Ok((send, mut recv))) = timeout(STEP, conn.accept_bi()).await else { return };
    let said = timeout(STEP, read(&mut recv, 64)).await;
    if !matches!((said, proof(&conn, &sh.me)), (Ok(Ok(a)), Some(b)) if ct_eq(a.as_bytes(), b.as_bytes())) {
        return conn.close(WRONG.into(), b"code");
    }
    drop(waiting);
    let called = sh.far.as_ref().map(|f| f.public());
    let mut pinned = sh.friend.lock().await;
    let known = *pinned;
    if called != Some(who) && known.or(called).is_some_and(|f| f != who) {
        sh.news(format!("{{\"stranger\":\"{who}\"}}"));
        return conn.close(STRANGER.into(), b"stranger");
    }
    {
        let link = sh.link.lock().await;
        if let Some(l) = link.as_ref() {
            if l.conn.remote_id() != who && l.conn.close_reason().is_none() {
                return conn.close(FULL.into(), b"full");
            }
        } else if called == Some(who) && sh.me.public().as_bytes() > who.as_bytes() {
            return conn.close(TIE.into(), b"tie");
        }
    }
    if known != Some(who) {
        *pinned = Some(who);
        sh.news(format!("{{\"friend\":\"{who}\"}}"));
    }
    drop(pinned);
    talk(sh, conn, send, recv, "host").await;
}

/// There is no word of where the other one is: not running, or it could not say so.
fn nobody(why: &str) -> bool {
    why.contains("NoAddress") || why.contains("No addressing information")
}

async fn call(ep: Endpoint, sh: Arc<Shared>, to: EndpointAddr) {
    let mut wait = 1;
    loop {
        while sh.link.lock().await.is_some() {
            let _ = timeout(Duration::from_secs(3), sh.freed.notified()).await;
            wait = 1;
        }
        let before = sh.turn.load(std::sync::atomic::Ordering::SeqCst);
        match timeout(DIAL, ep.connect(to.clone(), ALPN)).await {
            Ok(Ok(conn)) => {
                let word = sh.far.as_ref().and_then(|f| proof(&conn, f)).unwrap_or_default();
                if let Ok((mut send, recv)) = conn.open_bi().await {
                    if write(&mut send, &word).await.is_ok() {
                        let c = conn.clone();
                        talk(sh.clone(), conn, send, recv, "guest").await;
                        if let Some(iroh::endpoint::ConnectionError::ApplicationClosed(f)) = c.close_reason() {
                            if f.error_code == FULL.into() {
                                sh.news("{\"full\":true}".into());
                                return;
                            }
                            if f.error_code == STRANGER.into() {
                                sh.news("{\"asked\":true}".into());
                            }
                        }
                    }
                }
            }
            Ok(Err(e)) if format!("{e:?}").contains("known protocol") => sh.news("{\"old\":true}".into()),
            Ok(Err(e)) if nobody(&format!("{e:?} {e:#}")) => sh.news("{\"nobody\":true}".into()),
            _ => sh.news("{\"missed\":true}".into()),
        }
        // Successful outgoing calls stay inside talk() until the link drops,
        // so the incoming-link check above alone cannot reset the backoff.
        if sh.turn.load(std::sync::atomic::Ordering::SeqCst) != before {
            wait = 1;
        }
        sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(5);
    }
}

async fn write(send: &mut SendStream, text: &str) -> Result<(), ()> {
    let b = text.as_bytes();
    let mut frame = Vec::with_capacity(b.len() + 4);
    frame.extend_from_slice(&(b.len() as u32).to_be_bytes());
    frame.extend_from_slice(b);
    send.write_all(&frame).await.map_err(|_| ())
}

async fn read(recv: &mut RecvStream, most: usize) -> Result<String, ()> {
    let mut head = [0u8; 4];
    recv.read_exact(&mut head).await.map_err(|_| ())?;
    let n = u32::from_be_bytes(head) as usize;
    if n > most {
        return Err(());
    }
    let mut body = vec![0u8; n];
    recv.read_exact(&mut body).await.map_err(|_| ())?;
    String::from_utf8(body).map_err(|_| ())
}

async fn talk(sh: Arc<Shared>, conn: Connection, mut send: SendStream, mut recv: RecvStream, role: &str) {
    if role == "guest" {
        match timeout(DIAL, read(&mut recv, 64)).await {
            Ok(Ok(_)) => {}
            _ => return,
        }
    } else if write(&mut send, "h").await.is_err() {
        return;
    }
    let (out, quick) = (Arc::new(Outbox::default()), Arc::new(Outbox::default()));
    let mut link = sh.link.lock().await;
    let turn = sh.turn.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let peer_id = conn.remote_id().to_string();
    if let Some(old) = link.replace(Link { conn: conn.clone(), peer_id: peer_id.clone(), out: out.clone(), quick: quick.clone(), turn }) {
        old.conn.close(0u32.into(), b"again");
    }
    // Local IPC only. Both roles need the authenticated peer for offline mail.
    sh.news(format!("{{\"up\":true,\"role\":\"{role}\",\"peerId\":\"{peer_id}\"}}"));
    drop(link);

    // Dropping a JoinHandle detaches its task. Keep all workers scoped to this
    // session, including the datagram sender which may be waiting indefinitely.
    let mut workers = JoinSet::new();
    {
        let out = out.clone();
        workers.spawn(async move {
            loop {
                let sent = match out.next().await {
                    Some(text) => write(&mut send, &text).await,
                    None => match timeout(BEAT, out.more.notified()).await {
                        Ok(_) => Ok(()),
                        Err(_) => write(&mut send, "h").await,
                    },
                };
                if sent.is_err() {
                    break;
                }
            }
        });
    }
    {
        let conn = conn.clone();
        workers.spawn(async move {
            let mut n = 0u8;
            loop {
                let Some(text) = quick.next().await else {
                    quick.more.notified().await;
                    continue;
                };
                n = n.wrapping_add(1);
                for packet in cut(&text, conn.max_datagram_size().unwrap_or(0), n) {
                    let _ = conn.send_datagram_wait(packet.into()).await;
                }
                if quick.list.lock().await.is_empty() && narrow(&conn) {
                    sleep(Duration::from_millis(25)).await;
                }
            }
        });
    }
    {
        let (sh, conn) = (sh.clone(), conn.clone());
        workers.spawn(async move {
            let mut parts = Parts::default();
            while let Ok(b) = conn.read_datagram().await {
                if let Some(text) = parts.add(&b) {
                    if !sh.emit_current(turn, format!("m{text}")).await { break; }
                }
            }
        });
    }
    {
        let (sh, conn) = (sh.clone(), conn.clone());
        workers.spawn(async move {
            let (mut roads, mut last) = (conn.paths_stream(), None);
            loop {
                let report = conn.paths().iter().find(|p| p.is_selected()).map(|p| {
                    last = Some(p.id());
                    format!("n{{\"by\":\"{}\",\"ms\":{}}}", road(p.remote_addr(), &sh.side), p.rtt().as_millis())
                });
                if let Some(report) = report {
                    if !sh.emit_current(turn, report).await { break; }
                }
                tokio::select! {
                    another = roads.wait_any(|p| p.is_selected() && Some(p.id()) != last) => if another.is_none() { break },
                    _ = sleep(BEAT) => {}
                }
            }
        });
    }
    while let Ok(Ok(text)) = timeout(SILENCE, read(&mut recv, MAX_FRAME)).await {
        if text != "h" && !sh.emit_current(turn, format!("m{text}")).await {
            break;
        }
    }
    workers.shutdown().await;
    conn.close(0u32.into(), b"end");
    let mut link = sh.link.lock().await;
    if link.as_ref().is_some_and(|l| l.turn == turn) {
        *link = None;
        sh.news("{\"up\":false}".into());
        sh.freed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::endpoint::ConnectionError;
    use tauri::ipc::InvokeResponseBody;
    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

    async fn program(code: &str, far: Option<&str>, friend: Option<EndpointId>) -> (Endpoint, Arc<Shared>, UnboundedReceiver<String>) {
        let me = identity(code);
        let ep = bare(me.clone(), ALPN).await;
        let (tx, rx) = unbounded_channel();
        let page = Channel::new(move |b| {
            if let InvokeResponseBody::Json(t) = b {
                let _ = tx.send(serde_json::from_str(&t).unwrap());
            }
            Ok(())
        });
        let sh = Arc::new(Shared { page, link: Mutex::new(None), freed: Notify::new(), turn: Default::default(), far: far.map(identity), me, friend: Mutex::new(friend), door: Semaphore::new(4), side: vec![] });
        tokio::spawn(listen(ep.clone(), sh.clone()));
        (ep, sh, rx)
    }
    async fn bare(key: SecretKey, alpn: &[u8]) -> Endpoint {
        Endpoint::builder(presets::N0).clear_address_lookup().relay_mode(RelayMode::Disabled).secret_key(key).alpns(vec![alpn.to_vec()]).bind_addr("127.0.0.1:0").unwrap().bind().await.unwrap()
    }
    fn place(ep: &Endpoint) -> EndpointAddr {
        ep.bound_sockets().into_iter().filter(|a| a.is_ipv4()).fold(EndpointAddr::new(ep.id()), |a, s| a.with_ip_addr(s))
    }
    async fn wait(rx: &mut UnboundedReceiver<String>, what: &str) -> String {
        timeout(Duration::from_secs(8), async {
            loop {
                let t = rx.recv().await.unwrap();
                if t.contains(what) {
                    return t;
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("never heard {what}"))
    }
    fn code_of(e: ConnectionError) -> u64 {
        match e {
            ConnectionError::ApplicationClosed(f) => f.error_code.into_inner(),
            e => panic!("{e}"),
        }
    }
    const HOME: &str = "ABCDEFGHJKLM";
    const LOVE: &str = "MNPQRSTUVWXY";

    async fn paired(rx: &mut UnboundedReceiver<String>, role: &str, peer: EndpointId) {
        let up = wait(rx, "\"up\":true").await;
        let event: serde_json::Value = serde_json::from_str(up.strip_prefix('n').unwrap()).unwrap();
        assert_eq!(event["role"], role);
        assert_eq!(event["peerId"], peer.to_string());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_right_one_gets_in_and_everything_arrives() {
        let (a, ash, mut at_a) = program(HOME, None, None).await;
        let (b, bsh, mut at_b) = program(LOVE, Some(HOME), None).await;
        tokio::spawn(call(b.clone(), bsh.clone(), place(&a)));
        assert!(wait(&mut at_a, "friend").await.contains(&b.id().to_string()));
        paired(&mut at_a, "host", b.id()).await;
        paired(&mut at_b, "guest", a.id()).await;
        let (na, nb) = (Net { shared: ash, endpoint: a, tasks: vec![] }, Net { shared: bsh, endpoint: b, tasks: vec![] });
        for (n, rx, peer) in [(&na, &mut at_b, nb.endpoint.id()), (&nb, &mut at_a, na.endpoint.id())] {
            assert!(n.send("wrong peer".into(), &n.endpoint.id().to_string()).await.is_err());
            for text in ["{\"t\":\"p\",\"x\":1}".to_string(), "{\"t\":\"name\",\"n\":\"猫\"}".into(), format!("{{\"t\":\"w\",\"long\":\"{}\"}}", "x".repeat(5000))] {
                n.send(text.clone(), &peer.to_string()).await.unwrap();
                assert_eq!(wait(rx, &text[..12]).await, format!("m{text}"));
            }
        }
        let peer = nb.endpoint.id().to_string();
        nb.stop().await;
        wait(&mut at_a, "\"up\":false").await;
        assert!(na.send("offline".into(), &peer).await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn interrupted_session_reconnects_and_delivers_to_the_same_peer() {
        let (a, ash, mut at_a) = program(HOME, None, None).await;
        let (b, bsh, mut at_b) = program(LOVE, Some(HOME), None).await;
        let dial = tokio::spawn(call(b.clone(), bsh.clone(), place(&a)));
        paired(&mut at_a, "host", b.id()).await;
        paired(&mut at_b, "guest", a.id()).await;
        let old_turn = ash.link.lock().await.as_ref().unwrap().turn;
        ash.link.lock().await.as_ref().unwrap().conn.close(0u32.into(), b"interrupted");
        wait(&mut at_a, "\"up\":false").await;
        wait(&mut at_b, "\"up\":false").await;
        paired(&mut at_a, "host", b.id()).await;
        paired(&mut at_b, "guest", a.id()).await;
        assert!(!ash.emit_current(old_turn, "m{}".into()).await);
        let nb = Net { shared: bsh, endpoint: b, tasks: vec![dial] };
        let note = r#"{"t":"later","kind":"paper","text":"回来了"}"#;
        nb.send(note.into(), &a.id().to_string()).await.unwrap();
        assert_eq!(wait(&mut at_a, "回来了").await, format!("m{note}"));
        nb.stop().await;
        wait(&mut at_a, "\"up\":false").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn whoever_does_not_know_the_code_is_shown_the_door() {
        let (a, ash, mut at_a) = program(HOME, None, None).await;
        let (friend, _, _) = program(LOVE, Some(HOME), None).await;
        let old = proof(&friend.connect(place(&a), ALPN).await.unwrap(), &identity(HOME)).unwrap();
        for word in ["h".to_string(), "0".repeat(64), old, "x".repeat(4000)] {
            let ep = bare(SecretKey::generate(), ALPN).await;
            let conn = ep.connect(place(&a), ALPN).await.unwrap();
            let (mut send, _recv) = conn.open_bi().await.unwrap();
            write(&mut send, &word).await.unwrap();
            let _ = write(&mut send, "{\"t\":\"name\",\"n\":\"hi\"}");
            assert_eq!(code_of(timeout(Duration::from_secs(8), conn.closed()).await.unwrap()), WRONG as u64);
        }
        assert!(ash.link.lock().await.is_none());
        while let Ok(t) = at_a.try_recv() {
            assert!(!t.starts_with('m') && !t.contains("up"), "{t}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_second_person_with_the_code_has_to_be_let_in() {
        let friend = identity(LOVE).public();
        let (a, _ash, mut at_a) = program(HOME, None, Some(friend)).await;
        let (c, csh, mut at_c) = program("234567892345", Some(HOME), None).await;
        tokio::spawn(call(c.clone(), csh, place(&a)));
        assert!(wait(&mut at_a, "stranger").await.contains(&c.id().to_string()));
        wait(&mut at_c, "asked").await;
        let (b, bsh, _at_b) = program(LOVE, Some(HOME), None).await;
        tokio::spawn(call(b, bsh, place(&a)));
        wait(&mut at_a, "\"up\":true").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn starts_from_the_chosen_card() {
        let one = Ipv4Addr::LOCALHOST;
        let port = std::net::UdpSocket::bind((one, 0)).unwrap().local_addr().unwrap().port();
        let seen: std::net::SocketAddr = "203.0.113.2:4000".parse().unwrap();
        let six = std::net::Ipv6Addr::LOCALHOST;
        let w = Way { card: one, six: Some(six), port, seen: vec![seen], side: vec![(Ipv4Addr::new(127, 0, 0, 2), 24), (Ipv4Addr::new(127, 0, 1, 3), 24)] };
        let b = Endpoint::builder(presets::N0).clear_address_lookup().relay_mode(RelayMode::Disabled);
        let ep = by_way(b, &w).unwrap().bind().await.unwrap();
        let here = ep.bound_sockets();
        assert!(here.contains(&(one, port).into()) && here.contains(&(six, port).into()) && !here.iter().any(|a| a.ip().is_unspecified()), "{here:?}");
        assert!(ep.addr().ip_addrs().any(|a| *a == seen));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_the_latest_goes_out_and_a_large_one_in_parts() {
        let (out, long) = (Outbox::default(), "长".repeat(900));
        for i in 0..50 {
            out.push(format!("{{\"t\":\"w\",\"n\":{i},\"s\":\"{long}\"}}")).await;
            out.push(format!("{{\"t\":\"p\",\"n\":{i}}}")).await;
        }
        let (w, p) = (out.next().await.unwrap(), out.next().await.unwrap());
        assert!(w.contains("\"n\":49") && p.contains("\"n\":49") && out.next().await.is_none());
        let (mut parts, w1, w2) = (Parts::default(), cut(&w, 1162, 7).collect::<Vec<_>>(), cut(&w, 1162, 8).collect::<Vec<_>>());
        assert!(w1.len() == 3 && w1.iter().all(|b| b.len() <= 1162));
        assert!(parts.add(&w1[0]).is_none() && parts.add(&w1[2]).is_none());
        assert!(parts.add(&w2[1]).is_none() && parts.add(&w2[2]).is_none());
        let mouse = cut(&p, 1162, 9).next().unwrap();
        assert_eq!(parts.add(&mouse), Some(p));
        assert_eq!(parts.add(&w2[0]), Some(w));
    }

    #[tokio::test]
    async fn outbox_and_parts_enforce_bounds() {
        let out = Outbox::default();
        for i in 0..300 {
            out.push(format!("{{\"t\":\"act\",\"n\":{i}}}")).await;
        }
        let first = out.next().await.unwrap();
        assert!(first.contains("\"n\":44"), "{first}");
        let mut count = 1;
        while out.next().await.is_some() {
            count += 1;
        }
        assert_eq!(count, MAX_OUTBOX);

        let mut parts = Parts::default();
        assert!(parts.add(&[1, 0, 0, b'a']).is_none());
        assert!(parts.add(&[1, 0, 65, b'a']).is_none());
        assert!(parts.add(&[1, 2, 2, b'a']).is_none());
        let big = vec![b'a'; 20_000];
        let mut p0 = vec![2, 0, 4];
        p0.extend_from_slice(&big);
        assert!(parts.add(&p0).is_none());
        for i in 1..4u8 {
            let mut pi = vec![2, i, 4];
            pi.extend_from_slice(&big);
            assert!(parts.add(&pi).is_none());
        }
        assert!(ct_eq(b"abcdef", b"abcdef") && !ct_eq(b"abcdef", b"abcdeg") && !ct_eq(b"abc", b"abcd"));
    }

    #[test]
    fn names_the_road() {
        let side = [(Ipv4Addr::new(100, 101, 2, 3), 10), (Ipv4Addr::new(10, 147, 17, 5), 24)];
        for (to, what) in [("100.88.1.1:1", "tail"), ("10.147.17.9:1", "side"), ("10.147.18.9:1", "near"), ("203.0.113.2:1", "direct"), ("[2001:db8::1]:1", "direct")] {
            assert_eq!(road(&TransportAddr::Ip(to.parse().unwrap()), &side), what);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn another_version_is_told_apart() {
        let old = bare(identity(HOME), b"duo-cats/1").await;
        let there = place(&old);
        tokio::spawn(async move { while let Some(i) = old.accept().await { let _ = i.await; } });
        let (b, bsh, mut at_b) = program(LOVE, Some(HOME), None).await;
        tokio::spawn(call(b, bsh, there));
        wait(&mut at_b, "old").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn somebody_who_is_not_there_is_told_apart() {
        let me = bare(SecretKey::generate(), ALPN).await;
        let why = me.connect(EndpointAddr::from(SecretKey::generate().public()), ALPN).await.unwrap_err();
        assert!(nobody(&format!("{why:?} {why:#}")), "{why:?}");
    }
}

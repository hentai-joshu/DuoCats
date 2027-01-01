//! macOS desk. AppKit is sampled on the main thread, with no event tap, global
//! key monitor, accessibility client or screen capture. The WebView decides
//! which objects are interactive. Other clicks continue to the app underneath.
use std::{
    fs::{File, OpenOptions},
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering::Relaxed},
        mpsc::sync_channel,
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use objc2::{class, msg_send, runtime::AnyObject};
use objc2_foundation::{NSPoint, NSRect};
use tauri::{
    ipc::Channel,
    menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder},
    tray::TrayIconBuilder,
    AppHandle, Manager, WebviewWindow, Wry,
};

#[path = "desk_macos_watch.rs"]
mod watch;
#[path = "desk_macos_cursor.rs"]
mod cursor_hide;

const MODES: [&str; 3] = ["stay", "work", "away"];
const WORK: u8 = 1;
const AWAY: u8 = 2;
const HIT_TIMEOUT: Duration = Duration::from_secs(3);
const VOLUME_GAP: Duration = Duration::from_millis(120);

fn volume_ready(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|t| now.saturating_duration_since(t) >= VOLUME_GAP)
}

// Quartz cursor hiding requires a foreground (active) app. Notify the page on
// transitions and re-sync on startup / refresh so it never assumes old state.
fn front_message(previous: Option<bool>, front: bool, force: bool) -> Option<&'static str> {
    if force || previous != Some(front) {
        Some(if front { "cursor:front" } else { "cursor:back" })
    } else {
        None
    }
}

// SAFETY: must be called on the AppKit main thread.
unsafe fn app_is_active() -> bool {
    let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
    !app.is_null() && msg_send![app, isActive]
}
static MODE: AtomicU8 = AtomicU8::new(0);
static ROAM: AtomicBool = AtomicBool::new(false);
static NEXT: AtomicBool = AtomicBool::new(false);
static REFRESH: AtomicBool = AtomicBool::new(true);
static PAGE: Mutex<Option<Channel<String>>> = Mutex::new(None);
static HIT: Mutex<Option<Instant>> = Mutex::new(None);

fn tell(text: impl Into<String>) {
    let page = PAGE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(page) = page {
        let _ = page.send(text.into());
    }
}

#[tauri::command]
pub fn desk(page: Channel<String>) {
    *PAGE.lock().unwrap_or_else(|e| e.into_inner()) = Some(page);
    REFRESH.store(true, Relaxed);
}

#[tauri::command]
pub fn feel(solid: bool, own: Option<[f64; 4]>) {
    // The Mac frontend includes the cat itself in `solid` when appropriate.
    // Keep the Windows IPC signature without maintaining two hit tests.
    let _ = own;
    *HIT.lock().unwrap_or_else(|e| e.into_inner()) = solid.then(Instant::now);
}

struct Marks([CheckMenuItem<Wry>; 3]);

#[tauri::command]
pub fn mode(app: AppHandle, mode: String) {
    let n = MODES.iter().position(|m| *m == mode).unwrap_or(0);
    MODE.store(n as u8, Relaxed);
    if n as u8 == AWAY {
        cursor_hide::restore();
    }
    if let Some(marks) = app.try_state::<Marks>() {
        for (i, mark) in marks.0.iter().enumerate() {
            let _ = mark.set_checked(i == n);
        }
    }
}

#[tauri::command]
pub fn focus(window: WebviewWindow, on: bool, take: bool) {
    // `on` alone is a hover. Only a deliberate click / opening the paper
    // editor is allowed to activate the application and start an IME session.
    if on && !take {
        return;
    }
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(raw) = w.ns_window() else { return };
        if raw.is_null() {
            return;
        }
        // SAFETY: Tauri owns this NSWindow for this synchronous main-thread call.
        unsafe {
            let ns = &*raw.cast::<AnyObject>();
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if on && MODE.load(Relaxed) != AWAY {
                let _ = w.set_focusable(true);
                let _: () = msg_send![app, activateIgnoringOtherApps: true];
                let _: () = msg_send![ns, makeKeyWindow];
                let _ = w.as_ref().set_focus();
            } else {
                let key: bool = msg_send![ns, isKeyWindow];
                let _ = w.set_focusable(false);
                if key {
                    let _: () = msg_send![ns, resignKeyWindow];
                    let _: () = msg_send![app, deactivate];
                }
            }
        }
    });
}

#[tauri::command]
pub fn roam(on: bool) {
    ROAM.store(on, Relaxed);
}

#[tauri::command]
pub fn tip(app: AppHandle, text: String) {
    if let Some(tray) = app.tray_by_id("cats") {
        let short: String = text.chars().take(120).collect();
        let _ = tray.set_tooltip(Some(short));
    }
}

#[tauri::command]
pub fn quit(app: AppHandle) {
    cursor_hide::halt();
    app.exit(0);
}

#[tauri::command]
pub fn cursor(active: bool) -> bool {
    cursor_hide::request(active)
}

pub fn already_running() -> bool {
    // A normal Finder launch is single-instance already. This also protects
    // against duplicate command-line launches. The OS drops the lock on exit.
    static INSTANCE: OnceLock<File> = OnceLock::new();
    let path = std::env::temp_dir().join("io.github.duocats.mac.lock");
    let Ok(f) = OpenOptions::new().write(true).create(true).truncate(false).open(path) else {
        return false;
    };
    match f.try_lock() {
        Ok(()) => INSTANCE.set(f).is_err(),
        Err(std::fs::TryLockError::WouldBlock) => true,
        Err(_) => false,
    }
}

fn contains(r: NSRect, p: NSPoint) -> bool {
    p.x >= r.origin.x && p.y >= r.origin.y && p.x < r.origin.x + r.size.width && p.y < r.origin.y + r.size.height
}

fn on_screen(p: NSPoint) -> bool {
    // SAFETY: Read-only screen list on the AppKit main thread.
    unsafe {
        let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
        if screens.is_null() {
            return false;
        }
        let count: usize = msg_send![screens, count];
        for i in 0..count {
            let screen: *mut AnyObject = msg_send![screens, objectAtIndex: i];
            let bounds: NSRect = msg_send![screen, frame];
            if contains(bounds, p) {
                return true;
            }
        }
        false
    }
}

fn pixels(r: NSRect, p: NSPoint, scale: f64) -> (i64, i64) {
    // AppKit coordinates have a bottom-left origin and are in points. JS
    // divides by devicePixelRatio, so scale locally, after changing origins.
    let x = (p.x - r.origin.x) * scale;
    let y = (r.origin.y + r.size.height - p.y) * scale;
    (x.round() as i64, y.round() as i64)
}

fn interactive(hit: Option<Instant>, now: Instant) -> bool {
    // The frontend renews a solid hit while the mouse remains on an object.
    // A stalled / reloading WebView must never permanently obstruct the desktop.
    hit.is_some_and(|t| now.saturating_duration_since(t) < HIT_TIMEOUT)
}

#[derive(Default)]
struct Buttons {
    last: usize,
    down_outside_webview: bool,
}
impl Buttons {
    fn update(&mut self, buttons: usize, pass_through: bool, mut send: impl FnMut(&'static str)) {
        let pressed = buttons & !self.last;
        self.last = buttons;
        if self.down_outside_webview && buttons & 1 == 0 {
            self.down_outside_webview = false;
            send("u0");
        }
        if pass_through {
            if pressed & 1 != 0 {
                self.down_outside_webview = true;
                send("b0");
            }
            if pressed & 2 != 0 {
                send("b2");
            }
        }
    }
}

#[derive(Default)]
struct Desktop {
    mode: Option<u8>,
    last: Option<(i64, i64)>,
    active: Option<Instant>,
    layout: Option<Instant>,
    outside: Option<Instant>,
    watching: bool,
    last_volume: Option<Instant>,
    buttons: Buttons,
    front: Option<bool>,
}

impl Desktop {
    // SAFETY: ns is the live Tauri NSWindow on the AppKit main thread.
    // Screen rectangles are copied before the autorelease pool can drain.
    unsafe fn place(&mut self, ns: &AnyObject, pos: NSPoint, frame: NSRect, first: bool, next: bool, follow: bool) {
        let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
        let count: usize = msg_send![screens, count];
        if count == 0 {
            return;
        }
        let middle = NSPoint::new(frame.origin.x + frame.size.width / 2.0, frame.origin.y + frame.size.height / 2.0);
        let mut here = None;
        let mut there = None;
        for i in 0..count {
            let screen: *mut AnyObject = msg_send![screens, objectAtIndex: i];
            let bounds: NSRect = msg_send![screen, frame];
            if contains(bounds, middle) {
                here = Some(i);
            }
            if contains(bounds, pos) {
                there = Some(i);
            }
        }
        let index = if next {
            (here.unwrap_or(0) + 1) % count
        } else if first || follow {
            there.or(here).unwrap_or(0)
        } else {
            here.or(there).unwrap_or(0)
        };
        let screen: *mut AnyObject = msg_send![screens, objectAtIndex: index];
        let area: NSRect = msg_send![screen, visibleFrame];
        if area != frame && area.size.width > 0.0 && area.size.height > 0.0 {
            let _: () = msg_send![ns, setFrame: area, display: true];
            self.last = None;
        }
    }

    // SAFETY: invoked from setup or run_on_main_thread with the current window.
    unsafe fn tick(&mut self, ns: &AnyObject) -> Duration {
        let now = Instant::now();
        let mode = MODE.load(Relaxed);
        let first = self.mode.is_none();
        let change = self.mode != Some(mode);
        let resume = self.mode == Some(AWAY) && mode != AWAY;
        self.mode = Some(mode);
        let refresh = REFRESH.swap(false, Relaxed);
        // SAFETY: tick runs via run_on_main_thread / setup on the main thread.
        let front = unsafe { app_is_active() };
        if let Some(msg) = front_message(self.front, front, first || refresh) {
            tell(msg);
        }
        self.front = Some(front);
        if mode == AWAY {
            cursor_hide::update(false);
            if self.watching {
                watch::stop();
                self.watching = false;
            }
            self.last_volume = None;
            if change {
                let _: () = msg_send![ns, setIgnoresMouseEvents: true];
                let _: () = msg_send![ns, orderOut: std::ptr::null::<AnyObject>()];
                self.buttons = Buttons::default();
                self.last = None;
                self.outside = None;
                *HIT.lock().unwrap_or_else(|e| e.into_inner()) = None;
                tell("hide");
            }
            return Duration::from_millis(150);
        }
        if !self.watching {
            watch::start();
            self.watching = true;
            self.last_volume = None;
        }
        if change {
            // CanJoinAllSpaces, Transient, IgnoresCycle. Only Stay opts in
            // to appearing alongside other applications in full screen.
            let behavior: usize = 1 | (1 << 3) | (1 << 6) | if mode == WORK { 1 << 9 } else { 1 << 8 };
            let _: () = msg_send![ns, setCollectionBehavior: behavior];
        }
        let pos: NSPoint = msg_send![class!(NSEvent), mouseLocation];
        let buttons: usize = msg_send![class!(NSEvent), pressedMouseButtons];
        let mut frame: NSRect = msg_send![ns, frame];
        let follow = if ROAM.load(Relaxed) && !contains(frame, pos) && buttons == 0 {
            now.duration_since(*self.outside.get_or_insert(now)) > Duration::from_millis(600)
        } else {
            self.outside = None;
            false
        };
        let next = NEXT.swap(false, Relaxed);
        if change || next || follow || self.layout.is_none_or(|t| now.duration_since(t) >= Duration::from_secs(1)) {
            self.layout = Some(now);
            self.place(ns, pos, frame, first, next, follow);
            frame = msg_send![ns, frame];
            if next || follow {
                self.outside = None;
            }
        }
        let scale: f64 = msg_send![ns, backingScaleFactor];
        let xy = pixels(frame, pos, scale);
        if refresh || self.last != Some(xy) {
            self.last = Some(xy);
            self.active = Some(now);
            tell(format!("c{} {}", xy.0, xy.1));
        }
        let hit = *HIT.lock().unwrap_or_else(|e| e.into_inner());
        let ignores: bool = msg_send![ns, ignoresMouseEvents];
        if first || resume {
            self.buttons.last = buttons;
        }
        self.buttons.update(buttons, ignores && contains(frame, pos), tell);
        let pass = !interactive(hit, now);
        if ignores != pass {
            let _: () = msg_send![ns, setIgnoresMouseEvents: pass];
        }
        let open = pass && contains(frame, pos);
        watch::set_open(open);
        if open {
            if watch::take_middle() {
                tell("b1");
            }
            if let Some(delta) = watch::take_wheel() {
                tell(format!("w{delta}"));
            }
        }
        watch::poll_audio();
        if watch::volume_pending() && volume_ready(self.last_volume, now) && watch::take_volume() {
            self.last_volume = Some(now);
            tell("volume");
        }
        if first || resume {
            let _: () = msg_send![ns, orderFrontRegardless];
            if resume {
                tell("back");
            }
        }
        let visible: bool = msg_send![ns, isVisible];
        let on_space: bool = msg_send![ns, isOnActiveSpace];
        let mini: bool = msg_send![ns, isMiniaturized];
        let occlusion: usize = msg_send![ns, occlusionState];
        cursor_hide::update(
            front
                && visible
                && on_space
                && !mini
                && occlusion & (1 << 1) != 0
                && contains(frame, pos)
                && on_screen(pos),
        );
        let moving = self.active.is_some_and(|t| now.duration_since(t) < Duration::from_secs(2));
        Duration::from_millis(if moving || buttons != 0 || !pass { 16 } else { 40 })
    }
}

fn sample(w: &WebviewWindow, desktop: &mut Desktop) -> Option<Duration> {
    let raw = w.ns_window().ok()?;
    if raw.is_null() {
        return None;
    }
    // SAFETY: The window handle never crosses a thread or outlives this tick.
    Some(unsafe { desktop.tick(&*raw.cast::<AnyObject>()) })
}

pub fn start(app: &AppHandle, window: &WebviewWindow, aside: bool) -> tauri::Result<()> {
    window.set_ignore_cursor_events(true)?;
    if aside {
        return Ok(());
    }
    let cleanup = tauri::plugin::Builder::<Wry>::new("duocats-mac-watch")
        .on_event(|_, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                cursor_hide::restore();
            }
            if matches!(event, tauri::RunEvent::Exit) {
                cursor_hide::halt();
                watch::stop();
            }
        })
        .on_drop(|_| {
            cursor_hide::halt();
            watch::stop();
        })
        .build();
    app.plugin(cleanup)?;
    let mark = |id: &str, title: &str| CheckMenuItemBuilder::with_id(id, title).build(app);
    let marks = [mark("stay", "常驻")?, mark("work", "工作模式")?, mark("away", "隐藏")?];
    let menu = MenuBuilder::new(app)
        .text("menu", "小猫菜单")
        .text("pair", "配对")
        .text("set", "设置")
        .separator()
        .item(&marks[0])
        .item(&marks[1])
        .item(&marks[2])
        .separator()
        .text("screen", "换一块屏幕")
        .text("quit", "退出")
        .build()?;
    app.manage(Marks(marks));
    let mut tray = TrayIconBuilder::with_id("cats").tooltip("DuoCats 双猫").menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    } else {
        tray = tray.title("双猫");
    }
    tray.on_menu_event(|app, event| match event.id.as_ref() {
        "quit" => app.exit(0),
        "screen" => NEXT.store(true, Relaxed),
        id @ ("menu" | "pair" | "set" | "stay" | "work") => {
            // Wake the native window even if WebKit throttled the hidden page.
            // JS still owns the saved mode and handles the menu selection.
            let wake = if id == "work" { WORK } else { 0 };
            let _ = MODE.compare_exchange(AWAY, wake, Relaxed, Relaxed);
            tell(id);
        }
        "away" => tell("away"),
        _ => (),
    }).build(app)?;

    let mut desktop = Desktop::default();
    let mut delay = sample(window, &mut desktop).unwrap_or(Duration::from_millis(16));
    let window = window.clone();
    // Keep at most one tick in flight, even when an AppKit menu or alert runs
    // a nested event loop. The worker never accesses Cocoa directly.
    thread::Builder::new().name("duocats-pointer".into()).spawn(move || {
        let (tx, rx) = sync_channel(1);
        loop {
            thread::sleep(delay);
            let w = window.clone();
            let reply = tx.clone();
            if window.run_on_main_thread(move || {
                if let Some(next) = sample(&w, &mut desktop) {
                    let _ = reply.send(Some((desktop, next)));
                } else {
                    cursor_hide::restore();
                    let _ = reply.send(None);
                }
            }).is_err() {
                cursor_hide::restore();
                break;
            }
            let Ok(Some((state, next))) = rx.recv() else { break };
            desktop = state;
            delay = next;
        }
        cursor_hide::restore();
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_foundation::NSSize;

    #[test]
    fn scales_after_translating_the_screen_origin() {
        let frame = NSRect::new(NSPoint::new(-1512., 100.), NSSize::new(1512., 902.));
        assert_eq!(pixels(frame, NSPoint::new(-1512., 1002.), 2.), (0, 0));
        assert_eq!(pixels(frame, NSPoint::new(-1450., 988.), 2.), (124, 28));
        assert_eq!(pixels(frame, NSPoint::new(-1450., 988.), 1.), (62, 14));
        assert!(!contains(frame, NSPoint::new(0., 500.)));
        assert!(contains(frame, NSPoint::new(-1512., 500.)));
    }

    #[test]
    fn a_stale_webview_releases_the_desktop() {
        let now = Instant::now();
        assert!(!interactive(None, now));
        assert!(interactive(Some(now), now + Duration::from_secs(1)));
        assert!(!interactive(Some(now), now + HIT_TIMEOUT));
    }

    #[test]
    fn pass_through_click_is_observed_once_and_releases_across_boundaries() {
        let mut b = Buttons::default();
        let mut events = vec![];
        for (buttons, pass) in [(1, true), (1, true), (0, false), (2, false), (2, true), (0, true), (2, true)] {
            b.update(buttons, pass, |e| events.push(e));
        }
        assert_eq!(events, ["b0", "u0", "b2"]);
    }

    #[test]
    fn volume_events_are_gated() {
        let t = Instant::now();
        assert!(volume_ready(None, t));
        assert!(!volume_ready(Some(t), t + VOLUME_GAP - Duration::from_millis(1)));
        assert!(volume_ready(Some(t), t + VOLUME_GAP));
    }

    #[test]
    fn foreground_notifications_fire_on_change_and_force_sync_only() {
        assert_eq!(front_message(None, true, false), Some("cursor:front"));
        assert_eq!(front_message(None, false, false), Some("cursor:back"));
        assert_eq!(front_message(Some(true), true, false), None);
        assert_eq!(front_message(Some(false), false, false), None);
        assert_eq!(front_message(Some(true), false, false), Some("cursor:back"));
        assert_eq!(front_message(Some(false), true, false), Some("cursor:front"));
        assert_eq!(front_message(Some(true), true, true), Some("cursor:front"));
        assert_eq!(front_message(Some(false), false, true), Some("cursor:back"));
    }
}

use std::{
    sync::{
        atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU8, Ordering::Relaxed},
        mpsc::{channel, Receiver, Sender},
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use tauri::{
    ipc::Channel,
    menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow, Wry,
};
use windows::{
    core::{w, BOOL},
    Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, HDC, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST},
        System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
        UI::{
            Input::KeyboardAndMouse::*,
            Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN},
            WindowsAndMessaging::*,
        },
    },
};

use crate::habit::{Taps, Writing};

static WINDOW: AtomicIsize = AtomicIsize::new(0);
static SOLID: AtomicBool = AtomicBool::new(false);
static OWN: Mutex<Option<Cat>> = Mutex::new(None);
static EATEN: AtomicBool = AtomicBool::new(false);
static LEFT: AtomicBool = AtomicBool::new(false);
static MIDDLE: AtomicBool = AtomicBool::new(false);
static MODE: AtomicU8 = AtomicU8::new(0);
static LOOK_NOW: AtomicBool = AtomicBool::new(false);
static HEARD_AT: AtomicU32 = AtomicU32::new(0);
static KEYS: AtomicBool = AtomicBool::new(false);
static BEFORE: AtomicIsize = AtomicIsize::new(0);
static ROAM: AtomicBool = AtomicBool::new(false);
static NEWS: OnceLock<Sender<String>> = OnceLock::new();
const MODES: [&str; 3] = ["stay", "work", "away"];
static PAGE: Mutex<Option<Channel<String>>> = Mutex::new(None);

#[derive(Clone, Copy)]
struct Cat {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}
impl Cat {
    fn has(&self, p: POINT) -> bool {
        if self.w <= 0.0 || self.h <= 0.0 {
            return false;
        }
        ((p.x as f64 - self.x) / self.w).powi(2) + ((p.y as f64 - self.y) / self.h).powi(2) < 1.0
    }
}
fn hwnd() -> HWND {
    HWND(WINDOW.load(Relaxed) as *mut _)
}
fn tell(text: impl Into<String>) {
    if let Some(page) = PAGE.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = page.send(text.into());
    }
}
fn post(text: impl Into<String>) {
    if let Some(news) = NEWS.get() {
        let _ = news.send(text.into());
    }
}

fn style(solid: bool, typing: bool) {
    let h = hwnd();
    if h.0.is_null() {
        return;
    }
    unsafe {
        let was = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let mut now = WINDOW_EX_STYLE(was as u32) & !(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_LAYERED;
        if !solid {
            now |= WS_EX_TRANSPARENT;
        }
        if !typing {
            now |= WS_EX_NOACTIVATE;
        }
        if now.0 as isize != was {
            SetWindowLongPtrW(h, GWL_EXSTYLE, now.0 as isize);
        }
    }
}

fn work_area(at: POINT) -> RECT {
    unsafe { area_of(MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST)) }
}
unsafe fn area_of(m: HMONITOR) -> RECT {
    let mut i = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = GetMonitorInfoW(m, &mut i);
    if i.rcWork == i.rcMonitor {
        i.rcWork.bottom -= 2;
    }
    i.rcWork
}
fn place(r: RECT) {
    unsafe {
        let _ = SetWindowPos(hwnd(), Some(HWND_TOPMOST), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE);
    }
}
fn sunk(h: HWND) -> Option<HWND> {
    unsafe {
        let topmost = |h: HWND| GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0;
        if !topmost(h) {
            return Some(h);
        }
        let mut above = h;
        for _ in 0..2000 {
            match GetWindow(above, GW_HWNDPREV) {
                Ok(w) if !w.is_invalid() => above = w,
                _ => return None,
            }
            if !topmost(above) && IsWindowVisible(above).as_bool() {
                return Some(above);
            }
        }
        None
    }
}
fn raise(h: HWND) {
    for to in [HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST] {
        unsafe {
            let _ = SetWindowPos(h, Some(to), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}
fn lies() -> RECT {
    let mut r = RECT::default();
    unsafe {
        let _ = GetWindowRect(hwnd(), &mut r);
    }
    r
}
const fn middle(r: &RECT) -> POINT {
    POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
}
fn next_screen() {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        (*(list.0 as *mut Vec<RECT>)).push(area_of(m));
        true.into()
    }
    let mut all: Vec<RECT> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut all as *mut _ as isize));
    }
    if all.len() > 1 {
        let here = work_area(middle(&lies()));
        place(all[(all.iter().position(|r| *r == here).unwrap_or(0) + 1) % all.len()]);
        LOOK_NOW.store(true, Relaxed);
    }
}

unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        let e = &*(l.0 as *const MSLLHOOKSTRUCT);
        HEARD_AT.store(e.time, Relaxed);
        let solid = SOLID.load(Relaxed);
        match w.0 as u32 {
            WM_RBUTTONDOWN => {
                let ours = !solid && OWN.try_lock().ok().and_then(|g| *g).is_some_and(|c| c.has(e.pt));
                EATEN.store(ours, Relaxed);
                if ours {
                    post("menu");
                    return LRESULT(1);
                }
                if !solid {
                    post("b2");
                }
            }
            WM_RBUTTONUP if EATEN.swap(false, Relaxed) => return LRESULT(1),
            WM_LBUTTONDOWN if !solid => {
                post("b0");
                LEFT.store(true, Relaxed);
            }
            WM_LBUTTONUP if LEFT.swap(false, Relaxed) => post("u0"),
            WM_MBUTTONDOWN if !solid => {
                post("b1");
                MIDDLE.store(true, Relaxed);
            }
            WM_MBUTTONUP if MIDDLE.swap(false, Relaxed) => post("u1"),
            WM_MOUSEWHEEL if !solid => post(format!("w{}", (e.mouseData >> 16) as i16)),
            _ => {}
        }
    }
    CallNextHookEx(None, code, w, l)
}

struct Keys {
    alt: bool,
    eaten: bool,
    taps: Taps,
    writing: Writing,
    volume: u8,
}
const IDLE: Keys = Keys { alt: false, eaten: false, taps: Taps::new(), writing: Writing::new(), volume: 0 };
static TYPED: Mutex<Keys> = Mutex::new(IDLE);

unsafe extern "system" fn keyboard(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        let e = &*(l.0 as *const KBDLLHOOKSTRUCT);
        HEARD_AT.store(e.time, Relaxed);
        let (key, press) = (VIRTUAL_KEY(e.vkCode as u16), matches!(w.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN));
        if let Ok(mut k) = TYPED.try_lock() {
            let volume = match key {
                VK_VOLUME_MUTE => 1,
                VK_VOLUME_DOWN => 2,
                VK_VOLUME_UP => 4,
                _ => 0,
            };
            if volume != 0 {
                if press && k.volume & volume == 0 {
                    k.volume |= volume;
                    post("volume");
                } else if !press {
                    k.volume &= !volume;
                }
            } else if key == VK_RMENU || key == VK_MENU && e.flags.contains(LLKHF_EXTENDED) {
                let first = press && !k.alt;
                k.alt = press;
                if first {
                    k.eaten = k.taps.tap(e.time);
                    if k.eaten {
                        post("next");
                    }
                }
                if k.eaten {
                    k.eaten = press;
                    return LRESULT(1);
                }
            } else if press && !matches!(key, VK_CONTROL | VK_LCONTROL | VK_RCONTROL | VK_MENU | VK_LMENU | VK_SHIFT | VK_LSHIFT | VK_RSHIFT | VK_LWIN | VK_RWIN) {
                k.taps.other();
                let shortcut = [VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN].iter().any(|m| GetAsyncKeyState(m.0 as i32) < 0);
                post(if k.writing.key(e.time, shortcut) { "k" } else { "a" });
            }
        }
    }
    CallNextHookEx(None, code, w, l)
}
fn listen() {
    unsafe {
        let hook = || [SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), None, 0).ok(), SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), None, 0).ok()];
        let mut hooks = hook();
        SetTimer(None, 0, 2000, None);
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).0 > 0 {
            if m.message == WM_TIMER && last_input().wrapping_sub(HEARD_AT.load(Relaxed)) as i32 > 1500 {
                for h in hooks.into_iter().flatten() {
                    let _ = UnhookWindowsHookEx(h);
                }
                EATEN.store(false, Relaxed);
                *TYPED.lock().unwrap_or_else(|x| x.into_inner()) = IDLE;
                hooks = hook();
            }
        }
    }
}
fn full_screen() -> bool {
    matches!(unsafe { SHQueryUserNotificationState() }, Ok(QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE))
}
fn last_input() -> u32 {
    let mut i = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe {
        let _ = GetLastInputInfo(&mut i);
    }
    i.dwTime
}
/// The window under a held left button. Only its frame rectangle is read, never its title or contents.
struct Grip {
    window: HWND,
    at: RECT,
}
impl Grip {
    fn under(p: POINT) -> Option<Self> {
        let window = unsafe { GetAncestor(WindowFromPoint(p), GA_ROOT) };
        if window.is_invalid() || window == hwnd() {
            return None;
        }
        Self::frame(window).map(|at| Self { window, at })
    }
    fn frame(window: HWND) -> Option<RECT> {
        let mut r = RECT::default();
        unsafe { DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut r).cast(), size_of::<RECT>() as u32) }.ok().map(|_| r)
    }
    fn moved(&mut self) -> Option<RECT> {
        let r = Self::frame(self.window).filter(|r| *r != self.at)?;
        self.at = r;
        Some(r)
    }
}
fn watch(news: Receiver<String>) {
    let (mut at, mut moved, mut checked, mut gone) = (POINT::default(), Instant::now(), Instant::now(), false);
    let mut r = lies();
    let mut strayed: Option<Instant> = None;
    let (mut under, mut lifted) = (None, Instant::now());
    let (mut grip, mut gripped): (Option<Grip>, bool) = (None, false);
    let (mut up, mut up1) = (0, 0);
    loop {
        thread::sleep(Duration::from_millis(if moved.elapsed().as_secs() > 4 { 16 } else { 8 }));
        while let Ok(m) = news.try_recv() {
            tell(m);
        }
        let down = [VK_LBUTTON, VK_RBUTTON].iter().any(|b| unsafe { GetAsyncKeyState(b.0 as i32) } < 0);
        up = if LEFT.load(Relaxed) && !down { up + 1 } else { 0 };
        if up > 5 && LEFT.swap(false, Relaxed) {
            tell("u0");
        }
        up1 = if MIDDLE.load(Relaxed) && unsafe { GetAsyncKeyState(VK_MBUTTON.0 as i32) } >= 0 { up1 + 1 } else { 0 };
        if up1 > 5 && MIDDLE.swap(false, Relaxed) {
            tell("u1");
        }
        let mut p = POINT::default();
        let seen = unsafe { GetCursorPos(&mut p) }.is_ok();
        if seen && p != at {
            at = p;
            moved = Instant::now();
            tell(format!("c{} {}", p.x - r.left, p.y - r.top));
        }
        if LEFT.load(Relaxed) != gripped {
            gripped = !gripped;
            grip = if gripped && seen { Grip::under(p) } else { None };
        }
        if let Some(q) = grip.as_mut().and_then(Grip::moved) {
            tell(format!("f{} {} {} {}", q.left - r.left, q.top - r.top, q.right - r.left, q.bottom - r.top));
        }
        let there = p.x < r.left || p.x >= r.right || p.y < r.top || p.y >= r.bottom;
        if there && ROAM.load(Relaxed) && unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } >= 0 {
            if strayed.get_or_insert_with(Instant::now).elapsed().as_millis() > 600 {
                strayed = None;
                let to = work_area(p);
                if to != work_area(middle(&r)) {
                    place(to);
                    LOOK_NOW.store(true, Relaxed);
                }
            }
        } else {
            strayed = None;
        }
        if LOOK_NOW.swap(false, Relaxed) || checked.elapsed().as_millis() > 700 {
            checked = Instant::now();
            let mode = MODE.load(Relaxed);
            let hide = mode == 2 || mode == 1 && full_screen();
            if hide != gone {
                gone = hide;
                tell(if hide { "hide" } else { "back" });
                unsafe {
                    let _ = ShowWindow(hwnd(), if hide { SW_HIDE } else { SW_SHOWNOACTIVATE });
                }
            }
            let by = if gone { None } else { sunk(hwnd()).map(|w| w.0 as isize) };
            if by.is_some() && (by != under || lifted.elapsed().as_secs() > 20) {
                raise(hwnd());
                lifted = Instant::now();
            }
            under = by;
            let was = r;
            r = lies();
            let want = work_area(middle(&r));
            if want != r {
                place(want);
                r = want;
            }
            if r != was {
                at = POINT { x: i32::MIN, y: 0 };
            }
        }
    }
}

#[tauri::command]
pub fn desk(page: Channel<String>) {
    let (r, mut p) = (lies(), POINT::default());
    if unsafe { GetCursorPos(&mut p) }.is_ok() {
        let _ = page.send(format!("c{} {}", p.x - r.left, p.y - r.top));
    }
    *PAGE.lock().unwrap_or_else(|e| e.into_inner()) = Some(page);
}
#[tauri::command]
pub fn feel(solid: bool, own: Option<[f64; 4]>) {
    let r = lies();
    let valid = own.filter(|vals| vals.iter().all(|v| v.is_finite()) && vals[2] > 0.0 && vals[3] > 0.0);
    *OWN.lock().unwrap_or_else(|e| e.into_inner()) = valid.map(|[x, y, w, h]| Cat { x: x + r.left as f64, y: y + r.top as f64, w, h });
    if SOLID.swap(solid, Relaxed) != solid {
        style(solid, KEYS.load(Relaxed));
    }
}
#[tauri::command]
pub fn mode(app: AppHandle, mode: String) {
    let n = MODES.iter().position(|m| *m == mode).unwrap_or(0);
    MODE.store(n as u8, Relaxed);
    LOOK_NOW.store(true, Relaxed);
    if let Some(marks) = app.try_state::<Marks>() {
        for (i, m) in marks.0.iter().enumerate() {
            let _ = m.set_checked(i == n);
        }
    }
}
#[tauri::command]
pub fn focus(window: WebviewWindow, on: bool, take: bool) {
    unsafe {
        if KEYS.swap(on, Relaxed) != on {
            if !on && GetForegroundWindow() == hwnd() {
                let prev = HWND(BEFORE.load(Relaxed) as *mut _);
                if !prev.0.is_null() && IsWindow(Some(prev)).as_bool() {
                    let _ = SetForegroundWindow(prev);
                }
            }
            style(SOLID.load(Relaxed), on);
        }
        let front = GetForegroundWindow();
        if on && front != hwnd() {
            BEFORE.store(front.0 as isize, Relaxed);
        }
        if on && take && front != hwnd() {
            if !SetForegroundWindow(hwnd()).as_bool() {
                let _ = window.set_focus();
            }
            let _ = window.as_ref().set_focus();
        }
    }
}
#[tauri::command]
pub fn roam(on: bool) {
    ROAM.store(on, Relaxed);
}
/// Other windows own their cursor during click-through. Keep the system scheme
/// intact and tell the frontend to use its indicator-only fallback.
#[tauri::command]
pub fn cursor(active: bool) -> bool {
    let _ = active;
    false
}
#[tauri::command]
pub fn tip(app: AppHandle, text: String) {
    if let Some(t) = app.tray_by_id("cats") {
        let short: String = text.chars().take(120).collect();
        let _ = t.set_tooltip(Some(short));
    }
}
#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}

pub fn already_running() -> bool {
    unsafe {
        let Ok(call) = CreateEventW(None, false, false, w!("DuoCats.Call")) else { return false };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = SetEvent(call);
            return true;
        }
        let call = call.0 as isize;
        thread::spawn(move || loop {
            WaitForSingleObject(windows::Win32::Foundation::HANDLE(call as *mut _), INFINITE);
            post("menu");
        });
    }
    false
}

struct Marks([CheckMenuItem<Wry>; 3]);

/// The page runs in processes of its own. When the one that draws it dies, WebView2 shows an error page in its place, and
/// this window covers the whole screen. So the page is loaded again; when the browser itself is gone, the program starts anew.
fn mend(app: &AppHandle, window: &WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    let (app, born) = (app.clone(), Instant::now());
    let _ = window.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else { return };
        let mut tries = 0;
        let failed = ProcessFailedEventHandler::create(Box::new(move |page, what| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(what) = what {
                what.ProcessFailedKind(&mut kind)?;
            }
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE if tries < 5 => {
                    tries += 1;
                    if let Some(page) = page {
                        page.Reload()?;
                    }
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED if born.elapsed().as_secs() > 60 => app.restart(),
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => app.exit(1),
                _ => {}
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_ProcessFailed(&failed, &mut token);
    });
}

pub fn start(app: &AppHandle, window: &WebviewWindow, aside: bool) -> tauri::Result<()> {
    mend(app, window);
    WINDOW.store(window.hwnd()?.0 as isize, Relaxed);
    style(false, false);
    if aside {
        return Ok(());
    }
    let mut p = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut p);
    }
    place(work_area(p));
    let (tx, rx) = channel();
    let _ = NEWS.set(tx);
    thread::spawn(move || watch(rx));
    thread::spawn(listen);

    let mark = |id: &str, text: &str| CheckMenuItemBuilder::with_id(id, text).build(app);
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
    let mut tray = TrayIconBuilder::with_id("cats").tooltip("DuoCats 双猫").menu(&menu).show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, e| match e.id.as_ref() {
        "quit" => app.exit(0),
        "screen" => next_screen(),
        what => post(what),
    })
    .on_tray_icon_event(|_, e| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
            post("menu");
        }
    })
    .build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::COLORREF;

    const FELT: WINDOW_STYLE = WINDOW_STYLE(0x100);

    fn window(ex: WINDOW_EX_STYLE, x: i32) -> HWND {
        unsafe {
            let h = CreateWindowExW(ex | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, w!("STATIC"), w!("duo-cats test"), WS_POPUP | FELT, x, -9000, 8, 8, None, None, None, None).unwrap();
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
            h
        }
    }

    #[test]
    fn notices_a_window_being_moved_through_ours() {
        let (ours, other) = (window(WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT, -9500), window(WINDOW_EX_STYLE(0), -9500));
        unsafe {
            let _ = SetLayeredWindowAttributes(ours, COLORREF(0), 255, LWA_ALPHA);
            let mut g = Grip::under(POINT { x: -9496, y: -8996 }).expect("a window there");
            assert_eq!(g.window, other);
            assert!(g.moved().is_none());
            let was = g.at;
            let _ = SetWindowPos(other, None, -9470, -8988, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            let now = g.moved().expect("it has moved");
            let real = |v: i32| v * (was.right - was.left) / 8;
            assert_eq!([now.left - was.left, now.top - was.top, now.right - was.right, now.bottom - was.bottom], [real(30), real(12), real(30), real(12)]);
            assert!(g.moved().is_none());
            let _ = DestroyWindow(ours);
            let _ = DestroyWindow(other);
            assert!(g.moved().is_none());
        }
    }

    #[test]
    fn comes_back_up_after_being_pushed_below() {
        let (ours, other) = (window(WS_EX_TOPMOST, -9000), window(WINDOW_EX_STYLE(0), -9000));
        raise(ours);
        assert!(sunk(ours).is_none());
        unsafe {
            let _ = SetWindowPos(ours, Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            assert!(sunk(ours).is_some());
            raise(ours);
            assert!(sunk(ours).is_none());
            let _ = DestroyWindow(ours);
            let _ = DestroyWindow(other);
        }
    }
}

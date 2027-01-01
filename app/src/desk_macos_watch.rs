//! Permission-free, read-only global mouse observation for the Mac desktop.
//!
//! AppKit only monitors scroll-wheel and middle-button events here; it never
//! registers a key monitor or an event tap. The callbacks just fold events into
//! atomics, and the existing main-thread desktop tick drains them. CoreAudio
//! pushes output-volume property changes without polling or reading the level.
use std::{
    ffi::c_void,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering::Acquire, Ordering::AcqRel, Ordering::Relaxed, Ordering::Release},
        Mutex,
    },
};

use objc2::{class, msg_send, runtime::AnyObject};

const SCROLL_MASK: usize = 1 << 22;
const OTHER_MOUSE_DOWN: usize = 25;
const OTHER_MOUSE_UP: usize = 26;
const MIDDLE_BUTTON: isize = 2;
const MAX_WHEEL: i64 = 120;
const WHEEL_SCALE: i64 = 1000;

static MOUSE_OPEN: AtomicBool = AtomicBool::new(false);
static MIDDLE_DOWN: AtomicBool = AtomicBool::new(false);
static MIDDLE_PENDING: AtomicBool = AtomicBool::new(false);
static SCROLL_FIXED: AtomicI64 = AtomicI64::new(0);
static VOLUME_PENDING: AtomicBool = AtomicBool::new(false);
static AUDIO_REFRESH: AtomicBool = AtomicBool::new(false);
static AUDIO_ACTIVE: AtomicBool = AtomicBool::new(false);

static MOUSE_MONITOR: Mutex<Option<usize>> = Mutex::new(None);
static AUDIO: Mutex<Option<AudioWatch>> = Mutex::new(None);

/// A static Objective-C global block. It has no captures and never needs a
/// copy/dispose helper, so the two-word descriptor below is sufficient.
#[repr(C)]
struct BlockDescriptor {
    reserved: usize,
    size: usize,
}

#[repr(C)]
struct MouseBlock {
    isa: *const c_void,
    flags: i32,
    reserved: i32,
    invoke: unsafe extern "C" fn(*mut MouseBlock, *mut AnyObject),
    descriptor: *const BlockDescriptor,
}

unsafe impl Sync for MouseBlock {}

unsafe extern "C" {
    static _NSConcreteGlobalBlock: u8;
}

static MOUSE_DESCRIPTOR: BlockDescriptor = BlockDescriptor {
    reserved: 0,
    size: std::mem::size_of::<MouseBlock>(),
};
static MOUSE_BLOCK: MouseBlock = MouseBlock {
    isa: ptr::addr_of!(_NSConcreteGlobalBlock).cast(),
    // BLOCK_IS_GLOBAL (1 << 28). No signature is needed for a void callback.
    flags: 1 << 28,
    reserved: 0,
    invoke: mouse_event,
    descriptor: &MOUSE_DESCRIPTOR,
};

unsafe extern "C" fn mouse_event(_block: *mut MouseBlock, event: *mut AnyObject) {
    if event.is_null() {
        return;
    }
    // SAFETY: AppKit owns `event` for the duration of the handler call. All
    // calls below only read immutable properties on that live NSEvent.
    let kind: usize = unsafe { msg_send![event, type] };
    match kind {
        OTHER_MOUSE_DOWN | OTHER_MOUSE_UP => {
            let button: isize = unsafe { msg_send![event, buttonNumber] };
            if button == MIDDLE_BUTTON {
                observe_middle(kind == OTHER_MOUSE_DOWN);
            }
        }
        22 => {
            if !MOUSE_OPEN.load(Acquire) {
                return;
            }
            let precise: bool = unsafe { msg_send![event, hasPreciseScrollingDeltas] };
            let delta: f64 = unsafe { msg_send![event, scrollingDeltaY] };
            observe_scroll(delta, precise);
        }
        _ => {}
    }
}

/// AppKit reports positive `scrollingDeltaY` for a scroll upwards, after
/// applying the user's natural-scroll preference. One mouse notch is 120
/// Windows-style units; precise trackpad motion stays in points.
fn wheel_units(delta: f64, precise: bool) -> f64 {
    if !delta.is_finite() {
        return 0.0;
    }
    let units = if precise { delta } else { delta * 120.0 };
    units.clamp(-1200.0, 1200.0)
}

fn observe_scroll(delta: f64, precise: bool) {
    if !MOUSE_OPEN.load(Acquire) {
        return;
    }
    let fixed = (wheel_units(delta, precise) * WHEEL_SCALE as f64).round() as i64;
    if fixed != 0 {
        SCROLL_FIXED.fetch_add(fixed, Relaxed);
    }
}

fn observe_middle(down: bool) {
    if down {
        if !MIDDLE_DOWN.swap(true, AcqRel) && MOUSE_OPEN.load(Acquire) {
            MIDDLE_PENDING.store(true, Release);
        }
    } else {
        MIDDLE_DOWN.store(false, Release);
    }
}

/// Drain at most one bounded wheel event. A fractional remainder stays behind
/// for the next tick; excess beyond the cap is discarded rather than queued.
fn take_wheel_from(acc: &AtomicI64) -> Option<i32> {
    loop {
        let fixed = acc.load(Acquire);
        let whole = fixed / WHEEL_SCALE;
        if whole == 0 {
            return None;
        }
        let emit = whole.clamp(-MAX_WHEEL, MAX_WHEEL);
        let next = if whole > MAX_WHEEL || whole < -MAX_WHEEL {
            // Drop whole units beyond the cap, keeping only the fraction.
            fixed % WHEEL_SCALE
        } else {
            fixed - emit * WHEEL_SCALE
        };
        if acc.compare_exchange_weak(fixed, next, AcqRel, Acquire).is_ok() {
            return Some(emit as i32);
        }
    }
}

pub(super) fn wheel_units_for_test(delta: f64, precise: bool) -> f64 {
    wheel_units(delta, precise)
}

pub(super) fn take_wheel_from_for_test(acc: &AtomicI64) -> Option<i32> {
    take_wheel_from(acc)
}

pub(super) fn start() {
    MOUSE_OPEN.store(false, Release);
    MIDDLE_PENDING.store(false, Release);
    SCROLL_FIXED.store(0, Relaxed);
    VOLUME_PENDING.store(false, Release);
    AUDIO_REFRESH.store(false, Release);

    // Seed the held state so a middle button held across a hide/resume does
    // not turn into a fresh click. NSEvent uses bit 2 for the middle button.
    let buttons: usize = unsafe { msg_send![class!(NSEvent), pressedMouseButtons] };
    MIDDLE_DOWN.store(buttons & 4 != 0, Relaxed);
    start_mouse();
    start_audio();
    VOLUME_PENDING.store(false, Release);
}

pub(super) fn stop() {
    MOUSE_OPEN.store(false, Release);
    MIDDLE_PENDING.store(false, Release);
    SCROLL_FIXED.store(0, Relaxed);
    stop_mouse();
    AUDIO_ACTIVE.store(false, Release);
    VOLUME_PENDING.store(false, Release);
    AUDIO_REFRESH.store(false, Release);
    stop_audio();
}

fn start_mouse() {
    let mut slot = MOUSE_MONITOR.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return;
    }
    let mask = SCROLL_MASK | (1 << OTHER_MOUSE_DOWN) | (1 << OTHER_MOUSE_UP);
    let handler = ptr::addr_of!(MOUSE_BLOCK).cast_mut().cast::<AnyObject>();
    // SAFETY: `handler` is a valid global block and the selector only installs
    // a read-only monitor. AppKit calls it on its run loop.
    let token: *mut AnyObject = unsafe {
        msg_send![class!(NSEvent), addGlobalMonitorForEventsMatchingMask: mask, handler: handler]
    };
    if token.is_null() {
        return;
    }
    // SAFETY: Retain the monitor for the lifetime of our raw pointer; removal
    // below calls removeMonitor: and balances this retain.
    unsafe {
        let _: *mut AnyObject = msg_send![token, retain];
    }
    *slot = Some(token as usize);
}

fn stop_mouse() {
    let mut slot = MOUSE_MONITOR.lock().unwrap_or_else(|e| e.into_inner());
    let Some(raw) = slot.take() else { return };
    let token = raw as *mut AnyObject;
    // SAFETY: The pointer was returned by addGlobalMonitor and retained above.
    // All installs and removals happen on AppKit's main thread.
    unsafe {
        let _: () = msg_send![class!(NSEvent), removeMonitor: token];
        let _: () = msg_send![token, release];
    }
}

/// Only fold events while the cursor was over the pass-through window on the
/// previous tick. This keeps unrelated system scrolling out of the atomics.
pub(super) fn set_open(open: bool) {
    MOUSE_OPEN.store(open, Release);
    if !open {
        SCROLL_FIXED.store(0, Relaxed);
        MIDDLE_PENDING.store(false, Release);
    }
}

pub(super) fn take_middle() -> bool {
    MIDDLE_PENDING.swap(false, AcqRel)
}

pub(super) fn take_wheel() -> Option<i32> {
    take_wheel_from(&SCROLL_FIXED)
}

pub(super) fn volume_pending() -> bool {
    VOLUME_PENDING.load(Acquire)
}

pub(super) fn take_volume() -> bool {
    VOLUME_PENDING.swap(false, AcqRel)
}

pub(super) fn poll_audio() {
    if AUDIO_REFRESH.swap(false, AcqRel) {
        let mut slot = AUDIO.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(audio) = slot.as_mut() {
            audio.sync_output_device();
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
struct AudioAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

impl AudioAddress {
    const fn new(selector: u32, scope: u32, element: u32) -> Self {
        Self { selector, scope, element }
    }
}

const fn fourcc(bytes: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*bytes)
}

const SYSTEM_OBJECT: u32 = 1;
const SEL_DEFAULT_OUTPUT: u32 = fourcc(b"dOut");
const SEL_VOLUME_SCALAR: u32 = fourcc(b"volm");
const SCOPE_GLOBAL: u32 = fourcc(b"glob");
const SCOPE_OUTPUT: u32 = fourcc(b"outp");
const DEFAULT_OUTPUT: AudioAddress = AudioAddress::new(SEL_DEFAULT_OUTPUT, SCOPE_GLOBAL, 0);

type AudioListener = unsafe extern "C" fn(u32, u32, *const AudioAddress, *mut c_void) -> i32;

#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C" {
    fn AudioObjectAddPropertyListener(
        object: u32,
        address: *const AudioAddress,
        listener: AudioListener,
        client: *mut c_void,
    ) -> i32;
    fn AudioObjectRemovePropertyListener(
        object: u32,
        address: *const AudioAddress,
        listener: AudioListener,
        client: *mut c_void,
    ) -> i32;
    fn AudioObjectHasProperty(object: u32, address: *const AudioAddress) -> u8;
    fn AudioObjectGetPropertyData(
        object: u32,
        address: *const AudioAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        data_size: *mut u32,
        data: *mut c_void,
    ) -> i32;
}

unsafe extern "C" fn audio_event(
    _object: u32,
    count: u32,
    addresses: *const AudioAddress,
    _client: *mut c_void,
) -> i32 {
    if addresses.is_null() || !AUDIO_ACTIVE.load(Acquire) {
        return 0;
    }
    // SAFETY: CoreAudio supplies `count` addresses for the duration of this
    // callback. The callback only records flags and never blocks or allocates.
    for i in 0..count as usize {
        let selector = unsafe { (*addresses.add(i)).selector };
        if selector == SEL_DEFAULT_OUTPUT {
            AUDIO_REFRESH.store(true, Release);
        } else if selector == SEL_VOLUME_SCALAR {
            VOLUME_PENDING.store(true, Release);
        }
    }
    0
}

struct AudioWatch {
    default_listening: bool,
    device: u32,
    volume: Vec<AudioAddress>,
}

impl AudioWatch {
    fn new() -> Self {
        Self { default_listening: false, device: 0, volume: Vec::new() }
    }

    fn has_property(device: u32, address: &AudioAddress) -> bool {
        // SAFETY: Both arguments are plain CoreAudio values; no pointer escapes.
        unsafe { AudioObjectHasProperty(device, address) != 0 }
    }

    fn default_output() -> Option<u32> {
        let mut device = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: `device`/`size` are valid out-parameters and the address is a
        // constant CoreAudio property address.
        let status = unsafe {
            AudioObjectGetPropertyData(
                SYSTEM_OBJECT,
                &DEFAULT_OUTPUT,
                0,
                ptr::null(),
                &mut size,
                (&mut device as *mut u32).cast(),
            )
        };
        (status == 0 && device != 0).then_some(device)
    }

    fn volume_elements(device: u32) -> Vec<u32> {
        // Element 0 is the device's master volume where available; otherwise
        // use whichever of the two usual output channels exposes the property.
        if Self::has_property(device, &AudioAddress::new(SEL_VOLUME_SCALAR, SCOPE_OUTPUT, 0)) {
            return vec![0];
        }
        [1u32, 2]
            .into_iter()
            .filter(|&element| Self::has_property(device, &AudioAddress::new(SEL_VOLUME_SCALAR, SCOPE_OUTPUT, element)))
            .collect()
    }

    fn add_volume_listeners(&mut self, device: u32) {
        for element in Self::volume_elements(device) {
            let address = AudioAddress::new(SEL_VOLUME_SCALAR, SCOPE_OUTPUT, element);
            // SAFETY: `address` lives for the callback registration, and the
            // listener/client pointers are valid for the process lifetime.
            let status = unsafe {
                AudioObjectAddPropertyListener(device, &address, audio_event, ptr::null_mut())
            };
            if status == 0 {
                self.volume.push(address);
            }
        }
    }

    fn remove_volume_listeners(&mut self) {
        for address in self.volume.drain(..) {
            // SAFETY: This removes only the listener registered with this exact
            // address above, on the same CoreAudio object.
            unsafe {
                AudioObjectRemovePropertyListener(self.device, &address, audio_event, ptr::null_mut());
            }
        }
    }

    fn sync_output_device(&mut self) {
        let Some(device) = Self::default_output() else {
            self.remove_volume_listeners();
            self.device = 0;
            VOLUME_PENDING.store(false, Release);
            return;
        };
        if device == self.device {
            return;
        }
        self.remove_volume_listeners();
        self.device = device;
        VOLUME_PENDING.store(false, Release);
        self.add_volume_listeners(device);
    }
}

fn start_audio() {
    let mut slot = AUDIO.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        AUDIO_ACTIVE.store(true, Release);
        return;
    }
    AUDIO_ACTIVE.store(true, Release);
    let mut audio = AudioWatch::new();
    // SAFETY: The address is static and the listener is a valid C callback.
    let status = unsafe {
        AudioObjectAddPropertyListener(
            SYSTEM_OBJECT,
            &DEFAULT_OUTPUT,
            audio_event,
            ptr::null_mut(),
        )
    };
    audio.default_listening = status == 0;
    audio.sync_output_device();
    *slot = Some(audio);
}

fn stop_audio() {
    let mut slot = AUDIO.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut audio) = slot.take() else { return };
    audio.remove_volume_listeners();
    if audio.default_listening {
        // SAFETY: Balances the listener added in start_audio.
        unsafe {
            AudioObjectRemovePropertyListener(
                SYSTEM_OBJECT,
                &DEFAULT_OUTPUT,
                audio_event,
                ptr::null_mut(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests that touch process-wide watcher atomics run one at a time.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CgPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreateMouseEvent(
            source: *const c_void,
            mouse_type: u32,
            position: CgPoint,
            button: u32,
        ) -> *mut c_void;
        fn CGEventCreateScrollWheelEvent2(
            source: *const c_void,
            units: u32,
            wheel_count: u32,
            wheel1: i32,
            wheel2: i32,
            wheel3: i32,
        ) -> *mut c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(value: *const c_void);
    }

    struct LocalEvent(*mut AnyObject);

    impl Drop for LocalEvent {
        fn drop(&mut self) {
            // SAFETY: Balances the retain in local_event.
            unsafe { let _: () = msg_send![self.0, release]; }
        }
    }

    fn local_event(cg: *mut c_void) -> LocalEvent {
        assert!(!cg.is_null(), "CoreGraphics created a local event");
        // SAFETY: `eventWithCGEvent:` only wraps the local CGEvent; nothing is
        // posted to any process or system event queue.
        let raw: *mut AnyObject = unsafe { msg_send![class!(NSEvent), eventWithCGEvent: cg] };
        unsafe { CFRelease(cg) };
        assert!(!raw.is_null(), "AppKit wrapped the CGEvent as NSEvent");
        unsafe { let _: *mut AnyObject = msg_send![raw, retain]; }
        LocalEvent(raw)
    }

    fn local_middle(kind: u32, button: u32) -> LocalEvent {
        // SAFETY: Null source is allowed by CGEventCreateMouseEvent; CGPoint is
        // plain by-value data and no external event is delivered.
        let cg = unsafe {
            CGEventCreateMouseEvent(
                ptr::null(),
                kind,
                CgPoint { x: 0.0, y: 0.0 },
                button,
            )
        };
        local_event(cg)
    }

    fn local_scroll(units: u32, lines_or_points: i32) -> LocalEvent {
        // SAFETY: Null source and single-axis wheel count are valid; this only
        // allocates an in-memory event and never posts it.
        let cg = unsafe { CGEventCreateScrollWheelEvent2(ptr::null(), units, 1, lines_or_points, 0, 0) };
        local_event(cg)
    }

    fn deliver(event: &LocalEvent) {
        // SAFETY: `event` is a retained, live NSEvent owned by this test.
        unsafe { mouse_event(ptr::null_mut(), event.0) };
    }

    #[test]
    fn wheel_matches_windows_sign_and_scales_lines() {
        assert_eq!(wheel_units_for_test(1.0, false), 120.0);
        assert_eq!(wheel_units_for_test(-1.0, false), -120.0);
        assert_eq!(wheel_units_for_test(8.0, true), 8.0);
        assert_eq!(wheel_units_for_test(-8.0, true), -8.0);
        assert_eq!(wheel_units_for_test(f64::NAN, true), 0.0);
        assert_eq!(wheel_units_for_test(999.0, true), 999.0);
        assert_eq!(wheel_units_for_test(2000.0, true), 1200.0);
    }

    #[test]
    fn wheel_coalesces_fractional_events_and_clamps_without_backlog() {
        let acc = AtomicI64::new(0);
        acc.fetch_add(400, Relaxed);
        assert_eq!(take_wheel_from_for_test(&acc), None);
        acc.fetch_add(900, Relaxed);
        assert_eq!(take_wheel_from_for_test(&acc), Some(1));
        assert_eq!(acc.load(Relaxed), 300);

        acc.store(250_000, Relaxed);
        assert_eq!(take_wheel_from_for_test(&acc), Some(120));
        assert_eq!(acc.load(Relaxed), 0);
        assert_eq!(take_wheel_from_for_test(&acc), None);

        acc.store(-130_500, Relaxed);
        assert_eq!(take_wheel_from_for_test(&acc), Some(-120));
        assert_eq!(acc.load(Relaxed), -500);
        assert_eq!(take_wheel_from_for_test(&acc), None);
    }

    #[test]
    fn audio_addresses_use_coreaudio_fourcc_values() {
        assert_eq!(SEL_DEFAULT_OUTPUT, 0x644f7574);
        assert_eq!(SEL_VOLUME_SCALAR, 0x766f6c6d);
        assert_eq!(SCOPE_OUTPUT, 0x6f757470);
        assert_eq!(SCOPE_GLOBAL, 0x676c6f62);
        assert_eq!(std::mem::size_of::<MouseBlock>(), MOUSE_DESCRIPTOR.size);
    }

    struct StopOnDrop;
    impl Drop for StopOnDrop {
        fn drop(&mut self) {
            stop();
            MIDDLE_DOWN.store(false, Release);
        }
    }

    #[test]
    fn native_listeners_install_and_clean_up() {
        let _serial = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let guard = StopOnDrop;
        stop();
        start();
        assert!(MOUSE_MONITOR.lock().unwrap().is_some());
        {
            let slot = AUDIO.lock().unwrap();
            let audio = slot.as_ref().expect("CoreAudio watch installed");
            assert!(audio.default_listening, "default output listener installed");
            // HDMI or a device with no volume control legitimately has no volm
            // property; verify exact listener coverage whenever it is present.
            let expected = if audio.device == 0 { Vec::new() } else { AudioWatch::volume_elements(audio.device) };
            let actual: Vec<u32> = audio.volume.iter().map(|a| a.element).collect();
            assert_eq!(actual, expected, "volume listeners cover supported elements");
        }
        stop();
        assert!(MOUSE_MONITOR.lock().unwrap().is_none());
        assert!(AUDIO.lock().unwrap().is_none());
        assert!(!MOUSE_OPEN.load(Acquire));
        assert!(!MIDDLE_PENDING.load(Acquire));
        assert_eq!(SCROLL_FIXED.load(Relaxed), 0);
        assert!(!VOLUME_PENDING.load(Acquire));
        std::mem::forget(guard);
    }

    #[test]
    fn mouse_callback_handles_pass_through_middle_and_wheel_without_posting() {
        let _serial = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _guard = StopOnDrop;
        stop();
        MIDDLE_DOWN.store(false, Release);

        // kCGScrollEventUnitPixel = 0, kCGScrollEventUnitLine = 1.
        let scroll_up = local_scroll(1, 1);
        let scroll_down = local_scroll(1, -1);
        let pixel_scroll = local_scroll(0, 5);
        let middle_down = local_middle(OTHER_MOUSE_DOWN as u32, 2);
        let middle_up = local_middle(OTHER_MOUSE_UP as u32, 2);
        let other_down = local_middle(OTHER_MOUSE_DOWN as u32, 1);
        let scroll_kind: usize = unsafe { msg_send![scroll_up.0, type] };
        let pixel_kind: usize = unsafe { msg_send![pixel_scroll.0, type] };
        let down_kind: usize = unsafe { msg_send![middle_down.0, type] };
        let up_kind: usize = unsafe { msg_send![middle_up.0, type] };
        assert_eq!(scroll_kind, 22);
        assert_eq!(pixel_kind, 22);
        assert_eq!(down_kind, OTHER_MOUSE_DOWN);
        assert_eq!(up_kind, OTHER_MOUSE_UP);
        let middle_button: isize = unsafe { msg_send![middle_down.0, buttonNumber] };
        let other_button: isize = unsafe { msg_send![other_down.0, buttonNumber] };
        assert_eq!(middle_button, MIDDLE_BUTTON);
        assert_eq!(other_button, 1);

        // Closed pass-through gate ignores scroll and middle press.
        set_open(false);
        deliver(&scroll_up);
        deliver(&middle_down);
        assert_eq!(take_wheel(), None);
        assert!(!take_middle());
        // Release is still tracked across the boundary so reopening can click.
        deliver(&middle_up);

        // Open pass-through gate: wheel directions and pixel precision.
        set_open(true);
        deliver(&scroll_up);
        assert_eq!(take_wheel(), Some(120));
        deliver(&scroll_down);
        assert_eq!(take_wheel(), Some(-120));
        let precise: bool = unsafe { msg_send![pixel_scroll.0, hasPreciseScrollingDeltas] };
        let delta: f64 = unsafe { msg_send![pixel_scroll.0, scrollingDeltaY] };
        assert!(precise, "pixel-unit scroll event has precise deltas");
        deliver(&pixel_scroll);
        assert_eq!(take_wheel(), Some(if precise { delta.round() as i32 } else { (delta * 120.0).round() as i32 }));
        assert_eq!(take_wheel(), None);

        // Middle press is edge-deduplicated; non-middle buttons are ignored.
        deliver(&other_down);
        assert!(!take_middle());
        deliver(&middle_down);
        deliver(&middle_down);
        assert!(take_middle());
        assert!(!take_middle());
        deliver(&middle_up);
        assert!(!take_middle());

        // Pending press and accumulated wheel are cleared on close.
        deliver(&middle_down);
        deliver(&scroll_up);
        set_open(false);
        assert!(!take_middle());
        assert_eq!(take_wheel(), None);
        deliver(&middle_up);
        set_open(true);
        deliver(&middle_down);
        assert!(take_middle());
    }
}

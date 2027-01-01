//! Reversible custom-pointer lease using public CoreGraphics cursor counts.
//!
//! `CGDisplayHideCursor` / `CGDisplayShowCursor` only adjust this process's hide
//! count (the display argument is documented as ignored). We own at most one
//! successful hide at a time and only call show to balance that exact hide. The
//! state machine is pure over `CursorApi` so tests never touch the real cursor.
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};

pub const LEASE_TTL: Duration = Duration::from_millis(800);
const HIDE_RETRY_GAP: Duration = Duration::from_millis(500);
const SHOW_RETRY_GAP: Duration = Duration::from_millis(50);
const WATCHDOG_INTERVAL: Duration = Duration::from_millis(40);

pub trait CursorApi {
    fn hide(&mut self) -> bool;
    fn show(&mut self) -> bool;
}

struct OsCursor;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayHideCursor(display: u32) -> i32;
    fn CGDisplayShowCursor(display: u32) -> i32;
}

impl CursorApi for OsCursor {
    fn hide(&mut self) -> bool {
        // SAFETY: Public CoreGraphics process cursor count; no permissions needed.
        // kCGErrorSuccess == 0. No cursor position or event is modified.
        unsafe { CGDisplayHideCursor(CGMainDisplayID()) == 0 }
    }

    fn show(&mut self) -> bool {
        // SAFETY: Only called to balance our own outstanding successful hide.
        unsafe { CGDisplayShowCursor(CGMainDisplayID()) == 0 }
    }
}

#[derive(Default)]
struct Lease {
    renewed: Option<Instant>,
    env_ok: bool,
    // True iff one CGDisplayHideCursor succeeded and has not yet been balanced
    // by a successful CGDisplayShowCursor. Never exceeds 1.
    hidden: bool,
    last_failed_hide: Option<Instant>,
    last_show: Option<Instant>,
    halted: bool,
}

impl Lease {
    fn lease_live(&self, now: Instant) -> bool {
        self.renewed
            .is_some_and(|t| now.saturating_duration_since(t) < LEASE_TTL)
    }

    fn show_if_needed(&mut self, now: Instant, api: &mut impl CursorApi) {
        if !self.hidden {
            return;
        }
        if self
            .last_show
            .is_some_and(|t| now.saturating_duration_since(t) < SHOW_RETRY_GAP)
        {
            return;
        }
        self.last_show = Some(now);
        // Only clear ownership after CGDisplayShowCursor succeeds. If it fails,
        // keep `hidden` so the watchdog and tick retry rather than leak a hide.
        if api.show() {
            self.hidden = false;
        }
    }

    // Tick / watchdog path: never initiates a hide. Invalid or expired leases
    // are discarded so recovering the environment cannot revive an old lease.
    fn reconcile(&mut self, now: Instant, api: &mut impl CursorApi) -> bool {
        if self.halted || !self.env_ok || !self.lease_live(now) {
            self.renewed = None;
            self.show_if_needed(now, api);
            return false;
        }
        self.hidden
    }

    fn request(&mut self, active: bool, now: Instant, api: &mut impl CursorApi) -> bool {
        if !active {
            self.renewed = None;
            self.show_if_needed(now, api);
            return false;
        }
        // Only a fresh active:true request with a valid environment may hide.
        // Rejection or failure drops the lease instead of leaving one to retry.
        if self.halted || !self.env_ok {
            self.renewed = None;
            self.show_if_needed(now, api);
            return false;
        }
        if self.hidden {
            self.renewed = Some(now);
            return true;
        }
        if self
            .last_failed_hide
            .is_some_and(|t| now.saturating_duration_since(t) < HIDE_RETRY_GAP)
        {
            self.renewed = None;
            return false;
        }
        if !api.hide() {
            self.last_failed_hide = Some(now);
            self.renewed = None;
            return false;
        }
        self.hidden = true;
        self.last_show = None;
        self.last_failed_hide = None;
        self.renewed = Some(now);
        true
    }

    fn set_env(&mut self, ok: bool, now: Instant, api: &mut impl CursorApi) -> bool {
        self.env_ok = ok && !self.halted;
        self.reconcile(now, api)
    }

    // Background safety net: never hides, only restores an expired, rejected or
    // halted lease. Runs even when the AppKit main thread is stalled.
    fn expire(&mut self, now: Instant, api: &mut impl CursorApi) {
        self.reconcile(now, api);
    }

    fn restore(&mut self, now: Instant, api: &mut impl CursorApi) {
        self.renewed = None;
        self.env_ok = false;
        self.show_if_needed(now, api);
    }

    fn halt(&mut self, now: Instant, api: &mut impl CursorApi) {
        self.halted = true;
        self.restore(now, api);
    }
}

static SHARED: LazyLock<Mutex<Lease>> = LazyLock::new(|| Mutex::new(Lease::default()));
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);
static WATCHDOG_STOP: AtomicBool = AtomicBool::new(false);

fn shared() -> MutexGuard<'static, Lease> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner())
}

fn try_shared() -> Option<MutexGuard<'static, Lease>> {
    match SHARED.try_lock() {
        Ok(guard) => Some(guard),
        Err(std::sync::TryLockError::Poisoned(e)) => Some(e.into_inner()),
        Err(std::sync::TryLockError::WouldBlock) => None,
    }
}

pub fn request(active: bool) -> bool {
    if active {
        ensure_watchdog();
        // Between main-thread ticks, an explicit request must still not hide
        // for an app AppKit no longer considers frontmost. Rejecting via
        // request(false) also discards any prior lease and restores the cursor.
        if objc2::MainThreadMarker::new().is_some() {
            use objc2::{class, msg_send, runtime::AnyObject};
            // SAFETY: MainThreadMarker proved this is the AppKit main thread.
            let front: bool = unsafe {
                let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                !app.is_null() && msg_send![app, isActive]
            };
            if !front {
                return shared().request(false, Instant::now(), &mut OsCursor);
            }
        }
    }
    shared().request(active, Instant::now(), &mut OsCursor)
}

pub fn update(env_ok: bool) -> bool {
    shared().set_env(env_ok, Instant::now(), &mut OsCursor)
}

pub fn restore() {
    shared().restore(Instant::now(), &mut OsCursor);
}

pub fn halt() {
    WATCHDOG_STOP.store(true, Ordering::Release);
    shared().halt(Instant::now(), &mut OsCursor);
}

fn ensure_watchdog() {
    if WATCHDOG_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let spawned = thread::Builder::new()
        .name("duocats-cursor-lease".into())
        .spawn(|| {
            while !WATCHDOG_STOP.load(Ordering::Acquire) {
                thread::sleep(WATCHDOG_INTERVAL);
                if WATCHDOG_STOP.load(Ordering::Acquire) {
                    break;
                }
                if let Some(mut lease) = try_shared() {
                    lease.expire(Instant::now(), &mut OsCursor);
                }
            }
            if let Some(mut lease) = try_shared() {
                lease.restore(Instant::now(), &mut OsCursor);
            }
        });
    if spawned.is_err() {
        // The main-thread tick still enforces the 800ms lease every 16-40ms.
        WATCHDOG_STARTED.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[derive(Default)]
    struct MockApi {
        hides: usize,
        shows: usize,
        show_attempts: usize,
        depth: i32,
        fail_hide: bool,
        fail_show: bool,
    }

    impl CursorApi for MockApi {
        fn hide(&mut self) -> bool {
            if self.fail_hide {
                return false;
            }
            self.hides += 1;
            self.depth += 1;
            true
        }

        fn show(&mut self) -> bool {
            self.show_attempts += 1;
            assert!(self.shows < self.hides, "unbalanced show would decrement foreign count");
            if self.fail_show {
                return false;
            }
            self.shows += 1;
            self.depth -= 1;
            assert!(self.depth >= 0);
            true
        }
    }

    fn harness() -> (Lease, MockApi, Instant) {
        (Lease::default(), MockApi::default(), Instant::now())
    }

    #[test]
    fn repeated_renewals_keep_one_hide_and_false_balances_it_once() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));
        for step in [250, 500, 750] {
            let now = t0 + Duration::from_millis(step);
            assert!(lease.request(true, now, &mut api));
            assert!(lease.set_env(true, now + Duration::from_millis(10), &mut api));
        }
        assert_eq!((api.hides, api.shows, api.depth), (1, 0, 1));

        assert!(!lease.request(false, t0 + Duration::from_millis(760), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
        // After an explicit release, env ticks and lease expiry never re-show or re-hide.
        lease.expire(t0 + Duration::from_millis(900), &mut api);
        assert!(!lease.set_env(true, t0 + Duration::from_millis(950), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
    }

    #[test]
    fn watchdog_restores_at_800ms_without_main_thread_ticks() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));
        lease.expire(t0 + Duration::from_millis(799), &mut api);
        assert_eq!((api.shows, api.depth), (0, 1));
        lease.expire(t0 + Duration::from_millis(800), &mut api);
        assert_eq!((api.shows, api.depth), (1, 0));
        for step in [801, 900, 1600] {
            lease.expire(t0 + Duration::from_millis(step), &mut api);
        }
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
    }

    #[test]
    fn window_hiding_offscreen_or_space_change_restores_immediately() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));
        // Offscreen / hidden / inactive Space invalidates the lease at once.
        assert!(!lease.set_env(false, t0 + Duration::from_millis(30), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
        assert_eq!(lease.renewed, None);
        // Restoring the environment alone must never revive the old lease.
        assert!(!lease.set_env(true, t0 + Duration::from_millis(100), &mut api));
        lease.expire(t0 + Duration::from_millis(500), &mut api);
        assert_eq!(api.hides, 1);
        // Only a fresh active:true may hide again.
        assert!(lease.request(true, t0 + Duration::from_millis(510), &mut api));
        assert_eq!((api.hides, api.depth), (2, 1));
        // A real hide (AWAY / restore()) also prevents re-entry revival.
        lease.restore(t0 + Duration::from_millis(110), &mut api);
        assert_eq!((api.shows, api.depth), (2, 0));
        assert!(!lease.set_env(true, t0 + Duration::from_millis(120), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (2, 2, 0));
    }

    #[test]
    fn rejected_request_discards_lease_and_never_auto_hides_on_recovery() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(false, t0, &mut api);
        assert!(!lease.request(true, t0, &mut api));
        assert_eq!(lease.renewed, None);
        assert_eq!(api.hides, 0);

        assert!(!lease.set_env(true, t0 + Duration::from_millis(100), &mut api));
        lease.expire(t0 + Duration::from_millis(700), &mut api);
        assert!(!lease.lease_live(t0 + Duration::from_millis(700)));
        assert_eq!(api.hides, 0, "environment recovery must not hide without active:true");

        assert!(lease.request(true, t0 + Duration::from_millis(800), &mut api));
        assert_eq!(api.hides, 1);
        lease.request(false, t0 + Duration::from_millis(810), &mut api);
        assert_eq!(api.depth, 0);
    }

    #[test]
    fn screen_switch_restores_and_requires_a_new_active_request() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));
        // Screen switch / placement moved the window away from the pointer.
        assert!(!lease.set_env(false, t0 + Duration::from_millis(40), &mut api));
        assert_eq!(api.depth, 0);
        // Frame valid again on the new screen: still wait for explicit request.
        assert!(!lease.set_env(true, t0 + Duration::from_millis(60), &mut api));
        assert_eq!((api.hides, api.depth), (1, 0));
        assert!(lease.request(true, t0 + Duration::from_millis(80), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (2, 1, 1));
        assert!(!lease.request(false, t0 + Duration::from_millis(90), &mut api));
        assert_eq!(api.depth, 0);
    }

    #[test]
    fn hide_failure_never_auto_hides_after_cooldown_expires() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        api.fail_hide = true;
        assert!(!lease.request(true, t0, &mut api));
        assert_eq!(lease.renewed, None);

        api.fail_hide = false;
        for step in [100, 499, 500, 1200, 2000] {
            let now = t0 + Duration::from_millis(step);
            assert!(!lease.set_env(true, now, &mut api));
            lease.expire(now, &mut api);
        }
        assert_eq!((api.hides, api.shows, api.depth), (0, 0, 0));

        assert!(lease.request(true, t0 + Duration::from_millis(2001), &mut api));
        assert_eq!((api.hides, api.depth), (1, 1));
        lease.request(false, t0 + Duration::from_millis(2002), &mut api);
        assert_eq!(api.depth, 0);
    }

    #[test]
    fn failed_hide_returns_false_without_counting_and_respects_cooldown() {
        let (mut lease, mut api, t0) = harness();
        api.fail_hide = true;
        lease.set_env(true, t0, &mut api);
        assert!(!lease.request(true, t0, &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (0, 0, 0));

        api.fail_hide = false;
        assert!(!lease.request(true, t0 + Duration::from_millis(100), &mut api));
        assert_eq!(api.hides, 0, "retry inside cooldown must not call hide again");
        assert!(lease.request(true, t0 + HIDE_RETRY_GAP, &mut api));
        assert_eq!((api.hides, api.depth), (1, 1));
        assert!(!lease.request(false, t0 + HIDE_RETRY_GAP + Duration::from_millis(1), &mut api));
        assert_eq!(api.depth, 0);
    }

    #[test]
    fn failed_show_keeps_ownership_and_retries_until_balanced() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));

        api.fail_show = true;
        assert!(!lease.request(false, t0 + Duration::from_millis(10), &mut api));
        for step in [70, 130, 190] {
            lease.set_env(false, t0 + Duration::from_millis(step), &mut api);
        }
        assert_eq!(api.show_attempts, 4, "failed show is retried on later ticks");
        assert_eq!((api.hides, api.shows, api.depth), (1, 0, 1));

        api.fail_show = false;
        lease.expire(t0 + Duration::from_millis(260), &mut api);
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
    }

    #[test]
    fn halted_lease_rejects_late_frontend_renewals_during_exit() {
        let (mut lease, mut api, t0) = harness();
        lease.set_env(true, t0, &mut api);
        assert!(lease.request(true, t0, &mut api));
        lease.halt(t0 + Duration::from_millis(20), &mut api);
        assert_eq!(api.depth, 0);
        lease.set_env(true, t0 + Duration::from_millis(30), &mut api);
        assert!(!lease.request(true, t0 + Duration::from_millis(40), &mut api));
        assert_eq!((api.hides, api.shows, api.depth), (1, 1, 0));
    }

    struct SharedSim {
        lease: Lease,
        api: MockApi,
    }

    #[test]
    fn concurrent_ipc_and_watchdog_calls_never_unbalance_the_count() {
        let base = Instant::now();
        let sim = Arc::new(Mutex::new(SharedSim {
            lease: Lease::default(),
            api: MockApi::default(),
        }));
        let mut handles = Vec::new();
        for role in 0..6 {
            let sim = Arc::clone(&sim);
            handles.push(thread::spawn(move || {
                for step in 0..200u64 {
                    let now = base + Duration::from_millis(step * 10);
                    let mut guard = sim.lock().unwrap();
                    let SharedSim { lease, api } = &mut *guard;
                    match role {
                        0 => {
                            lease.set_env(true, now, api);
                        }
                        1 => {
                            lease.set_env(step % 5 != 0, now, api);
                        }
                        2 => {
                            lease.request(true, now, api);
                        }
                        3 => {
                            lease.request(false, now, api);
                        }
                        _ => {
                            lease.expire(now, api);
                        }
                    }
                    assert!(guard.api.depth >= 0 && guard.api.depth <= 1);
                    assert!(!guard.lease.lease_live(now) || guard.lease.hidden);
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        let mut guard = sim.lock().unwrap();
        let SharedSim { lease, api } = &mut *guard;
        lease.restore(base + Duration::from_millis(3000), api);
        assert_eq!(api.depth, 0);
        assert_eq!(api.hides, api.shows);
    }
}

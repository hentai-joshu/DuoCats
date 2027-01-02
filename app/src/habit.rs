// DuoCats, by AT SCIENCE LAB and contributors. MIT License.
//! What the keyboard tells the cats, and no more: three quick taps of the right Alt (Option) key, and that somebody is
//! writing. Windows and the Mac each have their own way to notice a key; what it means is decided here, for both.
//! Times are in milliseconds and may wrap around.

/// Three quick taps of one key.
pub struct Taps {
    count: u8,
    at: u32,
}
impl Taps {
    pub const fn new() -> Self {
        Self { count: 0, at: 0 }
    }
    /// True at the third.
    pub fn tap(&mut self, now: u32) -> bool {
        self.count = if now.wrapping_sub(self.at) < 650 { self.count + 1 } else { 1 };
        self.at = now;
        if self.count < 3 {
            return false;
        }
        self.count = 0;
        true
    }
    /// Another key came in between.
    pub fn other(&mut self) {
        self.count = 0;
    }
}

/// When the last few keys were pressed. Which ones they were is not kept.
pub struct Writing {
    at: [u32; 4],
    count: usize,
}
impl Writing {
    pub const fn new() -> Self {
        Self { at: [0; 4], count: 0 }
    }
    /// True when this key is part of writing: the third within two seconds. Shortcuts do not count.
    pub fn key(&mut self, now: u32, shortcut: bool) -> bool {
        if shortcut {
            self.count = 0;
            return false;
        }
        let mut recent = 0;
        for i in 0..self.count {
            if now.wrapping_sub(self.at[i]) < 2000 {
                self.at[recent] = self.at[i];
                recent += 1;
            }
        }
        if recent == self.at.len() {
            self.at.rotate_left(1);
            recent -= 1;
        }
        self.at[recent] = now;
        self.count = recent + 1;
        self.count >= 3
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_quick_taps_and_nothing_between() {
        let mut t = Taps::new();
        assert_eq!([0, 300, 600, 700, 900].map(|at| t.tap(at)), [false, false, true, false, false]);
        t.other();
        assert_eq!([1000, 1200, 2000, 2200, 2400].map(|at| t.tap(at)), [false, false, false, false, true]);
        let mut t = Taps::new();
        assert_eq!([u32::MAX - 200, u32::MAX, 200].map(|at| t.tap(at)), [false, false, true]);
    }

    #[test]
    fn writing_is_several_keys_and_no_shortcut() {
        let mut w = Writing::new();
        assert_eq!([0, 100, 200, 300, 400, 500].map(|at| w.key(at, false)), [false, false, true, true, true, true]);
        assert!(!w.key(600, true) && !w.key(700, false));
        assert_eq!([5000, 6900, 7100].map(|at| w.key(at, false)), [false, false, false]);
        assert!(w.key(7200, false));
    }
}

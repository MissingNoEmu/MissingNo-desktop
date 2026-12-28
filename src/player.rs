//! Runs the loaded game on its own thread, at the speed of the real hardware.

use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::core::Core;
use crate::saves::{now, Game, Store, SLOTS};

/// 70224 cycles at 4194304 Hz, 59.7275 frames per second.
const FRAME: Duration = Duration::from_nanos(16_742_706);
/// How often cartridge RAM is checked for a new save, in emulated frames.
const BATTERY_CHECK_FRAMES: u32 = 60;
const MAX_SPEED: u8 = 8;
/// Larger files cannot be a Game Boy ROM, so they are not read at all.
const MAX_FILE: u64 = 8 << 20;

#[derive(Serialize)]
pub struct Loaded {
    pub id: String,
    pub name: String,
    pub warning: Option<String>,
}

struct Session {
    id: String,
    rom: Vec<u8>,
    core: Core,
    battery: Option<Battery>,
    frames: u32,
}

/// Writes cartridge RAM to disk once it has changed and then settled.
struct Battery {
    written: Vec<u8>,
    seen: Vec<u8>,
}

impl Session {
    fn flush_battery(&mut self, store: &Store) -> Result<(), String> {
        let Some(battery) = &mut self.battery else {
            return Ok(());
        };
        let ram = self.core.ram();
        if ram != battery.written {
            store
                .write_battery(&self.id, ram)
                .map_err(|e| format!("Could not write the save file: {e}"))?;
            battery.written = ram.to_vec();
        }
        Ok(())
    }

    fn check_battery(&mut self, store: &Store) -> Result<(), String> {
        let Some(battery) = &mut self.battery else {
            return Ok(());
        };
        let ram = self.core.ram();
        if ram == battery.seen {
            return self.flush_battery(store);
        }
        battery.seen = ram.to_vec();
        Ok(())
    }
}

struct State {
    session: Option<Session>,
    paused: bool,
    speed: u8,
    quit: bool,
}

type FrameSink = Box<dyn Fn(Vec<u8>) + Send>;
type ErrorSink = Box<dyn Fn(String) + Send>;

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
    buttons: AtomicU8,
    /// Buttons pressed since the last frame, so a tap shorter than a frame counts.
    tapped: AtomicU8,
    on_frame: Mutex<Option<FrameSink>>,
    store: Store,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Player {
    shared: Arc<Shared>,
}

impl Player {
    pub fn new(store: Store, on_error: ErrorSink) -> Self {
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                session: None,
                paused: false,
                speed: 1,
                quit: false,
            }),
            wake: Condvar::new(),
            buttons: AtomicU8::new(0),
            tapped: AtomicU8::new(0),
            on_frame: Mutex::new(None),
            store,
        });
        let for_thread = shared.clone();
        thread::Builder::new()
            .name("emulator".into())
            .spawn(move || run(&for_thread, on_error))
            .expect("cannot start the emulator thread");
        Player { shared }
    }

    pub fn store(&self) -> &Store {
        &self.shared.store
    }

    pub fn on_frame(&self, sink: FrameSink) {
        *lock(&self.shared.on_frame) = Some(sink);
    }

    pub fn load(&self, path: &Path) -> Result<Loaded, String> {
        let cannot_read = |e: std::io::Error| format!("Could not open {}: {e}", path.display());
        let size = std::fs::metadata(path).map_err(cannot_read)?.len();
        if size > MAX_FILE {
            return Err("This file is too big to be a Game Boy ROM.".into());
        }
        let rom = std::fs::read(path).map_err(cannot_read)?;
        let (mut core, header) = Core::new(&rom)?;
        let id = format!("{:08x}", crc32fast::hash(&rom));
        let name = path
            .file_stem()
            .map_or_else(|| id.clone(), |s| s.to_string_lossy().into_owned());

        // The running game may be this one, with a newer save than the file.
        // Nothing is unloaded until everything that can fail has succeeded.
        self.flush()?;

        let battery = if header.battery {
            // Stop here on an error, or the next save would replace a file that
            // exists but could not be read.
            let saved = self
                .store()
                .battery(&id)
                .map_err(|e| format!("Could not read the save file: {e}"))?;
            if let Some(saved) = saved {
                core.load_ram(&saved);
            }
            let ram = core.ram().to_vec();
            Some(Battery {
                written: ram.clone(),
                seen: ram,
            })
        } else {
            None
        };

        self.store()
            .remember(Game {
                id: id.clone(),
                name: name.clone(),
                path: std::path::absolute(path).unwrap_or_else(|_| path.to_owned()),
                last_played: now(),
            })
            .map_err(|e| format!("Could not update the game list: {e}"))?;

        self.close()?;
        let mut state = lock(&self.shared.state);
        state.session = Some(Session {
            id: id.clone(),
            rom,
            core,
            battery,
            frames: 0,
        });
        state.paused = false;
        state.speed = 1;
        self.shared.buttons.store(0, Ordering::Relaxed);
        self.shared.tapped.store(0, Ordering::Relaxed);
        self.shared.wake.notify_all();

        Ok(Loaded {
            id,
            name,
            warning: header
                .color_only
                .then(|| "This game is made for Game Boy Color and may not run.".into()),
        })
    }

    fn flush(&self) -> Result<(), String> {
        match &mut lock(&self.shared.state).session {
            Some(session) => session.flush_battery(self.store()),
            None => Ok(()),
        }
    }

    /// Saves and unloads the game. If the save cannot be written the game stays
    /// loaded, so nothing is lost.
    pub fn close(&self) -> Result<(), String> {
        let mut state = lock(&self.shared.state);
        if let Some(session) = &mut state.session {
            session.flush_battery(self.store())?;
            // Only decorates the game list, so a failure is not worth a message.
            let _ = self
                .store()
                .write_picture(&session.id, &session.core.picture());
        }
        state.session = None;
        Ok(())
    }

    pub fn quit(&self) {
        if let Err(e) = self.close() {
            eprintln!("{e}");
        }
        lock(&self.shared.state).quit = true;
        self.shared.wake.notify_all();
    }

    pub fn set_buttons(&self, bits: u8) {
        self.shared.buttons.store(bits, Ordering::Relaxed);
        self.shared.tapped.fetch_or(bits, Ordering::Relaxed);
    }

    pub fn set_paused(&self, paused: bool) {
        lock(&self.shared.state).paused = paused;
        self.shared.wake.notify_all();
    }

    pub fn set_speed(&self, speed: u8) {
        lock(&self.shared.state).speed = speed.clamp(1, MAX_SPEED);
    }

    fn with_session<T>(
        &self,
        action: impl FnOnce(&mut Session, &Store) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut state = lock(&self.shared.state);
        let session = state.session.as_mut().ok_or("No game is running.")?;
        action(session, self.store())
    }

    /// Like the power switch: cartridge RAM survives only if it has a battery.
    pub fn reset(&self) -> Result<(), String> {
        self.with_session(|session, _| {
            let (mut core, _) = Core::new(&session.rom)?;
            if session.battery.is_some() {
                core.load_ram(session.core.ram());
            }
            session.core = core;
            Ok(())
        })
    }

    pub fn save_state(&self, slot: u8) -> Result<(), String> {
        check_slot(slot)?;
        self.with_session(|session, store| {
            store
                .write_state(&session.id, slot, &session.core)
                .map_err(|e| format!("Could not save slot {slot}: {e}"))
        })
    }

    pub fn load_state(&self, slot: u8) -> Result<(), String> {
        check_slot(slot)?;
        self.with_session(|session, store| {
            let state = store.state(&session.id, slot)?;
            session
                .core
                .load_state(&state)
                .map_err(|e| format!("Could not load slot {slot}: {e}"))
        })
    }

    pub fn slots(&self) -> Result<Vec<Option<u64>>, String> {
        self.with_session(|session, store| Ok(store.slots(&session.id)))
    }

    pub fn slot_picture(&self, slot: u8) -> Result<Option<Vec<u8>>, String> {
        check_slot(slot)?;
        self.with_session(|session, store| Ok(store.slot_picture(&session.id, slot)))
    }
}

fn check_slot(slot: u8) -> Result<(), String> {
    if (1..=SLOTS).contains(&slot) {
        Ok(())
    } else {
        Err(format!("There is no slot {slot}."))
    }
}

fn run(shared: &Shared, on_error: ErrorSink) {
    let mut last_picture = Vec::new();
    let mut battery_failed = false;
    let mut next = Instant::now();

    loop {
        let mut state = lock(&shared.state);
        while !state.quit && (state.paused || state.session.is_none()) {
            state = shared
                .wake
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
            // The UI may have cleared its canvas in the meantime.
            last_picture.clear();
        }
        if state.quit {
            return;
        }

        let speed = state.speed;
        let mut error = None;
        let session = state.session.as_mut().expect("checked above");
        for _ in 0..speed {
            let tapped = shared.tapped.swap(0, Ordering::Relaxed);
            session
                .core
                .run_frame(shared.buttons.load(Ordering::Relaxed) | tapped);
            session.frames += 1;
            if session.frames >= BATTERY_CHECK_FRAMES {
                session.frames = 0;
                match session.check_battery(&shared.store) {
                    Ok(()) => battery_failed = false,
                    // Report a full disk once, not every second.
                    Err(e) if !battery_failed => {
                        battery_failed = true;
                        error = Some(e);
                    }
                    Err(_) => {}
                }
            }
        }
        let picture = session.core.picture();
        drop(state);

        if let Some(error) = error {
            on_error(error);
        }
        if picture != last_picture {
            if let Some(send) = &*lock(&shared.on_frame) {
                send(picture.clone());
            }
            last_picture = picture;
        }

        next += FRAME;
        let now = Instant::now();
        if next > now {
            thread::sleep(next - now);
        } else {
            // Let commands take the lock even when the machine cannot keep up.
            thread::sleep(Duration::from_millis(1));
            if now - next > FRAME * 4 {
                next = now;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::tests::test_rom;
    use crate::saves::tests::temp_store;
    use std::sync::mpsc;

    fn player() -> (Player, mpsc::Receiver<Vec<u8>>) {
        let player = Player::new(temp_store(), Box::new(|e| panic!("{e}")));
        let (tx, rx) = mpsc::channel();
        player.on_frame(Box::new(move |f| drop(tx.send(f))));
        (player, rx)
    }

    fn rom_file(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("{name}-{}.gb", std::process::id()));
        std::fs::write(&path, test_rom()).unwrap();
        path
    }

    fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
        let start = Instant::now();
        while !done() {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "timed out: {what}"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_game_plays_saves_and_comes_back() {
        let (player, frames) = player();
        let path = rom_file("plays");
        let loaded = player.load(&path).unwrap();
        frames
            .recv_timeout(Duration::from_secs(10))
            .expect("a frame");

        // The save is written while playing, without closing the game.
        player.set_buttons(1);
        let saved = || player.store().battery(&loaded.id).unwrap().map(|s| s[0]);
        wait_for("battery save", || saved() == Some(0xEE));

        player.save_state(1).unwrap();
        player.set_buttons(8);
        wait_for("new save", || saved() == Some(0xE7));
        player.set_paused(true);
        player.load_state(1).unwrap();
        player.close().unwrap();
        assert_eq!(saved(), Some(0xEE));
        assert!(player.store().picture(&loaded.id).is_some());

        player.load(&path).unwrap();
        assert_eq!(player.store().games().len(), 1);
        player.reset().unwrap();
        player.quit();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_tap_shorter_than_a_frame_reaches_the_game() {
        let (player, frames) = player();
        let path = rom_file("tap");
        player.load(&path).unwrap();
        frames
            .recv_timeout(Duration::from_secs(10))
            .expect("a frame");
        while frames.recv_timeout(Duration::from_millis(100)).is_ok() {}
        // The test ROM shows the d-pad in its palette, so a tap changes the picture.
        player.set_buttons(1);
        player.set_buttons(0);
        frames
            .recv_timeout(Duration::from_secs(1))
            .expect("the tap was dropped");
        player.quit();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_failed_load_keeps_the_running_game() {
        let (player, _frames) = player();
        let path = rom_file("keeps");
        player.load(&path).unwrap();
        assert!(player.load(Path::new("/does/not/exist.gb")).is_err());
        assert!(player.slots().is_ok());
        assert!(player.save_state(0).is_err());
        assert!(player.save_state(SLOTS + 1).is_err());
        player.quit();
        assert!(player.reset().is_err());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn games_run_at_hardware_speed() {
        let (player, _frames) = player();
        let path = rom_file("speed");
        player.load(&path).unwrap();
        thread::sleep(Duration::from_millis(100));
        let count = || lock(&player.shared.state).session.as_ref().unwrap().frames;
        // `frames` wraps at 60, so measure well under a second.
        wait_for("counter wrap", || count() < 5);
        let (from, start) = (count(), Instant::now());
        thread::sleep(Duration::from_millis(600));
        let fps = f64::from(count() - from) / start.elapsed().as_secs_f64();
        assert!((52.0..66.0).contains(&fps), "{fps} fps");
        player.quit();
        std::fs::remove_file(path).unwrap();
    }
}

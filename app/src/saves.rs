//! Everything the app keeps on disk: battery saves, save states and the list of
//! games you have played.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::core::{Core, PICTURE_BYTES};

const STATE_MAGIC: &[u8; 8] = b"MNSTATE1";
const STATE_HEADER: usize = 8 + 4 + PICTURE_BYTES;
pub const SLOTS: u8 = 4;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Replaces `path` in one step, so a crash leaves the old file or the new one.
fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let temp = PathBuf::from(temp);
    let mut file = fs::File::create(&temp)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temp, path)
}

fn read_optional(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Game {
    /// CRC-32 of the ROM, so a renamed or moved file keeps its saves.
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub last_played: u64,
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn open(dir: PathBuf) -> io::Result<Self> {
        for sub in ["saves", "states", "pictures"] {
            fs::create_dir_all(dir.join(sub))?;
        }
        Ok(Store { dir })
    }

    pub fn saves_dir(&self) -> PathBuf {
        self.dir.join("saves")
    }

    fn battery_path(&self, id: &str) -> PathBuf {
        self.saves_dir().join(format!("{id}.sav"))
    }

    fn state_path(&self, id: &str, slot: u8) -> PathBuf {
        self.dir.join("states").join(format!("{id}.{slot}.state"))
    }

    fn picture_path(&self, id: &str) -> PathBuf {
        self.dir.join("pictures").join(format!("{id}.2bpp"))
    }

    pub fn battery(&self, id: &str) -> io::Result<Option<Vec<u8>>> {
        read_optional(&self.battery_path(id))
    }

    pub fn write_battery(&self, id: &str, ram: &[u8]) -> io::Result<()> {
        write_atomic(&self.battery_path(id), ram)
    }

    pub fn write_state(&self, id: &str, slot: u8, core: &Core) -> io::Result<()> {
        write_atomic(&self.state_path(id, slot), &pack_state(core))
    }

    pub fn state(&self, id: &str, slot: u8) -> Result<Vec<u8>, String> {
        let file = read_optional(&self.state_path(id, slot))
            .map_err(|e| format!("Could not read slot {slot}: {e}"))?
            .ok_or_else(|| format!("Slot {slot} is empty."))?;
        unpack_state(&file).map(<[u8]>::to_vec)
    }

    /// When each slot was saved, or `None` for an empty one.
    pub fn slots(&self, id: &str) -> Vec<Option<u64>> {
        (1..=SLOTS)
            .map(|slot| {
                let modified = fs::metadata(self.state_path(id, slot))
                    .ok()?
                    .modified()
                    .ok()?;
                Some(modified.duration_since(UNIX_EPOCH).ok()?.as_secs())
            })
            .collect()
    }

    pub fn slot_picture(&self, id: &str, slot: u8) -> Option<Vec<u8>> {
        let file = fs::read(self.state_path(id, slot)).ok()?;
        unpack_state(&file).ok()?;
        Some(file[12..STATE_HEADER].to_vec())
    }

    pub fn picture(&self, id: &str) -> Option<Vec<u8>> {
        fs::read(self.picture_path(id)).ok()
    }

    pub fn write_picture(&self, id: &str, picture: &[u8]) -> io::Result<()> {
        write_atomic(&self.picture_path(id), picture)
    }

    /// Most recently played first.
    pub fn games(&self) -> Vec<Game> {
        fs::read(self.dir.join("games.json"))
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default()
    }

    fn write_games(&self, games: &[Game]) -> io::Result<()> {
        write_atomic(
            &self.dir.join("games.json"),
            &serde_json::to_vec_pretty(games)?,
        )
    }

    pub fn remember(&self, game: Game) -> io::Result<()> {
        let mut games = self.games();
        games.retain(|g| g.id != game.id);
        games.insert(0, game);
        self.write_games(&games)
    }

    /// Takes a game off the list. Its saves stay on disk.
    pub fn forget(&self, id: &str) -> io::Result<()> {
        let mut games = self.games();
        games.retain(|g| g.id != id);
        self.write_games(&games)
    }
}

/// Magic, CRC-32 of the machine state, picture, machine state.
fn pack_state(core: &Core) -> Vec<u8> {
    let state = core.save_state();
    let mut out = Vec::with_capacity(STATE_HEADER + state.len());
    out.extend_from_slice(STATE_MAGIC);
    out.extend_from_slice(&crc32fast::hash(&state).to_le_bytes());
    out.extend_from_slice(&core.picture());
    out.extend_from_slice(&state);
    out
}

fn unpack_state(file: &[u8]) -> Result<&[u8], String> {
    if file.len() < STATE_HEADER || &file[..8] != STATE_MAGIC {
        return Err("This save state is damaged.".into());
    }
    let state = &file[STATE_HEADER..];
    if state.len() != Core::state_len() {
        return Err("This save state is from a different version of MissingNo.".into());
    }
    if crc32fast::hash(state).to_le_bytes() != file[8..12] {
        return Err("This save state is damaged.".into());
    }
    Ok(state)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::core::tests::test_rom;
    use std::sync::atomic::{AtomicU32, Ordering};

    pub fn temp_store() -> Store {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let name = format!(
            "missingno-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        Store::open(std::env::temp_dir().join(name)).unwrap()
    }

    impl Drop for Store {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn states_round_trip_and_damage_is_caught() {
        let store = temp_store();
        let (mut core, _) = Core::new(&test_rom()).unwrap();
        core.run_frame(1);
        store.write_state("aa", 2, &core).unwrap();

        assert_eq!(store.state("aa", 2).unwrap(), core.save_state());
        assert_eq!(store.slot_picture("aa", 2).unwrap(), core.picture());
        assert!(store.state("aa", 1).unwrap_err().contains("empty"));
        let used: Vec<bool> = store.slots("aa").iter().map(Option::is_some).collect();
        assert_eq!(used, [false, true, false, false]);

        let path = store.state_path("aa", 2);
        let mut file = fs::read(&path).unwrap();
        *file.last_mut().unwrap() ^= 1;
        fs::write(&path, &file).unwrap();
        assert!(store.state("aa", 2).unwrap_err().contains("damaged"));
        file.pop();
        fs::write(&path, &file).unwrap();
        assert!(store
            .state("aa", 2)
            .unwrap_err()
            .contains("different version"));
    }

    #[test]
    fn the_last_played_game_comes_first_and_only_once() {
        let store = temp_store();
        let game = |id: &str| Game {
            id: id.into(),
            name: id.into(),
            path: id.into(),
            last_played: 0,
        };
        for id in ["a", "b", "a"] {
            store.remember(game(id)).unwrap();
        }
        let ids: Vec<_> = store.games().into_iter().map(|g| g.id).collect();
        assert_eq!(ids, ["a", "b"]);
        store.forget("a").unwrap();
        assert_eq!(store.games().len(), 1);
    }
}

//! Safe wrapper around MissingNo-core.

use std::alloc::{alloc_zeroed, dealloc, handle_alloc_error, Layout};

pub const WIDTH: usize = 160;
pub const HEIGHT: usize = 144;
/// Four 2-bit pixels per byte.
pub const PICTURE_BYTES: usize = WIDTH * HEIGHT / 4;
/// 154 scanlines of 456 cycles.
const CYCLES_PER_FRAME: i32 = 154 * 456;

const HEADER_END: usize = 0x150;
/// 512 bank numbers of 16 KB each, the most an MBC5 cartridge can select.
const BANKED_SPAN: usize = 512 * 0x4000;

#[repr(C)]
struct RawInputs {
    left: bool,
    right: bool,
    up: bool,
    down: bool,
    a: bool,
    b: bool,
    select: bool,
    start: bool,
}

#[repr(C)]
struct RawCore {
    _private: [u8; 0],
}

extern "C" {
    fn missingno_core_size() -> u64;
    fn missingno_init(core: *mut RawCore, rom: *const u8) -> bool;
    fn missingno_cartROM_size(rom: *const u8) -> u64;
    fn missingno_cartRAM_size(rom: *const u8) -> u64;

    fn mn_app_picture(core: *const RawCore, out: *mut u8);
    fn mn_app_run(core: *mut RawCore, inputs: *const RawInputs, cycles: i32);
    fn mn_app_cart_ram(core: *mut RawCore) -> *mut u8;
    fn mn_app_cart_ram_capacity() -> u64;
    fn mn_app_rom_capacity() -> u64;
    fn mn_app_state_size() -> u64;
    fn mn_app_state_save(core: *const RawCore, out: *mut u8);
    fn mn_app_state_load(core: *mut RawCore, input: *const u8);
}

/// Bit order of the button byte the UI sends.
fn inputs_from_bits(bits: u8) -> RawInputs {
    let on = |bit: u8| bits & (1 << bit) != 0;
    RawInputs {
        right: on(0),
        left: on(1),
        up: on(2),
        down: on(3),
        a: on(4),
        b: on(5),
        select: on(6),
        start: on(7),
    }
}

/// What the app needs to know from the cartridge header.
#[derive(Debug, PartialEq)]
pub struct Header {
    pub ram_len: usize,
    pub battery: bool,
    pub color_only: bool,
}

pub fn read_header(rom: &[u8]) -> Result<Header, String> {
    if rom.len() < HEADER_END {
        return Err("This file is too small to be a Game Boy ROM.".into());
    }

    let mapper = rom[0x147];
    let unsupported = match mapper {
        0x00..=0x03 | 0x05 | 0x06 | 0x08 | 0x09 | 0x0F..=0x13 | 0x19..=0x1E => None,
        0x0B..=0x0D => Some("MMM01"),
        0x20 => Some("MBC6"),
        0x22 => Some("MBC7"),
        0xFC => Some("Game Boy Camera"),
        0xFD => Some("TAMA5"),
        0xFE => Some("HuC3"),
        0xFF => Some("HuC1"),
        _ => return Err("This does not look like a Game Boy ROM.".into()),
    };
    if let Some(name) = unsupported {
        return Err(format!("{name} cartridges are not supported yet."));
    }

    // SAFETY: both functions only read the header, which is present.
    let (rom_len, ram_len, capacity) = unsafe {
        (
            missingno_cartROM_size(rom.as_ptr()) as usize,
            missingno_cartRAM_size(rom.as_ptr()) as usize,
            mn_app_rom_capacity() as usize,
        )
    };
    if rom_len == 0 {
        return Err("This ROM's header has an unknown size.".into());
    }
    if rom_len > capacity {
        return Err(format!(
            "This is a {} MB ROM. MissingNo supports up to {} MB for now.",
            rom_len >> 20,
            capacity >> 20
        ));
    }
    if rom_len > rom.len() {
        return Err(format!(
            "This ROM is incomplete: {} KB of {} KB.",
            rom.len() / 1024,
            rom_len / 1024
        ));
    }

    // MBC2 has 512 bytes inside the mapper and declares no RAM.
    let ram_len = if matches!(mapper, 0x05 | 0x06) {
        512
    } else {
        ram_len
    };
    let battery = matches!(
        mapper,
        0x03 | 0x06 | 0x09 | 0x0F | 0x10 | 0x13 | 0x1B | 0x1E
    );

    Ok(Header {
        ram_len,
        battery: battery && ram_len > 0,
        color_only: rom[0x143] == 0xC0,
    })
}

pub struct Core {
    raw: *mut RawCore,
    layout: Layout,
    ram_len: usize,
}

// SAFETY: the core is plain memory with no thread affinity, and `Core` owns it.
unsafe impl Send for Core {}

impl Core {
    pub fn new(rom: &[u8]) -> Result<(Self, Header), String> {
        let header = read_header(rom)?;
        // The core does not wrap bank numbers to the ROM size, so a game that
        // selects a bank it does not have reads past the 2 MB ROM array. The
        // extra zeroed space keeps those reads inside this allocation.
        let size = (unsafe { missingno_core_size() } as usize).max(BANKED_SPAN);
        let layout = Layout::from_size_align(size, 16).expect("valid layout");

        // SAFETY: the size is not zero; `read_header` checked that `rom` holds
        // as many bytes as `missingno_init` copies.
        unsafe {
            let raw = alloc_zeroed(layout) as *mut RawCore;
            if raw.is_null() {
                handle_alloc_error(layout);
            }
            let core = Core {
                raw,
                layout,
                ram_len: header.ram_len.min(mn_app_cart_ram_capacity() as usize),
            };
            if !missingno_init(raw, rom.as_ptr()) {
                return Err("MissingNo could not start this ROM.".into());
            }
            Ok((core, header))
        }
    }

    pub fn run_frame(&mut self, buttons: u8) {
        let inputs = inputs_from_bits(buttons);
        unsafe { mn_app_run(self.raw, &inputs, CYCLES_PER_FRAME) }
    }

    pub fn picture(&self) -> Vec<u8> {
        let mut out = vec![0; PICTURE_BYTES];
        unsafe { mn_app_picture(self.raw, out.as_mut_ptr()) }
        out
    }

    pub fn ram(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(mn_app_cart_ram(self.raw), self.ram_len) }
    }

    pub fn load_ram(&mut self, data: &[u8]) {
        let ram =
            unsafe { std::slice::from_raw_parts_mut(mn_app_cart_ram(self.raw), self.ram_len) };
        let len = data.len().min(ram.len());
        ram[..len].copy_from_slice(&data[..len]);
    }

    pub fn state_len() -> usize {
        unsafe { mn_app_state_size() as usize }
    }

    pub fn save_state(&self) -> Vec<u8> {
        let mut out = vec![0; Self::state_len()];
        unsafe { mn_app_state_save(self.raw, out.as_mut_ptr()) }
        out
    }

    /// `state` must be the unmodified output of `save_state` from a build with
    /// the same core; `saves::unpack_state` checks that.
    pub fn load_state(&mut self, state: &[u8]) {
        assert_eq!(state.len(), Self::state_len());
        unsafe { mn_app_state_load(self.raw, state.as_ptr()) }
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        unsafe { dealloc(self.raw as *mut u8, self.layout) }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A 32 KB MBC1+RAM+battery ROM. It enables cartridge RAM, then forever
    /// copies the d-pad lines into the first RAM byte and into the BG palette.
    pub fn test_rom() -> Vec<u8> {
        let mut rom = vec![0; 0x8000];
        rom[0x100..0x104].copy_from_slice(&[0x00, 0xC3, 0x50, 0x01]); // jp $0150
        rom[0x134..0x138].copy_from_slice(b"TEST");
        rom[0x147] = 0x03;
        rom[0x149] = 0x02;
        let program = [
            0x3E, 0x0A, // ld a, $0A
            0xEA, 0x00, 0x00, // ld ($0000), a
            0x3E, 0x20, // ld a, $20
            0xE0, 0x00, // ldh ($00), a
            0xF0, 0x00, // ldh a, ($00)
            0xEA, 0x00, 0xA0, // ld ($A000), a
            0xE0, 0x47, // ldh ($47), a
            0x18, 0xF7, // jr -9
        ];
        rom[0x150..0x150 + program.len()].copy_from_slice(&program);
        rom
    }

    #[test]
    fn buttons_reach_the_game_and_ram_and_picture_come_back() {
        let (mut core, header) = Core::new(&test_rom()).unwrap();
        assert_eq!(
            header,
            Header {
                ram_len: 0x2000,
                battery: true,
                color_only: false
            }
        );

        core.run_frame(0);
        assert_eq!(core.ram()[0], 0xEF);
        core.run_frame(1 << 0); // right
        assert_eq!(core.ram()[0], 0xEE);
        // Every pixel is colour 0, so its shade is the low two palette bits.
        assert!(core.picture().iter().all(|&b| b == 0b10101010));
        core.run_frame(1 << 3); // down
        assert_eq!(core.ram()[0], 0xE7);
        core.run_frame(1 << 4); // A is not on the d-pad lines
        assert_eq!(core.ram()[0], 0xEF);
    }

    #[test]
    fn states_restore_the_machine() {
        let (mut core, _) = Core::new(&test_rom()).unwrap();
        core.run_frame(1);
        let state = core.save_state();
        core.run_frame(0);
        assert_ne!(core.ram()[0], 0xEE);
        core.load_state(&state);
        assert_eq!(core.ram()[0], 0xEE);
        assert_eq!(core.save_state(), state);
    }

    #[test]
    fn bad_files_are_refused_with_a_reason() {
        let refuse = |edit: fn(&mut Vec<u8>)| {
            let mut rom = test_rom();
            edit(&mut rom);
            Core::new(&rom).err().expect("should be refused")
        };
        assert!(refuse(|r| r.truncate(100)).contains("too small"));
        assert!(refuse(|r| r[0x148] = 1).contains("32 KB of 64 KB"));
        assert!(refuse(|r| r[0x148] = 7).contains("4 MB"));
        assert!(refuse(|r| r[0x148] = 0x77).contains("unknown size"));
        assert!(refuse(|r| r[0x147] = 0xFC).contains("Camera"));
        assert!(refuse(|r| r[0x147] = 0x77).contains("does not look like"));
    }

    #[test]
    fn a_bank_past_the_end_of_the_rom_does_not_crash() {
        let mut rom = test_rom();
        rom[0x147] = 0x1B; // MBC5
        let program = [
            0x3E, 0xFF, // ld a, $FF
            0xEA, 0x00, 0x20, // ld ($2000), a
            0xEA, 0x00, 0x30, // ld ($3000), a
            0xFA, 0xFF, 0x7F, // ld a, ($7FFF)
            0x18, 0xFB, // jr -5
        ];
        rom[0x150..0x150 + program.len()].copy_from_slice(&program);
        let (mut core, _) = Core::new(&rom).unwrap();
        core.run_frame(0);
    }
}

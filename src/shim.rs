//! The few things the app needs that MissingNo.h does not expose yet: the
//! palette, cartridge RAM and save states. This is the only file in the app
//! that knows about the core's internals; keep the mirrored layouts in sync
//! with lib/MissingNo-core/src/internal.

#![allow(dead_code)]

use std::mem::{offset_of, size_of};

pub const WIDTH: usize = 160;
pub const HEIGHT: usize = 144;
/// Four 2-bit pixels per byte.
pub const PICTURE_BYTES: usize = WIDTH * HEIGHT / 4;
pub const ROM_CAPACITY: usize = 0x200000;
pub const CART_RAM_CAPACITY: usize = 0x20000;

/// Everything after the ROM is machine state, and none of it is a pointer.
const STATE_OFFSET: usize = offset_of!(RawCore, r);

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Inputs {
    pub left: u8,
    pub right: u8,
    pub up: u8,
    pub down: u8,
    pub a: u8,
    pub b: u8,
    pub select: u8,
    pub start: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Mbc1Data {
    mode: i32,
    lo: u8,
    hi: u8,
    ram_enabled: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Mbc2Data {
    ram_enabled: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Mbc3Data {
    rom_bank: u8,
    ram_rtc_select: u8,
    latch_state: u8,
    rtc_regs: [u8; 5],
    latched_regs: [u8; 5],
    ram_rtc_enabled: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Mbc5Data {
    rom_bank_lo: u8,
    rom_bank_hi: u8,
    ram_bank: u8,
    ram_enabled: u8,
}

#[repr(C)]
union MbcData {
    mbc1: Mbc1Data,
    mbc2: Mbc2Data,
    mbc3: Mbc3Data,
    mbc5: Mbc5Data,
}

#[repr(C)]
pub struct MemData {
    internal_mem: [u8; 0x2000],
    sec_internal_mem: [u8; 0x7F],
    pub cart_mem: [u8; CART_RAM_CAPACITY],
    vram: [u8; 0x2000],
    io: [u8; 0x7F],
    sab: [u8; 0xA0],
    interr_en: u8,
    mbc_type: i32,
    mbc_data: MbcData,
    rom_bank: u64,
    ram_bank: u64,
    timer_counter: u16,
}

#[repr(C)]
struct Sprite {
    y: u8,
    x: u8,
    tile: u8,
    attributes: u8,
}

#[repr(C)]
pub struct Ppu {
    lcdc: u8,
    stat: u8,
    scy: u8,
    scx: u8,
    ly: u8,
    lyc: u8,
    pub bgp: u8,
    obp0: u8,
    obp1: u8,
    wy: u8,
    wx: u8,
    mode: i32,
    mode_clock: u16,
    stat_line: u8,
    sprites: [Sprite; 10],
    sprite_count: u8,
    window_line: u8,
    pub framebuffer: [u8; WIDTH * HEIGHT],
}

#[repr(C)]
pub struct RawCore {
    rom: [u8; ROM_CAPACITY],
    r: [u8; 8],
    sp: u16,
    pc: u16,
    cpu_cycles: u8,
    ime: u8,
    ime_delay: u8,
    halted: u8,
    stopped: u8,
    halt_bug: u8,
    inputs: Inputs,
    input_lines: u8,
    pub mem: MemData,
    pub ppu: Ppu,
}

extern "C" {
    fn missingno_core_size() -> u64;
    fn missingno_init(core: *mut RawCore, rom: *const u8) -> bool;
    fn missingno_cartROM_size(rom: *const u8) -> u64;
    fn missingno_cartRAM_size(rom: *const u8) -> u64;
    fn missingno_tick(core: *mut RawCore, inputs: *const Inputs);
}

/// Checks that the mirrored layout matches the compiled core's `MN_Emu`.
pub fn layout_matches() -> bool {
    size_of::<RawCore>() == core_size()
}

pub fn core_size() -> usize {
    unsafe { missingno_core_size() as usize }
}

/// Returns the ROM and RAM sizes declared in the cartridge header.
pub fn read_cart_sizes(rom: &[u8]) -> (usize, usize) {
    unsafe {
        (
            missingno_cartROM_size(rom.as_ptr()) as usize,
            missingno_cartRAM_size(rom.as_ptr()) as usize,
        )
    }
}

pub unsafe fn init(core: *mut RawCore, rom: &[u8]) -> bool {
    missingno_init(core, rom.as_ptr())
}

pub unsafe fn run(core: *mut RawCore, inputs: &Inputs, cycles: i32) {
    for _ in 0..cycles {
        missingno_tick(core, inputs);
    }
}

/// Writes the picture as shades 0-3, four pixels per byte, first pixel lowest.
pub fn picture(core: &RawCore, out: &mut [u8]) {
    debug_assert_eq!(out.len(), PICTURE_BYTES);
    let bgp = core.ppu.bgp;
    for (i, pixel) in core.ppu.framebuffer.chunks_exact(4).enumerate() {
        let mut packed = 0;
        for (p, &color) in pixel.iter().enumerate() {
            let shade = (bgp >> ((color & 3) * 2)) & 3;
            packed |= shade << (p * 2);
        }
        out[i] = packed;
    }
}

pub fn state_size() -> usize {
    size_of::<RawCore>() - STATE_OFFSET
}

pub unsafe fn state_save(core: *const RawCore, out: &mut [u8]) {
    debug_assert_eq!(out.len(), state_size());
    let bytes = (core as *const u8).add(STATE_OFFSET);
    std::ptr::copy_nonoverlapping(bytes, out.as_mut_ptr(), out.len());
}

pub unsafe fn state_load(core: *mut RawCore, input: &[u8]) {
    debug_assert_eq!(input.len(), state_size());
    let bytes = (core as *mut u8).add(STATE_OFFSET);
    std::ptr::copy_nonoverlapping(input.as_ptr(), bytes, input.len());
}

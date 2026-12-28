//! Bindings to the public MissingNo-core API in
//! `lib/MissingNo-core/include/MissingNo/MissingNo.h`. The core owns all
//! emulator state behind an opaque pointer; this file is the only place in the
//! app that calls into C.

#![allow(dead_code)]

use std::mem::size_of;

pub const WIDTH: usize = 160;
pub const HEIGHT: usize = 144;
/// Four 2-bit pixels per byte.
pub const PICTURE_BYTES: usize = WIDTH * HEIGHT / 4;
pub const ROM_CAPACITY: usize = 0x200000;
pub const CART_RAM_CAPACITY: usize = 0x20000;

/// Opaque storage for a `MissingNoCore`, allocated by the caller.
#[repr(C)]
pub struct MissingNoCore {
    _private: [u8; 0],
}

/// Matches `MN_Inputs`; `bool` has the same layout as C99 `_Bool`.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Inputs {
    pub left: bool,
    pub right: bool,
    pub up: bool,
    pub down: bool,
    pub a: bool,
    pub b: bool,
    pub select: bool,
    pub start: bool,
}

const _: () = assert!(size_of::<Inputs>() == 8);

extern "C" {
    fn missingno_cartROM_size(rom: *const u8) -> usize;
    fn missingno_cartRAM_size(rom: *const u8) -> usize;
    fn missingno_core_size() -> usize;
    fn missingno_init(core: *mut MissingNoCore, rom: *const u8) -> bool;
    fn missingno_framebuffer(core: *mut MissingNoCore) -> *const u8;
    fn missingno_cartRAM(core: *mut MissingNoCore) -> *mut u8;
    fn missingno_state_size() -> usize;
    fn missingno_state_serialize(core: *const MissingNoCore, out: *mut u8, size: usize) -> bool;
    fn missingno_state_deserialize(core: *mut MissingNoCore, input: *const u8, size: usize)
        -> bool;
    fn missingno_tick(core: *mut MissingNoCore, inputs: *const Inputs);
}

pub fn core_size() -> usize {
    unsafe { missingno_core_size() }
}

/// Returns the ROM and RAM sizes declared in the cartridge header.
pub fn read_cart_sizes(rom: &[u8]) -> (usize, usize) {
    unsafe {
        (
            missingno_cartROM_size(rom.as_ptr()),
            missingno_cartRAM_size(rom.as_ptr()),
        )
    }
}

pub unsafe fn init(core: *mut MissingNoCore, rom: &[u8]) -> bool {
    missingno_init(core, rom.as_ptr())
}

pub unsafe fn run(core: *mut MissingNoCore, inputs: &Inputs, cycles: i32) {
    for _ in 0..cycles {
        missingno_tick(core, inputs);
    }
}

/// Packs the palette-mapped shades as 2-bit pixels, four to a byte, first
/// pixel in the low bits.
pub unsafe fn picture(core: *mut MissingNoCore, out: &mut [u8]) {
    debug_assert_eq!(out.len(), PICTURE_BYTES);
    let framebuffer = missingno_framebuffer(core);
    let framebuffer = std::slice::from_raw_parts(framebuffer, WIDTH * HEIGHT);
    for (i, pixel) in framebuffer.chunks_exact(4).enumerate() {
        let mut packed = 0;
        for (p, &shade) in pixel.iter().enumerate() {
            debug_assert!(shade < 4);
            packed |= shade << (p * 2);
        }
        out[i] = packed;
    }
}

/// The flat backing store for cartridge RAM, 128 KiB long.
pub unsafe fn cart_ram(core: *mut MissingNoCore) -> *mut u8 {
    missingno_cartRAM(core)
}

pub fn state_size() -> usize {
    unsafe { missingno_state_size() }
}

pub unsafe fn state_save(core: *const MissingNoCore, out: &mut [u8]) {
    debug_assert_eq!(out.len(), state_size());
    let ok = missingno_state_serialize(core, out.as_mut_ptr(), out.len());
    assert!(ok, "MissingNo could not serialize the core state");
}

pub unsafe fn state_load(core: *mut MissingNoCore, input: &[u8]) -> bool {
    missingno_state_deserialize(core, input.as_ptr(), input.len())
}

/*
 * The few things the app needs that MissingNo.h does not expose yet: the
 * palette, cartridge RAM and save states. This is the only file in the app that
 * knows about the core's internals.
 */
#include <stddef.h>
#include <string.h>

#include <MissingNo/MissingNo.h>

#include "internal/emulator.h"

/* Everything after the ROM is machine state, and none of it is a pointer. */
#define STATE_OFFSET offsetof(MN_Emu, r)

/* Writes the picture as shades 0-3, four pixels per byte, first pixel lowest. */
void mn_app_picture(const MissingNoCore *core, mn_u8 *out) {
    const mn_u8 *pixels = core->ppu.framebuffer;
    const mn_u8 bgp = core->ppu.BGP;

    for (int i = 0; i < MN_WIDTH * MN_HEIGHT; i += 4) {
        mn_u8 packed = 0;
        for (int p = 0; p < 4; p++) {
            mn_u8 shade = (bgp >> ((pixels[i + p] & 3) * 2)) & 3;
            packed |= (mn_u8)(shade << (p * 2));
        }
        out[i / 4] = packed;
    }
}

void mn_app_run(MissingNoCore *core, const MissingNoInputs *inputs, int cycles) {
    while (cycles-- > 0)
        missingno_tick(core, inputs);
}

mn_u8 *mn_app_cart_ram(MissingNoCore *core) {
    return core->mem.cart_mem;
}

mn_size mn_app_cart_ram_capacity(void) {
    return sizeof(((MN_Emu *)0)->mem.cart_mem);
}

mn_size mn_app_rom_capacity(void) {
    return sizeof(((MN_Emu *)0)->ROM);
}

mn_size mn_app_state_size(void) {
    return sizeof(MN_Emu) - STATE_OFFSET;
}

void mn_app_state_save(const MissingNoCore *core, mn_u8 *out) {
    memcpy(out, (const mn_u8 *)core + STATE_OFFSET, sizeof(MN_Emu) - STATE_OFFSET);
}

void mn_app_state_load(MissingNoCore *core, const mn_u8 *in) {
    memcpy((mn_u8 *)core + STATE_OFFSET, in, sizeof(MN_Emu) - STATE_OFFSET);
}

// The functions the browser version calls. `mn_size` is 64 bits wide in the core,
// which JavaScript would see as a BigInt, so sizes are passed as `unsigned int` here.
#include <MissingNo/MissingNo.h>

#define CYCLES_PER_FRAME (154 * 456)

unsigned int web_core_size(void) {
    return (unsigned int)missingno_core_size();
}

unsigned int web_rom_size(const mn_u8* rom) {
    return (unsigned int)missingno_cartROM_size(rom);
}

unsigned int web_ram_size(const mn_u8* rom) {
    return (unsigned int)missingno_cartRAM_size(rom);
}

int web_init(MissingNoCore* core, const mn_u8* rom) {
    return missingno_init(core, rom);
}

// Same bit order as `inputs_from_bits` in src/core.rs.
void web_run_frame(MissingNoCore* core, unsigned int bits) {
    MissingNoInputs inputs;
    inputs.DPadR = (bits >> 0) & 1;
    inputs.DPadL = (bits >> 1) & 1;
    inputs.DPadU = (bits >> 2) & 1;
    inputs.DPadD = (bits >> 3) & 1;
    inputs.A = (bits >> 4) & 1;
    inputs.B = (bits >> 5) & 1;
    inputs.Select = (bits >> 6) & 1;
    inputs.Start = (bits >> 7) & 1;
    for (int i = 0; i < CYCLES_PER_FRAME; i++)
        missingno_tick(core, &inputs);
}

// Four 2-bit pixels per byte, first pixel in the low bits.
void web_picture(MissingNoCore* core, mn_u8* out) {
    const mn_u8* shades = missingno_framebuffer(core);
    for (int i = 0; i < MN_WIDTH * MN_HEIGHT; i += 4)
        out[i / 4] = (mn_u8)(shades[i] | shades[i + 1] << 2 | shades[i + 2] << 4 |
                             shades[i + 3] << 6);
}

mn_u8* web_cart_ram(MissingNoCore* core) {
    return missingno_cartRAM(core);
}

unsigned int web_state_size(void) {
    return (unsigned int)missingno_state_size();
}

int web_state_save(const MissingNoCore* core, mn_u8* out) {
    return missingno_state_serialize(core, out, missingno_state_size());
}

int web_state_load(MissingNoCore* core, const mn_u8* in) {
    return missingno_state_deserialize(core, in, missingno_state_size());
}

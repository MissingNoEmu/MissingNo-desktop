#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <SDL3/SDL.h>

#include <MissingNo/MissingNo.h>

#include "internal/emulator.h"

#define WINDOW_SCALE 4

/* 154 scanlines * 456 cycles per scanline */
#define CYCLES_PER_FRAME (154 * 456)

/* 4194304 Hz / 70224 cycles per frame = 59.7275 FPS */
#define FRAME_NS 16742706ULL

static const Uint32 DMG_PALETTE[4] = {
    0xFFFFFFFFu, /* shade 0: white */
    0xFFAAAAAAu, /* shade 1: light gray */
    0xFF555555u, /* shade 2: dark gray */
    0xFF000000u  /* shade 3: black */
};

static bool load_rom(const char *path, mn_u8 **out_data) {
    FILE *file = fopen(path, "rb");
    if (!file) {
        fprintf(stderr, "Failed to open ROM '%s': %s\n", path, strerror(errno));
        return false;
    }

    if (fseek(file, 0, SEEK_END) != 0) {
        fprintf(stderr, "Failed to seek ROM '%s': %s\n", path, strerror(errno));
        fclose(file);
        return false;
    }

    long file_size = ftell(file);
    if (file_size < 0) {
        fprintf(stderr, "Failed to determine size of ROM '%s': %s\n", path, strerror(errno));
        fclose(file);
        return false;
    }

    if (file_size < 0x150) {
        fprintf(stderr, "ROM '%s' is too small to be a Game Boy ROM\n", path);
        fclose(file);
        return false;
    }

    rewind(file);

    mn_u8 *data = malloc((size_t)file_size);
    if (!data) {
        fprintf(stderr, "Failed to allocate memory for ROM '%s'\n", path);
        fclose(file);
        return false;
    }

    if (fread(data, 1, (size_t)file_size, file) != (size_t)file_size) {
        fprintf(stderr, "Failed to read ROM '%s'\n", path);
        free(data);
        fclose(file);
        return false;
    }

    fclose(file);

    mn_size declared_size = missingno_cartROM_size(data);
    if (declared_size == 0) {
        fprintf(stderr, "ROM '%s' has an unsupported ROM size header\n", path);
        free(data);
        return false;
    }

    if (declared_size > (mn_size)file_size) {
        fprintf(stderr, "ROM '%s' is truncated (expected %llu bytes, got %ld)\n",
                path, (unsigned long long)declared_size, file_size);
        free(data);
        return false;
    }

    if (declared_size > 2 * 1024 * 1024) {
        fprintf(stderr, "ROM '%s' uses %llu-byte ROMs, which MissingNo-core does not support yet\n",
                path, (unsigned long long)declared_size);
        free(data);
        return false;
    }

    *out_data = data;
    return true;
}

static void update_inputs(MN_Inputs *inputs) {
    const bool *keys = SDL_GetKeyboardState(NULL);

    memset(inputs, 0, sizeof(*inputs));
    if (!keys)
        return;

    inputs->DPadU = keys[SDL_SCANCODE_UP];
    inputs->DPadD = keys[SDL_SCANCODE_DOWN];
    inputs->DPadL = keys[SDL_SCANCODE_LEFT];
    inputs->DPadR = keys[SDL_SCANCODE_RIGHT];
    inputs->A = keys[SDL_SCANCODE_Z];
    inputs->B = keys[SDL_SCANCODE_X];
    inputs->Start = keys[SDL_SCANCODE_RETURN];
    inputs->Select = keys[SDL_SCANCODE_RSHIFT];
}

static bool render_frame(SDL_Renderer *renderer, SDL_Texture *texture,
                         const MissingNoCore *core) {
    Uint32 pixels[MN_WIDTH * MN_HEIGHT];
    const mn_u8 bgp = core->ppu.BGP;

    for (int i = 0; i < MN_WIDTH * MN_HEIGHT; i++) {
        mn_u8 color = core->ppu.framebuffer[i] & 0x03;
        mn_u8 shade = (bgp >> (color * 2)) & 0x03;
        pixels[i] = DMG_PALETTE[shade];
    }

    if (!SDL_UpdateTexture(texture, NULL, pixels, MN_WIDTH * (int)sizeof(Uint32))) {
        fprintf(stderr, "SDL_UpdateTexture failed: %s\n", SDL_GetError());
        return false;
    }

    if (!SDL_RenderClear(renderer)) {
        fprintf(stderr, "SDL_RenderClear failed: %s\n", SDL_GetError());
        return false;
    }

    if (!SDL_RenderTexture(renderer, texture, NULL, NULL)) {
        fprintf(stderr, "SDL_RenderTexture failed: %s\n", SDL_GetError());
        return false;
    }

    if (!SDL_RenderPresent(renderer)) {
        fprintf(stderr, "SDL_RenderPresent failed: %s\n", SDL_GetError());
        return false;
    }

    return true;
}

int main(int argc, char *argv[]) {
    if (argc != 2) {
        fprintf(stderr, "Usage: %s <rom.gb>\n", argv[0]);
        return EXIT_FAILURE;
    }

    int status = EXIT_FAILURE;
    mn_u8 *rom_data = NULL;
    MissingNoCore *core = NULL;
    SDL_Window *window = NULL;
    SDL_Renderer *renderer = NULL;
    SDL_Texture *texture = NULL;
    bool sdl_initialized = false;

    if (!load_rom(argv[1], &rom_data))
        goto cleanup;

    core = calloc(1, missingno_core_size());
    if (!core) {
        fprintf(stderr, "Failed to allocate emulator state\n");
        goto cleanup;
    }

    if (!missingno_init(core, rom_data)) {
        fprintf(stderr, "Failed to initialize ROM '%s'\n", argv[1]);
        goto cleanup;
    }

    free(rom_data);
    rom_data = NULL;

    /* Global checksums are often stale, so only warn about logo/header issues. */
    MissingNo_Verification verification = missingno_verify(core);
    if (verification == MN_NINTENDO_GRAPHIC) {
        fprintf(stderr, "Warning: ROM failed Nintendo logo check\n");
    } else if (verification == MN_HEADER_CHECKSUM) {
        fprintf(stderr, "Warning: ROM header checksum mismatch\n");
    }

    char game_title[16] = {0};
    missingno_game_title(core, game_title);

    char window_title[64];
    if (game_title[0] != '\0') {
        snprintf(window_title, sizeof(window_title), "MissingNo - %s", game_title);
    } else {
        snprintf(window_title, sizeof(window_title), "MissingNo");
    }

    if (!SDL_Init(SDL_INIT_VIDEO)) {
        fprintf(stderr, "Unable to initialize SDL: %s\n", SDL_GetError());
        goto cleanup;
    }
    sdl_initialized = true;

    window = SDL_CreateWindow(window_title, MN_WIDTH * WINDOW_SCALE,
                              MN_HEIGHT * WINDOW_SCALE, SDL_WINDOW_RESIZABLE);
    if (!window) {
        fprintf(stderr, "Unable to create window: %s\n", SDL_GetError());
        goto cleanup;
    }

    renderer = SDL_CreateRenderer(window, NULL);
    if (!renderer) {
        fprintf(stderr, "Unable to create renderer: %s\n", SDL_GetError());
        goto cleanup;
    }

    if (!SDL_SetRenderLogicalPresentation(renderer, MN_WIDTH, MN_HEIGHT,
                                         SDL_LOGICAL_PRESENTATION_INTEGER_SCALE)) {
        fprintf(stderr, "Unable to set logical presentation: %s\n", SDL_GetError());
        goto cleanup;
    }

    texture = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_ARGB8888,
                                SDL_TEXTUREACCESS_STREAMING, MN_WIDTH, MN_HEIGHT);
    if (!texture) {
        fprintf(stderr, "Unable to create texture: %s\n", SDL_GetError());
        goto cleanup;
    }

    if (!SDL_SetTextureScaleMode(texture, SDL_SCALEMODE_NEAREST)) {
        fprintf(stderr, "Unable to set texture scale mode: %s\n", SDL_GetError());
        goto cleanup;
    }

    bool running = true;
    MN_Inputs inputs = {0};
    Uint64 next_frame_ns = SDL_GetTicksNS();

    while (running) {
        SDL_Event event;
        while (SDL_PollEvent(&event)) {
            if (event.type == SDL_EVENT_QUIT)
                running = false;
            else if (event.type == SDL_EVENT_KEY_DOWN &&
                     event.key.scancode == SDL_SCANCODE_ESCAPE && !event.key.repeat)
                running = false;
        }

        if (!running)
            break;

        update_inputs(&inputs);

        for (int cycle = 0; cycle < CYCLES_PER_FRAME; cycle++)
            missingno_tick(core, &inputs);

        if (!render_frame(renderer, texture, core))
            goto cleanup;

        next_frame_ns += FRAME_NS;
        Uint64 now_ns = SDL_GetTicksNS();
        if (now_ns < next_frame_ns) {
            SDL_DelayNS(next_frame_ns - now_ns);
        } else if (now_ns - next_frame_ns > FRAME_NS * 4) {
            /* Skip ahead after a long stall instead of trying to catch up. */
            next_frame_ns = now_ns;
        }
    }

    status = EXIT_SUCCESS;

cleanup:
    if (texture)
        SDL_DestroyTexture(texture);
    if (renderer)
        SDL_DestroyRenderer(renderer);
    if (window)
        SDL_DestroyWindow(window);
    if (sdl_initialized)
        SDL_Quit();
    free(core);
    free(rom_data);

    return status;
}

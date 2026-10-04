// Vibecoded

#include <string.h>
#include <stdint.h>

#include <SDL3/SDL.h>

#include "../lib/MissingNo-core/src/internal/emulator.h"

static MN_Emu emu;
/* rows of '0'..'3' chars -> 2bpp tile at tile index idx ($8000 addressing) */
static void put_tile(int idx, const char *rows[8])
{
    for (int y = 0; y < 8; y++)
    {
        mn_u8 lo = 0, hi = 0;
        for (int x = 0; x < 8; x++)
        {
            int c = rows[y][x] - '0';
            lo |= (c & 1) << (7 - x);
            hi |= ((c >> 1) & 1) << (7 - x);
        }
        emu.mem.VRAM[idx * 16 + y * 2]     = lo;
        emu.mem.VRAM[idx * 16 + y * 2 + 1] = hi;
    }
}

static void setup_test(void)
{
    memset(&emu, 0, sizeof(emu));

    MN_PPU *ppu = &emu.ppu;

    /*
     * 0x97 = 1001 0111
     * bit 7 LCD on | bit 4 tiles @ $8000 | bit 3 = 0 -> BG map @ $9800
     * bit 2 8x16 OBJ | bit 1 OBJ on | bit 0 BG on
     */
    ppu->LCDC = 0x97;
    ppu->LY = 0;
    ppu->mode = MN_OAM_scan;
    ppu->mode_clock = 0;

    /* ---- BG tiles: 0 = blank white (memset), 1 = grass ---- */
    const char *grass[8] = {
        "00300030",
        "03200230",
        "03220220",
        "32222222",
        "02202202",
        "03222232",
        "22222222",
        "23222232",
    };
    put_tile(1, grass);

    /* ---- Player, facing down. Left half only; right half = X-flip ---- */
    /* 8x16 sprite: tile 2 = top 8 rows, tile 3 = bottom 8 rows */
    const char *p_top[8] = {
        "00003333",
        "00032222",
        "00322222",
        "03222222",
        "03333333",
        "03111111",
        "03131111",
        "03111111",
    };
    const char *p_bot[8] = {
        "00311111",
        "00333333",
        "03222222",
        "03122222",
        "03222222",
        "00322333",
        "00322300",
        "00333300",
    };
    put_tile(2, p_top);
    put_tile(3, p_bot);

    /* ---- BG map (20x18 visible), 'g' = grass, anything else = blank ---- */
    static const char *map[18] = {
        "....................",
        "....................",
        "..gggg........ggggg.",
        "..gggg.......gggggg.",
        "..gggg.......ggggg..",
        "...gg...............",
        "....................",
        "....................",
        "....................",
        "....................",
        "....................",
        "..........gggg......",
        ".........ggggg......",
        ".........gggg.......",
        "....................",
        ".gggggg.............",
        ".gggggg.............",
        "....................",
    };
    for (int y = 0; y < 18; y++)
        for (int x = 0; x < 20; x++)
            emu.mem.VRAM[0x1800 + y * 32 + x] = (map[y][x] == 'g');

    /* ---- OAM: two 8x16 sprites, right one mirrored ---- */
    int px = 72, py = 56;

    emu.mem.SAB[0] = py + 16;
    emu.mem.SAB[1] = px + 8;
    emu.mem.SAB[2] = 2;
    emu.mem.SAB[3] = 0x00;

    emu.mem.SAB[4] = py + 16;
    emu.mem.SAB[5] = px + 16;
    emu.mem.SAB[6] = 2;
    emu.mem.SAB[7] = 0x20; /* X flip */
}
int main(void)
{
    setup_test();

    if (!SDL_Init(SDL_INIT_VIDEO))
    {
        SDL_Log(
            "Unable to initialize SDL: %s",
            SDL_GetError());

        return 1;
    }

    SDL_Window *window = SDL_CreateWindow(
        "MissingNo PPU",
        MN_WIDTH * 4,
        MN_HEIGHT * 4,
        0);

    SDL_Renderer *renderer = window
        ? SDL_CreateRenderer(window, NULL)
        : NULL;

    SDL_Texture *texture = renderer
        ? SDL_CreateTexture(
              renderer,
              SDL_PIXELFORMAT_ARGB8888,
              SDL_TEXTUREACCESS_STREAMING,
              MN_WIDTH,
              MN_HEIGHT)
        : NULL;

    if (!window || !renderer || !texture)
    {
        SDL_Log(
            "Unable to create SDL display: %s",
            SDL_GetError());

        SDL_DestroyTexture(texture);
        SDL_DestroyRenderer(renderer);
        SDL_DestroyWindow(window);
        SDL_Quit();

        return 1;
    }

    SDL_SetTextureScaleMode(
        texture,
        SDL_SCALEMODE_NEAREST);

    bool running = true;

    while (running)
    {
        SDL_Event event;

        while (SDL_PollEvent(&event))
        {
            if (event.type == SDL_EVENT_QUIT)
                running = false;
        }

        /*
         * Run one complete Game Boy frame:
         *
         * 154 scanlines
         * 456 cycles per scanline
         */
        for (int cycle = 0; cycle < 154 * 456; cycle++)
        {
            mn_ppu_tick(&emu);
        }

        /*
         * Convert framebuffer color indices
         * into ARGB8888.
         */
        uint32_t pixels[MN_WIDTH * MN_HEIGHT];

        static const uint32_t colors[] = {
            0xFFFFFFFF, /* color 0 */
            0xFFAAAAAA, /* color 1 */
            0xFF555555, /* color 2 */
            0xFF000000  /* color 3 */
        };

        for (int i = 0; i < MN_WIDTH * MN_HEIGHT; i++)
        {
            pixels[i] =
                colors[emu.ppu.framebuffer[i] & 3];
        }

        if (!SDL_UpdateTexture(
                texture,
                NULL,
                pixels,
                MN_WIDTH * (int)sizeof(uint32_t)))
        {
            SDL_Log(
                "SDL_UpdateTexture failed: %s",
                SDL_GetError());

            running = false;
            continue;
        }

        if (!SDL_RenderClear(renderer))
        {
            SDL_Log(
                "SDL_RenderClear failed: %s",
                SDL_GetError());

            running = false;
            continue;
        }

        if (!SDL_RenderTexture(
                renderer,
                texture,
                NULL,
                NULL))
        {
            SDL_Log(
                "SDL_RenderTexture failed: %s",
                SDL_GetError());

            running = false;
            continue;
        }

        if (!SDL_RenderPresent(renderer))
        {
            SDL_Log(
                "SDL_RenderPresent failed: %s",
                SDL_GetError());

            running = false;
            continue;
        }

        SDL_Delay(16);
    }

    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();

    return 0;
}
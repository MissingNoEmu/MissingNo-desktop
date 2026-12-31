# MissingNo-desktop

A [Tauri](https://tauri.app) desktop app for [MissingNo-core](https://github.com/MissingNoEmu/MissingNo-core), with a game list, saves, save states and settings.

## Download

Prebuilt packages are available on the [GitHub Releases](https://github.com/MissingNoEmu/MissingNo-desktop/releases) page. Releases bundle the app with the MissingNo-core commit in `lib/MissingNo-core`.

- **Linux:** the app needs WebKitGTK 4.1 and GTK 3 at runtime; install them from your distribution's package manager.
- **macOS and Windows:** release builds are unsigned. On macOS, Gatekeeper may block the app until you allow it in System Settings → Privacy & Security; on Windows, SmartScreen may warn about an unrecognized publisher.

## Getting the source

Clone with

```
git clone --recurse-submodules https://github.com/MissingNoEmu/MissingNo-desktop.git
```

or populate `lib/MissingNo-core` with

```
git submodule update --init --recursive
```

Update to the latest commit in MissingNo-core with

```
git submodule update --remote
git add lib/MissingNo-core
git commit -m "Update MissingNo-core"
```

## Building and running

You need [Rust](https://rustup.rs), a C compiler (used to build the MissingNo-core submodule) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system, then the Tauri command line tool:

```
cargo install tauri-cli --version "^2" --locked
```

There is no Node.js step: the UI in `ui/` is plain HTML, CSS and JavaScript.

```
make                 # run the app (debug build)
make test            # run the tests
make release         # build the installers, in target/release/bundle
```

Without Make, run `cargo tauri dev`, `cargo test` or `cargo tauri build` from the repository root.

### In the browser

`web/` turns the same UI into a web page, with MissingNo-core as WebAssembly. It needs Node.js and a compiler for wasm32: clang with `wasm-ld`, or [Zig](https://ziglang.org).

```
node web/build.mjs                    # writes target/web; for Zig, set WASM_CC="zig cc"
node web/serve.mjs                    # http://127.0.0.1:8140/
```

`target/web` is a static site, so any web server can host it. Games, saves and save states stay in the browser that opened them. Settings has a button that downloads the save of the running game.

## Using it

Open a ROM with the button, by dropping it on the window, or from the command line (`missingno path/to/rom.gb`).

- **Battery saves** are written about two seconds after the game changes them, and when you close the game. They are named after the ROM's CRC-32, so moving or renaming a ROM keeps its save. Settings has a button that opens the folder.
- **Save states** only load in a build with the same core state layout. Use the game's own save for anything you want to keep.
- **Settings** open beside or below a running game, so you see each change on it. The game is paused, and its last two seconds are replayed.
- **Picture settings:** an effect (Game Boy LCD, CRT TV, Glow or Smooth edges), LCD ghosting, colour, contrast, warmth, hue, and a light. The light is a backlight or a torch. The torch follows the mouse, and the wheel changes the size of its spot. The effects are WebGL shaders in `ui/effects.js`; add an entry to `EFFECTS` there to make a new one.
- **Not there yet**, because MissingNo-core does not have it: sound, Game Boy Color, ROMs over 2 MB, and a running clock in MBC3 games.

`src/shim.rs` is the only file that calls into MissingNo-core, using the public API in `lib/MissingNo-core/include/MissingNo/MissingNo.h`. If the core's public API changes, that is the file to update.

## Controls

| Action       | Key           |
| ------------ | ------------- |
| D-pad        | Arrow keys    |
| A            | Z             |
| B            | X             |
| Start        | Enter         |
| Select       | Right Shift   |
| Menu         | Escape        |
| Fast-forward | Tab (hold)    |
| Quick save / quick load | F5 / F8 |
| Fullscreen   | F11           |
| Freeze the torch | F, left click, or press the right stick |
| Move the torch | Mouse, I / J / K / L, or the right stick |

All keys except Escape can be changed in Settings, and controllers with a standard layout work too.

## License

This project is licensed under the MIT license. See LICENSE file for more details.

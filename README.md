# MissingNo-desktop

Desktop implementation of MissingNo-core

There are two programs in this repository:

- **the app** (`app/`): a [Tauri](https://tauri.app) desktop app with a game list, saves, save states and settings
- **the SDL player** (`src/`): a single C file that runs one ROM, useful for working on the core

## Usage

### Getting the source

Clone with

```
git clone --recurse-submodules https://github.com/MissingNoEmu/MissingNo-desktop.git
```

or populate `lib/MissingNo-core` with

```
git submodule update --init --recursive
```

Update to latest commit in MissingNo-core with

```
git submodule update --remote
git add lib/MissingNo-core
git commit -m "Update MissingNo-core"
```
### The app

You need [Rust](https://rustup.rs), a C compiler and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system, then the Tauri command line tool:

```
cargo install tauri-cli --version "^2" --locked
```

There is no Node.js step: the UI in `app/ui` is plain HTML, CSS and JavaScript.

```
make app             # run the app (debug build)

make app-test        # run the app's tests

make app-release     # build the installers, in app/target/release/bundle
```

Without Make, run `cargo tauri dev`, `cargo test` or `cargo tauri build` in `app/`.

Open a ROM with the button, by dropping it on the window, or from the command line (`missingno path/to/rom.gb`).

- **Battery saves** are written about two seconds after the game changes them, and when you close the game. They are named after the ROM's CRC-32, so moving or renaming a ROM keeps its save. Settings has a button that opens the folder.
- **Save states** only load in a build with the same core state layout. Use the game's own save for anything you want to keep.
- **Not there yet**, because MissingNo-core does not have it: sound, Game Boy Color, ROMs over 2 MB, and a running clock in MBC3 games.

`app/src/shim.c` reads the core's internal structs for the palette, cartridge RAM and save states. If a core update changes those structs, that is the file to fix.

### The SDL player

#### Prerequisites
- CMake (required)
- Ninja (default generator) or GNU Make

#### Using wrapper Makefile
> The Makefile lists Ninja as the default build system, which you need to have installed on your system. If you wish to use GNU Make instead, use `GENERATOR=Make` as an argument, or edit line 3 of Makefile to `GENERATOR ?= Make`.

> Note that if you're switching build systems, you must delete the current `build/` directory.

```
make                 # normal build

make ppu             # Build and run the ppu test

make run ROM="path"  # Build and run with a ROM file

make release         # clean + optimised build

make clean           # remove build/ and bin/
```

#### Using CMake directly (with Ninja)

```
# Configure (Debug by default)
cmake -S . -B build -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DCMAKE_BUILD_TYPE=Debug

# Build
cmake --build build

# Run
./build/MissingNo-desktop "path/to/rom.gb"   # On Windows: .\build\MissingNo-desktop.exe "path\to\rom.gb"

# Release build (optional)
cmake -S . -B build -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DCMAKE_BUILD_TYPE=Release
cmake --build build
```

## Controls

| Action       | Key           |
| ------------ | ------------- |
| D-pad        | Arrow keys    |
| A            | Z             |
| B            | X             |
| Start        | Enter         |
| Select       | Right Shift   |
| Quit (SDL player) / menu (app) | Escape |
| Fast-forward (app) | Tab (hold) |
| Quick save / quick load (app) | F5 / F8 |
| Fullscreen (app) | F11       |

In the app, all keys except Escape can be changed in Settings, and controllers with a standard layout work too.

The SDL player opens in a resizable window at 4x scale. The 160x144 Game Boy framebuffer is scaled by an integer factor with nearest-neighbor filtering.

## License

This project is licensed under the MIT license. See LICENSE file for more details.

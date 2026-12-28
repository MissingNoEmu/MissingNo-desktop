#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod core;
mod player;
mod saves;
mod shim;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, RunEvent, State, WebviewWindow, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use player::{Loaded, Player};
use saves::{Game, Store};

/// The ROM given on the command line, until the UI asks for it.
struct StartupRom(Mutex<Option<PathBuf>>);

fn picture_response(picture: Option<Vec<u8>>) -> Response {
    Response::new(picture.unwrap_or_default())
}

#[tauri::command]
fn connect(player: State<Player>, frames: Channel<InvokeResponseBody>) {
    player.on_frame(Box::new(move |picture| {
        // Fails only while the window is going away.
        let _ = frames.send(InvokeResponseBody::Raw(picture));
    }));
}

#[tauri::command]
fn startup_rom(rom: State<StartupRom>) -> Option<PathBuf> {
    rom.0.lock().unwrap().take()
}

#[tauri::command]
async fn pick_rom(app: AppHandle, window: WebviewWindow) -> Option<PathBuf> {
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("Open a Game Boy ROM")
        .add_filter("Game Boy ROM", &["gb", "gbc"])
        .add_filter("All files", &["*"])
        .blocking_pick_file()
        .and_then(|file| file.into_path().ok())
}

#[tauri::command(async)]
fn load(player: State<Player>, window: WebviewWindow, path: PathBuf) -> Result<Loaded, String> {
    let loaded = player.load(&path)?;
    let _ = window.set_title(&format!("{} - MissingNo", loaded.name));
    Ok(loaded)
}

#[tauri::command(async)]
fn close(player: State<Player>, window: WebviewWindow) -> Result<(), String> {
    player.close()?;
    let _ = window.set_title("MissingNo");
    Ok(())
}

#[tauri::command]
fn set_buttons(player: State<Player>, bits: u8) {
    player.set_buttons(bits);
}

#[tauri::command(async)]
fn set_paused(player: State<Player>, paused: bool) {
    player.set_paused(paused);
}

#[tauri::command(async)]
fn set_speed(player: State<Player>, speed: u8) {
    player.set_speed(speed);
}

#[tauri::command(async)]
fn reset(player: State<Player>) -> Result<(), String> {
    player.reset()
}

#[tauri::command(async)]
fn save_state(player: State<Player>, slot: u8) -> Result<(), String> {
    player.save_state(slot)
}

#[tauri::command(async)]
fn load_state(player: State<Player>, slot: u8) -> Result<(), String> {
    player.load_state(slot)
}

#[tauri::command(async)]
fn slots(player: State<Player>) -> Result<Vec<Option<u64>>, String> {
    player.slots()
}

#[tauri::command(async)]
fn slot_picture(player: State<Player>, slot: u8) -> Result<Response, String> {
    player.slot_picture(slot).map(picture_response)
}

#[tauri::command(async)]
fn games(player: State<Player>) -> Vec<Game> {
    player.store().games()
}

#[tauri::command(async)]
fn game_picture(player: State<Player>, id: String) -> Response {
    let known = player.store().games().iter().any(|g| g.id == id);
    picture_response(known.then(|| player.store().picture(&id)).flatten())
}

#[tauri::command(async)]
fn forget_game(player: State<Player>, id: String) -> Result<(), String> {
    player
        .store()
        .forget(&id)
        .map_err(|e| format!("Could not update the game list: {e}"))
}

#[tauri::command(async)]
fn open_saves_folder(app: AppHandle, player: State<Player>) -> Result<(), String> {
    app.opener()
        .open_path(player.store().saves_dir().to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Could not open the saves folder: {e}"))
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<(), String> {
    window
        .is_fullscreen()
        .and_then(|on| window.set_fullscreen(!on))
        .map_err(|e| e.to_string())
}

/// First argument that is not an option, relative to where the app was started.
fn rom_argument(args: impl IntoIterator<Item = String>, cwd: &Path) -> Option<PathBuf> {
    args.into_iter()
        .skip(1)
        .find(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
}

fn main() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let args = std::env::args_os().map(|a| a.to_string_lossy().into_owned());
    let startup = rom_argument(args, &cwd);

    tauri::Builder::default()
        // Must be first. Two copies of the app would overwrite each other's saves.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(rom) = rom_argument(args, Path::new(&cwd)) {
                let _ = app.emit("open-rom", rom);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(StartupRom(Mutex::new(startup)))
        .setup(|app| {
            let store = Store::open(app.path().app_data_dir()?)?;
            let handle = app.handle().clone();
            app.manage(Player::new(
                store,
                Box::new(move |error| drop(handle.emit("problem", error))),
            ));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                if let Some(rom) = paths.first() {
                    let _ = window.emit("open-rom", rom);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            connect,
            startup_rom,
            pick_rom,
            load,
            close,
            set_buttons,
            set_paused,
            set_speed,
            reset,
            save_state,
            load_state,
            slots,
            slot_picture,
            games,
            game_picture,
            forget_game,
            open_saves_folder,
            toggle_fullscreen,
        ])
        .build(tauri::generate_context!())
        .expect("cannot start MissingNo")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Player>().quit();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rom_argument_skips_options_and_resolves_against_the_cwd() {
        let find =
            |args: &[&str]| rom_argument(args.iter().map(|a| a.to_string()), Path::new("/games"));
        assert_eq!(find(&["missingno"]), None);
        assert_eq!(
            find(&["missingno", "--x", "a.gb"]),
            Some("/games/a.gb".into())
        );
        assert_eq!(find(&["missingno", "/b.gb"]), Some("/b.gb".into()));
    }
}

import { ACTIONS, PALETTES, defaultKeys, keyName, saveSettings, settings } from "./settings.js";
import { HEIGHT, WIDTH, draw, newCanvas, setColors } from "./picture.js";

const { invoke, Channel } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const screen = $("screen");
const menu = $("menu");
const settingsDialog = $("settings");

let game = null; // { id, name } while one is loaded
let lastPicture = null;
let quickSlot = 1;

// Messages

let toastTimer;

function toast(message) {
  const box = $("toast");
  box.textContent = message;
  // Reopening puts it above a dialog that was opened since.
  box.hidePopover();
  box.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidePopover(), 1500 + message.length * 50);
}

/** Runs a command; shows its error and returns false if it fails. */
async function attempt(command, args) {
  try {
    await invoke(command, args);
    return true;
  } catch (error) {
    toast(String(error));
    return false;
  }
}

function ago(seconds) {
  const passed = Date.now() / 1000 - seconds;
  if (passed < 60) return "Just now";
  if (passed < 3600) return `${Math.floor(passed / 60)} min ago`;
  if (passed < 86400) return `${Math.floor(passed / 3600)} h ago`;
  return new Date(seconds * 1000).toLocaleDateString();
}

// Home

async function showHome() {
  const games = await invoke("games");
  const items = await Promise.all(
    games.map(async ({ id, name, path, last_played }) => {
      const picture = new Uint8Array(await invoke("game_picture", { id }));
      const open = document.createElement("button");
      open.className = "game";
      open.title = path;
      open.append(newCanvas(picture), span("name", name), span("when", ago(last_played)));
      open.onclick = () => openRom(path);

      const forget = document.createElement("button");
      forget.className = "forget";
      forget.textContent = "x";
      forget.title = "Remove from this list (saves are kept)";
      forget.setAttribute("aria-label", `Remove ${name} from this list`);
      forget.onclick = async () => {
        await attempt("forget_game", { id });
        showHome();
      };

      const item = document.createElement("li");
      item.append(open, forget);
      return item;
    }),
  );
  $("games").replaceChildren(...items);
  $("no-games").hidden = games.length > 0;
}

function span(className, text) {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

// Playing

let loading = false;

async function openRom(path) {
  if (loading || !path) return;
  loading = true;
  try {
    const loaded = await invoke("load", { path });
    game = loaded;
    quickSlot = 1;
    fast = false;
    releaseAll();
    settingsFromMenu = false;
    menu.close();
    settingsDialog.close();
    $("home").hidden = true;
    $("play").hidden = false;
    fitScreen();
    updatePaused();
    if (loaded.warning) toast(loaded.warning);
  } catch (error) {
    toast(String(error));
  } finally {
    loading = false;
  }
}

async function pickRom() {
  openRom(await invoke("pick_rom"));
}

async function closeGame() {
  if (!(await attempt("close"))) return;
  game = null;
  lastPicture = null;
  menu.close();
  $("play").hidden = true;
  $("home").hidden = false;
  screen.getContext("2d").clearRect(0, 0, screen.width, screen.height);
  showHome();
}

let blurred = false;

/** The game runs unless a dialog is open or the window is in the background. */
function updatePaused() {
  const paused = menu.open || settingsDialog.open || (blurred && settings.pauseOnBlur);
  $("play").classList.toggle("playing", !paused);
  if (game) invoke("set_paused", { paused });
}

function fitScreen() {
  // Work in device pixels, so that whole-number scaling stays exact on
  // displays set to 125 % or 150 %. The canvas backing store matches the
  // displayed device-pixel size, so the browser never resamples it.
  const ratio = window.devicePixelRatio;
  let scale = Math.min((innerWidth * ratio) / WIDTH, (innerHeight * ratio) / HEIGHT);
  if (settings.integerScale) scale = Math.max(1, Math.floor(scale));
  screen.width = Math.max(1, Math.round(WIDTH * scale));
  screen.height = Math.max(1, Math.round(HEIGHT * scale));
  screen.style.width = `${screen.width / ratio}px`;
  screen.style.height = `${screen.height / ratio}px`;
  if (lastPicture) draw(screen, lastPicture);
}

async function saveSlot(slot) {
  if (await attempt("save_state", { slot })) {
    quickSlot = slot;
    toast(`Saved to slot ${slot}`);
  }
}

async function loadSlot(slot) {
  if (await attempt("load_state", { slot })) {
    quickSlot = slot;
    menu.close();
    toast(`Loaded slot ${slot}`);
  }
}

// Menu

async function openMenu() {
  if (!game || menu.open || settingsDialog.open) return;
  $("menu-title").textContent = game.name;
  releaseAll();
  menu.showModal();
  updatePaused();
  await showSlots();
}

async function showSlots() {
  const times = await invoke("slots");
  const items = await Promise.all(
    times.map(async (time, index) => {
      const slot = index + 1;
      const item = document.createElement("li");
      const picture = time && new Uint8Array(await invoke("slot_picture", { slot }));
      item.append(
        picture?.length ? newCanvas(picture) : span("empty", "Empty"),
        span("when", time ? ago(time) : `Slot ${slot}`),
        button("Save", `Save to slot ${slot}`, async () => {
          await saveSlot(slot);
          showSlots();
        }),
        button("Load", `Load slot ${slot}`, () => loadSlot(slot), !time),
      );
      return item;
    }),
  );
  $("slots").replaceChildren(...items);
}

function button(text, label, onclick, disabled = false) {
  const element = document.createElement("button");
  Object.assign(element, { textContent: text, onclick, disabled });
  element.setAttribute("aria-label", label);
  return element;
}

// Settings

function applyPalette() {
  const palette = PALETTES[settings.palette];
  palette.forEach((color, i) => document.documentElement.style.setProperty(`--s${i}`, color));
  setColors(palette);
  if (lastPicture) draw(screen, lastPicture);
}

function showPalettes() {
  const choices = Object.entries(PALETTES).map(([name, colors]) => {
    const swatch = span("swatch", "");
    const stops = colors.map((c, i) => `${c} ${i * 25}% ${(i + 1) * 25}%`);
    swatch.style.background = `linear-gradient(90deg, ${stops})`;
    const choice = document.createElement("button");
    choice.setAttribute("role", "radio");
    choice.setAttribute("aria-checked", name === settings.palette);
    choice.append(swatch, name);
    choice.onclick = () => {
      settings.palette = name;
      saveSettings();
      applyPalette();
      for (const other of $("palettes").children) {
        other.setAttribute("aria-checked", other === choice);
      }
      if (!game) showHome();
    };
    return choice;
  });
  $("palettes").replaceChildren(...choices);
}

let listening = null; // { action, button } while waiting for a new key

function showKeys() {
  listening = null;
  const rows = ACTIONS.map((action) => {
    const row = document.createElement("div");
    row.className = "row";
    const key = button(
      keyName(settings.keys[action.id]),
      `${action.label}: ${keyName(settings.keys[action.id])}. Change`,
      () => {
        if (listening) showKeys();
        const current = $("keys").children[ACTIONS.indexOf(action)].lastChild;
        current.textContent = "Press a key";
        current.classList.add("listening");
        listening = action;
      },
    );
    row.append(action.label, key);
    return row;
  });
  $("keys").replaceChildren(...rows);
}

function setKey(action, code) {
  // A key does one thing: whoever had this one gets the old key in exchange.
  const other = ACTIONS.find((a) => settings.keys[a.id] === code);
  if (other) settings.keys[other.id] = settings.keys[action.id];
  settings.keys[action.id] = code;
  saveSettings();
  showKeys();
}

let settingsFromMenu = false;

function openSettings() {
  if (settingsDialog.open) return;
  settingsFromMenu = menu.open;
  // WebKit does not stack modal dialogs: the older one would sit above and
  // swallow every click in Settings.
  menu.close();
  showPalettes();
  showKeys();
  $("integer-scale").checked = settings.integerScale;
  $("pause-on-blur").checked = settings.pauseOnBlur;
  $("fast-speed").value = settings.fastSpeed;
  settingsDialog.showModal();
  updatePaused();
}

// Buttons

const heldKeys = new Set();
let padBits = 0;
let padFast = false;
let sentBits = 0;
let fast = false;

function updateButtons() {
  let bits = padBits;
  for (const { id, bit } of ACTIONS) {
    if (bit !== undefined && heldKeys.has(settings.keys[id])) bits |= 1 << bit;
  }
  if (bits !== sentBits) {
    sentBits = bits;
    invoke("set_buttons", { bits });
  }
  const wantFast = padFast || heldKeys.has(settings.keys.fast);
  if (wantFast !== fast) {
    fast = wantFast;
    invoke("set_speed", { speed: fast ? settings.fastSpeed : 1 });
  }
}

function releaseAll() {
  heldKeys.clear();
  padBits = 0;
  padFast = false;
  updateButtons();
}

const playing = () => game && !menu.open && !settingsDialog.open;

addEventListener(
  "keydown",
  (event) => {
    if (listening) {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") showKeys();
      else if (event.code) setKey(listening, event.code);
      return;
    }
    if (event.ctrlKey && event.code === "KeyO") {
      event.preventDefault();
      pickRom();
      return;
    }
    if (event.code === settings.keys.fullscreen) {
      event.preventDefault();
      if (!event.repeat) attempt("toggle_fullscreen");
      return;
    }
    if (!playing()) {
      // Keep the web view's own reload keys from restarting the UI.
      if (event.code === "F5" || (event.ctrlKey && event.code === "KeyR")) event.preventDefault();
      return;
    }

    event.preventDefault();
    if (event.repeat) return;
    if (event.code === "Escape") openMenu();
    else if (event.code === settings.keys.save) saveSlot(quickSlot);
    else if (event.code === settings.keys.load) loadSlot(quickSlot);
    else {
      heldKeys.add(event.code);
      updateButtons();
    }
  },
  { capture: true },
);

addEventListener("keyup", (event) => {
  if (heldKeys.delete(event.code)) updateButtons();
});

/** Standard gamepad layout, by position: the right face button is A. */
function pollGamepads() {
  if (playing() && !blurred) {
    padBits = 0;
    padFast = false;
    for (const pad of navigator.getGamepads()) {
      if (!pad) continue;
      const on = (i) => pad.buttons[i]?.pressed;
      const [x = 0, y = 0] = pad.axes;
      const held = [
        on(15) || x > 0.5,
        on(14) || x < -0.5,
        on(12) || y < -0.5,
        on(13) || y > 0.5,
        on(1),
        on(0),
        on(8),
        on(9),
      ];
      held.forEach((down, bit) => (padBits |= down ? 1 << bit : 0));
      padFast ||= Boolean(on(5) || on(7));
    }
    updateButtons();
  }
  requestAnimationFrame(pollGamepads);
}

// Wiring

$("open-rom").onclick = pickRom;
$("home-settings").onclick = openSettings;
$("menu-settings").onclick = openSettings;
$("settings-done").onclick = () => settingsDialog.close();
$("resume").onclick = () => menu.close();
$("quit").onclick = closeGame;
$("fullscreen").onclick = () => attempt("toggle_fullscreen");
$("reset").onclick = async () => {
  if (await attempt("reset")) menu.close();
};
$("open-saves").onclick = () => attempt("open_saves_folder");
$("reset-keys").onclick = () => {
  settings.keys = defaultKeys();
  saveSettings();
  showKeys();
};
$("integer-scale").onchange = (event) => {
  settings.integerScale = event.target.checked;
  saveSettings();
  fitScreen();
};
$("pause-on-blur").onchange = (event) => {
  settings.pauseOnBlur = event.target.checked;
  saveSettings();
};
$("fast-speed").onchange = (event) => {
  settings.fastSpeed = Number(event.target.value);
  saveSettings();
};

menu.addEventListener("close", updatePaused);
settingsDialog.addEventListener("close", () => {
  listening = null;
  const reopenMenu = settingsFromMenu && game;
  settingsFromMenu = false;
  updatePaused();
  // Returning to the game reopens the menu, with slots drawn in the new palette.
  if (reopenMenu) openMenu();
});

addEventListener("resize", fitScreen);
addEventListener("contextmenu", (event) => event.preventDefault());
addEventListener("blur", () => {
  blurred = true;
  releaseAll();
  updatePaused();
});
addEventListener("focus", () => {
  blurred = false;
  updatePaused();
});

const frames = new Channel();
frames.onmessage = (message) => {
  if (!game) return;
  lastPicture = new Uint8Array(message);
  draw(screen, lastPicture);
};

applyPalette();
$("logo").innerHTML = await (await fetch("logo.svg")).text();
listen("open-rom", ({ payload }) => openRom(payload));
listen("problem", ({ payload }) => toast(payload));
await invoke("connect", { frames });
await showHome();
openRom(await invoke("startup_rom"));
pollGamepads();

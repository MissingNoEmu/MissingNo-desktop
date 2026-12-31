import {
  ACTIONS,
  LOOK,
  PALETTES,
  appColors,
  colors,
  defaultKeys,
  endEditing,
  hasChanges,
  keyName,
  lookOf,
  plainLook,
  resetLook,
  saveSettings,
  settings,
  startEditing,
} from "./settings.js";
import { createEffects } from "./effects.js";
import { HEIGHT, WIDTH, draw, lightest, newCanvas, setColors, toRgba } from "./picture.js";

const { invoke, Channel } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const screen = $("screen");
// A canvas is either 2D or WebGL for its whole life, so effects have their own.
const effectScreen = $("effect-screen");
const menu = $("menu");
const settingsDialog = $("settings");
const unsaved = $("unsaved");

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
    endEditing(true);
    settingsDialog.close();
    unsaved.close();
    setDocked(false);
    recent = [];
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
  recent = [];
  menu.close();
  $("play").hidden = true;
  $("home").hidden = false;
  screen.getContext("2d").clearRect(0, 0, screen.width, screen.height);
  effects?.clear();
  showHome();
}

let blurred = false;
let focusedAt = 0;

/** The game runs unless a dialog is open or the window is in the background. */
function updatePaused() {
  const paused = menu.open || settingsDialog.open || unsaved.open || (blurred && settings.pauseOnBlur);
  $("play").classList.toggle("playing", !paused);
  if (game) invoke("set_paused", { paused });
}

// Settings beside the running game

let docked = false;

/**
 * Puts Settings beside or below the game, whichever leaves the game bigger, and
 * returns the space that is left for the game.
 */
function placeSettings() {
  const { dataset, style } = document.body;
  if (!docked) {
    delete dataset.dock;
    return { width: innerWidth, height: innerHeight };
  }
  // The game gets the largest size that leaves the panel usable, and the panel gets
  // what is left over.
  const gameScale = (width, height) => {
    const scale = Math.min(width / WIDTH, height / HEIGHT);
    const ratio = window.devicePixelRatio;
    return settings.integerScale ? Math.max(1, Math.floor(scale * ratio)) / ratio : scale;
  };
  const between = (value, min, max) => Math.min(Math.max(value, min), max);
  const sideScale = gameScale(innerWidth - 440, innerHeight);
  const topScale = gameScale(innerWidth, innerHeight - 260);
  const side = innerWidth > 600 && sideScale >= topScale;
  const panelWidth = between(innerWidth - WIDTH * sideScale, 440, 600);
  const panelHeight = between(innerHeight - HEIGHT * topScale, 260, Math.max(260, innerHeight * 0.6));
  const beside = { width: innerWidth - panelWidth, height: innerHeight };
  const above = { width: innerWidth, height: innerHeight - panelHeight };
  dataset.dock = side ? "side" : "bottom";
  style.setProperty("--panel", `${side ? panelWidth : panelHeight}px`);
  return side ? beside : above;
}

// The game is paused in Settings, but some options only show in motion. So its last
// two seconds are played there, forwards and backwards.
const RECENT = 120;
let recent = []; // { picture, time }, emptied when the game jumps to another scene
let replayTimer;

function replay(at = recent.length - 1, step = -1) {
  if (recent.length < 2) return;
  if (!recent[at + step]) step = -step;
  const next = at + step;
  const gap = Math.abs(recent[next].time - recent[at].time);
  replayTimer = setTimeout(
    () => {
      lastPicture = recent[next].picture;
      drawScreen();
      replay(next, step);
    },
    Math.min(Math.max(gap, 16), 250),
  );
}

function setDocked(on) {
  if (on === docked) return;
  docked = on;
  clearTimeout(replayTimer);
  if (on) replay();
  else lastPicture = recent.at(-1)?.picture ?? lastPicture;
  fitScreen();
}

function fitScreen() {
  // Work in device pixels, so that whole-number scaling stays exact on
  // displays set to 125 % or 150 %. The canvas backing store matches the
  // displayed device-pixel size, so the browser never resamples it.
  const ratio = window.devicePixelRatio;
  const { width, height } = placeSettings();
  let scale = Math.min((width * ratio) / WIDTH, (height * ratio) / HEIGHT);
  if (settings.integerScale) scale = Math.max(1, Math.floor(scale));
  for (const canvas of [screen, effectScreen]) {
    canvas.width = Math.max(1, Math.round(WIDTH * scale));
    canvas.height = Math.max(1, Math.round(HEIGHT * scale));
    canvas.style.width = `${canvas.width / ratio}px`;
    canvas.style.height = `${canvas.height / ratio}px`;
  }
  drawScreen();
}

let effects = null; // made when the picture first needs a shader

function drawScreen() {
  if (!lastPicture) return;
  if (plainLook()) draw(screen, lastPicture);
  else effects.draw(toRgba(lastPicture), lightest());
}

function applyLook() {
  if (!plainLook()) {
    try {
      effects ??= createEffects(effectScreen);
      if (!effects) throw new Error("WebGL is not available");
      effects.use(settings);
    } catch (error) {
      console.error(error);
      resetLook("picture");
      resetLook("light");
      toast("This computer cannot show screen effects.");
    }
  }
  const plain = plainLook();
  if (plain) effects?.clear();
  screen.hidden = !plain;
  effectScreen.hidden = plain;
  drawScreen();
}

async function saveSlot(slot) {
  if (await attempt("save_state", { slot })) {
    quickSlot = slot;
    toast(`Saved to slot ${slot}`);
  }
}

async function loadSlot(slot) {
  if (await attempt("load_state", { slot })) {
    recent = [];
    quickSlot = slot;
    menu.close();
    toast(`Loaded slot ${slot}`);
  }
}

// Menu

async function openMenu() {
  if (!game || menu.open || settingsDialog.open || unsaved.open) return;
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
  appColors().forEach((color, i) => document.documentElement.style.setProperty(`--s${i}`, color));
  setColors(colors());
  drawScreen();
}

/** Applies a change of the palette and shows it everywhere. */
function changePalette() {
  saveSettings();
  applyPalette();
  if (!game) showHome();
}

function showPalettes() {
  const names = [...Object.keys(PALETTES), "Custom"];
  const choices = names.map((name) => {
    const swatch = span("swatch", "");
    const four = name === "Custom" ? (settings.custom ?? colors()) : PALETTES[name];
    const stops = four.map((c, i) => `${c} ${i * 25}% ${(i + 1) * 25}%`);
    swatch.style.background = `linear-gradient(90deg, ${stops})`;
    const choice = document.createElement("button");
    choice.setAttribute("role", "radio");
    choice.setAttribute("aria-checked", name === settings.palette);
    choice.append(swatch, name);
    choice.onclick = () => {
      if (name === "Custom") settings.custom ??= [...colors()];
      settings.palette = name;
      changePalette();
      showPalettes();
      $("palettes").children[names.indexOf(name)].focus();
    };
    return choice;
  });
  $("palettes").replaceChildren(...choices);

  $("custom").hidden = settings.palette !== "Custom";
  if (settings.palette !== "Custom") return;
  const inputs = ["Lightest", "Light", "Dark", "Darkest"].map((label, i) => {
    const input = document.createElement("input");
    Object.assign(input, { type: "color", value: settings.custom[i], title: label });
    input.setAttribute("aria-label", label);
    input.oninput = () => {
      settings.custom[i] = input.value;
      changePalette();
    };
    // Not while choosing: this would replace the open colour picker.
    input.onchange = showPalettes;
    return input;
  });
  $("custom").replaceChildren("Colours", ...inputs);
}

function showLook() {
  for (const tab of ["picture", "light"]) {
    $(`look-${tab}`).replaceChildren(...lookOf(tab).map(lookRow));
  }
}

function lookRow(name) {
  const option = LOOK[name];
  const row = document.createElement("label");
  row.className = "row";
  row.hidden = Boolean(option.when) && !option.when(settings);
  let input;
  const value = span("value", "");
  if (option.choices) {
    input = document.createElement("select");
    for (const [id, choice] of Object.entries(option.choices)) {
      input.append(new Option(choice.label ?? choice, id));
    }
  } else if (option.min === undefined) {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = settings[name];
  } else {
    input = document.createElement("input");
    Object.assign(input, { type: "range", min: option.min, max: option.max });
    value.textContent = settings[name];
  }
  input.id = name;
  const range = option.min !== undefined;
  if (input.type !== "checkbox") input.value = settings[name];
  input.oninput = () => {
    if (input.type === "checkbox") settings[name] = input.checked;
    else settings[name] = range ? Number(input.value) : input.value;
    if (range) value.textContent = input.value;
    applyLook();
    saveSettings();
    // Other rows appear with the light, and everything resets if WebGL fails.
    if (option.choices) {
      showLook();
      $(name).focus();
    }
  };
  row.append(span("label", option.label), input, value);
  return row;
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
  if (settingsDialog.open || unsaved.open) return;
  startEditing();
  setDocked(Boolean(game));
  settingsFromMenu = menu.open;
  // WebKit does not stack modal dialogs: the older one would sit above and
  // swallow every click in Settings.
  menu.close();
  showPalettes();
  showKeys();
  showLook();
  $("black").checked = settings.black;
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

const playing = () => game && !menu.open && !settingsDialog.open && !unsaved.open;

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
    else if (event.code && event.code === settings.keys.freeze) {
      if (settings.light === "torch") toggleFreeze();
    }
    else {
      heldKeys.add(event.code);
      updateButtons();
    }
  },
  { capture: true },
);

addEventListener("keyup", (event) => {
  if (heldKeys.delete(event.code)) updateButtons();
  // Keeps the place of a frozen light that was moved with the keys.
  if (settings.frozen && torchInUse()) saveSettings();
});

let lastPoll = 0;
let stickPressed = false;

/** Standard gamepad layout, by position: the right face button is A. */
function pollGamepads(time = performance.now()) {
  const seconds = Math.min(time - lastPoll, 100) / 1000;
  lastPoll = time;
  if (playing() && !blurred) {
    padBits = 0;
    padFast = false;
    let stickX = 0;
    let stickY = 0;
    let pressed = false;
    for (const pad of navigator.getGamepads()) {
      if (!pad) continue;
      const on = (i) => pad.buttons[i]?.pressed;
      const [x = 0, y = 0, rightX = 0, rightY = 0] = pad.axes;
      if (Math.hypot(rightX, rightY) > 0.2) {
        stickX = rightX;
        stickY = rightY;
      }
      pressed ||= Boolean(on(11));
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
    moveTorch(stickX, stickY, seconds);
    if (pressed && !stickPressed && settings.light === "torch") toggleFreeze();
    stickPressed = pressed;
  }
  requestAnimationFrame(pollGamepads);
}

// Wiring

$("open-rom").onclick = pickRom;
$("home-settings").onclick = openSettings;
$("menu-settings").onclick = openSettings;
$("settings-done").onclick = () => {
  endEditing(true);
  settingsDialog.close();
};
/** Runs `action` when the mouse is pressed beside the dialog. */
function onPressOutside(dialog, action) {
  dialog.addEventListener("pointerdown", (event) => {
    const box = dialog.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (event.target !== dialog) return;
    if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) return;
    // Or the same press would also freeze the torch.
    event.stopPropagation();
    action();
  });
}
onPressOutside(settingsDialog, () => settingsDialog.close());
onPressOutside(unsaved, () => unsaved.close());
$("back-to-settings").onclick = () => unsaved.close();
$("keep-settings").onclick = () => {
  endEditing(true);
  unsaved.close();
};
$("discard-settings").onclick = () => {
  endEditing(false);
  applyPalette();
  applyLook();
  fitScreen();
  if (!game) showHome();
  unsaved.close();
};
$("resume").onclick = () => menu.close();
$("quit").onclick = closeGame;
$("fullscreen").onclick = () => attempt("toggle_fullscreen");
$("reset").onclick = async () => {
  if (await attempt("reset")) {
    recent = [];
    menu.close();
  }
};
$("open-saves").onclick = () => attempt("open_saves_folder");
$("reset-keys").onclick = () => {
  settings.keys = defaultKeys();
  saveSettings();
  showKeys();
};
for (const tab of ["picture", "light"]) {
  $(`reset-${tab}`).onclick = () => {
    resetLook(tab);
    applyLook();
    saveSettings();
    showLook();
  };
}

const tabs = [...$("tabs").children];

function openTab(tab) {
  // Leaving the Keys tab gives up on the key it was waiting for.
  if (listening) showKeys();
  for (const other of tabs) {
    const open = other === tab;
    other.setAttribute("aria-selected", open);
    // The arrow keys move between tabs, and Tab goes on to the options.
    other.tabIndex = open ? 0 : -1;
    $(other.getAttribute("aria-controls")).hidden = !open;
  }
}

for (const tab of tabs) tab.onclick = () => openTab(tab);
$("tabs").onkeydown = (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.code];
  if (!step) return;
  const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  openTab(next);
  next.focus();
};
openTab(tabs[0]);
$("black").onchange = (event) => {
  settings.black = event.target.checked;
  changePalette();
};

// The torch

const torchInUse = () => playing() && settings.light === "torch";

function aimTorch(event) {
  if (settings.frozen || !torchInUse()) return;
  const box = effectScreen.getBoundingClientRect();
  settings.torchX = (event.clientX - box.left) / box.width;
  settings.torchY = (event.clientY - box.top) / box.height;
}

function toggleFreeze() {
  settings.frozen = !settings.frozen;
  saveSettings();
  toast(settings.frozen ? "Light frozen" : "Light follows the mouse");
}

/** Moves the torch with the keys and the right stick, also while it is frozen. */
function moveTorch(stickX, stickY, seconds) {
  if (!torchInUse()) return;
  const held = (id) => (heldKeys.has(settings.keys[id]) ? 1 : 0);
  const x = stickX + held("lightRight") - held("lightLeft");
  const y = stickY + held("lightDown") - held("lightUp");
  if (!x && !y) return;
  const within = (value) => Math.min(Math.max(value, 0), 1);
  settings.torchX = within(settings.torchX + x * seconds * 0.6);
  settings.torchY = within(settings.torchY + y * seconds * 0.6);
}

addEventListener("pointermove", aimTorch);
addEventListener("pointerdown", (event) => {
  aimTorch(event);
  // A finger only aims, and the click that brings the window back does nothing.
  if (event.pointerType === "touch" || event.button !== 0) return;
  if (torchInUse() && performance.now() - focusedAt > 300) toggleFreeze();
});
// Rolling the wheel moves the torch closer to the screen or away from it.
addEventListener(
  "wheel",
  (event) => {
    if (!playing() || settings.light !== "torch" || !event.deltaY) return;
    const { min, max } = LOOK.torchSize;
    const size = settings.torchSize + Math.sign(event.deltaY) * 3;
    settings.torchSize = Math.min(Math.max(size, min), max);
    saveSettings();
  },
  { passive: true },
);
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
// Every way out of Settings ends here: Done, Escape and a press outside.
settingsDialog.addEventListener("close", () => {
  if (listening) showKeys();
  if (hasChanges()) {
    unsaved.showModal();
    return;
  }
  leaveSettings();
});
// Closed without an answer: back to Settings, with the changes still there.
unsaved.addEventListener("close", () => {
  if (hasChanges()) settingsDialog.showModal();
  else leaveSettings();
});

function leaveSettings() {
  endEditing(true);
  setDocked(false);
  const reopenMenu = settingsFromMenu && game;
  settingsFromMenu = false;
  updatePaused();
  // Returning to the game reopens the menu, with slots drawn in the new palette.
  if (reopenMenu) openMenu();
}

addEventListener("resize", fitScreen);
addEventListener("contextmenu", (event) => event.preventDefault());
addEventListener("blur", () => {
  blurred = true;
  releaseAll();
  updatePaused();
});
addEventListener("focus", () => {
  blurred = false;
  focusedAt = performance.now();
  updatePaused();
});

const frames = new Channel();
frames.onmessage = (message) => {
  if (!game) return;
  const picture = new Uint8Array(message);
  recent.push({ picture, time: performance.now() });
  if (recent.length > RECENT) recent.shift();
  if (docked) return; // the last one before the pause; `replay` draws
  lastPicture = picture;
  drawScreen();
};

applyPalette();
applyLook();
$("logo").innerHTML = await (await fetch("logo.svg")).text();
listen("open-rom", ({ payload }) => openRom(payload));
listen("problem", ({ payload }) => toast(payload));
await invoke("connect", { frames });
await showHome();
openRom(await invoke("startup_rom"));
pollGamepads();

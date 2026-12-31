import { EFFECTS, LIGHTS, LIGHT_COLORS } from "./effects.js";

// Settings live in the web view's localStorage. Games and saves do not: the Rust
// side keeps those in files.

export const PALETTES = {
  "Pea green": ["#d8e6a0", "#93b356", "#3f6b3a", "#14261c"],
  Grey: ["#ffffff", "#aaaaaa", "#555555", "#000000"],
  Pocket: ["#e6e3cf", "#a9a68c", "#5c5a48", "#1c1b15"],
  Berry: ["#ffe9e0", "#f09aa0", "#8a3f73", "#241333"],
  Ice: ["#eaf6ff", "#8cc2e6", "#3c6aa8", "#121a3a"],
  Mint: ["#e4fff0", "#86dcb4", "#2f8577", "#0b2b33"],
  Sunset: ["#fff0c2", "#ffa65c", "#c2405a", "#2d1440"],
  Lava: ["#ffe08a", "#ff7a2e", "#a3221f", "#1f0a0c"],
  Gold: ["#fff6d0", "#e0b64f", "#8a5a22", "#23150a"],
  Candy: ["#fff3fb", "#ff9fd0", "#7d6be0", "#1d1b4a"],
  Night: ["#d5dcff", "#7f8be0", "#3f3f94", "#0c0b24"],
};

/** The four colours of the chosen palette, lightest first. */
export const colors = () => (settings.palette === "Custom" ? settings.custom : PALETTES[settings.palette]);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (light, dark) => (luminance(light) + 0.05) / (luminance(dark) + 0.05);

/** The app's own colours. A custom palette may be in any order, or unreadable. */
export function appColors() {
  const sorted = [...colors()].sort((a, b) => luminance(b) - luminance(a));
  if (settings.black) sorted[3] = "#000000";
  const readable = contrast(sorted[0], sorted[3]) >= 4.5 && contrast(sorted[1], sorted[3]) >= 3;
  return readable ? sorted : PALETTES.Grey;
}

// `bit` is the button's place in the byte sent to the emulator (see core.rs).
export const ACTIONS = [
  { id: "up", label: "Up", bit: 2, key: "ArrowUp" },
  { id: "down", label: "Down", bit: 3, key: "ArrowDown" },
  { id: "left", label: "Left", bit: 1, key: "ArrowLeft" },
  { id: "right", label: "Right", bit: 0, key: "ArrowRight" },
  { id: "a", label: "A", bit: 4, key: "KeyZ" },
  { id: "b", label: "B", bit: 5, key: "KeyX" },
  { id: "start", label: "Start", bit: 7, key: "Enter" },
  { id: "select", label: "Select", bit: 6, key: "ShiftRight" },
  { id: "fast", label: "Fast-forward", key: "Tab" },
  { id: "save", label: "Quick save", key: "F5" },
  { id: "load", label: "Quick load", key: "F8" },
  { id: "freeze", label: "Freeze light", key: "KeyF" },
  { id: "lightUp", label: "Light up", key: "KeyI" },
  { id: "lightDown", label: "Light down", key: "KeyK" },
  { id: "lightLeft", label: "Light left", key: "KeyJ" },
  { id: "lightRight", label: "Light right", key: "KeyL" },
  { id: "fullscreen", label: "Fullscreen", key: "F11" },
];

export const defaultKeys = () => Object.fromEntries(ACTIONS.map((a) => [a.id, a.key]));

function read() {
  try {
    return JSON.parse(localStorage.getItem("settings")) ?? {};
  } catch {
    return {};
  }
}

const stored = read();

const validColors = (list) =>
  Array.isArray(list) && list.length === 4 && list.every((c) => /^#[0-9a-f]{6}$/i.test(c));

/** Actions that are new since the keys were saved do not take a key that is in use. */
function storedKeys() {
  const saved = stored.keys ?? {};
  const used = new Set(Object.values(saved));
  return Object.fromEntries(
    ACTIONS.map(({ id, key }) => [id, saved[id] ?? (used.has(key) ? "" : key)]),
  );
}

const lit = (s) => s.light !== "none";
const torch = (s) => s.light === "torch";

// How the picture looks. Numbers have a range, some have a list of choices, the
// rest are on or off. `when` says if the option does anything right now.
export const LOOK = {
  effect: { label: "Effect", choices: EFFECTS, normal: "none" },
  strength: { label: "Effect strength", min: 0, max: 200, normal: 100, when: (s) => s.effect !== "none" },
  ghosting: { label: "LCD ghosting", min: 0, max: 100, normal: 0 },
  saturation: { label: "Colour", min: 0, max: 200, normal: 100 },
  contrast: { label: "Contrast", min: 50, max: 150, normal: 100 },
  warmth: { label: "Warmth", min: -100, max: 100, normal: 0 },
  hue: { label: "Hue", min: -180, max: 180, normal: 0 },
  light: { label: "Light", choices: LIGHTS, normal: "none" },
  brightness: { label: "Light brightness", min: 10, max: 150, normal: 100, when: lit },
  lightColor: { label: "Light colour", choices: LIGHT_COLORS, normal: "white", when: lit },
  flicker: { label: "Flicker", min: 0, max: 100, normal: 0, when: lit },
  torchSize: { label: "Torch size", min: 15, max: 100, normal: 40, when: torch },
  room: { label: "Room light", min: 0, max: 100, normal: 20, when: torch },
  reflection: { label: "Glass reflection", min: 0, max: 200, normal: 100, when: torch },
  shake: { label: "Hand shake", min: 0, max: 100, normal: 30, when: torch },
  frozen: { label: "Freeze light", normal: false, when: torch },
};

function storedLook(name) {
  const { choices, min, max, normal } = LOOK[name];
  const value = stored[name];
  const valid = choices
    ? typeof value === "string" && Object.hasOwn(choices, value)
    : min === undefined
      ? typeof value === "boolean"
      : value >= min && value <= max;
  return valid ? value : normal;
}

/** Whether the picture is shown as it is, without any shader. */
export const plainLook = () =>
  ["effect", "ghosting", "saturation", "contrast", "warmth", "hue", "light"].every(
    (name) => settings[name] === LOOK[name].normal,
  );

/** The options of the Light tab; the rest are on the Picture tab. */
const LIGHT_OPTIONS = Object.keys(LOOK).slice(Object.keys(LOOK).indexOf("light"));

export const lookOf = (tab) =>
  Object.keys(LOOK).filter((name) => LIGHT_OPTIONS.includes(name) === (tab === "light"));

export function resetLook(tab) {
  for (const name of lookOf(tab)) settings[name] = LOOK[name].normal;
  if (tab === "light") {
    settings.torchX = 0.5;
    settings.torchY = 0.45;
  }
}

export const settings = {
  palette:
    stored.palette === "Custom" || Object.hasOwn(PALETTES, stored.palette ?? "")
      ? stored.palette
      : "Pea green",
  // Null until Custom is first chosen; it then starts as the palette before it.
  custom: validColors(stored.custom) ? stored.custom : null,
  black: stored.black ?? false,
  // Where the torch points, from 0 to 1.
  torchX: stored.torchX ?? 0.5,
  torchY: stored.torchY ?? 0.45,
  ...Object.fromEntries(Object.keys(LOOK).map((name) => [name, storedLook(name)])),
  integerScale: stored.integerScale ?? true,
  pauseOnBlur: stored.pauseOnBlur ?? true,
  fastSpeed: stored.fastSpeed ?? 4,
  keys: storedKeys(),
};
if (settings.palette === "Custom" && !settings.custom) settings.palette = "Pea green";

let before = null; // the settings from before the Settings window was opened

/** Until `endEditing`, changes are only tried out and not stored. */
export function startEditing() {
  before = JSON.stringify(settings);
}

export const hasChanges = () => before !== null && before !== JSON.stringify(settings);

export function endEditing(keep) {
  if (before === null) return;
  if (!keep) Object.assign(settings, JSON.parse(before));
  before = null;
  saveSettings();
}

export function saveSettings() {
  if (before !== null) return;
  localStorage.setItem("settings", JSON.stringify(settings));
}

export function keyName(code) {
  if (!code) return "None";
  const names = {
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    ShiftLeft: "Left Shift",
    ShiftRight: "Right Shift",
    ControlLeft: "Left Ctrl",
    ControlRight: "Right Ctrl",
    AltLeft: "Left Alt",
    AltRight: "Right Alt",
  };
  return names[code] ?? code.replace(/^(Key|Digit)/, "");
}

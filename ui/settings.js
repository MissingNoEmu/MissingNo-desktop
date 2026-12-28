// Settings live in the web view's localStorage. Games and saves do not: the Rust
// side keeps those in files.

export const PALETTES = {
  "Pea green": ["#d8e6a0", "#93b356", "#3f6b3a", "#14261c"],
  Grey: ["#ffffff", "#aaaaaa", "#555555", "#000000"],
  Pocket: ["#e6e3cf", "#a9a68c", "#5c5a48", "#1c1b15"],
  Berry: ["#ffe9e0", "#f09aa0", "#8a3f73", "#241333"],
  Ice: ["#eaf6ff", "#8cc2e6", "#3c6aa8", "#121a3a"],
};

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

export const settings = {
  palette: stored.palette in PALETTES ? stored.palette : "Pea green",
  integerScale: stored.integerScale ?? true,
  pauseOnBlur: stored.pauseOnBlur ?? true,
  fastSpeed: stored.fastSpeed ?? 4,
  keys: { ...defaultKeys(), ...stored.keys },
};

export function saveSettings() {
  localStorage.setItem("settings", JSON.stringify(settings));
}

export function keyName(code) {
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

// The browser version's stand-in for the Rust side: the same commands as
// src/main.rs, with the core as WebAssembly and the files in IndexedDB.

const FRAME = 16.742706; // milliseconds: 70224 cycles at 4194304 Hz
const BATTERY_CHECK_FRAMES = 60;
const MAX_SPEED = 8;
const MAX_FILE = 8 << 20;
const SLOTS = 4;
const HEADER_END = 0x150;
const ROM_CAPACITY = 0x200000;
const CART_RAM_CAPACITY = 0x20000;
// 512 bank numbers of 16 KB each. The core does not wrap bank numbers to the ROM
// size, so the space after it keeps such reads away from other data.
const BANKED_SPAN = 512 * 0x4000;
const PICTURE_BYTES = (160 * 144) / 4;

const now = () => Math.floor(Date.now() / 1000);
const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// Files

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("missingno", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("files");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
database.catch(() => {}); // each command reports it

async function files(mode, action) {
  const transaction = (await database).transaction("files", mode);
  const request = action(transaction.objectStore("files"));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () =>
      reject(transaction.error?.message ?? "The browser refused.");
  });
}

const read = (key) => files("readonly", (store) => store.get(key));
const write = (key, value) => files("readwrite", (store) => store.put(value, key));
const remove = (key) => files("readwrite", (store) => store.delete(key));

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

/** The same id as in the desktop app: CRC-32 in hexadecimal. */
function idOf(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

// Core

async function loadCore() {
  const response = await fetch("missingno.wasm");
  if (!response.ok) throw "Could not download the emulator.";
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const c = instance.exports;

  let end = (c.__heap_base.value + 15) & ~15;
  const reserve = (size) => {
    const start = end;
    end = (end + size + 15) & ~15;
    return start;
  };
  const stateSize = c.web_state_size();
  const core = reserve(Math.max(c.web_core_size(), BANKED_SPAN));
  const romAt = reserve(ROM_CAPACITY);
  const stateAt = reserve(stateSize);
  const pictureAt = reserve(PICTURE_BYTES);
  const missing = end - c.memory.buffer.byteLength;
  if (missing > 0) c.memory.grow(Math.ceil(missing / 65536));

  // The memory does not grow again, so these views stay valid.
  const memory = new Uint8Array(c.memory.buffer);
  const putRom = (rom) => memory.set(rom.subarray(0, ROM_CAPACITY), romAt);

  return {
    sizes(rom) {
      putRom(rom);
      return { rom: c.web_rom_size(romAt), ram: c.web_ram_size(romAt) };
    },
    start(rom) {
      putRom(rom);
      if (!c.web_init(core, romAt)) throw "MissingNo could not start this ROM.";
    },
    runFrame: (bits) => c.web_run_frame(core, bits),
    picture() {
      c.web_picture(core, pictureAt);
      return memory.slice(pictureAt, pictureAt + PICTURE_BYTES);
    },
    /** A view, not a copy. */
    ram(length) {
      const start = c.web_cart_ram(core);
      return memory.subarray(start, start + length);
    },
    saveState() {
      if (!c.web_state_save(core, stateAt)) throw "MissingNo could not save the game.";
      return memory.slice(stateAt, stateAt + stateSize);
    },
    loadState(state) {
      if (state.length !== stateSize) return false;
      memory.set(state, stateAt);
      return Boolean(c.web_state_load(core, stateAt));
    },
  };
}

const coreReady = loadCore();
coreReady.catch(() => {}); // loading a game reports it

/** The checks of `read_header` in src/core.rs. */
function readHeader(core, rom) {
  if (rom.length < HEADER_END) throw "This file is too small to be a Game Boy ROM.";
  const mapper = rom[0x147];
  const unsupported = {
    0x0b: "MMM01",
    0x0c: "MMM01",
    0x0d: "MMM01",
    0x20: "MBC6",
    0x22: "MBC7",
    0xfc: "Game Boy Camera",
    0xfd: "TAMA5",
    0xfe: "HuC3",
    0xff: "HuC1",
  }[mapper];
  if (unsupported) throw `${unsupported} cartridges are not supported yet.`;
  const known =
    mapper <= 0x03 ||
    [0x05, 0x06, 0x08, 0x09].includes(mapper) ||
    (mapper >= 0x0f && mapper <= 0x13) ||
    (mapper >= 0x19 && mapper <= 0x1e);
  if (!known) throw "This does not look like a Game Boy ROM.";

  const sizes = core.sizes(rom);
  if (!sizes.rom) throw "This ROM's header has an unknown size.";
  if (sizes.rom > ROM_CAPACITY) {
    throw `This is a ${sizes.rom >> 20} MB ROM. MissingNo supports up to ${ROM_CAPACITY >> 20} MB for now.`;
  }
  if (sizes.rom > rom.length) {
    throw `This ROM is incomplete: ${rom.length >> 10} KB of ${sizes.rom >> 10} KB.`;
  }
  // MBC2 has 512 bytes inside the mapper and declares no RAM.
  const declared = mapper === 0x05 || mapper === 0x06 ? 512 : sizes.ram;
  const ramLength = Math.min(declared, CART_RAM_CAPACITY);
  const battery = [0x03, 0x06, 0x09, 0x0f, 0x10, 0x13, 0x1b, 0x1e].includes(mapper);
  return { ramLength, battery: battery && ramLength > 0, colorOnly: rom[0x143] === 0xc0 };
}

// Playing

let session = null; // { id, name, rom, core, ramLength, battery, frames }
let paused = false;
let speed = 1;
let buttons = 0;
let tapped = 0; // pressed since the last frame, so a short tap counts
let sendFrame = () => {};
let lastPicture = null;
let next = 0;
let batteryFailed = false;

const running = () => {
  if (!session) throw "No game is running.";
  return session;
};

/** Writes the cartridge RAM if it changed. */
async function flush(game) {
  if (!game?.battery) return;
  const ram = game.core.ram(game.ramLength).slice();
  if (same(ram, game.battery.written)) return;
  const before = game.battery.written;
  game.battery.written = ram;
  try {
    await write(`battery/${game.id}`, ram);
  } catch (error) {
    game.battery.written = before;
    throw `Could not write the save file: ${error}`;
  }
}

/** Once a second: saves when the RAM has changed and then settled. */
function checkBattery(game) {
  if (!game.battery) return;
  const ram = game.core.ram(game.ramLength);
  if (!same(ram, game.battery.seen)) {
    game.battery.seen = ram.slice();
    return;
  }
  flush(game).then(
    () => (batteryFailed = false),
    (error) => {
      // Report full storage once, not every second.
      if (!batteryFailed) emit("problem", error);
      batteryFailed = true;
    },
  );
}

function tick(time) {
  requestAnimationFrame(tick);
  if (!session || paused) {
    next = time;
    return;
  }
  if (time - next > FRAME * 4) next = time - FRAME;
  let ran = false;
  while (next <= time) {
    next += FRAME;
    ran = true;
    for (let i = 0; i < speed; i++) {
      session.core.runFrame(buttons | tapped);
      tapped = 0;
      if (++session.frames >= BATTERY_CHECK_FRAMES) {
        session.frames = 0;
        checkBattery(session);
      }
    }
  }
  if (!ran) return;
  const picture = session.core.picture();
  if (lastPicture && same(picture, lastPicture)) return;
  lastPicture = picture;
  sendFrame(picture);
}
requestAnimationFrame(tick);

addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || !session) return;
  flush(session).catch((error) => emit("problem", error));
  write(`picture/${session.id}`, session.core.picture()).catch(() => {});
});

// Opening files. The UI passes paths around; here a path is a key: "file/N" for a
// file that was just chosen, "rom/ID" for one that is kept in the browser.

const chosen = new Map();

function keep(file) {
  const path = `file/${chosen.size}`;
  chosen.set(path, file);
  return path;
}

async function readRom(path) {
  const file = chosen.get(path);
  if (!file) {
    const rom = await read(path);
    if (!rom) throw "This game is no longer stored in the browser. Open its file again.";
    const game = (await commands.games()).find((g) => g.path === path);
    return { rom, name: game?.name };
  }
  if (file.size > MAX_FILE) throw "This file is too big to be a Game Boy ROM.";
  const rom = new Uint8Array(await file.arrayBuffer());
  return { rom, name: file.name.replace(/\.[^.]*$/, "") };
}

addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer.files[0];
  if (file) emit("open-rom", keep(file));
});

const checkSlot = (slot) => {
  if (!(slot >= 1 && slot <= SLOTS)) throw `There is no slot ${slot}.`;
};
const stateKey = (slot) => {
  checkSlot(slot);
  return `state/${running().id}/${slot}`;
};

const commands = {
  connect({ frames }) {
    sendFrame = (picture) => frames.onmessage(picture);
  },
  startup_rom: () => null,

  pick_rom() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".gb,.gbc";
      input.onchange = () => resolve(input.files[0] ? keep(input.files[0]) : null);
      input.oncancel = () => resolve(null);
      input.click();
    });
  },

  async load({ path }) {
    const core = await coreReady.catch((error) => {
      throw `Could not start the emulator: ${error}`;
    });
    const { rom, name } = await readRom(path);
    const header = readHeader(core, rom);
    const id = idOf(rom);

    // Nothing is unloaded until everything that can fail has succeeded.
    await flush(session);
    const saved = header.battery ? await read(`battery/${id}`) : null;
    await write(`rom/${id}`, rom);
    const games = (await commands.games()).filter((game) => game.id !== id);
    games.unshift({ id, name: name ?? id, path: `rom/${id}`, last_played: now() });
    await write("games", games);
    await commands.close();
    // Asks the browser not to delete the saves when space runs low.
    navigator.storage?.persist?.().catch(() => {});

    core.start(rom);
    const ram = core.ram(header.ramLength);
    if (saved) ram.set(saved.subarray(0, ram.length));
    session = {
      id,
      name: games[0].name,
      rom,
      core,
      ramLength: header.ramLength,
      battery: header.battery ? { written: ram.slice(), seen: ram.slice() } : null,
      frames: 0,
    };
    paused = false;
    speed = 1;
    buttons = tapped = 0;
    lastPicture = null;
    document.title = `${session.name} - MissingNo`;
    return {
      id,
      name: session.name,
      warning: header.colorOnly ? "This game is made for Game Boy Color and may not run." : null,
    };
  },

  async close() {
    if (!session) return;
    const game = session;
    const picture = game.core.picture();
    await flush(game);
    session = null;
    document.title = "MissingNo";
    // Only decorates the game list, so a failure is not worth a message.
    await write(`picture/${game.id}`, picture).catch(() => {});
  },

  set_buttons({ bits }) {
    buttons = bits;
    tapped |= bits;
  },
  set_paused(args) {
    paused = args.paused;
    lastPicture = null;
  },
  set_speed(args) {
    speed = Math.min(Math.max(args.speed, 1), MAX_SPEED);
  },

  /** Like the power switch: cartridge RAM survives only if it has a battery. */
  reset() {
    const { core, rom, ramLength, battery } = running();
    const ram = core.ram(ramLength).slice();
    core.start(rom);
    if (battery) core.ram(ramLength).set(ram);
  },

  async save_state({ slot }) {
    const key = stateKey(slot);
    const { core } = running();
    const file = { time: now(), picture: core.picture(), state: core.saveState() };
    await write(key, file).catch((error) => {
      throw `Could not save slot ${slot}: ${error}`;
    });
  },
  async load_state({ slot }) {
    const game = running();
    const file = await read(stateKey(slot));
    if (!file) throw `Slot ${slot} is empty.`;
    if (session !== game) return;
    if (!game.core.loadState(file.state)) {
      throw `Could not load slot ${slot}: This save state is damaged or belongs to another game.`;
    }
  },
  async slots() {
    const keys = Array.from({ length: SLOTS }, (_, i) => stateKey(i + 1));
    return (await Promise.all(keys.map(read))).map((file) => file?.time ?? null);
  },
  slot_picture: async ({ slot }) => (await read(stateKey(slot)))?.picture ?? [],

  games: async () => (await read("games")) ?? [],
  game_picture: async ({ id }) => (await read(`picture/${id}`)) ?? [],
  async forget_game({ id }) {
    await write("games", (await commands.games()).filter((game) => game.id !== id));
    if (session?.id !== id) await remove(`rom/${id}`);
  },

  /** There is no folder to open, so this downloads the running game's save. */
  open_saves_folder() {
    const game = running();
    if (!game.battery) throw "This game has no save file.";
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([game.core.ram(game.ramLength).slice()]));
    link.download = `${game.name}.sav`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  },

  async toggle_fullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  },
};

const listeners = {};

function emit(event, payload) {
  for (const listener of listeners[event] ?? []) listener({ payload });
}

window.__TAURI__ = {
  core: {
    // Not delayed: choosing a file and fullscreen must start inside the click.
    invoke: async (command, args = {}) => commands[command](args),
    Channel: class {},
  },
  event: {
    listen(event, listener) {
      (listeners[event] ??= []).push(listener);
    },
  },
};

document.getElementById("open-saves").textContent = "Download save";

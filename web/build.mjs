// Builds the browser version: node web/build.mjs [output folder]
// The default output folder is target/web. Needs clang with the wasm32 target and
// wasm-ld, or Zig. WASM_CC chooses the compiler, for example WASM_CC="zig cc".

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = resolve(process.argv[2] ?? join(root, "target", "web"));
const core = join(root, "lib", "MissingNo-core");

const EXPORTS = [
  "web_core_size",
  "web_rom_size",
  "web_ram_size",
  "web_init",
  "web_run_frame",
  "web_picture",
  "web_cart_ram",
  "web_state_size",
  "web_state_save",
  "web_state_load",
  "__heap_base",
];

function fail(message) {
  console.error(message);
  process.exit(1);
}

let sources;
try {
  sources = readdirSync(join(core, "src")).filter((name) => name.endsWith(".c"));
} catch {
  sources = [];
}
if (!sources.length) {
  fail("lib/MissingNo-core is empty, run: git submodule update --init --recursive");
}

// Only what this script made is replaced, in case the folder holds other files.
mkdirSync(out, { recursive: true });
rmSync(join(out, "missingno.wasm"), { force: true });

const [compiler, ...compilerArgs] = (process.env.WASM_CC ?? "clang").split(" ");
const target = /zig/i.test(process.env.WASM_CC ?? "")
  ? ["-target", "wasm32-freestanding"]
  : ["--target=wasm32"];
const args = [
  ...compilerArgs,
  ...target,
  "-std=c99",
  "-O3",
  "-flto",
  "-ffreestanding",
  "-fno-builtin",
  "-mbulk-memory", // struct copies need no memcpy
  "-nostdlib",
  "-Wl,--no-entry",
  "-Wl,--strip-all",
  ...EXPORTS.map((name) => `-Wl,--export=${name}`),
  "-I",
  join(core, "include"),
  "-I",
  join(core, "src"),
  "-I",
  join(core, "src", "internal"),
  "-o",
  join(out, "missingno.wasm"),
  join(root, "web", "shim.c"),
  ...sources.map((name) => join(core, "src", name)),
];
const result = spawnSync(compiler, args, { stdio: "inherit" });
if (result.error) fail(`Cannot run ${compiler}: ${result.error.message}`);
if (result.status !== 0) fail("The core did not compile.");

cpSync(join(root, "ui"), out, { recursive: true });
cpSync(join(root, "web", "backend.js"), join(out, "backend.js"));

const script = '<script type="module" src="main.js"></script>';
const page = readFileSync(join(root, "ui", "index.html"), "utf8");
if (page.split(script).length !== 2) fail("ui/index.html does not load main.js as expected.");
writeFileSync(
  join(out, "index.html"),
  page.replace(
    script,
    `<meta name="viewport" content="width=device-width" />
    <script type="module" src="backend.js"></script>
    ${script}`,
  ),
);
console.log(`Built ${out}`);

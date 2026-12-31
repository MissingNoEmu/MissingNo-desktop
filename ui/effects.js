// Screen effects, drawn with WebGL. Every effect gets the 160x144 picture in the
// palette's colours and draws it at the size of the canvas. `finish` then applies
// the colour settings and the light, so those work with every effect.

import { HEIGHT, WIDTH } from "./picture.js";

const VERTEX = `
attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = vec2(corner.x, -corner.y) * 0.5 + 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const COMMON = `
precision highp float;
uniform sampler2D picture;
uniform vec2 canvas;   // canvas size in device pixels
uniform vec3 lightest; // shade 0 of the palette
varying vec2 uv;
const vec2 SIZE = vec2(${WIDTH}.0, ${HEIGHT}.0);
// The colour of a Game Boy pixel. Pixels outside the picture repeat its edge.
vec3 dot_at(vec2 p) {
  return texture2D(picture, (floor(p) + 0.5) / SIZE).rgb;
}
float light(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

uniform vec3 grade;      // saturation, contrast, warmth
uniform int light_kind;  // 0 none, 1 backlight, 2 torch
uniform vec3 light_color;
uniform float brightness;
uniform float hue;       // in radians
uniform float strength;  // of the effect, 1 is normal
uniform float room;      // light in the room around the torch
uniform float mirror;    // how much the glass reflects the torch
uniform vec3 torch;      // where it points (0 to 1), and the radius of its spot

// From the torch to this point, in picture heights.
vec2 from_torch() {
  return (uv - torch.xy) * vec2(SIZE.x / SIZE.y, 1.0);
}

vec4 finish(vec3 color) {
  // Turns the colour around the grey axis.
  const vec3 grey = vec3(0.57735);
  color = color * cos(hue) + cross(grey, color) * sin(hue) +
    grey * dot(grey, color) * (1.0 - cos(hue));
  color = mix(vec3(light(color)), color, grade.x);
  color = (color - 0.5) * grade.y + 0.5;
  color *= 1.0 + grade.z * vec3(0.18, 0.02, -0.25);
  color = clamp(color, 0.0, 1.0);

  if (light_kind == 1) {
    // The lamps are at the bottom edge, and the panel spreads their light.
    vec2 c = uv - vec2(0.5, 0.65);
    float spread = 1.0 - 0.45 * dot(c, c) + 0.12 * smoothstep(0.8, 1.0, uv.y);
    color = (color + 0.035) * light_color * brightness * spread;
  } else if (light_kind == 2) {
    float r = length(from_torch()) / torch.z;
    float core = exp(-3.5 * r * r);
    float spill = 0.22 / (1.0 + 2.5 * r * r * r * r);
    // The reflector leaves a faint ring at the edge of the spot.
    float ring = 0.07 * exp(-40.0 * (r - 1.0) * (r - 1.0));
    float beam = (core + spill + ring) * brightness;
    // A dark room, and the bulb mirrored in the glass.
    color = color * (room + 1.15 * beam * light_color);
    color += mirror * light_color * brightness * (0.05 * core + 0.34 * exp(-60.0 * r * r));
  }
  return vec4(color, 1.0);
}
`;

const PLAIN = `
void main() {
  gl_FragColor = finish(dot_at(uv * SIZE));
}`;

// Separate dots over the bare panel, with the small shadow they cast on it.
const LCD = `
void main() {
  vec2 p = uv * SIZE;
  float scale = canvas.x / SIZE.x;
  vec2 edge = 0.5 - abs(fract(p) - 0.5);
  float gap = max(0.07, 0.5 / scale);
  float soft = 0.5 / scale;
  vec2 inside = smoothstep(gap - soft, gap + soft, edge);
  // Below 3 device pixels per dot there is no room for a gap.
  float dots = mix(1.0, inside.x * inside.y, min(0.45 * strength, 1.0) * smoothstep(2.0, 3.0, scale));
  // Shadows fall away from the torch, and get longer further from it.
  vec2 shift = vec2(0.3);
  if (light_kind == 2) shift = 1.4 * from_torch() / (0.6 + length(from_torch()));
  float shadow = strength * max(0.0, light(lightest) - light(dot_at(p - shift)));
  vec3 panel = lightest * (1.0 - 0.3 * shadow);
  vec3 ink = dot_at(p);
  ink *= 1.0 - 0.12 * shadow * step(0.98, light(ink) / light(lightest));
  gl_FragColor = finish(mix(panel, ink, dots));
}`;

// Curved glass, scanlines, coloured phosphor stripes and darker corners.
const CRT = `
void main() {
  vec2 c = uv * 2.0 - 1.0;
  c *= 1.0 + strength * vec2(0.025, 0.035) * c.yx * c.yx;
  vec2 q = c * 0.5 + 0.5;
  vec2 p = q * SIZE;
  float scale = canvas.y / SIZE.y;

  // Soft from left to right, like a beam that cannot switch instantly.
  float x = p.x - 0.5;
  float t = smoothstep(0.2, 0.8, fract(x));
  vec3 color = mix(dot_at(vec2(floor(x), p.y)), dot_at(vec2(floor(x) + 1.0, p.y)), t);

  // Bright lines are thicker than dark ones.
  float from_line = abs(fract(p.y) - 0.5) * 2.0;
  float line = 1.0 - strength * (0.6 - 0.3 * light(color)) * from_line * from_line;
  color *= mix(1.0, max(line, 0.0), smoothstep(2.0, 3.0, scale));

  float stripe = mod(floor(gl_FragCoord.x), 3.0);
  vec3 mask = vec3(0.86);
  if (stripe < 0.5) mask.r = 1.0;
  else if (stripe < 1.5) mask.g = 1.0;
  else mask.b = 1.0;
  color *= mix(vec3(1.0), mask * 1.25, strength);

  color *= 1.0 - strength * 0.22 * dot(c * c, c * c);
  vec2 border = smoothstep(vec2(0.0), 1.5 / canvas, 0.5 - abs(q - 0.5));
  gl_FragColor = finish(color * border.x * border.y);
}`;

// Light areas shine onto the dark ones beside them.
const GLOW = `
void main() {
  vec2 p = uv * SIZE;
  vec3 color = dot_at(p);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int y = -3; y <= 3; y++) {
    for (int x = -3; x <= 3; x++) {
      vec2 q = floor(p) + 0.5 + vec2(float(x), float(y));
      vec2 d = q - p;
      float weight = exp(-dot(d, d) / 4.5);
      vec3 near = dot_at(q);
      sum += near * light(near) * weight;
      total += weight;
    }
  }
  vec3 glow = 0.45 * strength * sum / total;
  gl_FragColor = finish(color + glow * (1.0 - color));
}`;

// Cuts the corners of pixel stairs (the Scale2x rule), so slopes become straight.
const SMOOTH = `
bool same(vec3 a, vec3 b) {
  vec3 d = abs(a - b);
  return max(d.r, max(d.g, d.b)) < 0.01;
}
void main() {
  vec2 p = uv * SIZE;
  vec2 cell = fract(p) - 0.5;
  // Work in the corner this point is in: "side" and "end" are the pixels that
  // touch the corner, the other two are across from them.
  vec2 toward = vec2(cell.x < 0.0 ? -1.0 : 1.0, cell.y < 0.0 ? -1.0 : 1.0);
  vec3 color = dot_at(p);
  vec3 side = dot_at(p + vec2(toward.x, 0.0));
  vec3 end = dot_at(p + vec2(0.0, toward.y));
  vec3 far_side = dot_at(p - vec2(toward.x, 0.0));
  vec3 far_end = dot_at(p - vec2(0.0, toward.y));
  if (same(side, end) && !same(side, far_end) && !same(end, far_side)) {
    float depth = abs(cell.x) + abs(cell.y) - 0.5;
    float soft = 0.75 * SIZE.x / canvas.x;
    color = mix(color, side, min(strength, 1.0) * smoothstep(-soft, soft, depth));
  }
  gl_FragColor = finish(color);
}`;

export const EFFECTS = {
  none: { label: "None", fragment: PLAIN },
  lcd: { label: "Game Boy LCD", fragment: LCD },
  crt: { label: "CRT TV", fragment: CRT },
  glow: { label: "Glow", fragment: GLOW },
  smooth: { label: "Smooth edges", fragment: SMOOTH },
};

export const LIGHTS = { none: "None", backlight: "Backlight", torch: "Torch" };

export const LIGHT_COLORS = {
  white: { label: "White", rgb: [1, 1, 1] },
  warm: { label: "Warm", rgb: [1, 0.86, 0.62] },
  amber: { label: "Amber", rgb: [1, 0.66, 0.25] },
  green: { label: "Green", rgb: [0.55, 1, 0.6] },
  blue: { label: "Blue", rgb: [0.45, 0.8, 1] },
  purple: { label: "Purple", rgb: [0.75, 0.5, 1] },
  pink: { label: "Pink", rgb: [1, 0.55, 0.8] },
  red: { label: "Red", rgb: [1, 0.35, 0.3] },
};

/** Draws effects on `canvas`, or returns null if WebGL is not available. */
export function createEffects(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false });
  if (!gl) return null;

  const programs = new Map();
  const shown = new Uint8Array(WIDTH * HEIGHT * 4); // what is on the screen now
  const faded = new Float32Array(shown.length); // the same, with the fractions
  let target = null; // what the game drew last
  let lightest = [1, 1, 1];
  let effect = "none";
  let look = null; // the settings, see `use`
  let fade = 0; // how slowly a pixel changes, in milliseconds
  let spot = null; // where the torch points; it follows torchX and torchY with some weight
  let request = 0;
  let lastTime = 0;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function programFor(name) {
    if (programs.has(name)) return programs.get(name);
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, COMMON + EFFECTS[name].fragment));
    gl.bindAttribLocation(program, 0, "corner");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getProgramInfoLog(program));
    }
    const entry = { program };
    for (const name of [
      "canvas",
      "lightest",
      "grade",
      "light_kind",
      "light_color",
      "brightness",
      "torch",
      "hue",
      "strength",
      "room",
      "mirror",
    ]) {
      entry[name] = gl.getUniformLocation(program, name);
    }
    programs.set(name, entry);
    return entry;
  }

  function setUp() {
    programs.clear();
    // One triangle that covers the whole canvas.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
      [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
  }

  function paint(time = performance.now()) {
    if (!target || gl.isContextLost()) return;
    const entry = programFor(effect);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(entry.program);
    gl.uniform2f(entry.canvas, canvas.width, canvas.height);
    gl.uniform3fv(entry.lightest, lightest);
    gl.uniform3f(entry.grade, look.saturation / 100, look.contrast / 100, look.warmth / 100);
    gl.uniform1i(entry.light_kind, Object.keys(LIGHTS).indexOf(look.light));
    gl.uniform3fv(entry.light_color, LIGHT_COLORS[look.lightColor].rgb);
    gl.uniform1f(entry.hue, (look.hue * Math.PI) / 180);
    gl.uniform1f(entry.strength, look.strength / 100);
    gl.uniform1f(entry.room, 0.875 * (look.room / 100) ** 2);
    gl.uniform1f(entry.mirror, look.reflection / 100);
    // A weak battery: small waves all the time, and a deep drop now and then.
    const waves = Math.sin(time / 37) * Math.sin(time / 91) * Math.sin(time / 223);
    const drop = Math.max(0, Math.sin(time / 710) * Math.sin(time / 1930) - 0.6) * 2;
    const dim = (look.flicker / 100) * (0.25 * Math.abs(waves) + drop * Math.abs(Math.sin(time / 29)));
    gl.uniform1f(entry.brightness, (look.brightness / 100) * (1 - Math.min(dim, 0.95)));
    // Nobody holds a torch perfectly still, but one that is put down is.
    const shake = look.frozen ? 0 : 0.0002 * look.shake;
    const sway = (speed, phase) => shake * Math.sin(time / speed + phase);
    spot ??= [look.torchX, look.torchY];
    gl.uniform3f(
      entry.torch,
      spot[0] + sway(610, 0) + sway(1370, 1),
      spot[1] + sway(740, 2) + sway(1130, 4),
      look.torchSize / 100,
    );
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, WIDTH, HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, shown);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function jump() {
    cancelAnimationFrame(request);
    request = 0;
    shown.set(target);
    faded.set(target);
  }

  function step(time) {
    request = 0;
    // The first step has no earlier time to measure from.
    const passed = lastTime ? Math.min(time - lastTime, 100) : 16;
    lastTime = time;
    const amount = fade ? 1 - Math.exp(-passed / fade) : 1;
    let moving = false;
    for (let i = 0; i < faded.length; i++) {
      const rest = target[i] - faded[i];
      if (rest === 0) continue;
      if (Math.abs(rest) < 1) faded[i] = target[i];
      else {
        faded[i] += rest * amount;
        moving = true;
      }
      shown[i] = faded[i];
    }
    const follow = 1 - Math.exp(-passed / 45);
    spot ??= [look.torchX, look.torchY];
    spot[0] += (look.torchX - spot[0]) * follow;
    spot[1] += (look.torchY - spot[1]) * follow;
    paint(time);
    // These change by themselves, so they need every frame.
    const alive = look.light === "torch" || (look.light !== "none" && look.flicker > 0);
    if (moving || alive) request = requestAnimationFrame(step);
    else lastTime = 0;
  }

  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => {
    setUp();
    paint();
  });
  setUp();

  return {
    /** Takes the settings, and reads the light from them again for every frame. Throws if the graphics driver refuses the shader. */
    use(settings) {
      programFor(settings.effect);
      effect = settings.effect;
      look = settings;
      // 100 is about six times as slow as the real LCD.
      fade = look.ghosting * 0.9;
      if (target) jump();
    },
    /** `rgba` is the picture, `color` the lightest colour as three bytes. */
    draw(rgba, color) {
      const first = !target;
      target ??= new Uint8Array(rgba.length);
      target.set(rgba);
      lightest = Array.from(color, (c) => c / 255);
      if (first) jump();
      // Runs before the browser shows the page again, so a canvas that was just
      // cleared by a resize is never seen empty.
      request ||= requestAnimationFrame(step);
    },
    /** Forgets the picture, so the next game does not fade in from this one. */
    clear() {
      cancelAnimationFrame(request);
      request = 0;
      lastTime = 0;
      target = null;
    },
  };
}

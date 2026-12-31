// Pictures arrive as 160x144 shades, four to a byte, first pixel in the low bits.

export const WIDTH = 160;
export const HEIGHT = 144;

const colors = new Uint32Array(4);

// The native-resolution picture, before it is scaled up for the play screen.
const source = document.createElement("canvas");
source.width = WIDTH;
source.height = HEIGHT;
const sourceContext = source.getContext("2d");
const image = sourceContext.createImageData(WIDTH, HEIGHT);
const pixels = new Uint32Array(image.data.buffer);

export function setColors(palette) {
  const bytes = new Uint8Array(colors.buffer);
  palette.forEach((hex, i) => {
    const rgb = parseInt(hex.slice(1), 16);
    bytes.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4);
  });
}

/** The lightest colour of the palette, as red, green and blue bytes. */
export const lightest = () => new Uint8Array(colors.buffer, 0, 3);

/** The picture as RGBA bytes. The next call reuses the same memory. */
export function toRgba(packed) {
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = colors[(packed[i >> 2] >> ((i & 3) * 2)) & 3];
  }
  return image.data;
}

export function draw(canvas, packed) {
  toRgba(packed);
  sourceContext.putImageData(image, 0, 0);

  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = false;
  if (canvas.width === WIDTH && canvas.height === HEIGHT) {
    context.putImageData(image, 0, 0);
  } else {
    // Scale here, in software, rather than letting the browser resample the
    // canvas when it is composited. This is guaranteed nearest-neighbour.
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
}

export function newCanvas(packed) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  // A game that has no picture yet shows an empty screen.
  draw(canvas, packed.length ? packed : new Uint8Array((WIDTH * HEIGHT) / 4).fill(0xaa));
  return canvas;
}

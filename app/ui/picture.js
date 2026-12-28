// Pictures arrive as 160x144 shades, four to a byte, first pixel in the low bits.

export const WIDTH = 160;
export const HEIGHT = 144;

const colors = new Uint32Array(4);

export function setColors(palette) {
  const bytes = new Uint8Array(colors.buffer);
  palette.forEach((hex, i) => {
    const rgb = parseInt(hex.slice(1), 16);
    bytes.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4);
  });
}

export function draw(canvas, packed) {
  const context = canvas.getContext("2d");
  const image = context.createImageData(WIDTH, HEIGHT);
  const pixels = new Uint32Array(image.data.buffer);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = colors[(packed[i >> 2] >> ((i & 3) * 2)) & 3];
  }
  context.putImageData(image, 0, 0);
}

export function newCanvas(packed) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  // A game that has no picture yet shows an empty screen.
  draw(canvas, packed.length ? packed : new Uint8Array((WIDTH * HEIGHT) / 4).fill(0xaa));
  return canvas;
}

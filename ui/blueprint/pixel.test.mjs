import assert from "node:assert/strict";
import { test } from "vitest";
import { decodePng, diffPixels, encodePng } from "./pixel.mjs";

function solid(width, height, [r, g, b, a = 255]) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = r;
    rgba[index * 4 + 1] = g;
    rgba[index * 4 + 2] = b;
    rgba[index * 4 + 3] = a;
  }
  return rgba;
}

function withPixel(rgba, width, x, y, [r, g, b, a = 255]) {
  const copy = Buffer.from(rgba);
  const index = (y * width + x) * 4;
  copy[index] = r;
  copy[index + 1] = g;
  copy[index + 2] = b;
  copy[index + 3] = a;
  return copy;
}

test("identical images have no differing pixels", () => {
  const png = encodePng(2, 2, solid(2, 2, [255, 0, 0]));
  assert.equal(diffPixels(decodePng(png), decodePng(png)).differing, 0);
});

test("one changed pixel is counted and its bbox is exact", () => {
  const red = solid(2, 2, [255, 0, 0]);
  const changed = withPixel(red, 2, 1, 0, [0, 0, 255]);
  const result = diffPixels(
    decodePng(encodePng(2, 2, red)),
    decodePng(encodePng(2, 2, changed)),
  );
  assert.equal(result.differing, 1);
  assert.deepEqual(result.bbox, { x: 1, y: 0, width: 1, height: 1 });
  assert.equal(result.exact, false);
});

test("a mask removes the dynamic region", () => {
  const red = solid(2, 2, [255, 0, 0]);
  const changed = withPixel(red, 2, 1, 0, [0, 0, 255]);
  const result = diffPixels(
    decodePng(encodePng(2, 2, red)),
    decodePng(encodePng(2, 2, changed)),
    { mask: { x: 1, y: 0, width: 1, height: 1 } },
  );
  assert.equal(result.differing, 0);
  assert.equal(result.exact, true);
  assert.equal(result.masked, 1);
});

test("a size mismatch fails instead of comparing a prefix", () => {
  assert.throws(
    () =>
      diffPixels(
        decodePng(encodePng(2, 2, solid(2, 2, [255, 0, 0]))),
        decodePng(encodePng(3, 2, solid(3, 2, [255, 0, 0]))),
      ),
    /size/,
  );
});

test("PNG filters 0–4 round-trip exactly", () => {
  const width = 3;
  const height = 2;
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < rgba.length; index += 1) {
    rgba[index] = (index * 37 + 11) & 0xff;
  }
  for (const filter of [0, 1, 2, 3, 4]) {
    const decoded = decodePng(encodePng(width, height, rgba, { filter }));
    assert.deepEqual([...decoded.rgba], [...rgba], `filter ${filter}`);
  }
});

test("an unsupported bit depth, color type or interlace is refused", () => {
  const original = encodePng(1, 1, solid(1, 1, [1, 2, 3]));
  const sixteenBit = Buffer.from(original);
  sixteenBit[24] = 16;
  assert.throws(() => decodePng(sixteenBit), /bit depth/);
  const greyscale = Buffer.from(original);
  greyscale[25] = 0;
  assert.throws(() => decodePng(greyscale), /color type/);
  const interlaced = Buffer.from(original);
  interlaced[28] = 1;
  assert.throws(() => decodePng(interlaced), /interlaced/);
  assert.throws(() => decodePng(Buffer.from("not a png")), /signature/);
});

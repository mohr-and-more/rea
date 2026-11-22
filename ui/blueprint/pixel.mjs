/**
 * Bounded PNG decode/diff for the visual-equality criterion (plan task 7).
 *
 * The comparison must be a measurement, not a guess: a screenshot is decoded to
 * RGBA, a caller-measured rectangle excludes the only dynamic region (the GitHub
 * star counter), and every other differing pixel is a defect. The decoder is
 * deliberately narrow — 8-bit RGB/RGBA, non-interlaced, standard filters 0–4 —
 * and refuses anything it does not fully understand instead of comparing a
 * truncated prefix.
 */

import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 40_000_000;
const MAX_DIMENSION = 20_000;

export class PixelFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = "PixelFormatError";
    this.code = "pixel.format";
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpLeft = Math.abs(estimate - upLeft);
  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) return left;
  if (distanceUp <= distanceUpLeft) return up;
  return upLeft;
}

function validateDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height)) {
    throw new PixelFormatError("image dimensions must be integers");
  }
  if (width <= 0 || height <= 0) {
    throw new PixelFormatError("image dimensions must be positive");
  }
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new PixelFormatError(
      `image dimensions ${width}x${height} exceed the ${MAX_DIMENSION}px bound`,
    );
  }
  if (width * height > MAX_PIXELS) {
    throw new PixelFormatError(
      `image has ${width * height} pixels, above the ${MAX_PIXELS} bound`,
    );
  }
}

/**
 * Decodes an 8-bit RGB/RGBA, non-interlaced PNG into `{ width, height, rgba }`.
 * A 16-bit, palette, greyscale or interlaced PNG is refused, not approximated.
 */
export function decodePng(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (
    buffer.length < SIGNATURE.length ||
    !buffer.subarray(0, 8).equals(SIGNATURE)
  ) {
    throw new PixelFormatError("not a PNG: signature mismatch");
  }
  let offset = 8;
  let header = null;
  let sawIdat = false;
  let sawIend = false;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new PixelFormatError(`truncated PNG chunk ${type}`);
    }
    const data = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (header) throw new PixelFormatError("PNG has more than one IHDR");
      if (length !== 13)
        throw new PixelFormatError("PNG IHDR has the wrong length");
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === "IDAT") {
      if (!header) throw new PixelFormatError("PNG IDAT appears before IHDR");
      sawIdat = true;
      idat.push(data);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!header) throw new PixelFormatError("PNG has no IHDR");
  if (!sawIdat) throw new PixelFormatError("PNG has no IDAT");
  if (!sawIend) throw new PixelFormatError("PNG has no IEND");
  if (header.bitDepth !== 8) {
    throw new PixelFormatError(`unsupported bit depth ${header.bitDepth}`);
  }
  if (header.colorType !== 2 && header.colorType !== 6) {
    throw new PixelFormatError(`unsupported color type ${header.colorType}`);
  }
  if (header.compression !== 0) {
    throw new PixelFormatError(`unsupported compression ${header.compression}`);
  }
  if (header.filter !== 0) {
    throw new PixelFormatError(`unsupported filter method ${header.filter}`);
  }
  if (header.interlace !== 0) {
    throw new PixelFormatError("interlaced PNG is not supported");
  }
  validateDimensions(header.width, header.height);

  const bytesPerPixel = header.colorType === 6 ? 4 : 3;
  const stride = header.width * bytesPerPixel;
  const expected = header.height * (stride + 1);
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch (error) {
    throw new PixelFormatError(
      `PNG IDAT is not a valid zlib stream: ${error.message}`,
    );
  }
  if (raw.length < expected) {
    throw new PixelFormatError(
      `PNG image data is truncated: ${raw.length} bytes, expected ${expected}`,
    );
  }
  const rows = Buffer.alloc(header.height * stride);
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const previous = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowStart + x];
      const left =
        x >= bytesPerPixel ? rows[y * stride + x - bytesPerPixel] : 0;
      const up = y > 0 ? rows[previous + x] : 0;
      const upLeft =
        y > 0 && x >= bytesPerPixel ? rows[previous + x - bytesPerPixel] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) predictor = paeth(left, up, upLeft);
      else if (filter !== 0) {
        throw new PixelFormatError(`unsupported PNG filter type ${filter}`);
      }
      rows[y * stride + x] = (value + predictor) & 0xff;
    }
  }

  const rgba = Buffer.alloc(header.width * header.height * 4);
  for (let index = 0; index < header.width * header.height; index += 1) {
    const source = index * bytesPerPixel;
    const target = index * 4;
    rgba[target] = rows[source];
    rgba[target + 1] = rows[source + 1];
    rgba[target + 2] = rows[source + 2];
    rgba[target + 3] = bytesPerPixel === 4 ? rows[source + 3] : 255;
  }
  return { width: header.width, height: header.height, rgba };
}

/**
 * Encodes RGBA pixels as a PNG. Tests use `filter` 0–4 to exercise every
 * reconstruction path; the rebuild capture uses the default filter 0.
 */
export function encodePng(width, height, rgba, { filter = 0 } = {}) {
  validateDimensions(width, height);
  if (rgba.length !== width * height * 4) {
    throw new PixelFormatError(
      `RGBA buffer has ${rgba.length} bytes, expected ${width * height * 4}`,
    );
  }
  if (!Number.isInteger(filter) || filter < 0 || filter > 4) {
    throw new PixelFormatError(`unsupported filter ${filter}`);
  }
  const stride = width * 4;
  const rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    rows[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x += 1) {
      const value = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const up = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= 4 ? rgba[(y - 1) * stride + x - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) predictor = paeth(left, up, upLeft);
      rows[y * (stride + 1) + 1 + x] = (value - predictor) & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function normaliseMask(mask, width, height) {
  if (!mask || typeof mask !== "object") return null;
  const values = [mask.x, mask.y, mask.width, mask.height].map(Number);
  if (values.some((value) => !Number.isFinite(value))) {
    throw new PixelFormatError("mask needs finite x, y, width and height");
  }
  const [x, y, maskWidth, maskHeight] = values;
  if (maskWidth < 0 || maskHeight < 0) {
    throw new PixelFormatError("mask width and height must be non-negative");
  }
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const right = Math.min(width, Math.ceil(x + maskWidth));
  const bottom = Math.min(height, Math.ceil(y + maskHeight));
  return { left, top, right, bottom };
}

/**
 * Counts differing pixels outside `mask` and returns the bounding box.
 *
 * `mask` is in image/CSS pixels; with device scale factor 1 the screenshot
 * pixels and CSS pixels are the same. A size mismatch throws instead of
 * comparing a prefix.
 */
export function diffPixels(expected, actual, { mask } = {}) {
  if (!expected || !actual) {
    throw new PixelFormatError("diffPixels needs two decoded images");
  }
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new PixelFormatError(
      `image size mismatch: ${expected.width}x${expected.height} vs ${actual.width}x${actual.height}`,
    );
  }
  const width = expected.width;
  const height = expected.height;
  const excluded = normaliseMask(mask, width, height);
  let differing = 0;
  let considered = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (
        excluded &&
        x >= excluded.left &&
        x < excluded.right &&
        y >= excluded.top &&
        y < excluded.bottom
      ) {
        continue;
      }
      considered += 1;
      const index = (y * width + x) * 4;
      if (
        expected.rgba[index] !== actual.rgba[index] ||
        expected.rgba[index + 1] !== actual.rgba[index + 1] ||
        expected.rgba[index + 2] !== actual.rgba[index + 2] ||
        expected.rgba[index + 3] !== actual.rgba[index + 3]
      ) {
        differing += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width,
    height,
    differing,
    ratio: considered === 0 ? 0 : differing / considered,
    considered,
    masked: width * height - considered,
    bbox:
      differing === 0
        ? null
        : {
            x: minX,
            y: minY,
            width: maxX - minX + 1,
            height: maxY - minY + 1,
          },
    exact: differing === 0,
  };
}

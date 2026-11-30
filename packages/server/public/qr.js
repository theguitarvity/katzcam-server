// A small QR code encoder (ISO/IEC 18004): bytes, error correction level M,
// versions 1 to 10 (up to 213 bytes), one fixed mask. Enough for a short link.
const ECC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

const rawCodewords = version => {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    bits -= (25 * align - 10) * align - 55;
    if (version >= 7) bits -= 36;
  }
  return Math.floor(bits / 8);
};
const dataCodewords = version => rawCodewords(version) - ECC_PER_BLOCK[version - 1] * BLOCKS[version - 1];

/* Reed-Solomon over GF(256), polynomial 0x11D */
const multiply = (a, b) => {
  let product = 0;
  for (let i = 7; i >= 0; i--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> i) & 1) * a;
  }
  return product;
};
function remainder(data, degree) {
  const divisor = new Array(degree).fill(0);
  divisor[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) {
    for (let j = 0; j < degree; j++) divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0);
  }
  const result = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    divisor.forEach((coefficient, i) => (result[i] ^= multiply(coefficient, factor)));
  }
  return result;
}

function codewords(bytes, version) {
  const bits = [];
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(4, 4); // byte mode
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  const capacity = dataCodewords(version) * 8;
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((v, b) => (v << 1) | b, 0));

  // split into blocks, add correction to each, interleave
  const raw = rawCodewords(version), count = BLOCKS[version - 1], ecc = ECC_PER_BLOCK[version - 1];
  const short = count - (raw % count), length = Math.floor(raw / count);
  const blocks = [];
  for (let i = 0, at = 0; i < count; i++) {
    const part = data.slice(at, at + length - ecc + (i < short ? 0 : 1));
    at += part.length;
    const correction = remainder(part, ecc);
    if (i < short) part.push(null); // keeps the columns aligned
    blocks.push([...part, ...correction]);
  }
  return blocks[0].flatMap((_, i) => blocks.map(block => block[i])).filter(value => value !== null);
}

/** The modules as rows of booleans; true is dark. */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = BLOCKS.findIndex((_, i) => 4 + (i < 9 ? 8 : 16) + bytes.length * 8 <= dataCodewords(i + 1) * 8) + 1;
  if (!version) throw new Error('texto grande demais para o QR code');
  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, value) => {
    dark[y][x] = !!value;
    fixed[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, ring = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }
  if (version > 1) {
    const count = Math.floor(version / 7) + 2;
    const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const at = [6];
    for (let position = size - 7; at.length < count; position -= step) at.splice(1, 0, position);
    at.forEach((x, i) =>
      at.forEach((y, j) => {
        if ((!i && !j) || (!i && j === count - 1) || (i === count - 1 && !j)) return; // finders
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }),
    );
  }
  // format: level M (00) and mask 0, with its BCH code
  const MASK = 0;
  let rest = MASK;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  const format = ((MASK << 10) | rest) ^ 0x5412;
  const bit = i => (format >>> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
  if (version >= 7) {
    let code = version;
    for (let i = 0; i < 12; i++) code = (code << 1) ^ ((code >>> 11) * 0x1f25);
    const info = (version << 12) | code;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3), b = Math.floor(i / 3), value = (info >>> i) & 1;
      set(a, b, value);
      set(b, a, value);
    }
  }
  // data, zigzag from the bottom right, masked
  const stream = codewords(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (let side = 0; side < 2; side++) {
        const x = right - side;
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (fixed[y][x]) continue;
        const value = index < stream.length * 8 && (stream[index >>> 3] >>> (7 - (index & 7))) & 1;
        index++;
        dark[y][x] = !!value !== ((x + y) % 2 === 0);
      }
    }
  }
  return dark;
}

/** Draws it black on white, with the quiet border readers need. */
export function drawQr(canvas, text, scale = 6) {
  const matrix = qrMatrix(text), border = 4;
  canvas.width = canvas.height = (matrix.length + border * 2) * scale;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  matrix.forEach((row, y) => row.forEach((value, x) => value && context.fillRect((x + border) * scale, (y + border) * scale, scale, scale)));
}

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const size = 21;
const format = 0x77c4; // Version 1, error correction L, mask 0.
const generator = [127, 122, 154, 164, 11, 68, 117];

function multiply(left, right) {
  let value = 0;
  for (let bit = 7; bit >= 0; bit--) {
    value = (value << 1) ^ ((value >>> 7) * 0x11d);
    if ((right >>> bit) & 1) value ^= left;
  }
  return value;
}

export function checkinQr(code) {
  if (!/^[A-F0-9]{24}$/.test(code)) throw new Error('Invalid check-in code');
  const bits = [];
  const append = (value, width) => {
    for (let bit = width - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1);
  };
  append(2, 4);
  append(code.length, 9);
  for (let index = 0; index < code.length; index += 2) {
    append(alphabet.indexOf(code[index]) * 45 + alphabet.indexOf(code[index + 1]), 11);
  }
  append(0, 7);
  const bytes = [];
  for (let index = 0; index < bits.length; index += 8) {
    bytes.push(bits.slice(index, index + 8).reduce((value, bit) => value * 2 + bit, 0));
  }
  const parity = new Uint8Array(7);
  for (const value of bytes) {
    const factor = value ^ parity[0];
    parity.copyWithin(0, 1);
    parity[6] = 0;
    generator.forEach((coefficient, index) => { parity[index] ^= multiply(coefficient, factor); });
  }
  for (const value of parity) append(value, 8);

  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  function set(x, y, dark) { modules[y][x] = dark; reserved[y][x] = 1; }
  for (let index = 0; index < size; index++) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  for (const [centerX, centerY] of [[3, 3], [17, 3], [3, 17]]) {
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const column = centerX + x;
      const row = centerY + y;
      if (column < 0 || row < 0 || column >= size || row >= size) continue;
      const ring = Math.max(Math.abs(x), Math.abs(y));
      set(column, row, ring !== 2 && ring !== 4);
    }
  }
  const formatBit = index => (format >>> index) & 1;
  for (let index = 0; index < 6; index++) set(8, index, formatBit(index));
  set(8, 7, formatBit(6)); set(8, 8, formatBit(7)); set(7, 8, formatBit(8));
  for (let index = 9; index < 15; index++) set(14 - index, 8, formatBit(index));
  for (let index = 0; index < 8; index++) set(size - 1 - index, 8, formatBit(index));
  for (let index = 8; index < 15; index++) set(8, size - 15 + index, formatBit(index));
  set(8, size - 8, 1);
  let offset = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let row = 0; row < size; row++) {
      const y = ((right + 1) & 2) === 0 ? size - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        if (!reserved[y][x]) modules[y][x] = bits[offset++] ^ Number((x + y) % 2 === 0);
      }
    }
  }
  return modules;
}

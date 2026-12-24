// A QR code for one web address, after ISO/IEC 18004. Only what a link needs: bytes, versions 1 to 5, correction level L.

/** How many bytes of the code carry data, and how many correct mistakes, for versions 1 to 5. */
const SIZES = [[19, 7], [34, 10], [55, 15], [80, 20], [108, 26]] as const;
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Rows of dark (true) and light squares, without the light edge around them. Null = the text is too long. */
export function qrCode(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const at = SIZES.findIndex(([data]) => bytes.length <= data - 2);
  if (at === -1) return null;
  const [data, fix] = SIZES[at]!;
  const words = withData(bytes, data);
  const all = [...words, ...correction(words, fix)];
  let best: { grid: boolean[][]; cost: number } | null = null;
  for (let mask = 0; mask < MASKS.length; mask++) {
    const grid = draw(at + 1, all, mask);
    const cost = penalty(grid);
    if (best === null || cost < best.cost) best = { grid, cost };
  }
  return best!.grid;
}

function withData(bytes: Uint8Array, size: number): number[] {
  // 0100 = bytes, then how many, the bytes, and 0000. That is always whole bytes, moved by half of one.
  const halves = [4, bytes.length >> 4, bytes.length & 15, ...[...bytes].flatMap((b) => [b >> 4, b & 15]), 0];
  const out: number[] = [];
  for (let i = 0; i < halves.length; i += 2) out.push((halves[i]! << 4) | halves[i + 1]!);
  for (let pad = 0xec; out.length < size; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

function times(a: number, b: number): number {
  let out = 0;
  for (let i = 7; i >= 0; i--) out = ((out << 1) ^ ((out >> 7) * 0x11d)) ^ (((b >> i) & 1) * a);
  return out;
}

/** Reed-Solomon. */
export function correction(data: readonly number[], count: number): number[] {
  let divisor = [1];
  for (let i = 0, root = 1; i < count; i++, root = times(root, 2)) {
    const next = [...divisor, 0];
    divisor.forEach((d, j) => (next[j + 1]! ^= times(d, root)));
    divisor = next;
  }
  const rest = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < count; i++) rest[i]! ^= times(divisor[i + 1]!, factor);
  }
  return rest;
}

function draw(version: number, words: readonly number[], mask: number): boolean[][] {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y]![x] = dark;
    fixed[y]![x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
    }
  }
  if (version > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(size - 7 + dx, size - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  // Which level (01 = L) and which mask, twice.
  const about = (1 << 3) | mask;
  let rest = about;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
  const format = ((about << 10) | rest) ^ 0x5412;
  const bit = (i: number) => ((format >> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
  // The data goes up and down in columns of two, from the right.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (const x of [right, right - 1]) {
      const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (fixed[y]![x]) continue;
      const dark = i < words.length * 8 && ((words[i >> 3]! >> (7 - (i & 7))) & 1) === 1;
      grid[y]![x] = dark !== MASKS[mask]!(x, y);
      i += 1;
    }
  }
  return grid;
}

/** How hard it is to read: long runs, blocks, what looks like a corner, too dark or too light. */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  const lines = [...grid, ...grid.map((_, x) => grid.map((row) => row[x]!))].map((l) => l.map((d) => (d ? "1" : "0")).join(""));
  let cost = 0;
  for (const line of lines) {
    for (const run of line.match(/0{5,}|1{5,}/g) ?? []) cost += run.length - 2;
    for (const corner of ["10111010000", "00001011101"]) for (let i = line.indexOf(corner); i !== -1; i = line.indexOf(corner, i + 1)) cost += 40;
  }
  let dark = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (grid[y]![x]) dark += 1;
    if (x > 0 && y > 0 && grid[y]![x] === grid[y]![x - 1] && grid[y]![x] === grid[y - 1]![x] && grid[y]![x] === grid[y - 1]![x - 1]) cost += 3;
  }
  return cost + Math.floor(Math.abs((dark * 100) / size ** 2 - 50) / 5) * 10;
}

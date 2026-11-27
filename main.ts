// png-squeeze-01: squeeze 1280x720 RGBA screenshots into the smallest
// lossless PNG. Node 22, built-ins only, no network, deterministic.
//
// The screen (mirroring the kit's own scale compressor, then beating it
// with a level-9 final): every form the image can take exactly, each
// filter choice weighed by zlib, the smallest wins:
//   - colour type: palette (type 3, transparent entries first, then by
//     count or by luminance) when at most 256 colours; grey (type 0) or
//     grey+alpha (type 4) when every pixel is grey; RGB (type 2) or RGBA
//     (type 6) otherwise; with one fully transparent value that no opaque
//     pixel uses, type 0 or 2 with a tRNS key instead of an alpha channel.
//     A non-grey palette image is never also tried as RGB: the palette
//     holds it in a third of the bytes or less. A grey image tries both
//     its palette and its grey channel form.
//   - filters: every row unfiltered, or every row one fixed filter, or
//     each row its own by the minimum-sum heuristic (PNG spec 12.8) or
//     by the fewest-distinct-byte-pairs heuristic.
//   - each choice is screened by zlib level 6; the winner is re-deflated
//     at level 9 (memLevel 9) and the smaller stream is kept.
//
// Input: /input/<id>/image.png (i001..i008). Output: /output/<id>/image.png.
import { inflateSync, deflateSync, constants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = 1280;
const H = 720;

// ---- CRC32 (PNG chunk checksums) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ---- PNG decoding (the input is a stored, unfiltered RGBA PNG) ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function decodePng(buf) {
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (width !== W || height !== H || bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(`unexpected image: ${width}x${height} depth=${bitDepth} type=${colorType} interlace=${interlace}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = W * 4;
  const rgba = Buffer.alloc(W * H * 4);
  let p = 0;
  for (let y = 0; y < H; y++) {
    const filter = raw[p++];
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const v = raw[p++];
      const a = x >= 4 ? row[x - 4] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= 4 ? prev[x - 4] : 0;
      if (filter === 0) row[x] = v;
      else if (filter === 1) row[x] = (v + a) & 0xff;
      else if (filter === 2) row[x] = (v + b) & 0xff;
      else if (filter === 3) row[x] = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (v + paeth(a, b, c)) & 0xff;
      else throw new Error(`bad filter ${filter}`);
    }
  }
  return rgba;
}

// ---- Analysis ----
function analyse(rgba) {
  const n = W * H;
  const counts = new Map();
  let opaque = true;
  let grey = true;
  let many = false;
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (!many) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      const k = counts.get(key);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(key, 1);
      } else counts.set(key, k + 1);
    }
  }
  const colours = many ? null : [...counts.entries()].map(([key, count]) => ({
    r: (key >>> 24) & 0xff,
    g: (key >>> 16) & 0xff,
    b: (key >>> 8) & 0xff,
    a: key & 0xff,
    key,
    count,
  }));
  return { opaque, grey, colours };
}

// The one fully transparent value (grey or RGB) the image may key by tRNS
// instead of an alpha channel: every pixel opaque or that exact value at
// alpha 0, and no opaque pixel of the same value. Null when there is none.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = W * H;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = Buffer.alloc(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

// ---- Palette forms ----
// Entries ordered transparent-first (by alpha), then by `order`:
// 'count' (most frequent first) or 'luminance' (darkest first).
function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.key - y.key;
    return y.count - x.count || x.key - y.key;
  });
  const index = new Map(entries.map((c, i) => [c.key, i]));
  const plte = Buffer.alloc(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Buffer.from(entries.slice(0, transparent), (c) => c.a);
  const indices = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) {
    const d = i * 4;
    const key = (rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3];
    indices[i] = index.get(key);
  }
  return { colorType: 3, bpp: 1, samples: indices, plte, trns };
}

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    const pCount = paletteForm(rgba, colours, 'count');
    forms.push({ ...pCount, filters: [0] });
    const pLum = paletteForm(rgba, colours, 'luminance');
    forms.push({ ...pLum, filters: [0, 'minsum', 'pairs', 'brute'] });
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Buffer.from([0, key]);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Buffer.from([0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff]);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colorType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: [0, 1, 2, 4, 'minsum', 'pairs', 'brute'] });
  return forms;
}

// ---- Filtering ----
function filterRowInto(type, row, prev, bpp, out) {
  for (let x = 0; x < row.length; x++) {
    const v = row[x];
    const a = x >= bpp ? row[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= bpp ? prev[x - bpp] : 0;
    let p;
    if (type === 0) p = 0;
    else if (type === 1) p = a;
    else if (type === 2) p = b;
    else if (type === 3) p = (a + b) >> 1;
    else p = paeth(a, b, c);
    out[x] = (v - p) & 0xff;
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}
const PAIRS_SEEN = new Uint32Array(65536);
let pairsStamp = 0;
function pairsOf(row) {
  const stamp = ++pairsStamp;
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (PAIRS_SEEN[pair] !== stamp) {
      PAIRS_SEEN[pair] = stamp;
      n++;
    }
  }
  return n;
}
// The filtered stream for one filter choice: a fixed type (0-4), or
// 'minsum' / 'pairs' (each row its own, by that cost, lower type on tie),
// or 'brute' (each row its own, by the actual deflate length of the row
// compressed after the 32 KiB written before it, at level 4).
function filtered(samples, bpp, choice) {
  const stride = W * bpp;
  const out = Buffer.alloc(H * (stride + 1));
  const trials = [];
  for (let t = 0; t < 5; t++) trials.push(Buffer.alloc(stride));
  const bruteTrials = [];
  for (let t = 0; t < 5; t++) bruteTrials.push(Buffer.alloc(stride + 1));
  for (let y = 0; y < H; y++) {
    const row = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? samples.subarray((y - 1) * stride, y * stride) : null;
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      out[at] = choice;
      filterRowInto(choice, row, prev, bpp, out.subarray(at + 1, at + 1 + stride));
      continue;
    }
    if (choice === 'brute') {
      const before = out.subarray(Math.max(0, at - 32768), at);
      let type = 0;
      let best = Infinity;
      for (let t = 0; t < 5; t++) {
        bruteTrials[t][0] = t;
        filterRowInto(t, row, prev, bpp, bruteTrials[t].subarray(1));
        const len = deflateSync(bruteTrials[t], before.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: before }).length;
        if (len < best) { best = len; type = t; }
      }
      out[at] = type;
      bruteTrials[type].copy(out, at);
      continue;
    }
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRowInto(t, row, prev, bpp, trials[t]);
      const cost = choice === 'minsum' ? signedSum(trials[t]) : pairsOf(trials[t]);
      if (cost < best) { best = cost; type = t; }
    }
    out[at] = type;
    trials[type].copy(out, at + 1);
  }
  return out;
}

// ---- PNG assembly ----
function assemble(colorType, palette, trns, idat) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr)];
  if (palette) parts.push(chunk('PLTE', palette));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

const SCREEN = { level: 6, memLevel: 8 };
const FINAL = { level: 9, memLevel: 9 };

function encode(rgba) {
  const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
  let best = null;
  for (const form of formsOf(rgba)) {
    const extra = chunkBytes(form);
    for (const choice of form.filters) {
      const data = filtered(form.samples, form.bpp, choice);
      const zlib = deflateSync(data, SCREEN);
      const bytes = zlib.length + extra;
      if (best === null || bytes < best.bytes) {
        best = { form, data, bytes };
      }
    }
  }
  // The winner re-deflated at level 9 under the default and filtered
  // strategies; keep the smallest stream.
  let idat = null;
  for (const opts of [FINAL, { ...FINAL, strategy: constants.Z_FILTERED }]) {
    const z = deflateSync(best.data, opts);
    if (idat === null || z.length < idat.length) idat = z;
  }
  const z6 = deflateSync(best.data, SCREEN);
  if (z6.length < idat.length) idat = z6;
  return assemble(best.form.colorType, best.form.plte, best.form.trns, idat);
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(INPUT_DIR).sort()) {
  const rgba = decodePng(readFileSync(join(INPUT_DIR, id, 'image.png')));
  const png = encode(rgba);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'image.png'), png);
  console.log(`${id}: bytes=${png.length}`);
}

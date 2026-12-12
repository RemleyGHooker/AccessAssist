// Reads the drawing instructions of PDF pages (Phase 6, REQ-04): which text is drawn, in which
// color and size, on which background, and whether it belongs to the tag structure. Nothing is
// rendered. Anything that cannot be known for certain (patterns, spot colors, transparency,
// images behind text) is reported as unknown so the rules skip it instead of guessing.
//
// All work is bounded (REQ-12): a small file can unpack to gigabytes, so decoded bytes, drawing
// instructions and background lookups each have a budget. Pages past a budget are listed in
// `skippedPages`, and the result tells the user they were not fully checked.

import { inflateSync } from 'node:zlib';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';

const MAX_DECODED_BYTES = 48 * 1024 * 1024;
const MAX_OPERATORS = 5_000_000;
const MAX_TEXTS = 300_000;
const MAX_LOOKUPS = 30_000_000;
const MAX_REGIONS = 5_000;
const MAX_FORM_DEPTH = 5;
const MAX_STATE_STACK = 256;
const MAX_NESTING = 64;

const IDENTITY = [1, 0, 0, 1, 0, 0];
const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

class BudgetExceeded extends Error {}
class UnreadableContent extends Error {}

const nameOf = (o) => (o instanceof PDFName ? o.decodeText() : undefined);
const numberOf = (o) => (o instanceof PDFNumber ? o.asNumber() : undefined);

// ---------- decoding ----------

// Five characters ('!' to 'u') hold four bytes; 'z' is four zero bytes; '~>' ends the data.
function decodeAscii85(bytes) {
  const out = Buffer.alloc(bytes.length * 4); // 'z' expands one character to four bytes
  let length = 0;
  let value = 0;
  let count = 0;
  for (const c of bytes) {
    if (c === 126) break;
    if (c === 122 && count === 0) { length += 4; continue; }
    if (c < 33 || c > 117) continue;
    value = value * 85 + c - 33;
    if (++count === 5) { out.writeUInt32BE(value % 2 ** 32, length); length += 4; value = 0; count = 0; }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) value = value * 85 + 84;
    out.writeUInt32BE(value % 2 ** 32, length);
    length += count - 1;
  }
  return out.subarray(0, length);
}

function decodeStream(stream, budget) {
  const filterObj = stream.dict.lookup(PDFName.of('Filter'));
  const filters = filterObj instanceof PDFArray ? filterObj.asArray().map(nameOf) : filterObj ? [nameOf(filterObj)] : [];
  const raw = stream instanceof PDFRawStream ? stream.contents : stream.getContents();
  let data = raw;
  for (const filter of filters) {
    if (filter === 'ASCII85Decode') {
      data = decodeAscii85(data);
    } else if (filter === 'FlateDecode' && !stream.dict.has(PDFName.of('DecodeParms'))) {
      try {
        data = inflateSync(data, { maxOutputLength: Math.max(1, budget.bytes) });
      } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new BudgetExceeded('decoded bytes');
        throw new UnreadableContent(e.message);
      }
    } else {
      throw new UnreadableContent(`unsupported filter ${filter}`);
    }
  }
  budget.bytes -= data.length;
  if (budget.bytes < 0) throw new BudgetExceeded('decoded bytes');
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
}

// ---------- tokenizer ----------

const isSpace = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelimiter = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

// Operands become: number, { name }, { str }, array, or { dict: Map }. Operators become { op }.
function createTokenizer(src) {
  let i = 0;

  function skipSpace() {
    for (;;) {
      while (i < src.length && isSpace(src.charCodeAt(i))) i++;
      if (src[i] !== '%') return;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
    }
  }

  function literalString() {
    const out = [];
    let depth = 1;
    i++;
    while (i < src.length) {
      const c = src[i++];
      if (c === '\\') {
        const e = src[i++];
        if (e >= '0' && e <= '7') {
          let oct = e;
          while (oct.length < 3 && src[i] >= '0' && src[i] <= '7') oct += src[i++];
          out.push(String.fromCharCode(parseInt(oct, 8) & 255));
        } else if (e === '\r') { if (src[i] === '\n') i++; } else if (e !== '\n' && e !== undefined) out.push(ESCAPES[e] ?? e);
      } else if (c === '(') { depth++; out.push(c); } else if (c === ')') {
        if (--depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return { str: out.join('') };
  }

  function hexString() {
    const end = src.indexOf('>', i);
    const stop = end < 0 ? src.length : end;
    let hex = src.slice(i + 1, stop).replace(/[^0-9a-f]/gi, '');
    if (hex.length % 2) hex += '0';
    i = stop + 1;
    return { str: Buffer.from(hex, 'hex').toString('latin1') };
  }

  function word() {
    const start = i;
    while (i < src.length && !isSpace(src.charCodeAt(i)) && !isDelimiter(src.charCodeAt(i))) i++;
    return src.slice(start, i);
  }

  // Returns undefined at the end of the stream, or { close } for a closing bracket.
  function next(nesting = 0) {
    if (nesting > MAX_NESTING) throw new UnreadableContent('operands nested too deeply');
    skipSpace();
    if (i >= src.length) return undefined;
    const c = src[i];
    if (c === '(') return literalString();
    if (c === '/') {
      i++;
      return { name: word().replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === '[') {
      i++;
      const items = [];
      for (let t = next(nesting + 1); t !== undefined && t.close !== ']'; t = next(nesting + 1)) items.push(t);
      return items;
    }
    if (c === '<') {
      if (src[i + 1] !== '<') return hexString();
      i += 2;
      const dict = new Map();
      for (let k = next(nesting + 1); k !== undefined && k.close !== '>>'; k = next(nesting + 1)) {
        const v = next(nesting + 1);
        if (v === undefined || v.close) break;
        if (k.name !== undefined) dict.set(k.name, v);
      }
      return { dict };
    }
    if (c === ']') { i++; return { close: ']' }; }
    if (c === '>') { i += src[i + 1] === '>' ? 2 : 1; return { close: '>>' }; }
    if (c === ')' || c === '{' || c === '}') { i++; return { op: c }; }
    const w = word();
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(w) ? Number(w) : { op: w };
  }

  // After ID: the raw image bytes run up to a free-standing EI.
  function skipInlineImage() {
    const re = /\sEI(?=[\s]|$)/g;
    re.lastIndex = i;
    const m = re.exec(src);
    i = m ? m.index + 3 : src.length;
  }

  return { next, skipInlineImage };
}

// ---------- geometry ----------

const multiply = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function boxOf(points) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  return b;
}
const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const axisAligned = (m) => (Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6) || (Math.abs(m[0]) < 1e-6 && Math.abs(m[3]) < 1e-6);
const rectPoints = (m, x, y, w, h) => [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];

// The box of a four-sided shape drawn line by line, or null when it is not an upright rectangle.
// Many programs (browsers, for one) draw every rectangle this way instead of with "re".
function rectangleOf(points) {
  const near = (a, b) => Math.abs(a - b) < 0.01;
  const p = points.length === 5 && near(points[0][0], points[4][0]) && near(points[0][1], points[4][1]) ? points.slice(0, 4) : points;
  if (p.length !== 4) return null;
  const side = (a, b) => (near(a[0], b[0]) ? 'v' : near(a[1], b[1]) ? 'h' : null);
  const sides = p.map((a, i) => side(a, p[(i + 1) % 4])).join('');
  return sides === 'vhvh' || sides === 'hvhv' ? boxOf(p) : null;
}

// ---------- colors ----------

const byte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);

// CMYK to screen color depends on the press profile, so only pure black ink (gray) is converted.
function toRgb(components, values) {
  if (values.length !== components || values.some((v) => typeof v !== 'number')) return null;
  if (components === 1) return [0, 0, 0].map(() => byte(values[0]));
  if (components === 3) return values.map(byte);
  if (components === 4 && values[0] === 0 && values[1] === 0 && values[2] === 0) return [0, 0, 0].map(() => byte(1 - values[3]));
  return null;
}

const DEVICE_SPACES = { DeviceGray: 1, G: 1, CalGray: 1, DeviceRGB: 3, RGB: 3, CalRGB: 3, DeviceCMYK: 4, CMYK: 4 };

// Number of components for color spaces we can convert, or null.
function spaceComponents(name, resources) {
  if (DEVICE_SPACES[name]) return DEVICE_SPACES[name];
  const spaces = resources?.lookup(PDFName.of('ColorSpace'));
  const def = spaces instanceof PDFDict ? spaces.lookup(PDFName.of(name)) : undefined;
  if (def instanceof PDFName) return DEVICE_SPACES[nameOf(def)] ?? null;
  if (!(def instanceof PDFArray) || def.size() === 0) return null;
  const kind = nameOf(def.lookup(0));
  if (kind === 'ICCBased') {
    const profile = def.lookup(1);
    return profile instanceof PDFStream ? numberOf(profile.dict.lookup(PDFName.of('N'))) ?? null : null;
  }
  return DEVICE_SPACES[kind] ?? null;
}

// ---------- fonts ----------

function parseToUnicode(cmap) {
  const map = new Map();
  const text = (hex) => Buffer.from(hex.length % 4 ? hex.padStart(Math.ceil(hex.length / 4) * 4, '0') : hex, 'hex').swap16().toString('utf16le');
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) map.set(parseInt(m[1], 16), text(m[2]));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
      const from = parseInt(m[1], 16);
      const to = Math.min(parseInt(m[2], 16), from + 65_535);
      if (m[3]) {
        const base = text(m[3]);
        const last = base.charCodeAt(base.length - 1);
        for (let c = from; c <= to; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + c - from));
      } else {
        [...m[4].matchAll(/<([0-9a-f]+)>/gi)].forEach((x, n) => { if (from + n <= to) map.set(from + n, text(x[1])); });
      }
    }
  }
  return map;
}

function loadFont(dict, budget) {
  const font = { bold: false, wide: false, unicode: null };
  if (!(dict instanceof PDFDict)) return font;
  font.bold = /bold|black|heavy/i.test(nameOf(dict.lookup(PDFName.of('BaseFont'))) ?? '');
  font.wide = nameOf(dict.lookup(PDFName.of('Subtype'))) === 'Type0';
  const cmap = dict.lookup(PDFName.of('ToUnicode'));
  if (cmap instanceof PDFStream) {
    try { font.unicode = parseToUnicode(decodeStream(cmap, budget)); } catch (e) {
      if (e instanceof BudgetExceeded) throw e; // otherwise the text is still checked, without a readable snippet
    }
  }
  return font;
}

// Readable text, or null when the font does not say which characters its codes stand for.
function decodeText(str, font) {
  if (!font?.unicode) return font?.wide ? null : str.replace(/[^\x20-\x7e]/g, '');
  const out = [];
  for (let i = 0; i < str.length; i += font.wide ? 2 : 1) {
    const code = font.wide ? (str.charCodeAt(i) << 8) | (str.charCodeAt(i + 1) || 0) : str.charCodeAt(i);
    out.push(font.unicode.get(code) ?? '');
  }
  return out.join('');
}

// ---------- interpreter ----------

function readPage(ctx, node, resources, budget) {
  const texts = [];
  const regions = []; // painted areas in drawing order: { box, color } with color null = unknown
  const pathLimit = 2_000_000; // corner points held for one shape
  const marked = []; // marked-content stack: { mcid, artifact, skip }
  const fonts = new Map();
  let regionsFull = false;

  const paint = (box, color) => {
    if (box[0] >= box[2] || box[1] >= box[3]) return;
    if (regions.length >= MAX_REGIONS) regionsFull = true;
    else regions.push({ box, color });
  };
  const backgroundAt = (x, y) => {
    if (regionsFull) return null;
    for (let r = regions.length - 1; r >= 0; r--) {
      if (--budget.lookups < 0) throw new BudgetExceeded('background lookups');
      const { box, color } = regions[r];
      if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) return color;
    }
    return WHITE; // a page with nothing painted behind the text shows as white
  };

  function runStream(src, res, startState, depth) {
    const tok = createTokenizer(src);
    let s = startState;
    const stack = [];
    let args = [];
    let tm = IDENTITY;
    let lineTm = IDENTITY;
    let path = [];
    let simplePath = true; // only upright rectangles so far
    let rects = [];
    let line = []; // the current shape drawn with straight lines
    let pendingClip = false;

    const find = (category, name) => {
      const group = res instanceof PDFDict ? res.lookup(PDFName.of(category)) : undefined;
      return group instanceof PDFDict && name !== undefined ? group.lookup(PDFName.of(name)) : undefined;
    };
    const num = (n) => (typeof args[n] === 'number' ? args[n] : 0);
    const moveText = (x, y) => { lineTm = multiply([1, 0, 0, 1, x, y], lineTm); tm = lineTm; };
    const endLine = () => {
      if (line.length > 0) {
        const box = rectangleOf(line);
        if (box) rects.push(box); else simplePath = false;
      }
      line = [];
    };
    const endPath = () => {
      endLine();
      if (pendingClip) {
        const box = path.length ? boxOf(path) : [0, 0, 0, 0];
        s = { ...s, clip: intersect(s.clip, box), clipExact: s.clipExact && simplePath && rects.length === 1 };
      }
      pendingClip = false;
      path = [];
      rects = [];
      simplePath = true;
    };
    const fill = () => {
      if (path.length === 0) return;
      endLine();
      const color = s.opaque && s.clipExact ? s.fill : null;
      if (simplePath) for (const r of rects) paint(intersect(r, s.clip), color);
      else paint(intersect(boxOf(path), s.clip), null);
    };
    const show = (strings) => {
      const raw = strings.join('');
      if (!raw) return;
      const scale = multiply(tm, s.ctm);
      const size = Math.abs(s.size) * Math.hypot(scale[2], scale[3]);
      const text = decodeText(raw, s.font);
      const blank = text !== null && !text.trim() && (s.font?.unicode || /^\s*$/.test(raw));
      if (!blank && size > 0) {
        const top = marked[marked.length - 1];
        // Sample the background just inside the first character.
        const [x, y] = apply(scale, s.size * 0.25, s.size * 0.3 + s.rise);
        const inside = x >= s.clip[0] && x <= s.clip[2] && y >= s.clip[1] && y <= s.clip[3];
        const visible = s.render === 0 && inside; // modes 1-7 are outlines, clips or invisible OCR text
        if (--budget.texts < 0) throw new BudgetExceeded('pieces of text');
        texts.push({
          text,
          sizePt: size,
          bold: Boolean(s.font?.bold),
          visible,
          tagged: marked.some((m) => m.mcid || m.artifact),
          color: visible && s.opaque && !top?.skip && !marked.some((m) => m.skip) ? s.fill : null,
          background: visible ? backgroundAt(x, y) : null,
        });
      }
      // Glyph widths are not read, so the pen moves by an average of half the font size per character.
      tm = multiply([1, 0, 0, 1, (raw.length / (s.font?.wide ? 2 : 1)) * s.size * 0.5, 0], tm);
    };
    const beginMarked = (tag, props) => {
      let mcid = false;
      let watermark = false;
      if (props?.dict) {
        mcid = typeof props.dict.get('MCID') === 'number';
        watermark = props.dict.get('Subtype')?.name === 'Watermark';
      } else if (props?.name) {
        const p = find('Properties', props.name);
        if (p instanceof PDFDict) {
          mcid = p.lookup(PDFName.of('MCID')) instanceof PDFNumber;
          watermark = nameOf(p.lookup(PDFName.of('Subtype'))) === 'Watermark';
        }
      }
      // Watermarks are decoration (exempt from 1.4.3); optional layers (OC) may be switched off.
      marked.push({ mcid, artifact: tag?.name === 'Artifact', skip: watermark || tag?.name === 'OC' });
    };

    for (let t = tok.next(); t !== undefined; t = tok.next()) {
      if (t.op === undefined) {
        if (!t.close && args.length < 64) args.push(t);
        continue;
      }
      if (--budget.operators < 0 || path.length > pathLimit) throw new BudgetExceeded('operators');
      switch (t.op) {
        case 'q': if (stack.length < MAX_STATE_STACK) stack.push(s); else throw new UnreadableContent('graphics state nested too deeply'); break;
        case 'Q': s = stack.pop() ?? s; break;
        case 'cm': s = { ...s, ctm: multiply([0, 1, 2, 3, 4, 5].map(num), s.ctm) }; break;
        case 'gs': {
          const g = find('ExtGState', args[0]?.name);
          if (!(g instanceof PDFDict)) break;
          const ca = numberOf(g.lookup(PDFName.of('ca')));
          const bm = g.lookup(PDFName.of('BM'));
          const mask = g.lookup(PDFName.of('SMask'));
          s = { ...s };
          if (ca !== undefined) s.alpha = ca;
          if (bm !== undefined) s.blend = nameOf(bm) ?? 'other';
          if (mask !== undefined) s.mask = nameOf(mask) !== 'None';
          s.opaque = s.alpha >= 1 && (s.blend === 'Normal' || s.blend === 'Compatible') && !s.mask;
          break;
        }
        // fill color
        case 'g': s = { ...s, space: 1, fill: toRgb(1, args) }; break;
        case 'rg': s = { ...s, space: 3, fill: toRgb(3, args) }; break;
        case 'k': s = { ...s, space: 4, fill: toRgb(4, args) }; break;
        case 'cs': {
          const space = args[0]?.name ? spaceComponents(args[0].name, res) : null;
          s = { ...s, space, fill: space ? BLACK : null };
          break;
        }
        case 'sc': case 'scn': s = { ...s, fill: s.space ? toRgb(s.space, args) : null }; break;
        // paths
        case 'm': endLine(); line.push(apply(s.ctm, num(0), num(1))); path.push(line[0]); break;
        case 'l': {
          const point = apply(s.ctm, num(0), num(1));
          if (line.length < 6) line.push(point);
          path.push(point);
          break;
        }
        case 'c': path.push(apply(s.ctm, num(0), num(1)), apply(s.ctm, num(2), num(3)), apply(s.ctm, num(4), num(5))); simplePath = false; break;
        case 'v': case 'y': path.push(apply(s.ctm, num(0), num(1)), apply(s.ctm, num(2), num(3))); simplePath = false; break;
        case 're': {
          const points = rectPoints(s.ctm, num(0), num(1), num(2), num(3));
          path.push(...points);
          if (axisAligned(s.ctm)) rects.push(boxOf(points)); else simplePath = false;
          break;
        }
        case 'W': case 'W*': pendingClip = true; break;
        case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': fill(); endPath(); break;
        case 'S': case 's': case 'n': endPath(); break;
        case 'sh': paint(s.clip, null); break;
        case 'BI': break;
        case 'ID': tok.skipInlineImage(); paint(intersect(boxOf(rectPoints(s.ctm, 0, 0, 1, 1)), s.clip), null); break;
        case 'Do': {
          const x = find('XObject', args[0]?.name);
          if (!(x instanceof PDFStream)) break;
          const subtype = nameOf(x.dict.lookup(PDFName.of('Subtype')));
          if (subtype === 'Image') paint(intersect(boxOf(rectPoints(s.ctm, 0, 0, 1, 1)), s.clip), null);
          if (subtype !== 'Form') break;
          if (depth >= MAX_FORM_DEPTH) throw new UnreadableContent('forms nested too deeply');
          const matrix = x.dict.lookup(PDFName.of('Matrix'));
          const m = matrix instanceof PDFArray && matrix.size() === 6 ? matrix.asArray().map((n) => numberOf(n) ?? 0) : IDENTITY;
          const own = x.dict.lookup(PDFName.of('Resources'));
          const openMarks = marked.length;
          runStream(decodeStream(x, budget), own instanceof PDFDict ? own : res, { ...s, ctm: multiply(m, s.ctm) }, depth + 1);
          marked.length = Math.min(marked.length, openMarks);
          break;
        }
        // text
        case 'BT': tm = IDENTITY; lineTm = IDENTITY; break;
        case 'Tf': {
          const name = args[0]?.name;
          const dict = find('Font', name);
          if (dict && !fonts.has(dict)) fonts.set(dict, loadFont(dict, budget));
          s = { ...s, font: fonts.get(dict), size: num(1) };
          break;
        }
        case 'Tr': s = { ...s, render: num(0) }; break;
        case 'Ts': s = { ...s, rise: num(0) }; break;
        case 'TL': s = { ...s, leading: num(0) }; break;
        case 'Td': moveText(num(0), num(1)); break;
        case 'TD': s = { ...s, leading: -num(1) }; moveText(num(0), num(1)); break;
        case 'Tm': lineTm = [0, 1, 2, 3, 4, 5].map(num); tm = lineTm; break;
        case 'T*': moveText(0, -s.leading); break;
        case 'Tj': show([args[0]?.str ?? '']); break;
        case '\'': moveText(0, -s.leading); show([args[0]?.str ?? '']); break;
        case '"': moveText(0, -s.leading); show([args[2]?.str ?? '']); break;
        case 'TJ': show((Array.isArray(args[0]) ? args[0] : []).map((a) => a.str ?? '')); break;
        // marked content
        case 'BMC': beginMarked(args[0]); break;
        case 'BDC': beginMarked(args[0], args[1]); break;
        case 'EMC': marked.pop(); break;
        default: break; // stroking, line styles, spacing: no effect on these checks
      }
      args = [];
    }
  }

  const contents = node.lookup(PDFName.of('Contents'));
  const parts = contents instanceof PDFArray ? contents.asArray().map((r) => (r instanceof PDFRef ? ctx.doc.context.lookup(r) : r)) : [contents];
  const src = parts.filter((p) => p instanceof PDFStream).map((p) => decodeStream(p, budget)).join('\n');
  runStream(src, resources, {
    ctm: IDENTITY, clip: [-1e9, -1e9, 1e9, 1e9], clipExact: true, fill: BLACK, space: 1,
    alpha: 1, blend: 'Normal', mask: false, opaque: true, font: undefined, size: 0, render: 0, rise: 0, leading: 0,
  }, 0);
  return texts;
}

// Returns { pages: [{ page, texts }], skippedPages: [page numbers that could not be read fully] }.
export function readPdfText(ctx, resourcesOf) {
  const budget = { bytes: MAX_DECODED_BYTES, operators: MAX_OPERATORS, texts: MAX_TEXTS, lookups: MAX_LOOKUPS };
  const pages = [];
  const skippedPages = [];
  let exhausted = ctx.doc.isEncrypted; // encrypted page content cannot be read without the key
  ctx.pages.forEach((p, i) => {
    if (exhausted) { skippedPages.push(i + 1); return; }
    try {
      pages.push({ page: i + 1, texts: readPage(ctx, p.node, resourcesOf(p.node), budget) });
    } catch (e) {
      if (e instanceof BudgetExceeded) exhausted = true;
      // Any other error means this page's drawing code is damaged; the rest is still checked.
      skippedPages.push(i + 1);
    }
  });
  return { pages, skippedPages };
}

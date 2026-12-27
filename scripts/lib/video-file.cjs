'use strict';
// What an MP4 or MOV file says about itself, read here because CasparCG takes a file it can't play without a word and then
// shows nothing. Only the headers are read, never a picture. ADR: docs/adr/videos.md
const fs = require('node:fs/promises');

const HEADER_BYTES = 64 * 1024 * 1024, MAX_BOXES = 4096;
const WIDTH = 1920, HEIGHT = 1088, FPS = 60.5, MAX_SECONDS = 4 * 3600;
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);
const H264 = new Set(['avc1', 'avc3']), HEVC = new Set(['hvc1', 'hev1']), PRORES = new Set(['apco', 'apcs', 'apcn', 'apch']);
const HDR = new Set([16, 18]);   // PQ and HLG
const UPRIGHT = '65536,0,0,0,65536,0';
function refuse(code) { return Object.assign(Error(code), { code, refused: true }); }
const damaged = () => refuse('VIDEO_DAMAGED');

// The boxes directly inside one stretch of a buffer: [type, start of its contents, end].
function* boxes(bytes, from, to) {
  let at = from, count = 0;
  while (at + 8 <= to) {
    if (++count > MAX_BOXES) throw damaged();
    let size = bytes.readUInt32BE(at), head = 8;
    if (size === 1) { if (at + 16 > to) throw damaged(); size = Number(bytes.readBigUInt64BE(at + 8)); head = 16; }
    else if (size === 0) size = to - at;
    // QuickTime ends some lists with four empty bytes.
    if (size < head || at + size > to) throw damaged();
    yield [bytes.toString('latin1', at + 4, at + 8), at + head, at + size];
    at += size;
  }
}
function tree(bytes, from, to, depth = 0) {
  const found = new Map();
  for (const [type, start, end] of boxes(bytes, from, to)) {
    const value = CONTAINERS.has(type) && depth < 8 ? tree(bytes, start, end, depth + 1) : { start, end };
    if (!found.has(type)) found.set(type, []);
    found.get(type).push(value);
  }
  return found;
}
const one = (map, ...names) => names.reduce((value, name) => value instanceof Map ? value.get(name)?.[0] : undefined, map);
function need(box, length) { if (!box || box instanceof Map || box.end - box.start < length) throw damaged(); return box.start; }
// mvhd and mdhd: units a second, and how many units long.
function clock(bytes, box) {
  const at = need(box, 20), long = bytes[at] === 1; if (long) need(box, 32);
  const scale = bytes.readUInt32BE(at + (long ? 20 : 12)), units = long ? Number(bytes.readBigUInt64BE(at + 24)) : bytes.readUInt32BE(at + 16);
  if (!scale) throw damaged();
  return { scale, seconds: units / scale };
}

function picture(bytes, trak) {
  const list = one(trak, 'mdia', 'minf', 'stbl', 'stsd'), from = need(list, 8);
  const entry = [...boxes(bytes, from + 8, list.end)][0]; if (!entry || entry[2] - entry[1] < 78) throw damaged();
  const [codec, start, end] = entry, width = bytes.readUInt16BE(start + 24), height = bytes.readUInt16BE(start + 26), about = new Map();
  try { for (const [type, a, b] of boxes(bytes, start + 78, end)) about.set(type, { start: a, end: b }); } catch { /* Four empty bytes at its end. */ }
  let bits = 8;
  if (H264.has(codec)) {
    const at = need(about.get('avcC'), 7), profile = bytes[at + 1];
    // The profiles for 10 bits and more, and for more colour than a playback PC's decoder is made for.
    if ([110, 122, 244, 44].includes(profile)) bits = 10;
  } else if (HEVC.has(codec)) {
    const at = need(about.get('hvcC'), 19); bits = 8 + (bytes[at + 17] & 7);
  } else if (!PRORES.has(codec)) throw refuse('VIDEO_KIND');
  const colour = about.get('colr'), transfer = colour && colour.end - colour.start >= 10 && ['nclx', 'nclc'].includes(bytes.toString('latin1', colour.start, colour.start + 4)) ? bytes.readUInt16BE(colour.start + 6) : null;
  if (HDR.has(transfer) || (bits > 8 && !PRORES.has(codec))) throw refuse('VIDEO_HDR');
  const times = one(trak, 'mdia', 'minf', 'stbl', 'stts'), at = need(times, 8), rows = bytes.readUInt32BE(at + 4); need(times, 8 + rows * 8);
  let frames = 0; for (let n = 0; n < rows; n++) frames += bytes.readUInt32BE(at + 8 + n * 8);
  const { seconds } = clock(bytes, one(trak, 'mdia', 'mdhd'));
  if (!width || !height || !frames || !(seconds > 0)) throw damaged();
  return { codec: PRORES.has(codec) ? 'prores' : HEVC.has(codec) ? 'hevc' : 'h264', width, height, fps: frames / seconds, seconds };
}

/** `read(position, length)` gives bytes of a file of `size` bytes. Answers what plays, or throws one fixed code. */
async function describeVideo(read, size) {
  let moov = null, media = false;
  for (let at = 0, count = 0; at < size;) {
    if (++count > MAX_BOXES || at + 8 > size) throw damaged();
    const head = await read(at, Math.min(16, size - at));
    let length = head.readUInt32BE(0); const type = head.toString('latin1', 4, 8);
    if (length === 1) { if (head.length < 16) throw damaged(); length = Number(head.readBigUInt64BE(8)); } else if (length === 0) length = size - at;
    if (count === 1 && !['ftyp', 'wide', 'mdat', 'moov', 'free', 'skip'].includes(type)) throw refuse('VIDEO_KIND');
    // The file ends before its last box does: it was cut off.
    if (length < 8 || at + length > size) throw damaged();
    if (type === 'moov') { if (length > HEADER_BYTES || moov) throw damaged(); moov = await read(at, length); }
    if (type === 'mdat') media = true;
    if (type === 'moof') throw refuse('VIDEO_KIND');
    at += length;
  }
  if (!moov || !media) throw damaged();
  const all = one(tree(moov, 0, moov.length), 'moov'); if (!all) throw damaged();
  if (all.has('mvex')) throw refuse('VIDEO_KIND');
  const tracks = (all.get('trak') || []).map(trak => { const at = need(one(trak, 'mdia', 'hdlr'), 12); return { trak, kind: moov.toString('latin1', at + 8, at + 12) }; });
  const seen = tracks.filter(track => track.kind === 'vide'); if (!seen.length) throw refuse('VIDEO_NO_PICTURE');
  const own = picture(moov, seen[0].trak), header = one(seen[0].trak, 'tkhd'), at = need(header, 84), matrix = at + (moov[at] === 1 ? 52 : 40);
  if (matrix + 44 > header.end) throw damaged();
  if ([0, 1, 2, 3, 4, 5].map(n => moov.readInt32BE(matrix + n * 4)).join() !== UPRIGHT) throw refuse('VIDEO_TURNED');
  if (own.width > WIDTH || own.height > HEIGHT) throw refuse('VIDEO_TOO_LARGE');
  if (own.fps > FPS) throw refuse('VIDEO_TOO_FAST');
  // How wide it is shown, also when its pixels aren't square.
  const shown = [moov.readUInt32BE(matrix + 36), moov.readUInt32BE(matrix + 40)], aspect = shown[0] && shown[1] ? shown[0] / shown[1] : own.width / own.height;
  const seconds = Math.max(own.seconds, clock(moov, one(all, 'mvhd')).seconds);
  if (seconds > MAX_SECONDS) throw refuse('VIDEO_TOO_LONG');
  return Object.freeze({ codec: own.codec, width: own.width, height: own.height, aspect: Math.round(aspect * 10000) / 10000, fps: Math.round(own.fps * 100) / 100, durationMs: Math.round(seconds * 1000), sound: tracks.some(track => track.kind === 'soun') });
}
async function describeVideoFile(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    return await describeVideo(async (position, length) => {
      const bytes = Buffer.alloc(length); let done = 0;
      while (done < length) { const { bytesRead } = await handle.read(bytes, done, length - done, position + done); if (!bytesRead) throw damaged(); done += bytesRead; }
      return bytes;
    }, size);
  } finally { await handle.close(); }
}
module.exports = { describeVideo, describeVideoFile };

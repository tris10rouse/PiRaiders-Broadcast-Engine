'use strict';
// Reads what a proof had CasparCG record: a MOV of tiny uncompressed pictures and PCM sound. Proof tooling only.
function boxes(bytes, from = 0, to = bytes.length) {
  const all = {};
  for (let at = from; at + 8 <= to;) {
    let size = bytes.readUInt32BE(at), head = 8; const type = bytes.toString('latin1', at + 4, at + 8);
    if (size === 1) { size = Number(bytes.readBigUInt64BE(at + 8)); head = 16; } else if (size === 0) size = to - at;
    if (size < head) break;
    (all[type] ??= []).push([at + head, Math.min(at + size, to)]); at += size;
  }
  return all;
}
function samples(bytes, stbl) {
  const inside = boxes(bytes, ...stbl), word = (at, n) => bytes.readUInt32BE(at + n * 4), size = inside.stsz[0][0], each = word(size, 1), total = word(size, 2);
  const [chunks, wide] = inside.stco ? [inside.stco[0][0], false] : [inside.co64[0][0], true], map = inside.stsc[0][0], [entry] = inside.stsd[0];
  return { entry: entry + 8, total, each, sizeOf: n => each || word(size, 3 + n), chunk: n => wide ? Number(bytes.readBigUInt64BE(chunks + 8 + n * 8)) : word(chunks, 2 + n), chunks: word(chunks, 1),
    perChunk: Array.from({ length: word(map, 1) }, (_, n) => [word(map, 2 + n * 3), word(map, 3 + n * 3)]) };
}
/** { width, height, frames: [Buffer rgb24], sound: [peak 0 to 1 of the first channel, for each tenth of a second] } */
function readRawMov(bytes) {
  const moov = boxes(bytes).moov[0], out = { frames: [], sound: [] };
  for (const trak of boxes(bytes, ...moov).trak) {
    const mdia = boxes(bytes, ...boxes(bytes, ...trak).mdia[0]), kind = bytes.toString('latin1', mdia.hdlr[0][0] + 8, mdia.hdlr[0][0] + 12);
    const table = samples(bytes, boxes(bytes, ...mdia.minf[0]).stbl[0]);
    const inChunk = n => table.perChunk.findLast(([first]) => first <= n + 1)[1];
    if (kind === 'vide') {
      const width = bytes.readUInt16BE(table.entry + 32), height = bytes.readUInt16BE(table.entry + 34); let n = 0;
      Object.assign(out, { width, height });
      for (let chunk = 0; chunk < table.chunks; chunk++) for (let at = table.chunk(chunk), k = 0; k < inChunk(chunk) && n < table.total; k++, n++) { out.frames.push(bytes.subarray(at, at + table.sizeOf(n))); at += table.sizeOf(n); }
    } else if (kind === 'soun') {
      const channels = bytes.readUInt16BE(table.entry + 24), rate = 48000; let peak = 0, count = 0;
      for (let chunk = 0; chunk < table.chunks; chunk++) for (let at = table.chunk(chunk), k = 0; k < inChunk(chunk); k++, at += channels * 2) {
        if (at + 2 > bytes.length) break;
        peak = Math.max(peak, Math.abs(bytes.readInt16LE(at)) / 32768);
        if (++count === rate / 10) { out.sound.push(peak); peak = count = 0; }
      }
    }
  }
  return out;
}
module.exports = { readRawMov };

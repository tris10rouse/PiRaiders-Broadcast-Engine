'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { describeVideo, describeVideoFile } = require('../scripts/lib/video-file.cjs');
const { FOLDER, clip } = require('./fixtures/videos.cjs');
const of = bytes => describeVideo(async (at, length) => bytes.subarray(at, at + length), bytes.length);
const refused = code => error => error.refused === true && error.code === code;

test('a video says its kind, size, shape, speed, length and sound', async () => {
  const about = async name => { const { codec, width, height, fps, durationMs, sound } = await describeVideoFile(path.join(FOLDER, name)); return [codec, width, height, Math.round(fps), durationMs, sound]; };
  assert.deepEqual(await about('h264.mp4'), ['h264', 1920, 1080, 30, 3000, true]);
  assert.deepEqual(await about('h264-60.mp4'), ['h264', 1920, 1080, 60, 3000, true]);
  assert.deepEqual(await about('silent.mp4'), ['h264', 1280, 720, 30, 3000, false]);
  assert.deepEqual(await about('square.mp4'), ['h264', 720, 720, 25, 3000, false]);
  assert.deepEqual(await about('hevc.mp4'), ['hevc', 1920, 1080, 30, 3000, true]);
  assert.deepEqual(await about('prores.mov'), ['prores', 640, 360, 30, 3000, true]);
  assert.equal((await describeVideoFile(path.join(FOLDER, 'square.mp4'))).aspect, 1);
});
test('what can’t play is refused with its own reason, not found out on an output', async () => {
  await assert.rejects(of(clip('big.mp4')), refused('VIDEO_TOO_LARGE'));
  await assert.rejects(of(clip('ten-bit.mp4')), refused('VIDEO_HDR'));
  await assert.rejects(of(clip('cut.mp4')), refused('VIDEO_DAMAGED'));
  const h264 = clip('h264.mp4'), swap = (from, to) => { const bytes = Buffer.from(h264), at = bytes.indexOf(from); assert.ok(at > 0); bytes.write(to, at, 'latin1'); return bytes; };
  await assert.rejects(of(swap('avc1\0\0\0\0', 'mp4v')), refused('VIDEO_KIND'));
  await assert.rejects(of(swap('vide', 'text')), refused('VIDEO_NO_PICTURE'));
  const turned = Buffer.from(h264), matrix = turned.indexOf('tkhd') + 4 + 40; turned.writeInt32BE(0, matrix); turned.writeInt32BE(65536, matrix + 4); turned.writeInt32BE(-65536, matrix + 12); turned.writeInt32BE(0, matrix + 16);
  await assert.rejects(of(turned), refused('VIDEO_TURNED'));
  for (const bytes of [Buffer.alloc(0), Buffer.from('not a video at all'), Buffer.alloc(4096), Buffer.alloc(4096, 255)]) await assert.rejects(of(bytes), error => error.refused === true);
});
test('a file broken anywhere in its header is refused or read, and never hangs or throws anything else', async () => {
  const whole = clip('silent.mp4'), head = whole.indexOf('moov') - 4, size = whole.readUInt32BE(head);
  for (let at = head; at < head + size; at += 7) for (const value of [0, 255]) {
    const bytes = Buffer.from(whole); bytes[at] = value;
    await of(bytes).catch(error => assert.equal(error.refused, true, at + ' ' + error.stack));
  }
});
test('HDR in 8 bits, too many pictures a second and too long are refused too', async () => {
  const whole = clip('h264.mp4'), change = work => { const bytes = Buffer.from(whole); work(bytes); return of(bytes); };
  const after = (bytes, name, more, from = 0) => { const at = bytes.indexOf(name, from, 'latin1'); assert.ok(at > 0, name); return at + 4 + more; };
  for (const transfer of [16, 18]) await assert.rejects(change(bytes => bytes.writeUInt16BE(transfer, after(bytes, 'colr', 6))), refused('VIDEO_HDR'));
  // The clock of the picture's own track, twice and more as fast; then the whole file's length.
  await assert.rejects(change(bytes => { const at = after(bytes, 'mdhd', 12); bytes.writeUInt32BE(Math.round(bytes.readUInt32BE(at) * 2.1), at); }), refused('VIDEO_TOO_FAST'));
  await assert.rejects(change(bytes => { const at = after(bytes, 'mvhd', 12); bytes.writeUInt32BE(bytes.readUInt32BE(at) * (4 * 3600 + 1), at + 4); }), refused('VIDEO_TOO_LONG'));
});

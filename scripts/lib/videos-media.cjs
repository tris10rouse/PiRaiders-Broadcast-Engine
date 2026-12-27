'use strict';
// One video as a part of an output's lineup: a deck of one item. Its page never gets the file, because CasparCG plays it
// itself above the page. ADR: docs/adr/videos.md
const crypto = require('node:crypto');

const ENDS = Object.freeze(['black', 'hold', 'loop']), specs = new WeakSet();
const VIDEO_CODES = Object.freeze(['VIDEO_NOT_PLAYED']);

// item: the lineup item's id on this PC. video: the store's record of its file. atEnd: what the output does when it is over.
function videoPart({ item, video, atEnd, sound }) {
  if (!ENDS.includes(atEnd) || typeof sound !== 'boolean') throw Object.assign(Error('VIDEO_PART_INVALID'), { code: 'VIDEO_PART_INVALID' });
  const { sha256, file, type, aspect, durationMs } = video;
  const spec = Object.freeze({ item, sha256, file, name: 'v-' + sha256 + '.' + type, aspect, durationMs, atEnd, sound,
    deckId: 'video-' + crypto.createHash('sha256').update(JSON.stringify([item, sha256, atEnd, sound])).digest('hex').slice(0, 40) });
  specs.add(spec);
  return spec;
}
const isVideoPart = value => !!value && typeof value === 'object' && specs.has(value);

function createVideoMediaHandler({ spec }) {
  const src = '/piraiders/media/' + spec.deckId + '/video';
  const handler = { deck: Object.freeze({ id: spec.deckId, slides: Object.freeze([Object.freeze({ id: spec.deckId, src, hold: true })]) }), spec, close() {},
    handle(req, res) { if (!res.destroyed && !res.writableEnded) { res.statusCode = 404; res.setHeader('Content-Length', '0'); res.end(); } } };
  handler.videos = Object.freeze([handler]);
  return Object.freeze(handler);
}
module.exports = { videoPart, isVideoPart, createVideoMediaHandler, VIDEO_ENDS: ENDS, VIDEO_CODES };

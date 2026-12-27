'use strict';
// Plays videos in an output's own CasparCG, on layers above its page. The new clip starts on the other layer, once it has
// pictures, and only then is the last one taken off: no black between two videos. ADR: docs/adr/videos.md
const LAYERS = Object.freeze(['1-20', '1-21']), READY_MS = 150, WIDE = 16 / 9, BLACK = '#FF000000';
function failure(code) { return Object.assign(Error(code), { code }); }
const number = value => String(Math.round(value * 1e6) / 1e6);
// The whole picture in the middle, with black beside or above it, whatever its shape. One a few lines off
// 16:9 (1088 lines, for one) fills it.
function place(aspect) {
  if (Math.abs(aspect / WIDE - 1) < 0.01) return '0 0 1 1';
  const wide = Math.min(1, aspect / WIDE), high = Math.min(1, WIDE / aspect);
  return [(1 - wide) / 2, (1 - high) / 2, wide, high].map(number).join(' ');
}
// `ask(command, options)` sends one command in turn. With `refusable` a refusal is answered, not a fault of the console.
function createVideoPlayer({ ask, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  // The layers that may hold anything: an output that never played a video is never asked to clear one.
  const used = new Set();
  let on = null;
  async function empty(layers) { for (const layer of layers) used.delete(layer); for (const layer of layers) await ask('CLEAR ' + layer); }
  async function play(spec, signal) {
    const go = () => { if (signal.aborted) throw failure('CANCELED'); };
    go();
    const last = on, layer = LAYERS.find(value => value !== last);
    used.add(layer);
    const loaded = await ask('LOADBG ' + layer + ' "' + spec.name + '"' + (spec.atEnd === 'loop' ? ' LOOP' : ''), { refusable: true });
    go(); if (loaded.status >= 400) throw failure('VIDEO_NOT_PLAYED');
    await wait(READY_MS); go();
    await ask('MIXER ' + layer + ' FILL ' + place(spec.aspect)); go();
    await ask('MIXER ' + layer + ' VOLUME ' + (spec.sound ? 1 : 0)); go();
    on = layer; await ask('PLAY ' + layer);
    // Cleared meanwhile: anything loaded now would come after that and stand over the page for good.
    if (signal.aborted || on !== layer) throw failure('CANCELED');
    // Black follows its last picture by itself, to the picture. Refused, the last one stays until the presentation takes it off.
    if (spec.atEnd === 'black') await ask('LOADBG ' + layer + ' ' + BLACK + ' AUTO', { refusable: true });
    if (last !== null && used.has(last)) await empty([last]);
  }
  // Asked for during a play, its commands come after that one's last: nothing of it is left on.
  async function clear() { on = null; await empty([...used]); }
  return Object.freeze({ play, clear });
}
module.exports = { createVideoPlayer, VIDEO_LAYERS: LAYERS };

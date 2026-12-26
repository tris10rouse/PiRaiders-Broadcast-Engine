'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVideoPlayer } = require('../scripts/lib/caspar-video.cjs');
const spec = (name, more = {}) => ({ name, atEnd: 'black', aspect: 16 / 9, sound: true, ...more });
function player({ refuse = () => false, wait = async () => {} } = {}) {
  const asked = [], value = createVideoPlayer({ wait, ask: async (command, options) => { asked.push(command); if (refuse(command)) { assert.equal(options?.refusable, true); return { status: 404 }; } return { status: 202 }; } });
  return { ...value, asked, take: () => asked.splice(0) };
}
const live = () => new AbortController().signal;

test('each video starts on the other layer and only then is the last one taken off', async () => {
  const p = player(); await p.play(spec('a.mp4'), live());
  assert.deepEqual(p.take(), ['LOADBG 1-20 "a.mp4"', 'MIXER 1-20 FILL 0 0 1 1', 'MIXER 1-20 VOLUME 1', 'PLAY 1-20', 'LOADBG 1-20 #FF000000 AUTO']);
  await p.play(spec('b.mp4', { atEnd: 'loop', aspect: 1, sound: false }), live());
  assert.deepEqual(p.take(), ['LOADBG 1-21 "b.mp4" LOOP', 'MIXER 1-21 FILL 0.21875 0 0.5625 1', 'MIXER 1-21 VOLUME 0', 'PLAY 1-21', 'CLEAR 1-20']);
  await p.play(spec('c.mp4', { atEnd: 'hold', aspect: 32 / 9 }), live());
  assert.deepEqual(p.take(), ['LOADBG 1-20 "c.mp4"', 'MIXER 1-20 FILL 0 0.25 1 0.5', 'MIXER 1-20 VOLUME 1', 'PLAY 1-20', 'CLEAR 1-21']);
  await p.clear(); assert.deepEqual(p.take(), ['CLEAR 1-20']); await p.clear(); assert.deepEqual(p.take(), [], 'nothing is asked for when nothing can be on');
});
test('a video CasparCG refuses leaves the last one on, and a press taken back starts nothing', async () => {
  const p = player({ refuse: command => command.includes('gone') }); await p.play(spec('a.mp4'), live()); p.take();
  await assert.rejects(p.play(spec('gone.mp4'), live()), { code: 'VIDEO_NOT_PLAYED' }); assert.deepEqual(p.take(), ['LOADBG 1-21 "gone.mp4"']);
  await p.clear(); assert.deepEqual(p.take().sort(), ['CLEAR 1-20', 'CLEAR 1-21']);
  let release; const slow = player({ wait: () => new Promise(resolve => { release = resolve; }) }), stop = new AbortController(), pressed = slow.play(spec('a.mp4'), stop.signal);
  await new Promise(resolve => setImmediate(resolve)); stop.abort(); const cleared = slow.clear(); release();
  await assert.rejects(pressed, { code: 'CANCELED' }); await cleared; assert.deepEqual(slow.asked, ['LOADBG 1-20 "a.mp4"', 'CLEAR 1-20']);
});
test('a Stop while PLAY is not answered yet leaves nothing behind that could stand over the page', async () => {
  const asked = []; let answer; const p = createVideoPlayer({ wait: async () => {}, ask: command => { asked.push(command); return command.startsWith('PLAY') ? new Promise(resolve => { answer = () => resolve({ status: 202 }); }) : Promise.resolve({ status: 202 }); } });
  for (const taken of [true, false]) { // By a Stop, and by a page that was lost.
    const stop = new AbortController(), pressed = p.play(spec('a.mp4'), stop.signal); while (!answer) await new Promise(resolve => setImmediate(resolve));
    if (taken) stop.abort(); const cleared = p.clear(); answer(); answer = null; await assert.rejects(pressed, { code: 'CANCELED' }); await cleared; assert.match(asked.at(-1), /^CLEAR 1-2/); assert.equal(asked.some(command => command.includes('AUTO')), false);
  }
});

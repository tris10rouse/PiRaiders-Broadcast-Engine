'use strict';
// Q-049: a full-page evidence screenshot that Chromium refuses must say, in
// fixed words and numbers only, what the page looked like when it failed. The
// capture is not retried and no assertion is loosened: the failure still fails.
// Since its recurrence the capture waits, bounded, for two painted frames first.
const test = require('node:test');
const assert = require('node:assert/strict');
const { evidenceShot } = require('./browser/evidence-shot.cjs');

// The frame wait is the evaluate called with a number (the frames to wait
// for); the state read takes no argument. `frames` answers the frame wait.
function fakePage({ shot, state, closed = false, frames = count => count }) {
  const calls = [], order = [];
  return {
    calls, order,
    isClosed: () => closed,
    screenshot: async options => { order.push('shot'); calls.push(options); return shot(options); },
    evaluate: async (fn, arg) => {
      if (typeof arg === 'number') { order.push('frames ' + arg); return frames(arg); }
      if (state instanceof Error) throw state; return state;
    }
  };
}
const STATE = { viewportWidth: 390, viewportHeight: 844, documentWidth: 390, documentHeight: 1320, dpr: 1, visibility: 'visible', fonts: 'loaded' };
const refused = () => { throw new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot\nCall log:\n  - fonts loaded'); };

test('a captured screenshot is full page, at the given path, taken once', async () => {
  const page = fakePage({ shot: () => 'png', state: STATE });
  assert.equal(await evidenceShot(page, '/evidence/game-day-end-dead-confirm-390.png'), 'png');
  assert.deepEqual(page.calls, [{ path: '/evidence/game-day-end-dead-confirm-390.png', fullPage: true }]);
});

test('the capture waits for two painted frames first', async () => {
  const page = fakePage({ shot: () => 'png', state: STATE });
  await evidenceShot(page, '/evidence/a.png');
  assert.deepEqual(page.order, ['frames 2', 'shot']);
});

test('a page that paints no frame fails promptly as NO_FRAMES, with no capture', async () => {
  const page = fakePage({ shot: () => 'png', state: STATE, frames: () => new Promise(() => {}) });
  const started = Date.now();
  await assert.rejects(evidenceShot(page, '/evidence/b.png', { frameWaitMs: 50 }), error => {
    assert.equal(error.message, 'SCREENSHOT_FAILED b.png: NO_FRAMES viewport 390x844 document 390x1320 dpr 1 visibility visible fonts loaded closed no');
    assert.equal(error.code, 'SCREENSHOT_FAILED');
    return true;
  });
  assert.equal(page.calls.length, 0, 'no capture without painted frames');
  assert.ok(Date.now() - started < 2000);
});

test('a frame wait that errors or answers oddly is named, never echoed, with no capture', async () => {
  for (const frames of [() => { throw new Error('detail C:\\Users\\someone'); }, () => 'odd <b>']) {
    const page = fakePage({ shot: () => 'png', state: STATE, frames });
    await assert.rejects(evidenceShot(page, '/evidence/c.png'), error => {
      assert.equal(error.message, 'SCREENSHOT_FAILED c.png: FRAMES_UNREADABLE viewport 390x844 document 390x1320 dpr 1 visibility visible fonts loaded closed no');
      return true;
    });
    assert.equal(page.calls.length, 0);
  }
});

test('a refused capture fails once with the page state in fixed words', async () => {
  const page = fakePage({ shot: refused, state: STATE });
  await assert.rejects(evidenceShot(page, '/evidence/game-day-end-dead-confirm-390.png'), error => {
    assert.equal(error.message, 'SCREENSHOT_FAILED game-day-end-dead-confirm-390.png: CAPTURE_REFUSED frames 2 viewport 390x844 document 390x1320 dpr 1 visibility visible fonts loaded closed no');
    assert.equal(error.code, 'SCREENSHOT_FAILED');
    return true;
  });
  assert.equal(page.calls.length, 1, 'not retried');
});

test('a closed page or unreadable state is named, never echoed', async () => {
  const page = fakePage({ shot: () => { throw new Error('page.screenshot: Target page, context or browser has been closed'); }, state: new Error('secret detail C:\\Users\\someone'), closed: true });
  await assert.rejects(evidenceShot(page, '/evidence/x.png'), error => {
    assert.equal(error.message, 'SCREENSHOT_FAILED x.png: TARGET_CLOSED frames 2 state UNREADABLE closed yes');
    return true;
  });
});

test('an unknown capture error and odd state values reduce to fixed words', async () => {
  const page = fakePage({ shot: () => { throw new Error('something new at 10.0.0.1'); }, state: { ...STATE, visibility: 'weird <b>', fonts: 'x', dpr: 'NaN', documentHeight: -1 } });
  await assert.rejects(evidenceShot(page, '/evidence/y.png'), error => {
    assert.equal(error.message, 'SCREENSHOT_FAILED y.png: UNKNOWN frames 2 viewport 390x844 document 390x? dpr ? visibility other fonts other closed no');
    return true;
  });
});

test('a page that never answers the state read still fails promptly, by name', async () => {
  const page = { isClosed: () => false, screenshot: async () => refused(), evaluate: (fn, arg) => typeof arg === 'number' ? Promise.resolve(arg) : new Promise(() => {}) };
  const started = Date.now();
  await assert.rejects(evidenceShot(page, '/evidence/z.png', { stateReadMs: 50 }), error => {
    assert.equal(error.message, 'SCREENSHOT_FAILED z.png: CAPTURE_REFUSED frames 2 state UNREADABLE closed no');
    return true;
  });
  assert.ok(Date.now() - started < 2000);
});

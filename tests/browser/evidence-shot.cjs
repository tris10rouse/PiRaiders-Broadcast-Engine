'use strict';
// Q-049: full-page evidence screenshots for the browser tests. A capture that
// Chromium refuses (seen once on Linux CI: `Page.captureScreenshot: Unable to
// capture screenshot`, cause not shown) fails with the page's state in fixed
// words and numbers, so a recurrence says what the page looked like. The
// state read is bounded, so a page that no longer answers cannot hang it. It is
// taken once: no retry, and the failure still fails the test.
// Q-049 recurred (Dec 1 and 2): each refusal was the first capture of a page
// opened 140 to 230 ms before, right after a test that had closed five pages.
// So the capture first waits, bounded, for the page to run two animation
// frames (a frame painted after the last change). A page that paints none
// fails as NO_FRAMES without a capture; a refusal after painted frames says
// `frames 2`, which rules that cause out.
const path = require('node:path');

function reason(error) {
  const message = String(error && error.message || '');
  if (/Unable to capture screenshot/.test(message)) return 'CAPTURE_REFUSED';
  if (/has been closed|Target closed/i.test(message)) return 'TARGET_CLOSED';
  if (/Timeout/i.test(message)) return 'TIMEOUT';
  return 'UNKNOWN';
}
const size = value => Number.isInteger(value) && value >= 0 && value <= 1e6 ? String(value) : '?';
const ratio = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 16 ? String(Math.round(value * 100) / 100) : '?';
const word = (value, allowed) => allowed.includes(value) ? value : 'other';

const STATE_READ_MS = 2000;
const FRAME_WAIT_MS = 5000;
const FRAMES = 2;

function bounded(promise, ms) {
  let timer;
  const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('STATE_TIMEOUT')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function describe(page, ms) {
  const closed = 'closed ' + (page.isClosed() ? 'yes' : 'no');
  let state;
  try {
    state = await bounded(page.evaluate(() => ({
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth, documentHeight: document.documentElement.scrollHeight,
      dpr: window.devicePixelRatio, visibility: document.visibilityState, fonts: document.fonts && document.fonts.status
    })), ms);
  } catch { return 'state UNREADABLE ' + closed; }
  if (!state || typeof state !== 'object') return 'state UNREADABLE ' + closed;
  return ['viewport', size(state.viewportWidth) + 'x' + size(state.viewportHeight),
    'document', size(state.documentWidth) + 'x' + size(state.documentHeight),
    'dpr', ratio(state.dpr), 'visibility', word(state.visibility, ['visible', 'hidden']),
    'fonts', word(state.fonts, ['loaded', 'loading']), closed].join(' ');
}

function paintedFrames(count) {
  return new Promise(resolve => {
    let seen = 0;
    const tick = () => { seen += 1; if (seen >= count) resolve(seen); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
}

async function failed(page, file, words, stateReadMs) {
  const failure = new Error('SCREENSHOT_FAILED ' + path.basename(file) + ': ' + words + ' ' + await describe(page, stateReadMs));
  failure.code = 'SCREENSHOT_FAILED';
  return failure;
}

async function evidenceShot(page, file, { stateReadMs = STATE_READ_MS, frameWaitMs = FRAME_WAIT_MS } = {}) {
  let frames;
  try {
    frames = await bounded(page.evaluate(paintedFrames, FRAMES), frameWaitMs);
  } catch (error) {
    throw await failed(page, file, error && error.message === 'STATE_TIMEOUT' ? 'NO_FRAMES' : 'FRAMES_UNREADABLE', stateReadMs);
  }
  if (frames !== FRAMES) throw await failed(page, file, 'FRAMES_UNREADABLE', stateReadMs);
  try {
    return await page.screenshot({ path: file, fullPage: true });
  } catch (error) {
    throw await failed(page, file, reason(error) + ' frames ' + FRAMES, stateReadMs);
  }
}

module.exports = { evidenceShot, paintedFrames };

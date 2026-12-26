'use strict';
// Draws the media of the rehearsal that is always there (scripts/lib/rehearsal-media.cjs), 1920 x 1080, into ASSETS.
// Run by hand after a change here; the pictures are kept in the repository, so the PC never draws them.
// Every team, player and sponsor is made up, and every picture says REHEARSAL.
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { REHEARSAL_FOLDER } = require('./lib/rehearsal-media.cjs');
const folder = path.resolve(__dirname, '..', REHEARSAL_FOLDER);
const W = 1920, H = 1080, HOME = '#1f6feb', AWAY = '#d1495b', GOLD = '#f2b90d', INK = '#0b1622';
const text = (x, y, size, words, { fill = '#fff', anchor = 'middle', weight = 'bold', spacing = 0 } = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}" letter-spacing="${spacing}">${words}</text>`;
// Not a school's logo: a plain badge with a letter.
const badge = (x, y, r, color, letter) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="#fff" stroke-width="${r / 14}"/>${text(x, y + r * .36, r, letter)}`;
// The band is on the picture itself, so nothing PiRaiders does can take it off.
function band(y) {
  const stripes = Array.from({ length: 34 }, (_, index) => `<path d="M${index * 60 - 60} ${y + 90}l45 -90h30l-45 90z" fill="${INK}"/>`).join('');
  return `<rect y="${y}" width="${W}" height="90" fill="${GOLD}"/>${stripes}<rect x="430" y="${y}" width="1060" height="90" fill="${GOLD}"/>${text(960, y + 64, 54, 'REHEARSAL · NOT A REAL GAME', { fill: INK, spacing: 3 })}`;
}
function picture(inside, color = '#16324f') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Liberation Sans"><rect width="${W}" height="${H}" fill="${INK}"/><path d="M0 90H1250L870 990H0z" fill="${color}"/>${inside}${band(0)}${band(H - 90)}</svg>`;
}
const sponsor = (number, name, line, color) => picture(text(960, 300, 44, 'MADE-UP SPONSOR ' + number + ' OF 3', { fill: GOLD, spacing: 6 }) + text(960, 560, 150, name) + text(960, 700, 64, line, { weight: 'normal' }), color);
const starter = (number, name, place) => picture(badge(480, 540, 260, HOME, String(number)) + text(860, 420, 48, 'STARTING LINEUP', { fill: GOLD, anchor: 'start', spacing: 6 }) + text(860, 560, 130, name, { anchor: 'start' }) + text(860, 670, 64, place + ' · Example Comets', { anchor: 'start', weight: 'normal' }));
const teams = (top, middle, bottom) => picture(text(960, 250, 64, top, { fill: GOLD, spacing: 8 }) + badge(430, 530, 180, HOME, 'E') + badge(1490, 530, 180, AWAY, 'S') + text(430, 830, 64, 'Example Comets') + text(1490, 830, 64, 'Sample Otters') + text(960, 590, 170, middle) + text(960, 930, 48, bottom, { weight: 'normal' }));
const PICTURES = {
  'rehearsal-sponsors': [sponsor(1, 'Example Pizza', 'Hot slices that don’t exist', '#7a2e1d'), sponsor(2, 'Sample Auto', 'Cars you can’t buy', '#1d4d3a'), sponsor(3, 'Placeholder Bank', 'Your money is somewhere else', '#3a2a63')],
  'rehearsal-starters': [starter(1, 'Player One', 'Guard'), starter(2, 'Player Two', 'Forward'), starter(3, 'Player Three', 'Center')],
  'rehearsal-crowd': [picture(text(960, 640, 300, 'GET LOUD'), '#7a2e1d'), picture(text(960, 640, 300, 'DE-FENSE'), HOME)],
  'rehearsal-halftime': [teams('HALFTIME', '21 – 17', 'A made-up score for practice')],
  'rehearsal-welcome': [teams('WELCOME', 'VS', 'Two made-up teams for practice')],
  'rehearsal-final': [teams('FINAL SCORE', '42 – 38', 'A made-up score for practice')]
};
async function main() {
  const browser = await chromium.launch({ headless: true, ...(process.env.PIRAIDERS_BROWSER_EXECUTABLE ? { executablePath: process.env.PIRAIDERS_BROWSER_EXECUTABLE } : {}), args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    for (const [item, pictures] of Object.entries(PICTURES)) {
      await fs.mkdir(path.join(folder, item), { recursive: true });
      for (const [index, svg] of pictures.entries()) {
        await page.setContent('<body style="margin:0">' + svg);
        await page.screenshot({ path: path.join(folder, item, index + 1 + '.png') });
      }
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

'use strict';
// Draws the test pattern of each output (issue #333), 1920 x 1080, into ASSETS. Run by hand after a change here;
// the pictures are kept in the repository, so the PC never draws them.
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const folder = path.resolve(__dirname, '../ASSETS/templates/piraiders/test-pattern');
const W = 1920, H = 1080, BARS = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
function rect(x, y, width, height, fill) { return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`; }
function pattern(number) {
  const bars = BARS.map((fill, index) => rect(60 + index * 1800 / 7, 60, 1800 / 7 + 1, 240, fill)).join('');
  const grays = Array.from({ length: 11 }, (_, index) => { const level = Math.round(index * 25.5); return rect(60 + index * 1800 / 11, 860, 1800 / 11 + 1, 160, `rgb(${level},${level},${level})`); }).join('');
  const lines = [...Array.from({ length: 31 }, (_, index) => `M${60 * (index + 1)} 0V${H}`), ...Array.from({ length: 17 }, (_, index) => `M0 ${60 * (index + 1)}H${W}`)].join('');
  // The white frame is the picture's own edge, so a board that cuts some off shows it.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${rect(0, 0, W, H, '#101820')}<path d="${lines}" stroke="#43566b" stroke-width="2"/>${bars}${grays}
    <path d="M0 0L60 60M${W} 0L${W - 60} 60M0 ${H}L60 ${H - 60}M${W} ${H}L${W - 60} ${H - 60}" stroke="#fff" stroke-width="4"/>
    <circle cx="960" cy="540" r="500" fill="none" stroke="#fff" stroke-width="4"/>${rect(360, 350, 1200, 460, '#101820')}
    <rect x="4" y="4" width="${W - 8}" height="${H - 8}" fill="none" stroke="#fff" stroke-width="8"/>
    <g fill="#fff" font-family="Liberation Sans" font-weight="bold" text-anchor="middle"><text x="960" y="640" font-size="260">Output ${number}</text><text x="960" y="755" font-size="72">PiRaiders test pattern</text></g></svg>`;
}
async function main() {
  const browser = await chromium.launch({ headless: true, ...(process.env.PIRAIDERS_BROWSER_EXECUTABLE ? { executablePath: process.env.PIRAIDERS_BROWSER_EXECUTABLE } : {}), args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    await fs.mkdir(folder, { recursive: true });
    for (const number of [1, 2, 3]) {
      await page.setContent('<body style="margin:0">' + pattern(number));
      await page.screenshot({ path: path.join(folder, 'output-' + number + '.png') });
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

# The PiRaiders pages

What the pages on this PC look like and why. Rewritten for issue #310 (Q-092, December 2026); it replaces the
record of the first Game Day page. The one user is the operator at the playback PC, or a listed computer
(`docs/design/REMOTE_GAME_DAY.md`). Nothing here is for the switcher's iPad.

## Pages

| Page | Address | Holds |
|---|---|---|
| Game Day | `/game-day` | The games on this PC, Start, and playback. The app opens here |
| Health | `/game-day/health` | One line for each part of this PC, each with a pill and one sentence; Check again; Copy a report |
| Settings | `/game-day/settings` | Switcher, NDI outputs, Logos, This PC, Updates, Advanced (the SPX pages), About. `#ndi-outputs` and the like open a section |

`#diagnostics-section` on Game Day (the tray icon's Diagnose) opens Health. SPX's own pages (`/shows`, `/config`,
`/gc/…`, `/about`) keep working; Settings › Advanced and About link to them.

## The bar on top

`views/partials/piraiders-tabs.handlebars` and `static/js/piraiders-top-bar.js`, on every page, SPX's own too: the
name, the pages, "Scheduler heard" or "not heard", "NDI output on" (with "1 of 2" when only some send) or "off", and
one red **Stop · black output**. Stop always blacks all three outputs. It is never turned off for lack of a game: with
nothing playing it says so. On Game Day the page's own script answers Stop, because it also holds back a slower
command that Stop must overtake; elsewhere the bar does, and it asks again when another game started meanwhile.

With SPX running without PiRaiders' Game Day, the bar keeps its old plain form.

## Words

`static/js/piraiders-words.js` is the only table from fixed code to sentence. A page never shows a code, an id, a
path or an address. `tests/piraiders-words.test.cjs` reads the codes out of the server's source and fails when one has
no sentence. The codes stay in Diagnose and in Health's **Copy a report**, which holds fixed codes, versions and counts
only.

Distinct things stay distinct: loaded on this PC, sending to NDI, seen on the network, and shown on a board. No pill
and no sentence stands for more than one of them, and nothing says "all good" or "on air".

## Look

`static/css/piraiders-game-day.css` and `static/css/piraiders-tabs.css`.

| Use | Color |
|---|---|
| Page, panels | `#0E141C`, `#121A24`, `#1A2430`; borders `#223042`, `#2E3E52` |
| Text, quiet text | `#E9EEF4`, `#9FB0C3` |
| Main button | `#2B6DA3` |
| Good, waiting, needs you | `#86E0B8`, `#F0CB7A`, `#FFB4AD` |
| On the output, and Stop | `#B3261E`, for nothing else |

System fonts, 15 px and up, no smaller print. Controls are at least 44 px high. The word carries the state; color
only helps. Every control is reached with Tab and shows a 3 px outline. At 390 px each page is one column and nothing
scrolls sideways. There is no reduced-motion version (his decision, Q-112; `tests/no-reduced-motion.test.cjs`).

## API boundary

The pages load only same-origin files; the Content-Security-Policy allows no inline script or style. A page's
requests go to `/game-day/api/`, and a POST carries JSON, `X-PiRaiders-CSRF` and, where it changes playback, the game
and selection the page last saw. When access is refused (signed out, an old page) the page says so and stops reading
until it is reloaded. Closing a page changes nothing on the outputs.

## Tests

`tests/browser/game-day-health.browser.cjs`, `game-day-settings.browser.cjs`, `game-day-ui.browser.cjs` and
`game-day-source.browser.cjs` drive the real page files with made-up answers at 1440 and 390 px;
`game-day-spx.browser.cjs` runs the real app. Set `PIRAIDERS_UI_EVIDENCE_DIR` to keep their pictures. None of them
shows what a receiver or a board does.

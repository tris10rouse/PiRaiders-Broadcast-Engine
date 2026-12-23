# The PiRaiders pages

What the pages on this PC look like and why. Rewritten for issue #310 (Q-092, December 2026); it replaces the
record of the first Game Day page. The one user is the operator at the playback PC, or a listed computer
(`docs/design/REMOTE_GAME_DAY.md`). Nothing here is for the switcher's iPad.

## Pages

| Page | Address | Holds |
|---|---|---|
| Game Day | `/game-day` | The game's media, the three outputs side by side, and the chosen item. The app opens here |
| Library | `/game-day/library` | Every media and graphic on this PC with a picture, a test play on this screen only, its coming games, what the Scheduler has not finished, and **What played** in each game: every item's outputs, times and total, and a CSV file |
| Health | `/game-day/health` | One line for each part of this PC, each with a pill and one sentence; Check again; Copy a report |
| Settings | `/game-day/settings` | Switcher, NDI outputs, Logos, This PC, Updates, Advanced (the SPX pages), About. `#ndi-outputs` and the like open a section |

`#diagnostics-section` on Game Day (the tray icon's Diagnose) opens Health. SPX's own pages (`/shows`, `/config`,
`/gc/…`, `/about`) keep working; Settings › Advanced and About link to them.

## The bar on top

`views/partials/piraiders-tabs.handlebars` and `static/js/piraiders-top-bar.js`, on every page, SPX's own too: the
name, the pages, "Scheduler heard" or "not heard", "NDI output on" (with "1 of 2" when only some send) or "off", and
one red **Stop · black output**. Stop always blacks all three outputs. It is never turned off for lack of a game: with
nothing playing it says so. The bar answers it on every page and never waits for
another press, and it asks again when another game started meanwhile. The Stop under one output goes the same way.

With SPX running without PiRaiders' Game Day, the bar keeps its old plain form.

## Game Day

- **A game is chosen for him**: the one on now, else the next one with media. The list lets him look at another.
- **Starting is in Settings › NDI outputs**, because the outputs turn on by themselves in the game's window. Game Day
  has no Start (issue #310), only Play for each item.
- **Several games on at once** turn on nothing. Game Day then asks which one, with a button for each. This is the only start
  here (asked for by the owner, December 2026).
- **This game's media** holds each item once with the output it plays on. He drags an item onto an output, or back to
  take it off. In an output's list a gold line shows the place it will take; over the picture it keeps its usual place.
  By keyboard: choose the item with Enter, then Output 1, 2, 3 or No output, and Move up or Move down. An item on its output cannot
  be moved. A move counts for this game only; when the game is on, a line offers **Use the new lineup now**
  (`docs/adr/game-outputs.md`).
- **Each output** has its picture, Previous, Stop and Next with the switcher's button numbers, its lineup, and three
  separate pills: sending to NDI, seen on the network (only once something on this PC looks for it; nothing does yet), and what is known of the board. A fault takes its own line there,
  with **Start Output N again** when that output can't start by itself (issue #331).
- Items are `div role="button"`, because not every browser drags a real button.
- **A graphic is an item like a slideshow** (issue #312): the same Play, Previous, Next, Stop and dragging. Chosen, it
  opens its fields under the outputs instead of Auto and Manual. What he types stays in its box until he presses
  Update, whatever arrives meanwhile, and a field for a person says that it stays on this PC. There is no Continue,
  because every graphic has one step.
- The stage shows a graphic's own sample picture and says that it is not the live words.
- A graphic that can't play says why when it is chosen. Schools with no logo on this PC are named above the outputs
  before the game (`docs/adr/graphics.md`).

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

`tests/browser/game-day-health.browser.cjs`, `game-day-settings.browser.cjs`, `game-day-ui.browser.cjs`,
`game-day-library.browser.cjs`, `game-day-graphics.browser.cjs` and `game-day-source.browser.cjs` drive the real page files with made-up answers at 1440 and 390 px;
`game-day-spx.browser.cjs` runs the real app. Set `PIRAIDERS_UI_EVIDENCE_DIR` to keep their pictures. None of them
shows what a receiver or a board does.

## Settings › NDI outputs: Rehearse

One **Rehearse** button for each game that Start would offer. While a rehearsal is on, that line has **End the rehearsal**
instead, and Game Day shows a gold notice above its outputs with the time it ends and the same button. The rules:
`docs/adr/game-outputs.md`, "Rehearsal".

## Settings › NDI outputs: test pattern (issue #333)

One line per output while NDI output is on: what is on it, and one button, **Show test pattern** or **Take it off**. An
output that plays has no button there: he stops it first. Taking it off is the same Stop as everywhere. Game Day and
Health call it "Test pattern", in the waiting color, never "On the output" (`docs/adr/game-outputs.md`).

## Settings › Switcher (issue #311)

- One row per button: its GPI number, the output, what it does, **Try** and **Remove**. Nothing counts until **Save changes**; a refusal keeps what was typed and moves to the wrong number.
- **One item** in the output's list turns “what it does” into a box for the item's name, with the names in the Library to pick from. That button plays the item in any game that has it. The cheat sheet lists these buttons with their names; a long name is cut short when there are many.
- **Last heard** shows the number and the time, and lights its row for 4 seconds. A number that is not in the table and a device that is not allowed are said in words, never with an address.
- The cheat sheet shows the saved table, drawn like a remote, with where to send to, the steps for one button and what to check. It is on white, on screen too, and prints alone on one landscape page, also with 64 buttons.

## Weather delay

Game Day has a closed **Weather delay** panel under the outputs. Open, it shows what a board would show, whether the countdown is live and why not, and **Put it on** for one output or all, or **Put it on without the countdown**. While it is on, the output is called "Weather delay" and **Take it down** stops those outputs. Settings › Weather delay has the window he signs in to, the box to draw on the page and the notice's words; the first two work on the stadium PC only (`docs/adr/weather-delay.md`).

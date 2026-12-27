# The PiRaiders pages

What the pages on this PC look like and why. Rewritten for issue #310 (Q-092, December 2026); it replaces the
record of the first Game Day page. The one user is the operator at the playback PC, or a listed computer
(`docs/design/REMOTE_GAME_DAY.md`). Nothing here is for the switcher's iPad.

## Pages

| Page | Address | Holds |
|---|---|---|
| Game Day | `/game-day` | The games, the three outputs side by side, and the chosen item. The app opens here |
| Library | `/game-day/library` | Every media and graphic on this PC with a picture, a test play on this screen only, its coming games, what the Scheduler has not finished, and **What played** in each game: every item's outputs, times and total, and a CSV file. **Clear out old files** lists last season's files and those no coming game needs; he ticks and confirms (`docs/adr/clear-out.md`) |
| Health | `/game-day/health` | One line for each part of this PC, each with a pill and one sentence, in Game Day's words (an output that gave up "May show anything"); Check again; Copy a report |
| Settings | `/game-day/settings` | NDI outputs first, because it is what he needs on a game night, then Switcher, Weather delay, Logos, This PC, Updates, Advanced (the SPX pages), About. `#ndi-outputs` and the like open a section |

`#diagnostics-section` on Game Day (the tray icon's Diagnose) opens Health. SPX's own pages (`/shows`, `/config`,
`/gc/…`, `/about`) keep working; Settings › Advanced and About link to them.

## The bar on top

`views/partials/piraiders-tabs.handlebars` and `static/js/piraiders-top-bar.js`, on every page, SPX's own too: the
name, the pages, "Scheduler heard" or "not heard" ("Reading the Scheduler…" for the moment after a start), "NDI output on" (with "1 of 2", in the waiting color, when only some send) or "off", and
one red **Stop · black output**. Stop always blacks all three outputs. It is never turned off for lack of a game: with
nothing playing it says so. The bar answers it on every page and never waits for
another press, and it asks again when another game started meanwhile. The Stop under one output goes the same way.

With SPX running without PiRaiders' Game Day, the bar keeps its old plain form.

## Game Day

- **What he needs while a game is on comes first** (December 2026): at 1440 by 900 every output's picture, buttons and
  first Play are in view before he scrolls. Explanations are at the foot of the page.
- **The games are a list on the left**, each with its day and how far its media is ("Ready", "Loading · 2 of 3", "Could
  not load"). The game on this PC has the word of its title there ("On now" only while it can play, else "Rehearsal", "Starting", "Over", "Stopped"). Up to 1180 px wide it is a drop-down list instead. The game he looks at is the page's title. A finished game leaves the list, media or not (the Scheduler keeps it two weeks): one with media once this PC says it is finished, one without, or still waiting for the Scheduler, when its window ends.
- **A game is chosen for him**: the one on now, else the next one with media. When he looks at another while one is on, a
  gold line says that the pictures and buttons are still the game on now, with a button to go back.
- **Starting is in Settings › NDI outputs**, because the outputs turn on by themselves in the game's window. Game Day
  has no Start (issue #310), only Play for each item.
- **Several games on at once** turn on nothing. Game Day then asks which one, with a button for each. This is the only start
  here (asked for by the owner, December 2026).
- **Each item is on the page once**: in the lineup of its output, or in the line **Not on an output** above the outputs. He
  drags an item to another output, or to that line to take it off. In an output's list a gold line shows the place it will
  take; over the picture it keeps its usual place. By keyboard: choose the item with Enter, then Output 1, 2, 3 or No
  output, and Move up or Move down. An item on its output cannot be moved. A move counts for this game only; when the game
  is on, a line offers **Use the new lineup now** and says at once what it costs (`docs/adr/game-outputs.md`).
- **Each output** has its state, separate words for sending to NDI, seen on the network (only once something on this PC
  looks for it; nothing does yet) and what is known of the board, its picture, Previous, Stop and Next with the switcher's
  button numbers, and its numbered lineup. What is on has a red number, "On now" and **Replay** where the others have Play.
  A fault takes its own line there, with **Start Output N again** when that output can't start by itself (issue #331).
- **The chosen item opens at the bottom of the screen**, wherever he has scrolled, and closes with Close or Escape,
  or by itself when it would cover the button Tab reaches. Play does not open it. What a press did is said at the bottom left,
  under the games (above the item up to 1180 px), so it never covers an output's Stop there: a result goes after 10 seconds, a refusal stays.
- **Weather delay** is a button beside the title; its panel opens under the title.
- Items are `div role="button"`, because not every browser drags a real button.
- **A graphic is an item like a slideshow** (issue #312): the same Play, Previous, Next, Stop and dragging. Chosen, it
  opens its fields there instead of Auto and Manual. What he types stays in its box until he presses
  Update, whatever arrives meanwhile, and a field for a person says that it stays on this PC. There is no Continue,
  because every graphic has one step.
- **An output's box shows what it is sending now**, with the word Live (`docs/adr/live-pictures.md`). Without a live picture it says so, and shows what was chosen: a slideshow's picture, or a graphic's own sample, which it says is not the live words.
- A graphic that can't play says why when it is chosen. Schools with no logo on this PC are named above the outputs
  before the game (`docs/adr/graphics.md`).
- **A video is an item too** (issue #315), with its length on its button. Chosen, it says what happens at its end and
  whether its sound is sent, or why it can't play. Without a live picture the stage says "Video" (`docs/adr/videos.md`).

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

One **Rehearse** button for the rehearsal media, which is always there, and one for each game that Start would offer. Game Day has the rehearsal
media last in its list, always in sight under a long one, with **Start the rehearsal** when no game is on or ready. While a rehearsal is on, that line has **End the rehearsal**
instead, and Game Day shows a gold notice above its outputs with the time it ends and the same button. The rules:
`docs/adr/game-outputs.md`, "Rehearsal".

With the rehearsal media open, **Try a matchup** has two lists of schools, **Next matchup** (the next two in the list, so a few presses show every
logo), **Swap home and away** and **Add a graphic**. It says what is missing when this PC has no schools, no matchup graphic or no logo for one of the two.

## Settings › NDI outputs: test pattern (issue #333)

One line per output while NDI output is on: what is on it, and one button, **Show test pattern** or **Take it off**. An
output that plays has no button there: he stops it first. Taking it off is the same Stop as everywhere. Game Day and
Health call it "Test pattern", in the waiting color, never "On the output" (`docs/adr/game-outputs.md`).

## Settings › Switcher (issue #311)

- One row per button: its GPI number, the output, what it does, **Try** and **Remove**. Nothing counts until **Save changes**, which stays in view under the rows; a refusal keeps what was typed and moves to the wrong number.
- **One item** in the output's list turns “what it does” into a box for the item's name, with the names in the Library to pick from. That button plays the item in any game that has it. The cheat sheet lists these buttons with their names; a long name is cut short when there are many.
- **Last heard** shows the number and the time, and lights its row for 4 seconds. A number that is not in the table and a device that is not allowed are said in words, never with an address.
- The cheat sheet shows the saved table, drawn like a remote, with where to send to, the steps for one button and what to check. It is on white, on screen too, and prints alone on one landscape page, also with 64 buttons.

## Weather delay

The **Weather delay** button beside Game Day's title opens a panel. It shows what a display would show, whether the countdown is live and why not, and **Put it on** for one output or all, or **Put it on without the countdown**. While it is on, the output is called "Weather delay" and **Take it down** stops those outputs. Settings › Weather delay has the window he signs in to, the box to draw on the page and the notice's words; the first two work on the stadium PC only (`docs/adr/weather-delay.md`).

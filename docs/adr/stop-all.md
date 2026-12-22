# Stop All sends one stop per layer, at once

Decided 2026-12-22 for [#266](https://github.com/tris10rouse/PiRaiders-Broadcast-Engine/issues/266). It is about the SPX rundown page (Settings › Advanced). Game Day's Stop is separate: `docs/adr/game-outputs.md`.

**Before.** SPX's `stopAll()` (v1.0.8) sent one request per row, 40 ms apart, to spare the server. The last of 101 rows was sent 4 seconds after the first, closing the page lost the rest, and a graphic played meanwhile was stopped by its own late row.

**Now.** The page sends one request, `POST /gc/stopAll`, with its rows' ids. The server finds the layers those rows use and sends each layer one stop, together, with no timer (`utils/stop_all.js`). So:
- The number of stops depends on the layers, not on the rows. Rows that share a layer never needed more than one: a layer holds one graphic. A web layer and a CasparCG layer count as two.
- Nothing is left waiting: closing the page changes nothing, and a Play sent after Stop All is not stopped by it.
- All rows go off air in the rundown file in one write, not one write per row. Saves of one file come one after the other (`utils/save_queue.js`): overlapping ones left broken JSON.
- Like a single Play, it goes by the rundown in memory. It reads the file only when memory holds another rundown: ids alone do not tell, because a copy of a rundown keeps them. A row that another page has removed is said, and the others are stopped.

**What stays.** The page still turns every row's button, ends its auto-out timer and calls its `function_onStop`. Those calls stay 40 ms apart, because they may send commands of their own.

**What it does not say.** "Stop sent" means the server sent the stops. It never means that an output confirmed it is black, and the page does not say so.

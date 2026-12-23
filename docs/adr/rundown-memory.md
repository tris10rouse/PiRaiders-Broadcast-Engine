# The rundown in memory belongs to one file

Decided 2026-12-22 for [#341](https://github.com/tris10rouse/PiRaiders-Broadcast-Engine/issues/341).

Upstream origin: since v1.0.15 SPX keeps the open rundown in memory (`global.rundownData`), so that a Play does not wait for the disk. There is one place for it, and every Play, Continue, Update or Stop used it, whichever rundown the page showed. With two rundowns open, the second one's rows were used for the first. Mostly that failed ("item not found"). When the second was a copy, which has the same item ids, the wrong row played and the copy was saved over the first file.

**Rule.** A rundown in memory knows the file it was read from or last saved to (`noteFile`, `isOfFile` in `utils/save_queue.js`). A command names its rundown file:
- Memory holds that file's rundown: it is used, as before, with no disk read.
- Memory holds another one, or none: the file is read once, after any save of it that is still under way, and takes its place. Two pages used in turn each cause one read.

Every Play and Stop saves the file, so what they put on or off air is kept when a rundown leaves memory. A Continue does not save, as before. That matters only for a row continued without a Play: it is no longer marked as on air.

## Saves are whole, in turn and answered

Decided 2026-12-23, from a read of the whole SPX server code. It covers rundowns, a project's `profile.json` and SPX's `config.json`.

**Before.** SPX wrote over the file itself, so a crash or a full disk in the middle left half a file. Half a `config.json` stops SPX from starting. When a save failed, the request was never answered and the page waited for good. Two requests at once each read the file, changed it and saved it, and the second save dropped the first change.

**Now.**
- `replaceFile` writes the text beside the file and then gives it the file's name. The old file stays until the new one is complete. Windows refuses that for a moment while something reads the old file, so it is tried again for a second.
- `spx.writeFile` rejects when it could not save, and every caller answers with an error. What a damaged file reads as is never saved over it.
- A request that reads, changes and saves a file takes its turn (`inTurn`). Other files don't wait.
- **Play, Continue, Stop and Clear take no turn.** They go out first and use the memory, as before. Only their save waits for the save before it. Clear once came after the save of the rundown, so a damaged rundown kept CasparCG from being cleared.
- A changed rundown is in memory from the moment its save is asked for (`spx.saveRundown`), so that a Play during the save doesn't put the old one back. When the save fails, the old one returns. The settings work the same way (`spx.saveConfig`).
- Between the end of the last save and reading the file, and from there to asking for its save, a request awaits nothing. A Play could come in between.
- A copy of a rundown never writes over an earlier copy. It gets a number.

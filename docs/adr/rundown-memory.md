# The rundown in memory belongs to one file

Decided 2026-12-22 for [#341](https://github.com/tris10rouse/PiRaiders-Broadcast-Engine/issues/341).

Upstream origin: since v1.0.15 SPX keeps the open rundown in memory (`global.rundownData`), so that a Play does not wait for the disk. There is one place for it, and every Play, Continue, Update or Stop used it, whichever rundown the page showed. With two rundowns open, the second one's rows were used for the first. Mostly that failed ("item not found"). When the second was a copy, which has the same item ids, the wrong row played and the copy was saved over the first file.

**Rule.** A rundown in memory knows the file it was read from or last saved to (`noteFile`, `isOfFile` in `utils/save_queue.js`). A command names its rundown file:
- Memory holds that file's rundown: it is used, as before, with no disk read.
- Memory holds another one, or none: the file is read once, after any save of it that is still under way, and takes its place. Two pages used in turn each cause one read.

Every Play and Stop saves the file, so what they put on or off air is kept when a rundown leaves memory. A Continue does not save, as before. That matters only for a row continued without a Play: it is no longer marked as on air.

# Clear out old files: what may leave this PC, and who says so

The owner's rule (December 26, 2026): a file put on a PC for a game stays there until the season is rolled over in the Scheduler, and one marked to stay is kept after that too. Asked how last season's files should leave, the owner chose: tick and confirm it on each PC. So a rollover deletes nothing by itself, and neither does a full drive.

## What is listed

The Library has the list. Last season's items come first, then those of this season that no coming game needs. The second group is there for a drive that is full. The Courier's own window lists its files in the same way.

- **Last season** means a school year before that of the event catalog this PC has read and accepted. The catalog's year changes only with a rollover. A graphic or a video keeps its last year in this PC's own state, because the lists that named it are gone by then. One whose year isn't known is never called last season's.
- **Never listed:** media, graphics and videos that a game in the catalog names; an older version of a button's pictures until the newest is here; the copy a coming game starts with when the exchange folder is gone; a game the catalog set aside; anything a prepared game plays from; and whatever is marked to stay.
- **Not covered:** replaced school logos (they are small), the packages of rehearsals, what was typed for a game and the record of what played. Those have rules of their own.

## When nothing is offered

While a game is on or starts within an hour, while any playback is open, when the catalog or the list of graphics or videos was not read and accepted at the last look, and when the marks can't be read. A list that is missing, old or broken is never a reason to offer a file.

## Marked to stay

The Scheduler writes `stay.json` beside each playback system's list (the Courier's contract 1.7, read here with its own reader, pinned in `vendor/courier`). It names files by MD5. This PC takes the MD5 of its own copies, which hold the same bytes, and keeps a whole set of pictures when one of them is marked. The last good marks are kept in `stay-marks.json`, so a file that vanishes or breaks takes no mark away. A PC with no list of its own set up reads the marks beside every list, because they are the same in each; those of a list that is gone hold until a newer file says otherwise. Graphics packages can't be marked.

## Deleting

- Only from a page on the PC itself, never from a listed remote computer.
- A row's id covers exactly the files it was shown for. When one more joins or one leaves, the tick no longer fits, and nothing of the row goes.
- Before each row the whole question is asked again: the time, the open playbacks, the catalog and the marks. A game that comes near stops the rest. While one row goes, no schedule is read and no media comes in; a load that is running goes first.
- Pictures go through the source provider's one slot, as a background work: a playback that opens goes first. A copy is moved out of its place before it is deleted, so none is left half there.
- A graphic or video leaves the list a game can start with before its file goes. One that is open somewhere stays, and the page says so.

## A season of copies

Copies no longer go by themselves, so there can be thousands. A start reads the small description of each and checks in full only those the catalog names. The limit is 4,096 copies.

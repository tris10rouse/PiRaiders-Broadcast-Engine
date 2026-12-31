# Videos: a video file as its own item on an output

The owner asked for it on December 26, 2026 (issue #315). The list and the files come from the Scheduler; that contract is its `docs/engine/VIDEOS_1.md` (the schema and examples are kept here byte for byte). This page is what the Engine does with them.

## CasparCG plays it, above the page

- The output's page can't: the browser in CasparCG has no H.264, and a video in it would share its drawing time. CasparCG plays the file itself on a layer above the page, with its sound.
- There are two video layers, used in turn. A video is loaded on the free one and started, and only then is the last one taken off, so there is no black between two videos.
- The page goes black under a video. When a picture comes next, the page shows it first and the video stays over it 150 ms longer, because CasparCG gets the page's picture a little after the page has painted it. Without that wait one black picture was recorded. The other way round it is the same: the page goes black 150 ms after a video starts over a picture.
- Under a video a Stop waits 4 seconds for a silent page, not 2.5: it is not seen, and a busy computer is slow. Without a Stop every page has 11. That holds once CasparCG has taken the video, not only when the page has said that it is black. Stop ends it: the picture under a video that was only starting must not stay.
- Stop, a lost page and a page that starts again take the video off too. The weather delay goes on over a video as over anything else.
- The commands go through the output's one private console, one at a time. A refused load is an answer (`refusable`), not a broken console: what was on stays on.

## The end

- **Black** (the default): black is queued in CasparCG behind the video, so it follows the last picture exactly. Half a second later the Engine takes the layer off and says that the output is black; Next and Previous go on from the video's place.
- **Hold**: the last picture stays. **Loop**: it starts again until something else is pressed.
- Auto never moves onto or off a video.

## What plays

MP4, M4V or MOV; H.264 or HEVC in 8 bits, or ProRes 422; at most 1920 by 1080, 60 pictures a second and 4 hours. The shape is kept, with black beside it. The Engine reads the file's own header (`video-file.cjs`), because CasparCG accepts a cut or damaged file and then stands on its first picture. Everything else is refused before the game with its own words on Game Day. HDR and 10-bit H.264 or HEVC are refused although they play: their colours would be wrong on a board.

## Before the game

- Files are copied to the PC's own disk only while no game is on (or no output yet, for a game this PC first sees while it is on), one at a time, with length and SHA-256 checked, and 1 GB of the disk left free. A copy that stops for two minutes is given up and tried again.
- **A video stays all season** (owner, Dec 26, 2026), also when its game is over or it is taken off every game. Nothing removes one by itself, also not a rollover or a full drive: a video that then has no room says so on Game Day. Its name and last school year are kept with the list. The owner deletes old ones on the Library page (`clear-out.md`).
- When the outputs are built, each output's CasparCG gets the file in its own media folder as a hard link, so three outputs hold one file.
- A change to a game's videos waits until its window ends. A game with only videos is a game like one with only graphics.
- On an output the order is media, videos, graphics, unless it was changed on Game Day. A game holds at most 200 videos and graphics.

## Proof

- `scripts/smoke-caspar-video-windows.cjs` presses made-up videos on the real CasparCG on GitHub's Windows computers, records the output and reads every picture and the sound: each end, both changes without black, the shape, the sound setting, Stop, and a refused file. Its output is 720p: at 1080p those computers, which draw in software, sometimes had no time left for the page while recording (4 of 12 runs failed on December 27, 2026; at 720p none of 24).
- `scripts/measure-outputs-windows.cjs --video=<file>` measures the pictures a second that one, two and three NDI outputs really send while each plays a video.
- The Library plays a video on the PC's own screen only. A browser that lacks its format says so; CasparCG is not asked.
- Measured December 26, 2026 on a PC with a graphics card, a looping 1080p60 H.264 clip on one, two and three NDI outputs: 30 pictures a second, none dropped; processor 7, 14 and 22 %; 2.7 GB of memory for three. The processor decodes, not the card. A large HEVC file is not measured.

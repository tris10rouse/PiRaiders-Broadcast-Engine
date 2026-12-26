# Live pictures of the outputs on Game Day

Accepted Dec 26, 2026. The owner expected each output's box to show what it is sending; it showed a graphic's own sample picture.

- **The source is NDI itself.** Every NDI sender can also make a small preview stream (about 640 pixels wide), and makes it only while a receiver asks for it. Game Day shows that stream, so the box holds what left the output, words, animation and faults included. Nothing is drawn a second time.
- **A program of its own** (`native/windows/LivePictures.cs`, shipped as `app/build/windows/PiRaiders.LivePictures.exe`) receives the outputs of this PC by their exact names, and hands about ten small JPEG pictures a second of each to PiRaiders. It runs below normal priority. It has no way to reach CasparCG but as one more NDI receiver, and NDI leaves out frames for a receiver that is slow.
- **It runs only while somebody looks**: from the first look of an open, visible Game Day page while an output is on, to 5 seconds after the last. All pages, on this PC and on a listed computer, share the one program. It ends with PiRaiders, because its input closes. One that ends, hangs or sends anything else is ended and tried again after 2 seconds, then later and later, at most a minute apart.
- **One request for all three outputs** (`GET /game-day/live/<n>-<n>-<n>`, the numbers of the pictures the page has), one at a time and at most about ten a second. A slow connection gets fewer pictures, never late ones, and a browser keeps its other connections free for Stop. They are not written to the access log.
- **"Live" is said only of a picture younger than 2 seconds.** Without one the box says "No live picture" and shows, under those words, what was chosen to play. It says "Getting the live picture…" for at most 8 seconds first. An output that is not on shows nothing.
- "Live" means that NDI sends it and this PC received it. It says nothing about a display, which stays "Display not confirmed".

Considered and not done: a CasparCG stream or image consumer, because it encodes the full picture inside the process that plays, where a fault or a slow disk is the output's problem; a second copy of the graphic in the page, because it is not what the output sends and costs the graphics card the same again.

**Checked.** `tests/live-pictures.test.cjs` with a stand-in program, the page in `tests/browser/game-day-ui.browser.cjs`, and the real chain (CasparCG, NDI, the program, the page) on a hosted Windows machine in `scripts/smoke-full-app-windows.cjs`, also with the program killed while the output sends. What it costs on a PC with a real graphics card is in the pull request.

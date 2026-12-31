# Game Day loads by itself (Q-085)

The owner's words (2026-12-03, after Game Day on the stadium PC): "I don't want to have to do the approval on the machine, I want to check the machine to see that it loaded." This note covers the whole row; it was built in parts Q-099, Q-095, Q-096, Q-118, Q-126, Q-127 and Q-098 (2026-12-04 to 2026-12-10).

## What the operator sees

- **Game** (Game Day, source mode) lists every game the Scheduler's catalog sends this machine, each with one state: Ready, Loading, Waiting for the Scheduler, Could not load, No media assigned or Finished. There is no Approve, Prepare, Activate or Discard. A game that is Ready can be started with one press in Settings › NDI outputs (Q-126, moved there by issue #310).
- **Waiting for the Scheduler** is never a failure: media the Scheduler has not finished, a game with no times, a game marked not playing (Q-099). A game whose only media is marked removed is not listed at all.
- **Could not load** says why in plain words, with its fixed code beside it (Q-098). The same reason and code are in `Diagnose-PiRaiders.cmd`'s `loading`, and `OPERATOR-CHECKLIST.md` step 5 has a first thing to do for each. Every reason tries again by itself at the next pass, except where the words say to change something in the Scheduler.

## How it works

1. **Listing** (`game-day-listing.cjs`, Q-099): the catalog's events this machine serves (`servesEvent`, the one filter the playback-systems contract fills in, Q-087), minus removed-only events; each selection carries why it waits.
2. **Acceptance** (`game-day-acceptance.cjs`, Q-095): each refresh (the service's own, a second after a start and then every 5 minutes, or [Check for new media]) confirms listed, eligible selections with their catalog window and revokes removed, cancelled, finished or no longer listed ones. Nothing of a game changes from its warm-up to its end (`HELD_IN_GAME`): the paired, signed exchange is the approval. A game this PC has nothing of in that time (set up or paired that day, or made shortly before; `first-arrivals.cjs`) has nothing to change, so what is listed for it then is confirmed and loads at once, beside another game that plays. While no game's outputs are on, graphics and videos come in too; a rehearsal does not hold them back. The game is listed for playback when all of it is here, or 3 minutes after it was first seen without some of it. That time stands still while another game's outputs are on, and goes on over a restart. Several such games are listed together. A lineup or list that Drive has not yet named in its own catalog is not known to be missing. What the Scheduler adds later waits as for any game.
3. **Loading** (`game-day-loading.cjs`, Q-096): after each acceptance pass the service loads accepted media into this PC's cache, one at a time, at most 16 a pass; never while any game is in its window (`LOAD_PAUSED`; a load running when a window begins stops within about a second and waits, Q-117) or a playback is open (`PLAYBACK_OPEN`). **Send now** (Q-133, `SEND_NOW.md`): media whose Scheduler Send now mark counts (pressed in its own game, during it, before its `until`) loads during its game, beside an open playback, into a new cache folder; the mark is asked again on the clock before every load. Media whose own playback is open (on output or cued) waits (`MEDIA_ON_OUTPUT`) until that playback is closed; a playback's own preparation, Reload or admission goes before such a load, which stops (`LOAD_PREEMPTED`, not a failure) and goes on at the next pass; a Send now load that finds such work already running (`BUSY`) waits for the next pass the same way, never "Could not load". `GET /game-day/api/source/loading` answers each game's state, code and (Q-098) reason. Activation stays a press.
4. **Start** (`POST /game-day/api/start`, Q-126): prepares the loaded media from the cache and activates it in one press. The Windows proofs and the bench walk the same path (Q-127).

## Plain reasons (Q-098)

A failed load keeps its fixed code; `loadReason(code)` gives one of eight reasons, and only the page turns a reason into words:

| Reason | Codes | Page words, in short |
|---|---|---|
| `file-missing` | `MEDIA_FILE_MISSING` | a picture is not in the exchange folder on this PC yet (Drive still copying) |
| `storage-full` | `STORAGE_FULL` | this PC's disk is full |
| `file-changed` | `SOURCE_CHANGED`, `HASH_MISMATCH`, `LENGTH_MISMATCH`, `CACHE_CHANGED` | a picture changed while copied, or differs from what the Scheduler sent |
| `picture-unreadable` | image decode and format codes | a picture is damaged or not a PNG or JPEG: replace it in the Scheduler |
| `video-unplayable` | the video codes except missing and no room | this PC can't play the video: Game Day says why (`docs/adr/videos.md`) |
| `too-large` | the size and count limits | more than this PC loads: make it smaller in the Scheduler |
| `too-slow` | the time limits | the load ran out of time |
| `checks-failed` | metadata, schema, timing and problem codes | the Scheduler's files did not pass this PC's checks: publish again |
| `other` | anything else | a general sentence; the code below it says which |

`MEDIA_FILE_MISSING` and `STORAGE_FULL` are new: the staging step answers `SNAPSHOT_IO` for both a picture that is not there and a full disk. The coordinator now adds `faultKind` (`asset-missing`, `storage-full`) to its answer, and the provider's background load (`prepareSelection`) answers the plain code. The coordinator's own code and the Scheduler's reports are unchanged (they already read the same two facts, `assetMissing` and `storageFull`).

Diagnose (`game-day-diagnostics.cjs` › `loading`, printed by `game-day-diagnose.cjs`) gives counts per game state and, for games that could not load, each code with its reason and how many games it holds back (at most 16 codes, the most games first). It never names a game, a media or a path. An application older than this build sends no summary: `LOADING_NOT_REPORTED`.

## Not shown

Hosted CI and Linux tests only. Not on the stadium PC, with a real Drive sync, a full disk on a real machine, the playback system or on air. A full disk is tested with a stand-in staging step.

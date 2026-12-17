# The look every minute (Q-155)

Accepted for the Engine's self-update (Q-090, Q-149 part 1 of 4).

**What one look does.** `createUpdateLook` (`scripts/lib/engine-update-look.cjs`) runs one look at start and one a minute after each look ends, never two at once (Update now, Q-157, joins the queue). A look: the installed version of the running folder (`readInstalled`); Q-145's check; the switch record (a switch pending or on trial: `SWITCH_BUSY`, nothing done); Q-146's answer; `removeOld`; Q-147's unpack into `PiRaiders-Engine-<version>` beside home; Q-148's `requestSwitch` with the timing input gathered again (the unpack can take minutes, and a game, a copy or a courier pass can start meanwhile). Only `SWITCH_REQUESTED` goes on: the looks stop, the courier module is closed (its close waits for a pass under way), then the app is asked to restart (Q-156 wires the restart). Any other answer removes the folder it just unpacked, so a refused switch leaves nothing behind.

**The 440 MB build is read again only when something changed.** Q-145 reads every part to check the whole build's SHA-256; a minute's look cannot do that each time on the show PC. The answer is kept with a signature of the folder (each version folder's files: name, kind, size, modified time, file id; at most the 64 newest versions and 256 files each, else no signature and the check runs) and a hash of the pairing and the installed version. Same signature, same answer. Safe because Q-147 checks every byte again when it unpacks, whatever the kept answer said.

**The last install time is the running folder's `installed-version.json` modified time.** Q-147 writes it when it unpacks, seconds before the switch, so Safe's once a night (Q-146) needs no file of its own. A build installed by hand has none: no install tonight is known.

**A version that went back is not tried again by itself** (`UPDATE_WAIT_WENT_BACK`, with the record's `wentBack` for Q-158's words): Fast would otherwise install, fail and go back every few minutes. A newer version, or Update now, tries again.

**The offset** is this PC's for the look's instant (`-getTimezoneOffset()`), unless the timing input names one; timing input that cannot be gathered holds (`UPDATE_WAIT_GAMES_UNKNOWN`).

**What it keeps.** `status()`: the code of the last look, the installed and offered versions, the mode, the time, the refused versions with their codes, `wentBack`. Never a path, a key or a name. Each new code goes to the log once.

**Not here.** The timing input from the running app, the restart itself and a trial kept past its quiet time (Q-156); Update now (Q-157); the words (Q-158).

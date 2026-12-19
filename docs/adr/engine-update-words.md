# The update's words in the tray menu, Game Day and Diagnose (Q-158)

Accepted for the Engine's self-update (Q-090, Q-149 part 4 of 4).

**One place makes the words.** `updateView` in `scripts/lib/engine-update-words.cjs` turns the look's `status()` into a line, a mode line and a Diagnose line, on the server. The tray and the page only show the strings, so the tray menu and Game Day cannot drift apart. Considered: words in the page and in the tray each. Not done: the Q-157 balloons needed a test to keep two copies equal.

**Safe says "tonight".** In Safe mode every hold before an install (the night, a game, the output, loading, a copy, the courier) is "Updating tonight to 1.4.3": Safe only installs at night, so the reason of the moment is not what he waits for. Fast names what it waits for ("after the game", "once media finishes loading"). The fixed code is always in Diagnose.

**The mode with nothing waiting.** The mode is in the note that offers a version, so with nothing to install the look reads the installed version's own note (this PC's, signed with its current key, the same build) for the mode it was told. No note left there: no mode line. A version that went back is read from the switch record at each look, so the line stays until a newer version installs, but only while the look is waiting on it or has nothing else to say: an install in progress (Update now on that same version), a game hold, not paired, a refused update or a failure shows its own words instead (review of #279).

**Not shown on purpose.** No path, key, mac or folder name: versions and codes pass their patterns or are left out.

# The switch into a new Engine version, and going back (Q-148)

Accepted for the Engine's self-update (Q-090, part 4 of 6).

**Home stays the entry.** The folder he extracted by hand ("home": the Startup shortcut and `Launch-PiRaiders.cmd` point at it) is never removed. Its tray program starts its own `app\scripts\piraiders-app.cjs` as before; that entry reads `app\engine-switch\record.json` and either runs home itself or runs the current version (a folder beside home that Q-147 unpacked) as a child: that version's `runtime\node.exe`, its own entry and machine file, stdout passed through to the tray, the tray's stdin end passed on, `PIRAIDERS_ENGINE_HOME` set. The tray is not changed and needs no Setup again. Cost: home's tray program and this entry are not themselves updated by a self-update; a change to them needs the by-hand way once.

**Why a child and not a new tray.** A broken new version must not be the one deciding to go back, so the decision stays in home's code, which is known to have started. The child is inside the tray's kill-on-close job, as the app was.

**The trial.** A switch is asked for (`requestSwitch`, Q-149) only when settled. At the next start the state is carried in again (`carryState`, old stopped, new not started), then the trial begins: the new version must print `controller-available` and answer `GET /game-day/internal/tray-state` with `ok: true` within 5 minutes of the trial's start. An answer settles it. No answer by then, a clock that went back, or a start after the 5 minutes ends the trial: the child is stopped (stdin closed, killed after 20 s), the state carried back so the report counters continue, and the version before runs again with `wentBack` `{from, to, code: UPDATE_DID_NOT_START}` for Q-149's words. A carry that fails before the switch is `UPDATE_SWITCH_FAILED` and nothing switches. The record is written whole (temporary file, then rename) and is never carried either way. A record that cannot be read runs home and changes nothing (`SWITCH_RECORD_INVALID`).

**What is removed.** Only at the next update (`removeOld`, before Q-147 unpacks): the version before and any version that failed, each only if it is a real folder beside home that holds a `BUILD-MANIFEST.json`, never home, never the current one. Up to three builds can sit beside each other: home, the version before, the current one.

**Not proved here.** Linux and Windows hosted tests with stand-in versions (`tests/engine-update-switch.test.cjs`). The extracted ZIP, the real tray and real pairing are Q-150's Windows proof; the stadium PC is a manual gate.

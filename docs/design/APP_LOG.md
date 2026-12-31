# The Engine's own log (Q-121, part 1 of Q-086)

The owner asked for the Engine to start with an icon by the clock instead of a Command Prompt window (Q-086). With no
console, what the app prints must still be kept: this note is where.

## Where and what

- `logs/piraiders-app.log` in the app folder (`app\logs\` in the Windows ZIP). Verify counts it as extra in its own
  place (`extraIn.appLog`), apart from the operator's files, so the bench test's second run passes with it there.
  Only that file and `piraiders-app.log.1` count so; any other file under `app\logs\` stays the operator's (`extraIn.app`).
- One line per event: the UTC time, one fixed code, at most four fields `key=value`, each value a whole number,
  `true`/`false` or a fixed lower-case word. A code that is not a fixed code is written `LOG_CODE_INVALID`; a field
  that is not one of those forms is left out and counted (`dropped=n`). So no path, address, user, PC or file name
  can reach the log, whatever a caller hands it.
- At 1 MiB the log becomes `piraiders-app.log.1` (one older file kept; the one before it is replaced) and a new one
  starts: at most about 2 MiB on the PC.
- Each write is small and synchronous; any failure (no folder, no permission, a full disk) is swallowed. The log
  never stops or slows the app.

## Codes the app writes (`scripts/piraiders-app.cjs`, `scripts/lib/app-log.cjs`)

| Code | When |
|---|---|
| `APP_STARTING browser= atSignIn=` | the entry starts |
| `SPX_STARTING`, `SPX_STARTED`, `SPX_READY`, `SPX_EXITED`, `SPX_RESTARTING`, `SPX_FAULT` (`generation`, `attempt`) | the SPX process's supervisor events |
| `BROWSER_OPEN_FAILED` | Game Day could not be opened in the browser |
| `APP_READY browserOpened=` | the controller answers (the console's `controller-available`) |
| `REMOTE_GAME_DAY_ON addresses=n` / `REMOTE_GAME_DAY_OFF reason=no-list\|no-login\|no-address` | the remote Game Day line; the console line keeps the address, the log never does |
| `OUTPUT_PAGE_SLOW output= silentMs= during=` | an output's page answered again after more than 2.5 s; what it showed stayed on |
| `OUTPUT_PAGE_LOST output= why= silentMs= during=` | an output's page was given up and is opened anew. `why`: `silent` (11 s, 2.5 or 4 after a Stop), `engine-busy` (the Engine itself was held up), `disconnected`, `session-timeout`, …; `during`: what it was asked or showing; `output` is 0 with video off |
| `OUTPUT_PICTURE_BACK output= ok=` | the new page was asked to show what was on |
| `APP_PROCESS_FAILED`, `APP_STARTUP_TIMEOUT` | a fault that ends the app |
| `APP_CLOSING`, `APP_CLOSED`, `APP_CLOSE_FAILED` | a close (Ctrl+C, console close, a parent's end) |
| the start failure's own code (`APP_PORT_BUSY`, `APP_CONFIG_INVALID`, …, else `APP_START_FAILED`) | the app could not start |

The console lines are unchanged: the Windows proofs and the bench test read them. Diagnose reading the log, and the
tray (Q-122 to Q-124), come later.

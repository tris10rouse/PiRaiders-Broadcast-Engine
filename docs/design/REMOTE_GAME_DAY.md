# Game Day from another computer (Q-041)

The owner asked (2026-11-30) to run Game Day from his work PC, on the same school network as the stadium PC, with one login. Q-041 is split into Q-042 (this note's first part), Q-043, Q-044 and Q-045 (his on-site test).

## Decided by the owner

- **One login:** SPX's own username and password (`config.json` › `general`). No second account, PIN or pairing code.
- **Which computers:** numeric addresses listed in the machine file. Empty, the default, means the stadium PC only. No ranges, no host names, no "anyone on the network": the district network is shared with students.
- **Off by default:** nothing answers another computer until the list holds an address and the SPX login is set.
- **The SPX port only.** CasparCG's AMCP port and RossTalk are not changed by this row.

## Q-042: the machine file and the Game Day guard

Machine file (optional):

```json
"remoteGameDay": { "allowedAddresses": ["<the work PC's numeric address>"] }
```

- Numeric IPv4 or IPv6 literals only, at most 16, canonicalized as RossTalk's `allowedSenders` are (an IPv4-mapped IPv6 form becomes the dotted IPv4 form; IPv6 is compressed and lower case) and de-duplicated. Host names, ranges (`/24`, `*`), zone ids, the unspecified address, IPv4 broadcast and multicast are refused with `MACHINE_CONFIG_INVALID`. `scripts/lib/remote-game-day.cjs`.
- The stadium PC (a loopback peer) is unchanged: Host `127.0.0.1:<port>`, the same Origin, CSRF, `Sec-Fetch-*` and SPX session rules.
- **A listed peer** passes only when:
  - its Host is the stadium PC's own address that the connection arrived on (from the socket, never from a header) and the SPX port. A name (`localhost`, a DNS name) is refused, so a rebinding website cannot name Game Day; a browser page gets a fixed HTML page naming that address;
  - its Origin, when sent and always for a change, is `http://` plus that Host;
  - the SPX login is set (username and password). Otherwise `AUTH_POLICY_REQUIRED` (the page: a fixed HTML page saying to choose a username and password in SPX); then the ordinary SPX session login (`AUTH_REQUIRED`, `/login`);
  - CSRF and `Sec-Fetch-*` as on the stadium PC.
- **A peer that is not listed** gets `LOCAL_ONLY`, as before; a browser opening `/game-day` gets a fixed HTML 403 page naming only its own address (from the socket) and where the stadium PC lists it.
- The startup identity route (`/game-day/internal/startup-identity`) answers loopback only.
- While the machine file is still loading, a remote request waits for it; a file that did not load allows no remote peer.

Both screens can be open at once; the manager's coalesced state and its single Stop slot keep them consistent (each has its own session and CSRF token).

## Q-043: SPX itself behind the same list; the launcher's line

In Game Day mode (a machine file loaded) SPX's own dashboard, routes, statics and Socket.IO answer:

- **The stadium PC itself** as upstream SPX does: a loopback peer, or a peer whose address is the address it connected to (SPX's template server uses the PC's own network address, so CasparCG and the SPX renderer on the PC reach SPX that way). No Host rule for it.
- **A listed computer** only when the SPX login is set (otherwise `AUTH_POLICY_REQUIRED`), its Host is the PC's own arrival address and the SPX port (`LOCAL_ONLY` otherwise, a browser gets the page naming that address), a sent Origin is that same origin (`ORIGIN_DENIED`) and a sent `Sec-Fetch-Site` is `none` or `same-origin` (`FETCH_DENIED`). Then it must be signed in with the SPX login for every route except the login page (`GET /login`), the login form (`POST /`, checked by SPX) and `GET /logout`: a browser page is sent to `/login`, anything else gets `401 AUTH_REQUIRED`. SPX's statics (`static/`, `ASSETS/`) are served before that step, as the login page needs them, so a listed computer can read them before signing in.
- **Socket.IO** (handshake, polling with a session id and the WebSocket upgrade) passes the same decision through Socket.IO's engine middleware; a listed computer also needs the SPX login, read from its session cookie. A refused request gets Socket.IO's own `400` answer.
- **Any other computer** gets `LOCAL_ONLY`; a browser page names only its own address.
- **Plain SPX mode** (no machine file) is unchanged: SPX answers any computer as upstream SPX does.

This PC's Settings › This PC shows one plain line under **Game Day from another computer** (Q-136), and `Launch-PiRaiders.cmd --console` prints it after the app's `controller-available` line: either `Remote Game Day: on a listed computer, open http://<this PC's address>:<port>/game-day and sign in with the SPX login.` (each routable address of this PC: IPv4, and IPv6 only when the list names an IPv6 computer; never a listed address), or one of three fixed reasons it is off: the list is empty, the SPX login is not set, or this PC has no network address. The SPX login is read at launch; changing it later in SPX is honoured by the server at once, but the console prints the line again only at the next launch.

## Q-044: the firewall command, the documents, a browser test

Since issue #376 Setup can add its own firewall rules, which cover the listed computers (`docs/adr/windows-firewall.md`). The command below is printed only when those are not in place.

- **The firewall command is printed, never run.** When the machine file lists a computer, `Setup-PiRaiders.cmd` prints on its console (stderr, not the JSON line) one line for the owner to read and run in a Command Prompt opened as administrator: `netsh advfirewall firewall add rule name="PiRaiders remote Game Day" dir=in action=allow protocol=TCP localport=<SPX port> remoteip=<the list, comma-separated> enable=yes`, and the matching `netsh advfirewall firewall delete rule name="PiRaiders remote Game Day"` to take it away (also before adding it again after the list changes). Inbound, TCP, the SPX port only (read from the SPX configuration file), remote address = the canonical list, checked again before printing so only numeric addresses and a port number reach the line. Nothing for an empty or absent list, nor with `--pin-offline`; an unreadable SPX port prints "no firewall command printed" instead. Setup's JSON answer is unchanged and carries no address. It also prints on a local-mode machine (before `SETUP_MACHINE_NOT_SOURCE`). `firewallCommands` and `firewallNotice` in `scripts/lib/remote-game-day.cjs`.
- **Why `netsh` and not PowerShell:** it runs as one line in the administrator Command Prompt the owner already uses for the `.cmd` entries; the rule name lets him delete it by name.
- **Documents:** README-WINDOWS.md › Game Day from another computer (remote Game Day) and OPERATOR-CHECKLIST.md › Game Day from your work PC (optional, after the 11 steps, so the 11 steps stay as they are): the address in the machine file, the SPX login, the printed command as administrator, the address on this PC's Settings › This PC, one off-air approve → Next → Stop; "the SPX login" is the only login named; what is not covered (outside the school network, HTTPS, CasparCG and RossTalk exposure unchanged).
- **Browser test** (`tests/browser/remote-game-day.browser.cjs`): Chromium reaches the stadium PC (127.0.0.1) through a small forwarding proxy whose connections start from 127.0.0.2 (listed) or 127.0.0.3 (not listed), so the server sees the other computer while the page keeps the stadium PC's Host and Origin. Through the page: the login (a stand-in form with SPX's fields and session rule; the real SPX login for a listed computer is in `tests/remote-spx.test.cjs`), approve, prepare, activate, Launch, Next and Stop; a computer not listed gets the refusal page naming only its own address. `tests/remote-game-day-firewall.test.cjs` (Linux) covers the command, Setup's printing and both documents; each fails on the old code except "nothing printed for an empty list".

## Not in Q-042

- The SPX dashboard's own routes and Socket.IO behind the same list, and the launcher's line (Q-043, above).
- The firewall command, the documents and a browser test (Q-044, above).
- HTTPS, access from outside the school network, more than one computer by default, CasparCG and RossTalk exposure.

## Tests

`tests/remote-game-day.test.cjs` (Linux; the other computer is a second loopback address, 127.0.0.2, not listed 127.0.0.3): the list's validation and the loader; a listed computer through every Game Day route (page, state, events, diagnostics, assets, prepare, activate, discard, end-dead, launch, Next, Previous, auto, Reload, Stop; refresh, review, approve, revoke) while the stadium PC keeps working; a computer not listed refused with only its own address shown; a blank password and no login refused; spoofed Host and foreign Origin refused; startup identity local only; the real SPX server with the list in its machine file. Each fails on the old code. Windows, a real second computer and the district network are not tested (Q-045).

`tests/remote-spx.test.cjs` (Q-043, Linux, the real SPX server): a computer not listed reaches no SPX route, static or socket (polling or WebSocket), even with a stolen session cookie; a listed computer reaches the dashboard, the API and its socket only after the SPX login, and never with a spoofed Host, a foreign Origin or a cross-site fetch; a blank password refuses it; an empty list refuses every other computer; the stadium PC and plain SPX mode unchanged; the launcher's line and `isSamePc`. Each Game Day case fails on the old code. The stadium PC reaching SPX through its own network address is tested only as a unit (no second interface on the CI machine).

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

## Not in Q-042

- The SPX dashboard's own routes and Socket.IO behind the same list (Q-043). Until Q-043 lands, SPX itself still answers any computer as upstream SPX does.
- The launcher printing the address to open, the firewall command, the documents and a browser test (Q-043, Q-044).
- HTTPS, access from outside the school network, more than one computer by default, CasparCG and RossTalk exposure.

## Tests

`tests/remote-game-day.test.cjs` (Linux; the other computer is a second loopback address, 127.0.0.2, not listed 127.0.0.3): the list's validation and the loader; a listed computer through every Game Day route (page, state, events, diagnostics, assets, prepare, activate, discard, end-dead, launch, Next, Previous, auto, Reload, Stop; refresh, review, approve, revoke) while the stadium PC keeps working; a computer not listed refused with only its own address shown; a blank password and no login refused; spoofed Host and foreign Origin refused; startup identity local only; the real SPX server with the list in its machine file. Each fails on the old code. Windows, a real second computer and the district network are not tested (Q-045).

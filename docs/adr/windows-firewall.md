# One approval for Windows Firewall (issue #376)

Accepted Dec 26, 2026. The owner was asked about Node.js and CasparCG again and again, and the stadium PCs must not be.

**What Windows does**, measured on hosted Windows 11 and Windows Server machines and seen on the owner's PC:

- It asks when a program opens a port to the network and no inbound rule names that program's full path or covers that port. Any rule that names the program ends the asking, also one for another port, protocol or sender, and also a Block rule. A program that listens only on 127.0.0.1 is never asked about.
- While it asks, it already makes two Block rules for the program (TCP and UDP). They stay until somebody with administrator rights presses Allow. For a standard user they stay whatever is pressed. A Block rule wins over every Allow rule.
- Each update had a folder of its own (`PiRaiders-Engine-<version>`), so each had a new `node.exe` and `casparcg.exe`. The owner's PC held a pair of rules for each build.

**So updates use three fixed folders**, `PiRaiders-Engine-A`, `-B` and `-C`: the running one, the one before, and one spare for a folder Windows would not let go of. Setup asks once, and writes rules for this folder, the first folder (the one with the switch record) and those three. A folder that does not exist yet can have a rule. With none of the three free, an update still installs, under its version's name, and Health then says the rules are not up to date.

**The rules are by program, port and sender.** Node.js: TCP, the SPX port and the switcher's port. CasparCG: NDI's documented ports, TCP and UDP. Senders: `LocalSubnet` and the addresses the machine file lists. `PiRaiders.LivePictures.exe` receives only from this PC, which the firewall does not filter, so its rule admits only 127.0.0.1 and exists to end the asking. Each rule carries a mark of its ports and senders; when the settings change, Health says so instead of the switcher silently failing.

**The change runs as administrator and nothing else does.** Setup, or Health's button on this PC with no game on, has Windows ask its own question for this version's `node.exe`, which runs `scripts/lib/windows-firewall.cjs` and ends. New rules go in before old ones go out. Rules for the same programs that Windows or a person made go too, the Block rules above all. Another program's rules are never touched, also when it is called `node.exe`. The result is read back from Windows, not assumed.

**District policy.** When group policy says local rules do not count, Windows reports it and Health says so. It is not worked around.

Considered and not done:

- **A rule for the port alone.** It also ends the asking, but lets any program on the PC use the port, and NDI uses many ports.
- **Turning off Windows' question.** It hides the block instead of ending it: the switcher would fail with nothing to see.
- **One fixed folder, or a link to the newest version.** Windows goes by the real path behind a link, and a running program's folder cannot be replaced, which would end the way back to the version before.
- **Listening on 127.0.0.1 only.** The switcher, NDI and remote Game Day need the network, and the owner asked to leave it.

Cost: the sender must be on the PC's own subnet or listed. A PC set up before this needs one press on Health after the update that brings it.

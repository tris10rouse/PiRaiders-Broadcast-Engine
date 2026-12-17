# Report blocked SheetJS installs to the owner

2026-12-14 · PR #265, feature/claude-workflow. Owner request, Roadmap › Change process.
The locked package must install unchanged. When access fails, Claude should request
the exact domain once, preserve the failure and keep private logs out of the message.
A different package or checksum failure must not trigger an access request.

Locked SheetJS 0.20.2 matched the SHA-512 pin and npm ci succeeded here.
The failure-only hook and fallback instructions report the domain. The 48 focused
checks passed, including simulated access denial and redaction. Verify a future
Claude notification in its own environment. Do not send synthetic owner alerts.

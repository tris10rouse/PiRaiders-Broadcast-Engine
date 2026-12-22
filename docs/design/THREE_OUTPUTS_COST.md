# What the outputs cost a PC (Q-166)

Measured on 2026-12-22 on GitHub's hosted Windows runner with `scripts/measure-outputs-windows.cjs`: 4 processors, 16 GB, no GPU. Each output is one real CasparCG with its own page and its own NDI sender at 1080p30, with one NDI receiver connected to it on the same PC. Playing means two detailed full-screen pictures, a new one every 4 seconds with a half-second fade. One processor was kept free for Windows, because without that an overload froze the runner; the outputs, the application and the receivers shared the other three.

| Outputs | State | Processors used by the outputs | Share of the 4-processor PC | Memory | Received per output |
|---|---|---|---|---|---|
| 1 | black | 1.5 to 1.6 | 38 to 41% | 1.0 GB | 28 frames a second |
| 1 | playing | 1.7 to 1.9 | 42 to 47% | 1.1 GB | 26 to 29 |
| 2 | black | 2.7 to 2.8 | 68 to 69% | 1.4 to 1.5 GB | 20 to 28 |
| 2 | playing | 2.6 to 2.7 | 65 to 67% | 1.6 to 1.7 GB | 6 to 7, or no steady picture |
| 3 | | over the limit | over the limit | not measured | not measured |

- **Three outputs do not fit on this runner.** They overload it: no reading could be finished within the time limit. Three times one output's cost is about 5 processors black and 5.5 playing, so a PC that draws with its processor needs at least 6 fast cores free. That is a sum, not a measurement.
- **Two outputs start and stay up here, but do not play smoothly.** What they use is capped by the three processors they were given, so two playing really need more than the table says.
- **GPU: not known.** The runner has none. Windows' GPU counters read 0% because every picture was drawn by the processor (Mesa llvmpipe). A PC whose CasparCG uses a real GPU moves the drawing there; NDI compression stays on the processor.
- Nothing here is the stadium PC. Its own numbers are the owner's off-air check, and are added below when they exist.

To measure again: do the preparation steps of `prepared-event-proof.yml` on a Windows PC, then run the script. No job runs it, because three outputs can freeze a hosted runner. The prepared-event proof starts two real outputs at once on every run.

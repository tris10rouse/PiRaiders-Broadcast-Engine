# Space Stop All dispatches

Existing behavior under review in [#266](https://github.com/tris10rouse/PiRaiders-Broadcast-Engine/issues/266).

Upstream origin: SPX added `stopAll()` in v1.0.8 from its ExtraFunctions library. The legacy controller spaces stop commands 40 ms apart to give the server time to handle each incoming command and to reduce bursts. This makes total dispatch time grow with rundown length. A timer firing does not confirm that output stopped. Preserve the distinction between command dispatch, UI feedback and confirmed playout while evaluating a bounded replacement.

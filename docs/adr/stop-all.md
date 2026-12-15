# Space Stop All dispatches

Existing behavior under review in [#266](https://github.com/tris10rouse/PiRaiders-Broadcast-Engine/issues/266).

The legacy controller spaces stop commands 40 ms apart to reduce bursts at the server. This makes total dispatch time grow with rundown length. A timer firing does not confirm that output stopped. Preserve the distinction between command dispatch, UI feedback and confirmed playout while evaluating a bounded replacement.

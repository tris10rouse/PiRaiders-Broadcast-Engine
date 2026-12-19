# One game on three outputs (Q-164)

- Each output that has entries in the game gets its own runtime, built during preparation and started together at activation. An output with nothing on it has no runtime: it stays black and costs no Caspar process.
- Every output runtime is created with `manageSpx:false`. The application runs the one SPX; three outputs never start three.
- Stop goes straight to the output's renderer and never waits behind a start or restart on that output's serial chain, the same rule as the manager's priority Stop. Stop everything sends Stop to all three at once; an output with nothing on it counts as stopped.
- A command that names no output acts on the game's own output (the lowest-numbered output with entries), so today's Game Day buttons keep working until the page names outputs (Q-092).
- Exchange media keeps the provider's own cache for every output (the provider refuses any other cache folder); a local folder stage still gets its own cache per output.

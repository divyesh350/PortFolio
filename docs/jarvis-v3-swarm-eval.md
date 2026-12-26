# Read-only swarm LangGraph evaluation

The current swarm stays on ARQ (`backend/app/services/swarm/runner.py`).

LangGraph fan-out/join is not enabled. Required parity before any migration:

- dependency order between steps
- cancel mid-flight through the existing Redis cancel key
- concurrency limited by worker `max_jobs`
- synthesis text equivalent to `synthesizer.py`

Until those tests exist and pass against the ARQ runner, Chat stays interactive and research stays on the current queue.

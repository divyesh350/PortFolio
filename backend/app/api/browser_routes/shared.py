"""Browser shared."""

from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


BROWSER_COPILOT_AGENT_ID = "browser_copilot"


_ACTIVE_BROWSER_STATUSES = ("queued", "running", "paused", "takeover", "review")

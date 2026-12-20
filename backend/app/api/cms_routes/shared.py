"""CMS shared."""

from __future__ import annotations

import logging

from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)


class ReorderPayload(BaseModel):
    orderedIds: list[str] = Field(min_length=1)

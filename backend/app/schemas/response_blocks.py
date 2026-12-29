"""
File: response_blocks.py
Description: Strict Pydantic v2 allowlist mirroring `src/lib/jarvis/response-blocks.ts`
             for AF-20 typed adaptive response rendering. Rejects unsafe URLs,
             oversized payloads, and arbitrary HTML/JS blocks.
"""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, Field, field_validator


def _is_safe_url(value: str) -> str:
    trimmed = value.strip()
    if (
        not trimmed
        or len(trimmed) > 2048
        or any(ord(c) <= 32 or ord(c) == 127 or c == "\\" for c in trimmed)
    ):
        raise ValueError("URL is empty or contains unsafe characters")
    if trimmed.startswith("/") and not trimmed.startswith("//"):
        return trimmed
    parsed = urlparse(trimmed)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
    ):
        raise ValueError(f"Unsafe URL protocol: {parsed.scheme!r}")
    return trimmed


class ProseBlock(BaseModel):
    type: Literal["prose"]
    text: str = Field(max_length=12_000)


class TaskListBlock(BaseModel):
    type: Literal["task_list"]
    title: str = Field(max_length=120)
    dataRef: str = Field(min_length=1, max_length=128)


class TableBlock(BaseModel):
    type: Literal["table"]
    title: str = Field(max_length=120)
    dataRef: str = Field(min_length=1, max_length=128)


class MetricSummaryBlock(BaseModel):
    type: Literal["metric_summary"]
    title: str = Field(max_length=120)
    dataRef: str = Field(min_length=1, max_length=128)


class TimelineBlock(BaseModel):
    type: Literal["timeline"]
    title: str = Field(max_length=120)
    dataRef: str = Field(min_length=1, max_length=128)


class ChartBlock(BaseModel):
    type: Literal["chart"]
    title: str = Field(max_length=120)
    kind: Literal["bar", "line"]
    unit: str = Field(max_length=32)
    dataRef: str = Field(min_length=1, max_length=128)


class MapBlock(BaseModel):
    type: Literal["map"]
    title: str = Field(max_length=120)
    attribution: str = Field(max_length=200)
    dataRef: str = Field(min_length=1, max_length=128)


class ArchitectureDiagramBlock(BaseModel):
    type: Literal["architecture_diagram"]
    title: str = Field(max_length=120)
    mode: Literal["current", "proposed"]
    dataRef: str = Field(min_length=1, max_length=128)


class ChecklistBlock(BaseModel):
    type: Literal["checklist"]
    title: str = Field(max_length=120)
    dataRef: str = Field(min_length=1, max_length=128)


class ReportArtifactBlock(BaseModel):
    type: Literal["report_artifact"]
    title: str = Field(max_length=120)
    artifactId: str = Field(min_length=1, max_length=128)


class SourceItem(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    url: str

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        return _is_safe_url(value)


class SourceListBlock(BaseModel):
    type: Literal["source_list"]
    title: str = Field(max_length=120)
    items: list[SourceItem] = Field(max_length=50)


class ApprovalCardBlock(BaseModel):
    type: Literal["approval_card"]
    proposalId: str = Field(min_length=1, max_length=128)


AdaptiveBlock = Annotated[
    ProseBlock
    | TaskListBlock
    | TableBlock
    | MetricSummaryBlock
    | TimelineBlock
    | ChartBlock
    | MapBlock
    | ArchitectureDiagramBlock
    | ChecklistBlock
    | ReportArtifactBlock
    | SourceListBlock
    | ApprovalCardBlock,
    Field(discriminator="type"),
]

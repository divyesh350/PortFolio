"""
File: mcp.py
Description: SQLAlchemy ORM models for runtime MCP plugin connections and versioned tool snapshots.

Dependencies:
    - sqlalchemy

Used by:
    - app.services.agent_runtime.catalog.mcp_lifecycle
    - app.api.jarvis_routes.connections

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import (
    Base,
    VectorType,
    current_owner_id,
    current_tenant_id,
    new_id,
    utc_now,
)


class McpConnection(Base):
    """Scoped runtime MCP or Composio connection with atomic activeGeneration counter."""

    __tablename__ = "McpConnection"
    __table_args__ = (
        UniqueConstraint("tenantId", "ownerId", "slug", name="McpConnection_tenant_owner_slug_key"),
        CheckConstraint(
            "transport IN ('streamable_http', 'composio')",
            name="McpConnection_transport_check",
        ),
        CheckConstraint(
            "status IN ('connected', 'auth_required', 'degraded', 'revoked')",
            name="McpConnection_status_check",
        ),
        Index("McpConnection_scope_status_idx", "tenantId", "ownerId", "status"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default=current_tenant_id, nullable=False
    )
    ownerId: Mapped[str] = mapped_column(
        "ownerId", String, default=current_owner_id, nullable=False
    )
    slug: Mapped[str] = mapped_column(String, nullable=False)
    displayName: Mapped[str] = mapped_column("displayName", String, nullable=False)
    transport: Mapped[str] = mapped_column(String, nullable=False)
    endpointUrl: Mapped[str] = mapped_column("endpointUrl", String, nullable=False)
    protocolRevision: Mapped[str] = mapped_column(
        "protocolRevision", String, default="2025-11-25", nullable=False
    )
    credentialSecretRef: Mapped[str | None] = mapped_column(
        "credentialSecretRef", String, nullable=True
    )
    status: Mapped[str] = mapped_column(String, default="connected", nullable=False)
    activeGeneration: Mapped[int] = mapped_column(
        "activeGeneration", Integer, default=0, nullable=False
    )
    grantJson: Mapped[dict[str, Any]] = mapped_column(
        "grantJson", JSONB, default=dict, nullable=False
    )
    lastRefreshedAt: Mapped[datetime | None] = mapped_column(
        "lastRefreshedAt", DateTime(timezone=True), nullable=True
    )
    lastErrorCode: Mapped[str | None] = mapped_column("lastErrorCode", String, nullable=True)
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class McpToolSnapshot(Base):
    """Immutable generation-stamped normalized remote MCP tool inventory."""

    __tablename__ = "McpToolSnapshot"
    __table_args__ = (
        UniqueConstraint(
            "tenantId",
            "ownerId",
            "connectionId",
            "generation",
            "remoteName",
            name="McpToolSnapshot_scope_conn_gen_name_key",
        ),
        CheckConstraint(
            "risk IN ('unclassified', 'read', 'local_write', 'external_write', 'high_impact')",
            name="McpToolSnapshot_risk_check",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default=current_tenant_id, nullable=False
    )
    ownerId: Mapped[str] = mapped_column(
        "ownerId", String, default=current_owner_id, nullable=False
    )
    connectionId: Mapped[str] = mapped_column(
        "connectionId",
        String,
        ForeignKey("McpConnection.id", ondelete="CASCADE"),
        nullable=False,
    )
    generation: Mapped[int] = mapped_column(Integer, nullable=False)
    remoteName: Mapped[str] = mapped_column("remoteName", String, nullable=False)
    modelAlias: Mapped[str] = mapped_column("modelAlias", String, nullable=False)
    capability: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    inputSchemaJson: Mapped[dict[str, Any]] = mapped_column(
        "inputSchemaJson", JSONB, default=dict, nullable=False
    )
    outputSchemaJson: Mapped[dict[str, Any] | None] = mapped_column(
        "outputSchemaJson", JSONB, nullable=True
    )
    schemaDigest: Mapped[str] = mapped_column("schemaDigest", String, nullable=False)
    risk: Mapped[str] = mapped_column(String, default="unclassified", nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    embeddingVersion: Mapped[str | None] = mapped_column("embeddingVersion", String, nullable=True)
    embedding: Mapped[list[float] | None] = mapped_column(VectorType(768), nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )

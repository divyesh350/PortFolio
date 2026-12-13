"""
File: jarvis.py
Description: SQLAlchemy ORM models for JARVIS Brain, Chat, Proposals, Secrets, Usage,
             Voice/Settings, Browser Automation, Career Jobs, and Self-Training Vault.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Enum, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, VectorType, new_id, utc_now


class PersonaConfig(Base):
    """PersonaConfig table (`PersonaConfig`)."""

    __tablename__ = "PersonaConfig"
    __table_args__ = (
        UniqueConstraint("tenantId", "version", name="PersonaConfig_tenantId_version_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    systemPrompt: Mapped[str] = mapped_column("systemPrompt", Text, nullable=False)
    changeSummary: Mapped[str] = mapped_column("changeSummary", Text, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class KnowledgeEmbedding(Base):
    """KnowledgeEmbedding table (`KnowledgeEmbedding`, locked 768d pgvector)."""

    __tablename__ = "KnowledgeEmbedding"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    title: Mapped[str | None] = mapped_column(String, nullable=True)
    autoTitle: Mapped[str | None] = mapped_column("autoTitle", String, nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(
        Enum("fact", "preference", "goal", "state", name="MemoryKind", create_type=False),
        default="fact",
        nullable=False,
    )
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    entityKey: Mapped[str | None] = mapped_column("entityKey", String, nullable=True)
    sourceType: Mapped[str] = mapped_column("sourceType", String, default="chat", nullable=False)
    sourceRef: Mapped[str | None] = mapped_column("sourceRef", String, nullable=True)
    b2ObjectKey: Mapped[str | None] = mapped_column("b2ObjectKey", String, nullable=True)
    ingestStatus: Mapped[str] = mapped_column(
        "ingestStatus", String, default="ready", nullable=False
    )
    isPublic: Mapped[bool] = mapped_column("isPublic", Boolean, default=False, nullable=False)
    embeddingModel: Mapped[str] = mapped_column(
        "embeddingModel", String, default="gemini-embedding-2", nullable=False
    )
    dimensions: Mapped[int] = mapped_column(Integer, default=768, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    supersededById: Mapped[str | None] = mapped_column("supersededById", String, nullable=True)
    embedding: Mapped[list[float] | None] = mapped_column(VectorType(768), nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisMessage(Base):
    """JarvisMessage table (`JarvisMessage`)."""

    __tablename__ = "JarvisMessage"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    role: Mapped[str] = mapped_column(String, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    metadataJson: Mapped[dict[str, Any] | None] = mapped_column("metadata", JSONB, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisProposal(Base):
    """JarvisProposal table (`JarvisProposal`)."""

    __tablename__ = "JarvisProposal"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    source: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    payloadHash: Mapped[str] = mapped_column("payloadHash", String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    resolvedAt: Mapped[datetime | None] = mapped_column(
        "resolvedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JobApplication(Base):
    """JobApplication table (`JobApplication`)."""

    __tablename__ = "JobApplication"
    __table_args__ = (
        UniqueConstraint("tenantId", "urlHash", name="JobApplication_tenantId_urlHash_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    company: Mapped[str] = mapped_column(String, nullable=False)
    role: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="applied", nullable=False)
    appliedAt: Mapped[datetime | None] = mapped_column(
        "appliedAt", DateTime(timezone=True), default=utc_now
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    sourceUrl: Mapped[str | None] = mapped_column("sourceUrl", String, nullable=True)
    urlHash: Mapped[str | None] = mapped_column("urlHash", String, nullable=True)
    atsPlatform: Mapped[str | None] = mapped_column("atsPlatform", String, nullable=True)
    location: Mapped[str | None] = mapped_column(String, nullable=True)
    compensationText: Mapped[str | None] = mapped_column("compensationText", String, nullable=True)
    matchScore: Mapped[int | None] = mapped_column("matchScore", Integer, nullable=True)
    jdSummary: Mapped[str | None] = mapped_column("jdSummary", Text, nullable=True)
    draftAnswersJson: Mapped[Any | None] = mapped_column("draftAnswersJson", JSONB, nullable=True)
    prepKitJson: Mapped[Any | None] = mapped_column("prepKitJson", JSONB, nullable=True)
    applyStatus: Mapped[str] = mapped_column(
        "applyStatus", String, default="manual", nullable=False
    )
    applyNotes: Mapped[str | None] = mapped_column("applyNotes", Text, nullable=True)
    proofScreenshotBase64: Mapped[str | None] = mapped_column(
        "proofScreenshotBase64", Text, nullable=True
    )
    proofB2Key: Mapped[str | None] = mapped_column("proofB2Key", String, nullable=True)
    submittedAt: Mapped[datetime | None] = mapped_column(
        "submittedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class ProviderSecret(Base):
    """Encrypted secrets table (`ProviderSecret`)."""

    __tablename__ = "ProviderSecret"
    __table_args__ = (
        UniqueConstraint("tenantId", "provider", name="ProviderSecret_tenantId_provider_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String, nullable=False)
    ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    iv: Mapped[str] = mapped_column(String, nullable=False)
    authTag: Mapped[str] = mapped_column("authTag", String, nullable=False)
    lastFour: Mapped[str] = mapped_column("lastFour", String, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class LlmUsageLog(Base):
    """LlmUsageLog telemetry table (`LlmUsageLog`)."""

    __tablename__ = "LlmUsageLog"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    surface: Mapped[str] = mapped_column(String, default="chat", nullable=False)
    operation: Mapped[str] = mapped_column(String, default="completion", nullable=False)
    backend: Mapped[str] = mapped_column(String, default="provider", nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    model: Mapped[str] = mapped_column(String, nullable=False)
    tier: Mapped[str] = mapped_column(String, nullable=False)
    agentName: Mapped[str | None] = mapped_column("agentName", String, nullable=True)
    thinkingLevel: Mapped[str | None] = mapped_column("thinkingLevel", String, nullable=True)
    inputTokens: Mapped[int | None] = mapped_column("inputTokens", Integer, nullable=True)
    outputTokens: Mapped[int | None] = mapped_column("outputTokens", Integer, nullable=True)
    promptTokens: Mapped[int] = mapped_column("promptTokens", Integer, default=0, nullable=False)
    completionTokens: Mapped[int] = mapped_column(
        "completionTokens", Integer, default=0, nullable=False
    )
    totalTokens: Mapped[int] = mapped_column("totalTokens", Integer, default=0, nullable=False)
    latencyMs: Mapped[int] = mapped_column("latencyMs", Integer, nullable=False)
    statusCode: Mapped[int] = mapped_column("statusCode", Integer, nullable=False)
    errorKind: Mapped[str | None] = mapped_column("errorKind", String, nullable=True)
    errorMessage: Mapped[str | None] = mapped_column("errorMessage", Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class VoiceTwin(Base):
    """VoiceTwin table (`VoiceTwin`)."""

    __tablename__ = "VoiceTwin"

    murfVoiceId: Mapped[str] = mapped_column("murfVoiceId", String, primary_key=True)
    edgeVoiceId: Mapped[str] = mapped_column("edgeVoiceId", String, nullable=False)
    gender: Mapped[str] = mapped_column(String, nullable=False)
    locale: Mapped[str] = mapped_column(String, nullable=False)


class JarvisSettings(Base):
    """Singleton JarvisSettings table (`JarvisSettings`)."""

    __tablename__ = "JarvisSettings"

    id: Mapped[str] = mapped_column(String, primary_key=True, default="default")
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", unique=True, nullable=False
    )
    activeVoiceProvider: Mapped[str] = mapped_column(
        "activeVoiceProvider", String, default="edge", nullable=False
    )
    activeVoiceId: Mapped[str | None] = mapped_column("activeVoiceId", String, nullable=True)
    voiceCallAutoSend: Mapped[bool] = mapped_column(
        "voiceCallAutoSend", Boolean, default=True, nullable=False
    )
    modelPreferences: Mapped[dict[str, Any] | None] = mapped_column(
        "modelPreferences", JSONB, nullable=True
    )
    orchestrationMode: Mapped[str] = mapped_column(
        "orchestrationMode", String, default="auto", nullable=False
    )
    maxParallelAgents: Mapped[int] = mapped_column(
        "maxParallelAgents", Integer, default=4, nullable=False
    )
    ragTopK: Mapped[int] = mapped_column("ragTopK", Integer, default=4, nullable=False)
    murfMonthlyCharCap: Mapped[int] = mapped_column(
        "murfMonthlyCharCap", Integer, default=100000, nullable=False
    )
    reserveMurfForLiveCall: Mapped[bool] = mapped_column(
        "reserveMurfForLiveCall", Boolean, default=False, nullable=False
    )
    pairedEdgeVoiceId: Mapped[str] = mapped_column(
        "pairedEdgeVoiceId", String, default="en-US-ChristopherNeural", nullable=False
    )
    systemJobStates: Mapped[dict[str, Any] | None] = mapped_column(
        "systemJobStates", JSONB, nullable=True
    )
    jobScoutConfig: Mapped[dict[str, Any] | None] = mapped_column(
        "jobScoutConfig", JSONB, nullable=True
    )
    preferredAddress: Mapped[str | None] = mapped_column("preferredAddress", String, nullable=True)
    assistantName: Mapped[str] = mapped_column(
        "assistantName", String, default="JARVIS", nullable=False
    )
    googleCalendarSyncId: Mapped[str | None] = mapped_column(
        "googleCalendarSyncId", String, nullable=True
    )
    googleConnectedEmail: Mapped[str | None] = mapped_column(
        "googleConnectedEmail", String, nullable=True
    )
    browserlessRegion: Mapped[str | None] = mapped_column(
        "browserlessRegion", String, default="lon"
    )
    browserSessionMinutes: Mapped[int | None] = mapped_column(
        "browserSessionMinutes", Integer, default=10
    )
    browserMonthlyUnitCap: Mapped[int | None] = mapped_column(
        "browserMonthlyUnitCap", Integer, default=15000
    )
    browserKillSwitch: Mapped[bool] = mapped_column(
        "browserKillSwitch", Boolean, default=False, nullable=False
    )
    browserProviderStrategy: Mapped[str] = mapped_column(
        "browserProviderStrategy", String, default="smart", nullable=False
    )
    browserLaunchDefault: Mapped[str] = mapped_column(
        "browserLaunchDefault", String, default="ask", nullable=False
    )
    placesAuthMode: Mapped[str | None] = mapped_column("placesAuthMode", String, default="api_key")
    googleCloudProjectId: Mapped[str | None] = mapped_column(
        "googleCloudProjectId", String, nullable=True
    )
    # M3: SaaS mode & AI behavior preference columns
    aiKeyMode: Mapped[str] = mapped_column("aiKeyMode", String, default="byok", nullable=False)
    behaviorStyleTone: Mapped[str] = mapped_column(
        "behaviorStyleTone", String, default="efficient", nullable=False
    )
    behaviorWarmth: Mapped[str] = mapped_column(
        "behaviorWarmth", String, default="default", nullable=False
    )
    behaviorEnthusiasm: Mapped[str] = mapped_column(
        "behaviorEnthusiasm", String, default="default", nullable=False
    )
    behaviorEmoji: Mapped[str] = mapped_column(
        "behaviorEmoji", String, default="default", nullable=False
    )
    behaviorVisualAnswers: Mapped[str] = mapped_column(
        "behaviorVisualAnswers", String, default="default", nullable=False
    )
    behaviorHeadersLists: Mapped[str] = mapped_column(
        "behaviorHeadersLists", String, default="default", nullable=False
    )
    commandCenterLayoutJson: Mapped[dict[str, Any] | None] = mapped_column(
        "commandCenterLayoutJson", JSONB, nullable=True
    )
    dashboardTimezonesJson: Mapped[Any] = mapped_column(
        "dashboardTimezonesJson",
        JSONB,
        default=lambda: ["Asia/Kolkata", "UTC", "America/Los_Angeles"],
        nullable=False,
    )
    pinnedMicroAppsJson: Mapped[Any] = mapped_column(
        "pinnedMicroAppsJson", JSONB, default=list, nullable=False
    )
    vaultRouterEnabled: Mapped[bool] = mapped_column(
        "vaultRouterEnabled", Boolean, default=True, nullable=False
    )
    voiceEngineMode: Mapped[str] = mapped_column(
        "voiceEngineMode", String, default="classic", nullable=False
    )
    liveVoiceStandbySec: Mapped[int] = mapped_column(
        "liveVoiceStandbySec", Integer, default=25, nullable=False
    )
    runtimePreset: Mapped[str] = mapped_column(
        "runtimePreset", String, default="auto", nullable=False
    )
    wikiAutoCompileEnabled: Mapped[bool] = mapped_column(
        "wikiAutoCompileEnabled", Boolean, default=True, nullable=False
    )
    tier1FastReadsEnabled: Mapped[bool] = mapped_column(
        "tier1FastReadsEnabled", Boolean, default=True, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserSession(Base):
    """BrowserSession table (`BrowserSession`)."""

    __tablename__ = "BrowserSession"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String, nullable=False)
    providerUsed: Mapped[str | None] = mapped_column("provider_used", String, nullable=True)
    site: Mapped[str] = mapped_column(String, nullable=False)
    sourceUrl: Mapped[str | None] = mapped_column("sourceUrl", String, nullable=True)
    targetUrl: Mapped[str | None] = mapped_column("targetUrl", String, nullable=True)
    mode: Mapped[str | None] = mapped_column(String, nullable=True)
    sessionKind: Mapped[str] = mapped_column(
        "sessionKind", String, default="general", nullable=False
    )
    obsidianNotePath: Mapped[str | None] = mapped_column(
        "obsidian_note_path", String, nullable=True
    )
    executionMode: Mapped[str | None] = mapped_column("executionMode", String, default="cdp")
    externalSessionId: Mapped[str | None] = mapped_column(
        "externalSessionId", String, nullable=True
    )
    costMicros: Mapped[int | None] = mapped_column("costMicros", Integer, nullable=True)
    siteConnectionId: Mapped[str | None] = mapped_column("siteConnectionId", String, nullable=True)
    jobApplicationId: Mapped[str | None] = mapped_column(
        "jobApplicationId",
        String,
        ForeignKey("JobApplication.id", ondelete="SET NULL"),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(String, nullable=False)
    stage: Mapped[str | None] = mapped_column(String, nullable=True)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    planProposalId: Mapped[str | None] = mapped_column("planProposalId", String, nullable=True)
    submitProposalId: Mapped[str | None] = mapped_column("submitProposalId", String, nullable=True)
    lastScreenshotKey: Mapped[str | None] = mapped_column(
        "lastScreenshotKey", String, nullable=True
    )
    proofKey: Mapped[str | None] = mapped_column("proofKey", String, nullable=True)
    errorKind: Mapped[str | None] = mapped_column("errorKind", String, nullable=True)
    unitsEstimate: Mapped[int | None] = mapped_column("unitsEstimate", Integer, nullable=True)
    stepLogJson: Mapped[Any | None] = mapped_column("stepLogJson", JSONB, nullable=True)
    fieldSummaryJson: Mapped[Any | None] = mapped_column("fieldSummaryJson", JSONB, nullable=True)
    startedAt: Mapped[datetime] = mapped_column(
        "startedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    endedAt: Mapped[datetime | None] = mapped_column(
        "endedAt", DateTime(timezone=True), nullable=True
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserSiteConfig(Base):
    """BrowserSiteConfig table (`BrowserSiteConfig`)."""

    __tablename__ = "BrowserSiteConfig"
    __table_args__ = (
        UniqueConstraint("tenantId", "site", name="BrowserSiteConfig_tenantId_site_key"),
    )

    site: Mapped[str] = mapped_column(String, primary_key=True)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    mode: Mapped[str] = mapped_column(String, default="off", nullable=False)
    dailyCap: Mapped[int] = mapped_column("dailyCap", Integer, default=5, nullable=False)
    provider: Mapped[str] = mapped_column(String, default="browserless", nullable=False)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    riskAckAt: Mapped[datetime | None] = mapped_column(
        "riskAckAt", DateTime(timezone=True), nullable=True
    )
    autoPausedAt: Mapped[datetime | None] = mapped_column(
        "autoPausedAt", DateTime(timezone=True), nullable=True
    )
    autoPauseReason: Mapped[str | None] = mapped_column("autoPauseReason", String, nullable=True)
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserProviderConfig(Base):
    """BrowserProviderConfig table (`BrowserProviderConfig`)."""

    __tablename__ = "BrowserProviderConfig"
    __table_args__ = (
        UniqueConstraint(
            "tenantId", "provider", name="BrowserProviderConfig_tenantId_provider_key"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    priority: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    monthlyBudgetMicros: Mapped[int] = mapped_column(
        "monthlyBudgetMicros", Integer, default=5000000, nullable=False
    )
    spentMicros: Mapped[int] = mapped_column("spentMicros", Integer, default=0, nullable=False)
    monthKey: Mapped[str | None] = mapped_column("monthKey", String, nullable=True)
    lastLatencyMs: Mapped[int | None] = mapped_column("lastLatencyMs", Integer, nullable=True)
    lastFailureAt: Mapped[datetime | None] = mapped_column(
        "lastFailureAt", DateTime(timezone=True), nullable=True
    )
    breakerUntil: Mapped[datetime | None] = mapped_column(
        "breakerUntil", DateTime(timezone=True), nullable=True
    )
    failureCount: Mapped[int] = mapped_column("failureCount", Integer, default=0, nullable=False)
    metadataJson: Mapped[Any | None] = mapped_column("metadataJson", JSONB, nullable=True)
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SiteConnection(Base):
    """SiteConnection table (`SiteConnection`)."""

    __tablename__ = "SiteConnection"
    __table_args__ = (
        UniqueConstraint("tenantId", "site", name="SiteConnection_tenantId_site_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    site: Mapped[str] = mapped_column(String, nullable=False)
    loginState: Mapped[str] = mapped_column(
        "loginState", String, default="unconfigured", nullable=False
    )
    authMode: Mapped[str] = mapped_column("authMode", String, default="none", nullable=False)
    accountLabel: Mapped[str | None] = mapped_column("accountLabel", String, nullable=True)
    providerName: Mapped[str | None] = mapped_column("providerName", String, nullable=True)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    lastVerifiedAt: Mapped[datetime | None] = mapped_column(
        "lastVerifiedAt", DateTime(timezone=True), nullable=True
    )
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    lastHealthCheckAt: Mapped[datetime | None] = mapped_column(
        "lastHealthCheckAt", DateTime(timezone=True), nullable=True
    )
    lastError: Mapped[str | None] = mapped_column("lastError", Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SessionVaultEntry(Base):
    """SessionVaultEntry table (`SessionVaultEntry`)."""

    __tablename__ = "SessionVaultEntry"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    site: Mapped[str] = mapped_column(String, nullable=False)
    siteConnectionId: Mapped[str | None] = mapped_column("siteConnectionId", String, nullable=True)
    domainFilter: Mapped[str] = mapped_column("domainFilter", String, nullable=False)
    encryptedPayload: Mapped[str] = mapped_column("encryptedPayload", Text, nullable=False)
    iv: Mapped[str] = mapped_column(String, nullable=False)
    authTag: Mapped[str] = mapped_column("authTag", String, nullable=False)
    cookieCount: Mapped[int] = mapped_column("cookieCount", Integer, default=0, nullable=False)
    payloadBytes: Mapped[int] = mapped_column("payloadBytes", Integer, default=0, nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    lastUsedAt: Mapped[datetime | None] = mapped_column(
        "lastUsedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class CronRunLog(Base):
    """CronRunLog table (`CronRunLog`)."""

    __tablename__ = "CronRunLog"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    jobKey: Mapped[str] = mapped_column("jobKey", String, nullable=False)
    jobKind: Mapped[str] = mapped_column("jobKind", String, nullable=False)
    engine: Mapped[str] = mapped_column(String, default="arq", nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    ranAt: Mapped[datetime] = mapped_column(
        "ranAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class PersonaRule(Base):
    """PersonaRule table (`PersonaRule`)."""

    __tablename__ = "PersonaRule"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    ruleText: Mapped[str] = mapped_column("ruleText", Text, nullable=False)
    scope: Mapped[str] = mapped_column(String, default="global", nullable=False)
    sourceMessageId: Mapped[str | None] = mapped_column("sourceMessageId", String, nullable=True)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    supersededById: Mapped[str | None] = mapped_column("supersededById", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class AgentFeedback(Base):
    """AgentFeedback table (`AgentFeedback`)."""

    __tablename__ = "AgentFeedback"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    messageId: Mapped[str] = mapped_column("messageId", String, nullable=False)
    agentName: Mapped[str] = mapped_column("agentName", String, nullable=False)
    rating: Mapped[int] = mapped_column(Integer, nullable=False)
    correction: Mapped[str | None] = mapped_column(Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class TrainingArtifact(Base):
    """TrainingArtifact table (`TrainingArtifact`)."""

    __tablename__ = "TrainingArtifact"
    __table_args__ = (
        UniqueConstraint("tenantId", "version", name="TrainingArtifact_tenantId_version_key"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    dossierB2Key: Mapped[str | None] = mapped_column("dossierB2Key", String, nullable=True)
    sftB2Key: Mapped[str | None] = mapped_column("sftB2Key", String, nullable=True)
    dpoB2Key: Mapped[str | None] = mapped_column("dpoB2Key", String, nullable=True)
    dossierTokenCount: Mapped[int] = mapped_column("dossierTokenCount", Integer, nullable=False)
    sftExampleCount: Mapped[int] = mapped_column("sftExampleCount", Integer, nullable=False)
    dpoPairCount: Mapped[int] = mapped_column("dpoPairCount", Integer, nullable=False)
    dossierText: Mapped[str] = mapped_column("dossierText", Text, nullable=False)
    isLatest: Mapped[bool] = mapped_column("isLatest", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class TurnFailure(Base):
    """TurnFailure table (`TurnFailure`)."""

    __tablename__ = "TurnFailure"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    channel: Mapped[str] = mapped_column(String, nullable=False)
    userInput: Mapped[str] = mapped_column("userInput", Text, nullable=False)
    assistantReply: Mapped[str | None] = mapped_column("assistantReply", Text, nullable=True)
    routeClass: Mapped[str | None] = mapped_column("routeClass", String, nullable=True)
    agentName: Mapped[str | None] = mapped_column("agentName", String, nullable=True)
    provider: Mapped[str | None] = mapped_column(String, nullable=True)
    model: Mapped[str | None] = mapped_column(String, nullable=True)
    errorKind: Mapped[str] = mapped_column("errorKind", String, nullable=False)
    errorMessage: Mapped[str | None] = mapped_column("errorMessage", Text, nullable=True)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    correction: Mapped[str | None] = mapped_column(Text, nullable=True)
    stateSnapshotJson: Mapped[Any | None] = mapped_column("stateSnapshotJson", JSONB, nullable=True)
    toolReceiptsJson: Mapped[Any | None] = mapped_column("toolReceiptsJson", JSONB, nullable=True)
    voiceTranscriptMeta: Mapped[Any | None] = mapped_column(
        "voiceTranscriptMeta", JSONB, nullable=True
    )
    status: Mapped[str] = mapped_column(String, default="open", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class OnboardingDraft(Base):
    """Persistent 5-stage onboarding wizard draft (`OnboardingDraft`). M3."""

    __tablename__ = "OnboardingDraft"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", unique=True, nullable=False
    )
    userId: Mapped[str] = mapped_column("userId", String, unique=True, nullable=False)
    currentStage: Mapped[int] = mapped_column("currentStage", Integer, default=1, nullable=False)
    keysVerifiedJson: Mapped[dict[str, Any]] = mapped_column(
        "keysVerifiedJson", JSONB, default=dict, nullable=False
    )
    behaviorPrefsJson: Mapped[dict[str, Any]] = mapped_column(
        "behaviorPrefsJson", JSONB, default=dict, nullable=False
    )
    jobPrefsJson: Mapped[dict[str, Any]] = mapped_column(
        "jobPrefsJson", JSONB, default=dict, nullable=False
    )
    lifeSetupJson: Mapped[dict[str, Any]] = mapped_column(
        "lifeSetupJson", JSONB, default=dict, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

"""
File: life_os.py
Description: SQLAlchemy ORM models for Life OS (Areas, Goals, Projects, Tasks, Subtasks,
             Habits, Finance, Schedules, Reminders, Notifications) single-user.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.models.base import Base, new_id, utc_now

_SCOPED_NON_QUARANTINED = text(
    '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL'
)


class LifeArea(Base):
    """LifeArea table (`LifeArea`)."""

    __tablename__ = "LifeArea"
    __table_args__ = (
        Index(
            "LifeArea_tenant_owner_slug_key",
            "tenantId",
            "ownerId",
            "slug",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    slug: Mapped[str] = mapped_column(String, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    icon: Mapped[str] = mapped_column(String, default="compass", nullable=False)
    colorToken: Mapped[str] = mapped_column("colorToken", String, default="gold", nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    isArchived: Mapped[bool] = mapped_column("isArchived", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class LifeGoal(Base):
    """LifeGoal table (`LifeGoal`)."""

    __tablename__ = "LifeGoal"
    __table_args__ = (Index("LifeGoal_tenant_owner_status_idx", "tenantId", "ownerId", "status"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    target: Mapped[float | None] = mapped_column(Float, nullable=True)
    current: Mapped[float | None] = mapped_column(Float, nullable=True)
    unit: Mapped[str | None] = mapped_column(String, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    horizon: Mapped[str] = mapped_column(String, default="short", nullable=False)
    goalType: Mapped[str] = mapped_column("goalType", String, default="numeric", nullable=False)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    targetDate: Mapped[datetime | None] = mapped_column(
        "targetDate", DateTime(timezone=True), nullable=True
    )
    areaId: Mapped[str | None] = mapped_column(
        "areaId", String, ForeignKey("LifeArea.id", ondelete="SET NULL"), nullable=True
    )
    parentGoalId: Mapped[str | None] = mapped_column(
        "parentGoalId", String, ForeignKey("LifeGoal.id", ondelete="SET NULL"), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class WorkspaceProject(Base):
    """WorkspaceProject table (`WorkspaceProject`)."""

    __tablename__ = "WorkspaceProject"
    __table_args__ = (
        Index("WorkspaceProject_tenant_owner_status_idx", "tenantId", "ownerId", "status"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String, default="active", nullable=False)
    priority: Mapped[str] = mapped_column(String, default="medium", nullable=False)
    targetDate: Mapped[datetime | None] = mapped_column(
        "targetDate", DateTime(timezone=True), nullable=True
    )
    obsidianPath: Mapped[str | None] = mapped_column("obsidianPath", String, nullable=True)
    areaId: Mapped[str | None] = mapped_column(
        "areaId", String, ForeignKey("LifeArea.id", ondelete="SET NULL"), nullable=True
    )
    goalId: Mapped[str | None] = mapped_column(
        "goalId", String, ForeignKey("LifeGoal.id", ondelete="SET NULL"), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class HabitDefinition(Base):
    """HabitDefinition table (`HabitDefinition`)."""

    __tablename__ = "HabitDefinition"
    __table_args__ = (
        Index(
            "HabitDefinition_tenant_owner_name_key",
            "tenantId",
            "ownerId",
            "name",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    targetDays: Mapped[int] = mapped_column("targetDays", Integer, default=7, nullable=False)
    cadence: Mapped[str] = mapped_column(String, default="daily", nullable=False)
    scheduledDays: Mapped[list[str]] = mapped_column(
        "scheduledDays", ARRAY(String), default=list, nullable=False
    )
    targetPerWeek: Mapped[int] = mapped_column("targetPerWeek", Integer, default=7, nullable=False)
    areaId: Mapped[str | None] = mapped_column(
        "areaId", String, ForeignKey("LifeArea.id", ondelete="SET NULL"), nullable=True
    )
    goalId: Mapped[str | None] = mapped_column(
        "goalId", String, ForeignKey("LifeGoal.id", ondelete="SET NULL"), nullable=True
    )
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class ScheduleWindow(Base):
    """ScheduleWindow table (`ScheduleWindow`)."""

    __tablename__ = "ScheduleWindow"
    __table_args__ = (
        Index(
            "ScheduleWindow_tenant_owner_name_key",
            "tenantId",
            "ownerId",
            "name",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    weekdays: Mapped[list[str]] = mapped_column(ARRAY(String), nullable=False)
    startTime: Mapped[str] = mapped_column("startTime", String, nullable=False)
    endTime: Mapped[str | None] = mapped_column("endTime", String, nullable=True)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    isPaused: Mapped[bool] = mapped_column("isPaused", Boolean, default=False, nullable=False)
    voiceBriefing: Mapped[bool] = mapped_column(
        "voiceBriefing", Boolean, default=False, nullable=False
    )
    rationale: Mapped[str | None] = mapped_column(Text, nullable=True)
    skillSlug: Mapped[str | None] = mapped_column("skillSlug", String, nullable=True)
    skillEffort: Mapped[str | None] = mapped_column("skillEffort", String, nullable=True)
    lastRunAt: Mapped[datetime | None] = mapped_column(
        "lastRunAt", DateTime(timezone=True), nullable=True
    )
    lastRunStatus: Mapped[str | None] = mapped_column("lastRunStatus", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisTask(Base):
    """JarvisTask table (`JarvisTask`)."""

    __tablename__ = "JarvisTask"
    __table_args__ = (
        Index(
            "JarvisTask_tenant_owner_google_task_id_key",
            "tenantId",
            "ownerId",
            "google_task_id",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL '
                'AND "google_task_id" IS NOT NULL AND "quarantineReason" IS NULL'
            ),
        ),
        Index(
            "JarvisTask_tenant_owner_status_idx",
            "tenantId",
            "ownerId",
            "status",
            "priority",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    priority: Mapped[str] = mapped_column(String, default="medium", nullable=False)
    projectTag: Mapped[str] = mapped_column(
        "projectTag", String, default="personal", nullable=False
    )
    dueDate: Mapped[datetime | None] = mapped_column(
        "dueDate", DateTime(timezone=True), nullable=True
    )
    estimatedMinutes: Mapped[int | None] = mapped_column("estimatedMinutes", Integer, nullable=True)
    workspaceProjectId: Mapped[str | None] = mapped_column(
        "workspaceProjectId",
        String,
        ForeignKey("WorkspaceProject.id", ondelete="SET NULL"),
        nullable=True,
    )
    goalId: Mapped[str | None] = mapped_column(
        "goalId", String, ForeignKey("LifeGoal.id", ondelete="SET NULL"), nullable=True
    )
    startAt: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    recurrenceRule: Mapped[str | None] = mapped_column(Text)
    position: Mapped[float] = mapped_column(Float, default=0, server_default="0")
    # v11 Google Tasks two-way sync fields
    googleTaskId: Mapped[str | None] = mapped_column("google_task_id", String, nullable=True)
    googleTaskListId: Mapped[str | None] = mapped_column(
        "google_task_list_id", String, nullable=True
    )
    googleEtag: Mapped[str | None] = mapped_column("google_etag", String, nullable=True)
    googleUpdatedAt: Mapped[datetime | None] = mapped_column(
        "google_updated_at", DateTime(timezone=True), nullable=True
    )
    syncStatus: Mapped[str] = mapped_column("sync_status", String, default="synced", nullable=False)
    subtasks: Mapped[list[TaskSubtask]] = relationship(
        back_populates="task", cascade="all, delete-orphan", lazy="selectin"
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class TaskDependency(Base):
    __tablename__ = "TaskDependency"
    __table_args__ = (
        CheckConstraint('"taskId"<>"dependsOnId"'),
        Index("TaskDependency_tenantId_ownerId_idx", "tenantId", "ownerId"),
    )
    tenantId: Mapped[str] = mapped_column(String)
    ownerId: Mapped[str] = mapped_column(String)
    taskId: Mapped[str] = mapped_column(
        ForeignKey("JarvisTask.id", ondelete="CASCADE"), primary_key=True
    )
    dependsOnId: Mapped[str] = mapped_column(
        ForeignKey("JarvisTask.id", ondelete="CASCADE"), primary_key=True
    )


class TaskSubtask(Base):
    """TaskSubtask table (`TaskSubtask`)."""

    __tablename__ = "TaskSubtask"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    taskId: Mapped[str] = mapped_column(
        "taskId", String, ForeignKey("JarvisTask.id", ondelete="CASCADE"), nullable=False
    )
    task: Mapped[JarvisTask] = relationship(back_populates="subtasks")
    title: Mapped[str] = mapped_column(String, nullable=False)
    isCompleted: Mapped[bool] = mapped_column("isCompleted", Boolean, default=False, nullable=False)
    sortOrder: Mapped[int] = mapped_column("sortOrder", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class FinanceBudget(Base):
    """FinanceBudget table (`FinanceBudget`)."""

    __tablename__ = "FinanceBudget"
    __table_args__ = (
        Index(
            "FinanceBudget_tenant_owner_category_key",
            "tenantId",
            "ownerId",
            "category",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    category: Mapped[str] = mapped_column(String, nullable=False)
    monthlyLimitPaise: Mapped[int] = mapped_column("monthlyLimitPaise", Integer, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class RecurringCommitment(Base):
    """RecurringCommitment table (`RecurringCommitment`)."""

    __tablename__ = "RecurringCommitment"
    __table_args__ = (
        Index(
            "RecurringCommitment_tenant_owner_active_idx",
            "tenantId",
            "ownerId",
            "isActive",
            "dayOfMonth",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    category: Mapped[str] = mapped_column(String, nullable=False)
    amountPaise: Mapped[int] = mapped_column("amountPaise", Integer, nullable=False)
    dayOfMonth: Mapped[int] = mapped_column("dayOfMonth", Integer, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class HabitLog(Base):
    """HabitLog table (`HabitLog`)."""

    __tablename__ = "HabitLog"
    __table_args__ = (
        Index(
            "HabitLog_tenant_owner_habitName_logDate_key",
            "tenantId",
            "ownerId",
            "habitName",
            "logDate",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    habitName: Mapped[str] = mapped_column("habitName", String, nullable=False)
    logDate: Mapped[date] = mapped_column("logDate", Date, nullable=False)
    date: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    completed: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class FinanceEntry(Base):
    """FinanceEntry table (`FinanceEntry`)."""

    __tablename__ = "FinanceEntry"
    __table_args__ = (
        Index(
            "FinanceEntry_tenant_owner_type_date_idx",
            "tenantId",
            "ownerId",
            "type",
            "date",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    amount: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    amountPaise: Mapped[int] = mapped_column("amountPaise", Integer, default=0, nullable=False)
    type: Mapped[str] = mapped_column(String, nullable=False)
    category: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    date: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    voidedAt: Mapped[datetime | None] = mapped_column(
        "voidedAt", DateTime(timezone=True), nullable=True
    )
    voidReason: Mapped[str | None] = mapped_column("voidReason", Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class Reminder(Base):
    """Reminder table (`Reminder`)."""

    __tablename__ = "Reminder"
    __table_args__ = (
        Index(
            "Reminder_tenant_owner_dueAt_idx",
            "tenantId",
            "ownerId",
            "dueAt",
            "isCompleted",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    dueAt: Mapped[datetime] = mapped_column("dueAt", DateTime(timezone=True), nullable=False)
    recurrence: Mapped[str] = mapped_column(String, default="once", nullable=False)
    isCompleted: Mapped[bool] = mapped_column("isCompleted", Boolean, default=False, nullable=False)
    isPaused: Mapped[bool] = mapped_column("isPaused", Boolean, default=False, nullable=False)
    rationale: Mapped[str | None] = mapped_column(Text, nullable=True)
    bullmqJobId: Mapped[str | None] = mapped_column("bullmqJobId", String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="ai", nullable=False)
    category: Mapped[str] = mapped_column(String, default="general", nullable=False)
    relatedTaskId: Mapped[str | None] = mapped_column("relatedTaskId", String, nullable=True)
    relatedHabitName: Mapped[str | None] = mapped_column("relatedHabitName", String, nullable=True)
    lastDispatchedAt: Mapped[datetime | None] = mapped_column(
        "lastDispatchedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisNotification(Base):
    """JarvisNotification table (`JarvisNotification`)."""

    __tablename__ = "JarvisNotification"
    __table_args__ = (
        Index(
            "JarvisNotification_tenant_owner_dedupeKey_key",
            "tenantId",
            "ownerId",
            "dedupeKey",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    dedupeKey: Mapped[str] = mapped_column("dedupeKey", String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    priority: Mapped[str] = mapped_column(String, default="normal", nullable=False)
    actionHref: Mapped[str | None] = mapped_column("actionHref", String, nullable=True)
    sourceType: Mapped[str | None] = mapped_column("sourceType", String, nullable=True)
    sourceId: Mapped[str | None] = mapped_column("sourceId", String, nullable=True)
    aiGenerated: Mapped[bool] = mapped_column("aiGenerated", Boolean, default=False, nullable=False)
    webReadAt: Mapped[datetime | None] = mapped_column(
        "webReadAt", DateTime(timezone=True), nullable=True
    )
    webDismissedAt: Mapped[datetime | None] = mapped_column(
        "webDismissedAt", DateTime(timezone=True), nullable=True
    )
    telegramSentAt: Mapped[datetime | None] = mapped_column(
        "telegramSentAt", DateTime(timezone=True), nullable=True
    )
    telegramError: Mapped[str | None] = mapped_column("telegramError", Text, nullable=True)
    metadataJson: Mapped[dict[str, Any] | None] = mapped_column("metadata", JSONB, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

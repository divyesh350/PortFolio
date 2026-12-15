"""SQLAlchemy ORM models for single-user Portfolio + JARVIS Platform."""

from app.db.models.base import Base
from app.db.models.cms import (
    Experience,
    Project,
    ResumeDocument,
    SkillGroup,
    SkillMarqueeRow,
)
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    BrowserSiteConfig,
    JarvisMessage,
    JarvisProposal,
    JarvisSettings,
    KnowledgeEmbedding,
    PersonaConfig,
    SessionVaultEntry,
    SiteConnection,
)
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisNotification,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.settings import AppSettings
from app.db.models.skills_artifacts import (
    JarvisArtifact,
    JarvisSkill,
    JarvisSkillRun,
)

__all__ = [
    "AppSettings",
    "Base",
    "BrowserProviderConfig",
    "BrowserSession",
    "BrowserSiteConfig",
    "Experience",
    "FinanceBudget",
    "FinanceEntry",
    "HabitDefinition",
    "HabitLog",
    "JarvisArtifact",
    "JarvisMessage",
    "JarvisNotification",
    "JarvisProposal",
    "JarvisSettings",
    "JarvisSkill",
    "JarvisSkillRun",
    "JarvisTask",
    "KnowledgeEmbedding",
    "LifeArea",
    "LifeGoal",
    "ObsidianNoteIndex",
    "PersonaConfig",
    "Project",
    "RecurringCommitment",
    "Reminder",
    "ResumeDocument",
    "ScheduleWindow",
    "SessionVaultEntry",
    "SiteConnection",
    "SkillGroup",
    "SkillMarqueeRow",
    "TaskSubtask",
    "WorkspaceProject",
]

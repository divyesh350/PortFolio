"""JARVIS v11 additive schema migration (ObsidianNoteIndex, LlmUsageDailySummary, CandidateApplyProfile, Tasks/Browser columns).

Revision ID: 0001_jarvis_v11
Revises: None
Create Date: 2026-12-07
"""

from __future__ import annotations

from alembic import op

revision = "0001_jarvis_v11"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "ObsidianNoteIndex" (
            id TEXT PRIMARY KEY,
            relative_path TEXT NOT NULL UNIQUE,
            folder TEXT NOT NULL,
            title TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            frontmatter_json JSONB,
            tags TEXT[] NOT NULL DEFAULT '{}',
            wikilinks TEXT[] NOT NULL DEFAULT '{}',
            is_public BOOLEAN NOT NULL DEFAULT FALSE,
            chunk_count INTEGER NOT NULL DEFAULT 0,
            last_indexed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "ObsidianNoteIndex_folder_idx" ON "ObsidianNoteIndex"(folder);
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "LlmUsageDailySummary" (
            id TEXT PRIMARY KEY,
            date_ist TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            surface TEXT NOT NULL,
            request_count INTEGER NOT NULL DEFAULT 0,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            error_count INTEGER NOT NULL DEFAULT 0,
            avg_latency_ms INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT "LlmUsageDailySummary_date_provider_model_surface_key"
                UNIQUE (date_ist, provider, model, surface)
        );
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "CandidateApplyProfile" (
            id TEXT PRIMARY KEY DEFAULT 'default',
            full_name TEXT,
            email TEXT,
            total_experience_years DOUBLE PRECISION,
            "current_role" TEXT,
            current_company TEXT,
            primary_skills TEXT[] NOT NULL DEFAULT '{}',
            highest_education TEXT,
            top_projects_summary TEXT,
            current_ctc_inr INTEGER,
            expected_ctc_min_inr INTEGER,
            expected_ctc_target_inr INTEGER,
            variable_bonus_notes TEXT,
            is_ctc_negotiable BOOLEAN,
            notice_period_days INTEGER,
            is_serving_notice BOOLEAN,
            earliest_joining_date TEXT,
            current_city TEXT,
            preferred_locations TEXT[] NOT NULL DEFAULT '{}',
            willing_to_relocate BOOLEAN,
            work_mode TEXT,
            work_auth TEXT,
            requires_visa_sponsorship BOOLEAN,
            phone TEXT,
            links_json JSONB,
            narrative_bank_json JSONB,
            custom_qa_overrides_json JSONB,
            completeness_score INTEGER NOT NULL DEFAULT 0,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )

    op.execute(
        """
        ALTER TABLE "JarvisTask"
            ADD COLUMN IF NOT EXISTS google_task_id TEXT UNIQUE,
            ADD COLUMN IF NOT EXISTS google_task_list_id TEXT,
            ADD COLUMN IF NOT EXISTS google_etag TEXT,
            ADD COLUMN IF NOT EXISTS google_updated_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'synced';
        """
    )

    op.execute(
        """
        ALTER TABLE "BrowserSession"
            ADD COLUMN IF NOT EXISTS provider_used TEXT,
            ADD COLUMN IF NOT EXISTS obsidian_note_path TEXT;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE "BrowserSession"
            DROP COLUMN IF EXISTS obsidian_note_path,
            DROP COLUMN IF EXISTS provider_used;
        """
    )
    op.execute(
        """
        ALTER TABLE "JarvisTask"
            DROP COLUMN IF EXISTS sync_status,
            DROP COLUMN IF EXISTS google_updated_at,
            DROP COLUMN IF EXISTS google_etag,
            DROP COLUMN IF EXISTS google_task_list_id,
            DROP COLUMN IF EXISTS google_task_id;
        """
    )
    op.execute('DROP TABLE IF EXISTS "CandidateApplyProfile";')
    op.execute('DROP TABLE IF EXISTS "LlmUsageDailySummary";')
    op.execute('DROP TABLE IF EXISTS "ObsidianNoteIndex";')

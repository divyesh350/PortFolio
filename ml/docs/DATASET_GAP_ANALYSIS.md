# Dataset Coverage & Gap Analysis

## Uploaded Seed Dataset Audit (`original_seed_train.jsonl` + `original_seed_eval.jsonl`)

- **Counts:** 88 training records + 14 held-out eval records (102 total).
- **Issues found:**
  1. **Illustrative / non-existent tool IDs:** Used `capability`/`action` (`career:search_jobs`, `calendar:list_events`, `email:list_unread`, `email:send_email`, `memory:retrieve`, `browser:open_page`, `system:check_status`, `finance:summarize`, `system:cancel_task`) instead of actual JARVIS tools (`life_os_read`, `propose_crud`, `workspace_read`, `workspace_propose`, `gmail_check_attention`, `gmail_propose_send`, `browser_open_or_apply`, `research`, `obsidian_*`).
  2. **Zero localized target replies:** All 27 Hindi/Hinglish/Roman-Gujarati prompts had English target replies, contradicting the system rule to match the user's language.
  3. **Low reply diversity:** 24 unique replies / 88 train (27.3%) and 6 unique replies / 14 eval (42.9%).
  4. **Missing trusted runtime context:** Tool failures (`HTTP 500`, `CAPTCHA_REQUIRED`), receipts (`SENT` + message ID), expired proposals, and disconnected connectors were phrased as user claims rather than `TRUSTED_RUNTIME_CONTEXT` / `UNTRUSTED_RETRIEVED_CONTENT`.
  5. **Missing scripts:** No Devanagari (`hi`) or Gujarati script (`gu`) examples.
  6. **Missing domains:** Zero examples of `propose_crud`, `obsidian_*`, `workspace_propose`, `skills`, `strategy`, multi-turn disambiguation, constraint amendments, ordinal comparisons, planning-only finance statements, tutoring zero-tool rule, or editable approvals.

## Fixes Applied (`corrected_seed.jsonl` + `unseen_eval_seed.jsonl` + `generated_starter.jsonl`)

- All 88 train + 14 unseen-eval records mapped to real backend agents, 13 real tool schemas, approval flags, and backend control actions (`seed_mapping_report.json`).
- 32 Hinglish / Roman Gujarati replies localized to match user language.
- 6 runtime status/receipt/failure/untrusted-content examples separated into explicit `TRUSTED_RUNTIME_CONTEXT` / `UNTRUSTED_RETRIEVED_CONTENT` system turns.
- Added 264 compositional starter records covering ALL 13 real tools, ALL 6 language codes (`en`, `hi`, `hinglish`, `gu`, `gu_roman`, `mixed`), multi-turn flows, prohibitions, error handling, prompt injection, and receipt grounding.

## Current Processed Corpus (`ml/datasets/processed/quality_report.json`)

- Raw input: `366` records → Valid unique: `358` (`0` rejected, `5` exact duplicates removed, `3` semantic duplicates removed).
- Splits (scenario-family grouped): `train=271`, `val=41`, `test=46` (14 unseen challenge), `smoke_train=150`.
- Leakage check: `passed=True` (zero family overlap, zero exact user-text overlap).
- Reply diversity: `312 / 358` (`87.15%`, up from `27.3%`).

## Remaining Gap to 20,000 Examples

- The current `358`-example corpus is a **validated smoke-test & starter dataset**, NOT yet a 20,000-example production SFT dataset.
- Expanding to ~20,000 high-diversity examples requires either:
  - Running `ml/scripts/generate_teacher_dataset.py` with a **terms-approved** teacher model (`--terms-approved`) whose license explicitly permits SFT/distillation, followed by human spot-review and `ml/scripts/run_dataset_pipeline.py`, OR
  - Incrementally adding sanitized real conversation scenarios (excluding credentials, cookies, and live personal details).
- Categories currently under-represented in the starter set (`agent_selection`, `multi_agent_delegation`, `parallel_sequential_planning`, `context_understanding`, `tool_result_interpretation`, `mixed` language) should be prioritized during 20k expansion.

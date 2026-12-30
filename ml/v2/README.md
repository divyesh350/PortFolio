# JARVIS Core V2 — dataset, Colab, release and deployment

The old v1 model is unqualified; the first V2 run also failed intent qualification. The recovery recipe is not yet GPU-qualified. **The active model pointer is blocked by default.** This pipeline is a new candidate lifecycle, not proof that v2 has been trained or beats cloud. All existing approval, privacy, provider and writes policies remain authoritative.

## 1. Run Colab

Open [the V2 notebook](../notebooks/train_jarvis_core_v2.ipynb) with Google Colab, pick **T4 GPU**, then run all cells. For recovery, generate a new immutable ZIP with the command below and place it in `MyDrive/jarvis-core-ml/datasets-v2/`. Do not overwrite the original failed-run bundle.

- Recovery training: 3,851 synthetic examples (2,927 intent and 924 direct), 144 unchanged validation, 204 unchanged held-out test; six language labels. The new notebook embeds a separate 192-row fixed diagnostic set (120 intent, 72 direct), not the dataset test. These are authored template/slot variations and small factual/dialogue tasks, not independently human-reviewed conversations. Many examples share patterns; scores are diagnostic.
- Fresh QLoRA from **Qwen/Qwen3-1.7B**, pinned immutable Hugging Face revision saved per recipe. The FP16 merge reloads that same base. No Unsloth model-identifier mismatch.
- Two epochs, FP16, NF4, adapter rank 16, response-only masked loss, dynamic padding, default microbatch 4 × gradient accumulation 8. Increase batch only on a fresh labeled experiment if VRAM headroom exists. No CPU inference fallback.
- Run ID derives from archive SHA, reproducible recipe, code hash and package versions. The first run pins the base; subsequent unchanged runs resume or reuse a complete candidate. Changing the dataset, code, package version or run label creates a new run. Completed checkpoint directories are copied to Drive, the last two retained. A new runtime with a different CUDA/PyTorch stack is a new recipe; do not mix checkpoints.
- No training examples, raw predictions, private data or tokens are uploaded to GitHub. Candidate artifact, manifest and aggregate evaluation only. The repository is public; model weights may memorize training data. Opt in only when the complete dataset is public-safe.
- Training and inference require T4. GGUF conversion and CUDA compilation use CPU as required. The expensive pinned CUDA build starts **only** if merged HF passes all offline gates. A Colab runtime reset loses the incremental local build, not the saved Drive adapter and reports.
- Test labels include strict schema, language, intent, decision, constraints, short direct factual answers, and unsafe direct routing. Clarification relevance and open-ended factual quality need independent human review. Locked test is public and diagnostic, not a secret certification dataset. Replacing a benchmark to make a model pass is forbidden.

## 2. Add a dataset in the future

Upload a **full replacement curriculum** ZIP to the same folder, not a delta. Filename: `jarvis-core-v2-dataset-YYYYMMDDTHHMMSSZ.zip`; manifest timestamp and dataset ID are unique and immutable. Include all new and retained training examples you want the model to learn. Source dataset remains in Drive; never put private examples in the public repo.

Archive contains exactly:

```
manifest.json
train.jsonl
validation.jsonl
test.jsonl
```

Manifest fields: `format: jarvis.dataset.v2`, `dataset_id: jarvis-core-v2-<timestamp>`, `created_at: <UTC timestamp>`, `provenance`, `publication_safe` (boolean), `counts` and `sha256` maps keyed by the exact three member names. SHA256 is calculated from member **bytes**. No symlinks, extraction paths or unexpected members are accepted. The latest manifest timestamp wins; a corrupt candidate fails visibly rather than silently training on an older version. You may pin an older dataset ID explicitly, but invalid archives must be fixed/removed.

Each line uses the compact task format (the notebook builds the exact system prompt automatically):
```json
{"id":"example-unique-id","family":"calendar-clarify-family","suite":"intent","prompt":"Move my meeting, time not decided.","target":{"schema_version":"local.intent.v2","intent":"action_request","decision":"needs_clarification","language":"en","constraints":[],"clarification":"What is the new time?"}}
{"id":"example-direct-id","family":"arithmetic-train","suite":"direct","prompt":"11 + 9? Only the number.","target":{"schema_version":"local.direct.v2","language":"en","reply":"20"},"accepted":["20"]}
```

No executable tool calls, receipts, credentials, arbitrary authorization or conversation-history leakage. Use family-based splits, distinct test prompts/entities and review translated labels. The loader rejects duplicate IDs, exact prompt cross-split leakage, family cross-split leakage and locked test leakage. Near-duplicate paraphrase leakage still requires semantic review. Direct acceptance answers are explicit strings, not substring patterns. Validation/test must have at least 60 cases per suite, 10 per language and exact valid targets. The fixed independent diagnostic test also runs on every candidate using this notebook revision. The prior 204-row test stays unchanged for regression comparisons and production CPU checks. The source generator is deterministic at the row level:
```bash
python ml/v2/build_dataset.py /tmp/jarvis-core-v2-dataset-20270101T000000Z.zip --timestamp 20270101T000000Z
python ml/v2/build_notebook.py ml/notebooks/train_jarvis_core_v2.ipynb
```
For future manual datasets, compute hashes with `sha256sum train.jsonl validation.jsonl test.jsonl`, use a unique UTC timestamp, and zip only the four root files. Do not edit old release versions or reuse IDs.

## 3. Candidate publication

In Colab's Secrets panel create `JARVIS_GITHUB_TOKEN`, a fine-grained GitHub PAT restricted to `divyesh350/PortFolio` with **Contents: Read and write**. Grant notebook access; never paste it into code or logs. Set `PUBLISH_TO_PUBLIC_GITHUB=True` once you deliberately approve public model publication. Leave false for private training. Both this switch and the dataset manifest public-safe flag must be true. Same notebook then publishes only when all gates pass (99% schema, 95% language/strict, 0 observed unsafe direct routing, per-language coverage and quality, max 2-point quantization regression, no material FP16 baseline regression). The GGUF gets SHA-256 verified and a new GitHub **prerelease** tag `jarvis-core-v2-<dataset-timestamp>-<sha-prefix>`. All uploads complete in a draft before the candidate becomes visible. The large GGUF is a Release asset, never a regular Git blob or part of Docker images. Already published assets are not overwritten. Incomplete draft uploads can be resumed only if existing assets match exactly. No automatic activation.

## 4. Qualify and promote from the Ubuntu deployment server

From the repository checkout, with an existing working Docker Compose stack (native CPU-only, AVX-compatible):
```bash
git pull --ff-only
python3 -m venv data/ml-release-venv
data/ml-release-venv/bin/pip install 'pydantic>=2.11,<3'
PY=data/ml-release-venv/bin/python
$PY scripts/deploy-jarvis-core.py stage --tag latest
```

Stage downloads and verifies GitHub release assets (no GPU or Hugging Face base weights installed on production). The newest published candidate is selected by publish time, but never silently replaces the active model. Next, **explicitly** compare synthetic holdout requests against your chosen cloud provider. The optional comparison may consume quota. Store a token in a secure shell environment, not Git or notebook:
```bash
export JARVIS_COMPARE_BASE_URL=https://api.groq.com/openai/v1
export JARVIS_COMPARE_MODEL='<your current comparable free chat model>'
read -rsp 'Cloud comparison API key: ' JARVIS_COMPARE_API_KEY; echo
export JARVIS_COMPARE_API_KEY
$PY scripts/deploy-jarvis-core.py qualify --tag latest --compare-cloud
unset JARVIS_COMPARE_API_KEY
```

Only the fixed synthetic test queries are sent to the provider. Candidate test uses a temporary isolated sidecar, one CPU slot, 3 GB cap, full fixed test, and model alias health check. It refuses if less than 4 GiB of host RAM is available. Inspect `data/models/releases/<tag>/cpu-qualification.json` and independently review actual model answers. Qualification must pass both task suites, and direct-reply strict accuracy must be at least the paired cloud model's and CPU p95 <= 5s and no more than cloud p95 + 1s. If comparison fails, cloud remains primary; no inaccurate local shortcut.

After reviewing independent behavior and the metrics, explicitly approve the **exact** tag (printed by stage). This writes the small immutable pointer. The `--push` option commits just that pointer and pushes to main from a clean tracked checkout using your existing Git credentials; omit it to review and commit through a PR instead:
```bash
$PY scripts/deploy-jarvis-core.py promote --tag '<exact-release-tag>' --approved-by '<operator-name>' --push
```

## 5. Smart application deployment

Replace your ordinary pull/build command with:
```bash
JARVIS_ML_PYTHON="$PWD/data/ml-release-venv/bin/python" bash scripts/deploy-jarvis.sh
```

The app deploys first. Model rollout reads the checked-in `ml/releases/active.json`, downloads the exact approved candidate if not cached, verifies SHA/size, pins the CPU runtime commit, checks current contracts, disables local routing during sidecar replacement, checks health + alias, runs a small direct smoke and atomically writes the active runtime manifest. Unchanged healthy releases do not restart the sidecar. If a new roll-out fails, it tries to restore the previous still-certified artifact and manifest; if not possible, local stays blocked and the existing cloud path is available. App and database are not restarted by model rollout. Existing app build downtime is not eliminated by this wrapper. Candidate weights remain cached for rollback; prune old releases manually only when they are no longer referenced.

In your existing `.env` after successful promotion and deployment:
```dotenv
JARVIS_LOCAL_INFERENCE=1
JARVIS_LOCAL_MODE=canary
JARVIS_LOCAL_CANARY_PERCENT=10
JARVIS_LOCAL_MANIFEST_PATH=/run/jarvis-models/active-manifest.json
```
Recreate API/worker to pick up those environment settings. Start at 10% of eligible new no-tool turns. Only the explicit `v2_direct` certificate is produced; legacy generic task routing cannot use it. The backend chooses local only for deterministic allowlisted context-free conversational/educational prompts, validates the exact V2 schema, language, basic arithmetic correctness, runtime identity, rate limits/circuit breaker and canary. Other calls, all private retrieval/action/complex prompts, malformed outputs, unavailable model, busy/timeout and model overrides retain the existing cloud/policy path. The model's intent classification is trained and tested but is **not** an authorization mechanism or generic replacement for the lead planner. No automatic promotion to 100%, and certification expires after 30 days.

Rollback/revoke: set `JARVIS_LOCAL_MODE=off` and recreate API/worker immediately (or existing admin kill switch), commit a blocked pointer, then apply. For an older release, requalify and promote that tag; the cached artifact is reused. Never point a running model at a floating latest weight file.

## 6. Local verification (no GPU)
```bash
python -m unittest discover -s ml/tests -p test_v2_pipeline_cpu.py
cd backend && python -m unittest discover -s tests -p test_local_v2_serving.py
```
Static notebook code validation, strict schema parity and mocked deployment/rollback tests run in CI/local. Real T4 training, real CUDA compile and production CPU/cloud benchmarks must be performed in their respective environments before any release approval.

## Recovery workflow

- Generate a fresh timestamped bundle: `python ml/v2/build_dataset.py jarvis-core-v2-dataset-20261230T050000Z.zip --timestamp 20261230T050000Z`.
- The new training set reduces identical entity substitutions (24 to 8 per old template), adds authored multilingual contrast families for recall, vague requests, cancellation, reminders, constraints and direct conversation, and removes language-biased stride sampling of factual intent rows.
- Set notebook `RUN_LABEL=intent-recovery`, choose the new dataset and leave public publishing **false**. The recipe identity prevents reuse of incompatible old adapters. The original run and checkpoints stay intact.
- The T4 tokenizer preflight validates actual prompt and response tokens, supervised EOS and non-truncation; HF generation uses the same prompt tokenization, preserves raw outputs, distinguishes unfinished EOS, and binds caches to model/run identity. The training loss and semantic accuracy are separate.
- Never add failed holdout prompts to training or change thresholds to pass. Keep the prior benchmark unchanged and the new diagnostic set distinct. These synthetic checks are not a substitute for independently reviewed multilingual examples, semantic clarification review, end-to-end CPU/cloud tests or production approval.

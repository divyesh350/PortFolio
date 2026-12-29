# Google Colab Guide — JARVIS Core V2 Evaluation & Optional QLoRA Retraining

> **Important:** No model training was executed locally. Follow this guide in **Google Colab (T4 GPU)** using your existing `jarvis-core-ml` Drive folder **without overwriting** `JARVIS-Core-v1-Q4_K_M.gguf` or your original holdout split.

## Step 1 — Upload or Clone the Updated Branch

1. Push `feat/jarvis-v2-completion` to GitHub (or zip the `ml/` folder and upload to Drive under `jarvis-core-ml/repo/`).
2. Open Google Colab → **Runtime → Change runtime type → T4 GPU**.
3. Mount Google Drive:

```python
from google.colab import drive
drive.mount("/content/drive")
```

4. Clone the updated branch and install ML deps:

```bash
git clone -b feat/jarvis-v2-completion https://github.com/divyesh350/PortFolio.git /content/PortFolio
cd /content/PortFolio
pip install -q -r ml/requirements.txt httpx pydantic
```

_(If uploading a zip instead of cloning, unzip into `/content/PortFolio`.)_

## Step 2 — Verify Existing `v1` GGUF Integrity (Do NOT Overwrite)

```bash
GGUF="/content/drive/MyDrive/jarvis-core-ml/exports/gguf/JARVIS-Core-v1-Q4_K_M.gguf"
sha256sum "$GGUF"
# Must match EXACTLY:
# 29e43089dde8a08b78e91b8a0323b3058ad63a1208552ae20342001f887709ab
```

## Step 3 — Run V2 Evaluation First (4-Way Comparison Before Any Retraining)

Evaluate on your fresh **held-out** V2 JSONL suite (never train on holdout):

```bash
cd /content/PortFolio

# 1) Base Qwen3-1.7B unmodified
python -m ml.evaluation.evaluate \
  --eval-file ml/datasets/evaluation/eval_suite.jsonl \
  --mode hf \
  --model-name qwen3-1.7b-base \
  --model-path Qwen/Qwen3-1.7B \
  --contract local.intent.v2 \
  --output-json /content/drive/MyDrive/jarvis-core-ml/reports/v2_base_intent.json

# 2) Existing v1 LoRA adapter on pinned base
python -m ml.evaluation.evaluate \
  --eval-file ml/datasets/evaluation/eval_suite.jsonl \
  --mode hf \
  --model-name jarvis-core-v1-adapter \
  --model-path Qwen/Qwen3-1.7B \
  --adapter-dir /content/drive/MyDrive/jarvis-core-ml/final_lora_adapter \
  --contract local.intent.v2 \
  --output-json /content/drive/MyDrive/jarvis-core-ml/reports/v2_adapter_intent.json

# 3) Real eligible cloud baseline (requires free-tier API key in Colab Secrets)
python -m ml.evaluation.evaluate \
  --eval-file ml/datasets/evaluation/eval_suite.jsonl \
  --mode cloud_router \
  --model-name cloud-free-baseline \
  --contract local.intent.v2 \
  --output-json /content/drive/MyDrive/jarvis-core-ml/reports/v2_cloud_intent.json
```

If `v1` already passes a certified slice with the compact V2 contract, **do not retrain** for that slice.

## Step 4 — Expand Dataset & Run Reproducible QLoRA Training (Only If Step 3 Shows Gaps)

1. Confirm V2 manifest is up to date:
   ```bash
   python -m pytest ml/tests
   ```
2. Open `ml/notebooks/train_jarvis_core.ipynb` in Colab (**File → Upload notebook** from this repo).
3. Save new outputs under a **versioned** directory (e.g. `jarvis-core-ml/v2_run_YYYYMMDD/`) so `v1` stays untouched.
4. Keep baseline QLoRA config first: rank `16`, alpha `32`, NF4, FP16 T4, assistant-only masking, `enable_thinking=False`, learning rate `1e-4` to `2e-4`, early stopping on validation loss.
5. Export **new** `JARVIS-Core-v2-Q4_K_M.gguf` + `.sha256` sidecar + model card.
6. Re-run Step 3 against `JARVIS-Core-v2-Q4_K_M.gguf` and save immutable report JSONs.

## Step 5 — Register & Qualify Only If All Gates Pass

Back on the repo/staging host (only after reviewing actual report JSONs and CPU benchmark):

- Copy `JARVIS-Core-v2-Q4_K_M.gguf` into `./data/models/` and verify `sha256sum -c`.
- Run `python -m ml.inference.benchmark_cpu --base-url http://127.0.0.1:8080/v1 --model-name jarvis-core-v2 --contract local.intent.v2 --iterations 13 --output-json /tmp/cpu_bench_v2.json`.
- Use `ModelRegistry.promote_profile(...)` with `approved_by="divyesh"` to write `active-manifest.json` atomically.
- Roll out **Shadow → Canary (`JARVIS_LOCAL_CANARY_PERCENT=5`) → Active** one certified profile at a time.
- Keep `JARVIS_LOCAL_INFERENCE=0` / `JARVIS_LOCAL_MODE=off` until you explicitly approve.

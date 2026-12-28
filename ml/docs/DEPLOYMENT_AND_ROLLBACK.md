# JARVIS Core — Deployment, Benchmarking & Rollback Runbook

Target server: Ubuntu, 12 vCPU Intel Xeon E5-2665 @ 2.40 GHz (**AVX only — no AVX2/AVX-512**), 11.66 GiB RAM (~8.5 GiB free), 4 GiB swap, ~51 GB free disk, running JARVIS, Fresh Pallet, and Mezudion CRM.

> ⚠️ Do **not** install `Qwen/Qwen3-1.7B` base weights on the production server. Deploy **only** the single quantized `JARVIS-Core-v1-Q4_K_M.gguf` artifact after passing Colab evaluation gates and receiving explicit approval.

## 1. Pre-Deployment Checklist

1. Confirm Colab evaluation report (`eval_comparison.md`) shows `Promotion Gate: ✅ PASS`.
2. Confirm server CPU flags match AVX-only build:
   ```bash
   lscpu | grep -i flags | tr ' ' '\n' | grep -E '^(avx|avx2|avx512)'
   free -h && df -h /
   ```
3. Confirm at least 4 GiB free RAM (JARVIS Core container is hard-capped at `3g` RAM / `4.0` vCPUs).

## 2. Download & Verify Final Artifact (Only After Approval)

```bash
mkdir -p ./data/models
# Download JARVIS-Core-v1-Q4_K_M.gguf + JARVIS-Core-v1-Q4_K_M.gguf.sha256 + manifest.json
# from your private Hugging Face repo or Google Drive into ./data/models/
cd ./data/models
sha256sum -c JARVIS-Core-v1-Q4_K_M.gguf.sha256
```

Do **not** proceed if `sha256sum` fails.

## 3. Build AVX-Only Sidecar & Start (Without Touching Existing Services)

```bash
docker compose -f docker-compose.yml -f ml/inference/docker-compose.jarvis-core.yml \
  --profile local-llm build jarvis-core

docker compose -f docker-compose.yml -f ml/inference/docker-compose.jarvis-core.yml \
  --profile local-llm up -d jarvis-core
```

Verify health and memory usage (internal network only, no public port published):

```bash
docker exec jarvis-core curl -fsS http://127.0.0.1:8080/health
docker stats --no-stream jarvis-core
```

## 4. Benchmark Before Enabling Traffic

```bash
docker exec jarvis-api python -c \
  "import httpx; print(httpx.get('http://jarvis-core:8080/health', timeout=3).status_code)"
```

Run `ml/inference/benchmark_cpu.py` against the internal endpoint (or from a temporary container on `jarvis-network`). Verify:

- `valid_json_rate >= 0.95`
- Peak RSS stays comfortably under `3.0 GiB`
- Fresh Pallet, Mezudion CRM, and JARVIS API remain healthy.

## 5. Enable Local Provider in JARVIS Backend (Opt-In Env Vars)

Add to `.env` **only after** benchmark approval (do not restart prod without approval):

```bash
JARVIS_LOCAL_INFERENCE=1
JARVIS_LOCAL_BASE_URL=http://jarvis-core:8080/v1
JARVIS_LOCAL_MODEL_ID=jarvis-core-v1
JARVIS_LOCAL_MAX_CONCURRENT=1
JARVIS_LOCAL_TIMEOUT_S=15
JARVIS_LOCAL_QUEUE_TIMEOUT_S=0.25
# Include `local` only after approving internal prompt routing:
JARVIS_TRUSTED_PRIVATE_PROVIDERS=local,<existing_providers>
```

## 6. Instant Rollback

To immediately route 100% of traffic back to existing cloud providers:

1. Set `JARVIS_LOCAL_INFERENCE=0` (or remove it) in `.env`.
2. Restart only `api` (with approval) OR stop the optional sidecar:
   ```bash
   docker compose -f docker-compose.yml -f ml/inference/docker-compose.jarvis-core.yml \
     --profile local-llm stop jarvis-core
   ```
3. To roll back model weights from `v2` → `v1`, update `JARVIS_LOCAL_MODEL_FILE=JARVIS-Core-v1-Q4_K_M.gguf` and recreate only `jarvis-core`. Verify checksum via `sha256sum -c`.

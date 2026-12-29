# JARVIS Core (`ml/`)

**New recommended path:** [JARVIS Core V2 training and smart deployment](v2/README.md), [reusable T4 notebook](notebooks/train_jarvis_core_v2.ipynb), and [seed dataset](datasets/v2/jarvis-core-v2-dataset-20261229T123000Z.zip). The v1 documentation below is retained for historical compatibility; v1 is not currently qualified for production routing.

Production-oriented training, evaluation, quantization, registry, and CPU inference pipeline for **JARVIS Core** (`Qwen/Qwen3-1.7B` QLoRA → `JARVIS-Core-v1-Q4_K_M.gguf`).

## Quick Structure

```text
ml/
├── configs/           # model_config.yaml, dataset_config.yaml, extracted tool_schemas.json
├── datasets/
│   ├── seed/          # original backup, corrected_seed.jsonl, unseen_eval_seed.jsonl, mapping report
│   ├── processed/     # train.jsonl, val.jsonl, test.jsonl, smoke_train.jsonl, quality_report.json
│   └── evaluation/    # eval_suite.jsonl
├── teacher/           # schema, validators, scenario-family splitter, terms-guarded generator
├── training/          # QLoRA trainer, assistant-only loss masking, checkpoint utils, LoRA merge
├── evaluation/        # 13-metric evaluator & safety promotion gate
├── quantization/      # GGUF conversion, Q4_K_M quantization, SHA-256, manifest & model card
├── inference/         # AVX-only llama.cpp Dockerfile, internal-only compose sidecar, CPU benchmark
├── model_registry/    # version registry, promote/rollback, approval-gated private HF upload
├── notebooks/         # train_jarvis_core.ipynb (21-section Google Colab notebook)
├── scripts/           # schema extractor, seed corrector, dataset pipeline, notebook builder/validator
├── tests/             # CPU-only pytest suite
└── docs/              # codebase analysis, gap analysis, deployment/rollback, tracker
```

## CPU-Only Commands

```bash
backend/.venv/bin/python ml/scripts/extract_tool_schemas.py
backend/.venv/bin/python ml/scripts/build_seed_dataset.py
backend/.venv/bin/python ml/scripts/generate_teacher_dataset.py --target 350
backend/.venv/bin/python ml/scripts/run_dataset_pipeline.py
backend/.venv/bin/python ml/scripts/validate_notebook.py
backend/.venv/bin/pytest ml/tests
```

## Safety & Production Rules

- Base model is locked exclusively to `Qwen/Qwen3-1.7B` (trained on Colab, never installed on prod).
- Only the final `JARVIS-Core-v1-Q4_K_M.gguf` artifact runs on the Ubuntu server via an AVX-only `llama.cpp` container (3 GB RAM, 4 vCPUs, ctx 2048, concurrency 1, internal network only).
- Local provider defaults **OFF** (`JARVIS_LOCAL_INFERENCE=1` required) and never authorizes writes.
- External teacher API calls require explicit `--terms-approved`; HF uploads require `APPROVE_UPLOAD=True`.

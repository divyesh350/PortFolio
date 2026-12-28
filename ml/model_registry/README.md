# Model Registry

Tracks JARVIS Core artifact versions, SHA-256 checksums, manifests, and atomic active/rollback pointers.
Large binaries (`*.gguf`, `*.safetensors`, `*.bin`) are excluded from Git via root `.gitignore`.
Use `ml/model_registry/registry.py` for checksum verification, promotion gating, rollback, and approval-gated private Hugging Face uploads.

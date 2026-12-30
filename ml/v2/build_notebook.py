"""Build a self-contained Colab notebook from the checked-in pipeline."""

from __future__ import annotations
import argparse
import base64
import hashlib
import json
import zlib
from pathlib import Path

from build_dataset import locked_holdout

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def source(path):
    return path.read_text(encoding="utf-8")


def cell(text, code=False, form=False):
    c = {
        "cell_type": "code" if code else "markdown",
        "metadata": {},
        "source": text.splitlines(keepends=True),
    }
    if code:
        c.update(execution_count=None, outputs=[])
        compile(text, "notebook-cell", "exec")
        if form:
            c["metadata"]["cellView"] = "form"
    return c


def create(path):
    modules = {
        "contracts.py": source(ROOT / "backend/app/services/local_v2_contracts.py"),
        "dataset.py": source(HERE / "dataset.py"),
        "pipeline.py": source(HERE / "pipeline.py"),
    }
    payload = {"modules": modules, "locked_test": locked_holdout()}
    raw = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode()
    h = hashlib.sha256(raw).hexdigest()
    compressed = base64.b64encode(zlib.compress(raw, 9)).decode()
    cells = [
        cell("""# JARVIS Core V2 — reusable T4 training → model release

**Run on NVIDIA Tesla T4 only.** This notebook never executes JARVIS tools and never automatically changes your production model. It trains a fresh, pinned Qwen3-1.7B QLoRA adapter.

1. Select **Runtime → Change runtime type → T4 GPU**.
2. Your initial dataset is in `MyDrive/jarvis-core-ml/datasets-v2/`. Future uploads use the same folder: `jarvis-core-v2-dataset-YYYYMMDDTHHMMSSZ.zip`. Each ZIP needs manifest + train, validation and test JSONL (see repo docs).
3. Configure cell 1. **Run all**. The notebook picks the newest valid manifest timestamp and resumes the matching run in Drive. A new dataset gets a new immutable run. Use the recovery dataset ZIP, not the failed run snapshot.
4. GitHub release is optional until you add the Colab secret `JARVIS_GITHUB_TOKEN` and enable public publishing. Your repository is **public**; weights trained on private data must not be published.
5. If HF quality fails, the notebook stops before expensive CUDA compilation. A successful GGUF candidate is still **not production certified**.

Progress and reports: `MyDrive/jarvis-core-ml/runs-v2/<dataset-id>-<recipe-hash>/`. No v1 artifacts are overwritten. Compilation/quantization use CPU as required; model training and inference must run on T4. Training may take hours depending on Colab allocation; checkpoints are saved every 50 optimizer steps.
"""),
        cell(
            """# @title 1. Configuration
DRIVE_ROOT = "/content/drive/MyDrive/jarvis-core-ml" # @param {type:"string"}
DATASET_ID_OVERRIDE = "" # @param {type:"string"}
RUN_LABEL = "intent-recovery" # @param {type:"string"}
EPOCHS = 2 # @param {type:"integer"}
TRAIN_BATCH = 4 # @param {type:"integer"}
GRAD_ACCUM = 8 # @param {type:"integer"}
MAX_SEQ = 1024 # @param {type:"integer"}
GPU_EVAL_BATCH = 24 # @param {type:"integer"}
PUBLISH_TO_PUBLIC_GITHUB = False # @param {type:"boolean"}
# Same dataset + recipe = resume. Change RUN_LABEL only for an intentional new experiment.
# Do not put your token in a code cell. Use Colab's Secrets panel.
assert 1 <= EPOCHS <= 4 and 1 <= TRAIN_BATCH <= 16 and 1 <= GRAD_ACCUM <= 32
assert 512 <= MAX_SEQ <= 2048 and 1 <= GPU_EVAL_BATCH <= 48
""",
            True,
            True,
        ),
        cell(
            "## 2. Check the T4, mount Drive, and install the pinned training stack\nThe existing Colab PyTorch CUDA installation is retained. Start from a fresh runtime if you previously imported an incompatible Transformers version."
        ),
        cell(
            """# @title 2. T4 and setup
import torch, subprocess, sys, os, shutil
from pathlib import Path
assert torch.cuda.is_available() and "T4" in torch.cuda.get_device_name(0) and torch.cuda.get_device_capability(0)==(7,5), "Select a Tesla T4 GPU runtime."
print(torch.cuda.get_device_name(0), round(torch.cuda.get_device_properties(0).total_memory/2**30,1), "GiB")
from google.colab import drive
drive.mount("/content/drive")
assert Path(DRIVE_ROOT).is_dir(), "Expected Drive folder missing."
assert shutil.disk_usage("/content").free >= 15*1024**3, "Need at least 15 GiB free Colab disk."
packages=["transformers==4.57.3","peft==0.18.0","accelerate==1.12.0","bitsandbytes==0.48.2","datasets==4.4.1","huggingface_hub>=0.34,<1.0","sentencepiece","protobuf","requests","pydantic>=2.11,<3"]
subprocess.check_call([sys.executable,"-m","pip","install","-q",*packages])
print("Dependencies installed. If imports conflict, restart session, then Run all.")
""",
            True,
            True,
        ),
        cell(
            "## 3. Load the versioned dataset and resume or start a run\nThe self-contained pipeline is embedded below — no Git clone or personal token needed for training."
        ),
        cell(
            f'''# @title 3. Load embedded pipeline and latest dataset
import base64,zlib,json,hashlib
CACHE=Path("/content/jarvis-core-v2")
CODE=CACHE/"code";CODE.mkdir(parents=True,exist_ok=True)
BUNDLE="{compressed}"
raw=zlib.decompress(base64.b64decode(BUNDLE))
assert hashlib.sha256(raw).hexdigest()=="{h}", "Embedded pipeline integrity failure"
payload=json.loads(raw)
for name,content in payload["modules"].items():
    (CODE/name).write_text(content,encoding="utf-8")
sys.path.insert(0,str(CODE))
# Avoid stale imports when re-running the notebook after a code change.
for module in ("pipeline", "dataset", "contracts"):
    sys.modules.pop(module, None)
import pipeline as pipe
pipe.check_t4()
ctx=pipe.prepare(DRIVE_ROOT,CACHE,payload["locked_test"],"{h}",
                 overrides={{"epochs":EPOCHS,"batch":TRAIN_BATCH,"accum":GRAD_ACCUM,
                            "max_seq":MAX_SEQ,"eval_batch":GPU_EVAL_BATCH}},
                 dataset_id=DATASET_ID_OVERRIDE.strip() or None,run_label=RUN_LABEL)
candidate=pipe.reuse_candidate(ctx)
print("Run folder:",ctx["run"])
''',
            True,
            True,
        ),
        cell(
            "## 4. Train on T4 (FP16 QLoRA)\nResponse-only loss, dynamic padding, gradient accumulation, checkpoint recovery, low-memory optimizer. An already completed adapter is reused."
        ),
        cell(
            """# @title 4. Train or resume
adapter=None
if candidate is None:
    adapter=pipe.train(ctx)
else:
    print("Already qualified; no further training.")
""",
            True,
            True,
        ),
        cell(
            "## 5. Evaluate the pinned original model and fine-tuned merged model\nValidation, current dataset test and a distinct fixed diagnostic holdout. Raw completions and EOS status are saved. Every required field must validate; incorrect/missing/truncated responses fail. No dataset-test examples are used for gradient updates. A format or quality failure blocks conversion."
        ),
        cell(
            """# @title 5. Evaluate and merge
hf_report=None
merged=None
if candidate is None:
    hf_report,merged=pipe.merge_and_evaluate(ctx,adapter)
    print(json.dumps(hf_report["merged"],indent=2))
else:
    print("Completed qualification reused.")
""",
            True,
            True,
        ),
        cell(
            "## 6. Only if HF qualifies: export exact GGUF and test CUDA runtime\nThe pinned llama.cpp build runs **only after model quality passes**. CUDA compilation may take 20–60+ minutes on limited Colab CPUs; progress is streamed, and incremental build is reused within the runtime. No artificial 20-minute timeout. The exact GGUF must pass full GPU offload and the same chat-completion tests."
        ),
        cell(
            """# @title 6. GGUF export and verification
gguf_report=None
if candidate is None and merged is not None:
    gguf,server=pipe.build_gguf(ctx,merged)
    gguf_report=pipe.evaluate_gguf(ctx,gguf,server)
    pipe.write_json(ctx["run"]/"gguf-evaluation.json",gguf_report)
    if gguf_report["passed"]:
        candidate=pipe.finalize(ctx,gguf,hf_report,gguf_report)
    else:
        print("GGUF QUALITY BLOCKED:",gguf_report["reasons"])
elif candidate is None:
    print("SKIPPED: HF model did not meet the release quality gate.")
else:
    print("Completed candidate already saved to Drive.")
""",
            True,
            True,
        ),
        cell(
            "## 7. Optional GitHub candidate release\nLarge GGUF files are Release assets, not regular Git commits. Only offline-qualified candidates are published. Colab Secrets → add `JARVIS_GITHUB_TOKEN` (fine-grained PAT, repository Contents read/write). Enable notebook access to the secret and set cell 1 public publishing to true **only for datasets cleared for public model publication**."
        ),
        cell(
            """# @title 7. Publish candidate (opt-in)
if candidate and PUBLISH_TO_PUBLIC_GITHUB:
    from google.colab import userdata
    token=userdata.get("JARVIS_GITHUB_TOKEN")
    try:
        release_url=pipe.publish(ctx,candidate[0],candidate[1],token,consent=True)
    finally:
        del token
elif candidate:
    print("Qualified artifact saved to Drive. Public release not enabled.")
else:
    print("No qualified artifact: nothing will be published.")
""",
            True,
            True,
        ),
        cell(
            "## 8. Final status\nA production approval requires CPU qualification, paired cloud quality/latency comparison, operator approval, and a repository active pointer. See `ml/v2/README.md`. This notebook never overwrites the running model."
        ),
        cell(
            """# @title 8. Final status
if candidate:
    print("OFFLINE QUALIFIED — NOT PRODUCTION CERTIFIED")
    print("Release tag:",candidate[0]["release_tag"])
    print("Drive GGUF:",candidate[1])
else:
    print("BLOCKED — no public release or production changes")
    if hf_report and not hf_report["merged"]["passed"]:print(*hf_report["merged"]["reasons"],sep="\\n")
    if gguf_report and not gguf_report["passed"]:print(*gguf_report["reasons"],sep="\\n")
print("Reports and checkpoints:",ctx["run"])
""",
            True,
            True,
        ),
    ]
    nb = {
        "cells": cells,
        "metadata": {
            "accelerator": "GPU",
            "colab": {"gpuType": "T4", "provenance": []},
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python", "version": "3"},
        },
        "nbformat": 4,
        "nbformat_minor": 4,
    }
    path.write_text(json.dumps(nb, ensure_ascii=False, indent=1), encoding="utf-8")
    print("Notebook written", path, "cells", len(cells), "source hash", h)


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("output", type=Path)
    create(a.parse_args().output)

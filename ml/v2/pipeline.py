"""T4-only reusable Colab training and qualification pipeline.
All secrets stay in memory. No external teacher calls; release publication is opt-in.
"""

from __future__ import annotations
import gc
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

from contracts import (
    BASE_MODEL,
    LLAMA_REF,
    LLAMA_COMMIT,
    PROMPTS,
    MODELS,
    canonical,
    digest,
    messages,
    schema_hash,
    summarize,
    gate,
)
from dataset import choose_latest, load_bundle, sha_file, write_json

REPO = "divyesh350/PortFolio"
DEFAULTS = {
    "epochs": 2,
    "batch": 4,
    "accum": 8,
    "lr": 1e-4,
    "max_seq": 1024,
    "seed": 412,
    "lora_rank": 16,
    "save_steps": 50,
    "eval_batch": 24,
}
# Versions from a deliberately fixed Transformers/PEFT stack, not a floating Unsloth stack.
PACKAGES = [
    "transformers==4.57.3",
    "peft==0.18.0",
    "accelerate==1.12.0",
    "bitsandbytes==0.48.2",
    "datasets==4.4.1",
    "huggingface_hub>=0.34,<1.0",
    "sentencepiece",
    "protobuf",
    "requests",
    "pydantic>=2.11,<3",
]


def check_t4():
    import torch

    if (
        not torch.cuda.is_available()
        or "T4" not in torch.cuda.get_device_name(0)
        or torch.cuda.get_device_capability(0) != (7, 5)
    ):
        raise RuntimeError(
            "Select Runtime → Change runtime type → T4 GPU. No CPU fallback."
        )
    if torch.cuda.device_count() < 1:
        raise RuntimeError("GPU missing")
    print(
        f"GPU: {torch.cuda.get_device_name(0)} | {torch.cuda.get_device_properties(0).total_memory / 2**30:.1f} GiB | torch {torch.__version__}"
    )
    # Turing's tensor cores support FP16, not native BF16. SDPA picks supported kernels.
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cuda.enable_flash_sdp(False)
    torch.manual_seed(DEFAULTS["seed"])
    return torch


def clean():
    import torch

    gc.collect()
    torch.cuda.empty_cache()


def sync_dir(src: Path, dst: Path):
    """Complete directory then rename; partial checkpoints ignored after interruption."""
    src = Path(src)
    dst = Path(dst)
    if (dst / "_COMPLETE").is_file():
        return
    temp = dst.with_name(dst.name + ".partial")
    if temp.exists():
        shutil.rmtree(temp)
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, temp)
    (temp / "_COMPLETE").write_text("ok\n")
    temp.rename(dst)


def package_versions():
    import importlib.metadata as md

    return {
        x: md.version(x)
        for x in (
            "torch",
            "transformers",
            "peft",
            "accelerate",
            "bitsandbytes",
            "datasets",
            "huggingface-hub",
            "pydantic",
        )
    }


def prepare(
    drive_root,
    cache,
    locked,
    code_hash,
    overrides=None,
    dataset_id=None,
    run_label="default",
):
    from huggingface_hub import model_info

    config = dict(DEFAULTS, **(overrides or {}))
    # Exact settings + data bytes + code identity; new upload automatically gets new run.
    root = Path(drive_root)
    cache = Path(cache)
    zip_path, manifest = choose_latest(root / "datasets-v2", dataset_id)
    cache.mkdir(parents=True, exist_ok=True)
    zip_hash = sha_file(zip_path)
    local = cache / f"{zip_hash}.zip"
    if not local.exists() or sha_file(local) != zip_hash:
        shutil.copyfile(zip_path, local)
    if sha_file(local) != zip_hash:
        raise RuntimeError("Drive dataset changed during copy")
    manifest, splits = load_bundle(local, locked)
    if not run_label or not run_label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("invalid run label")
    recipe = {
        "dataset_sha256": zip_hash,
        "config": config,
        "code_sha256": code_hash,
        "packages": package_versions(),
        "run_label": run_label,
    }
    key = digest(recipe)[:20]
    run = root / "runs-v2" / f"{manifest['dataset_id']}-{key}"
    run.mkdir(parents=True, exist_ok=True)
    local_run = cache / "runs" / run.name
    local_run.mkdir(parents=True, exist_ok=True)
    identity_path = run / "identity.json"
    if identity_path.exists():
        identity = json.loads(identity_path.read_text())
        if identity.get("recipe") != recipe:
            raise RuntimeError("run identity mismatch")
    else:
        base_revision = model_info(BASE_MODEL).sha
        if not isinstance(base_revision, str) or len(base_revision) != 40:
            raise RuntimeError("base revision not resolved")
        identity = {
            "recipe": recipe,
            "base": BASE_MODEL,
            "base_revision": base_revision,
            "dataset": manifest,
            "schema_hashes": {s: schema_hash(c) for s, c in MODELS.items()},
            "prompt_hashes": {s: digest(p) for s, p in PROMPTS.items()},
        }
        write_json(identity_path, identity)
    print("Dataset:", manifest["dataset_id"], manifest["counts"])
    print("Run:", run, "\nBase revision:", identity["base_revision"])
    # Snapshot the exact dataset, including every future version's reference.
    saved = run / "dataset.zip"
    if not saved.exists() or sha_file(saved) != zip_hash:
        partial = saved.with_suffix(".partial")
        shutil.copyfile(local, partial)
        if sha_file(partial) != zip_hash:
            raise RuntimeError("saved dataset hash mismatch")
        partial.replace(saved)
    return {
        "run": run,
        "local": local_run,
        "root": root,
        "config": config,
        "identity": identity,
        "splits": splits,
        "locked": locked,
    }


def tokenizer(ctx):
    from transformers import AutoTokenizer

    tok = AutoTokenizer.from_pretrained(
        BASE_MODEL, revision=ctx["identity"]["base_revision"], trust_remote_code=False
    )
    if not tok.chat_template or tok.eos_token_id is None:
        raise RuntimeError("missing tokenizer template/EOS")
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    return tok


def prompt_ids(tok, row):
    """Single tokenization path used in training and evaluation."""
    return list(tok.apply_chat_template(
        messages(row), tokenize=True, add_generation_prompt=True, enable_thinking=False
    ))


def encode_row(tok, row, max_seq):
    prefix = prompt_ids(tok, row)
    # The exact inference prefix, followed by only the assistant content and EOS.
    answer = tok.encode(canonical(row["target"]), add_special_tokens=False) + [
        tok.eos_token_id
    ]
    ids = list(prefix) + answer
    if len(ids) > max_seq:
        raise ValueError(
            f"row {row['id']} length {len(ids)} exceeds configured limit; never truncate labels"
        )
    return {
        "input_ids": ids,
        "attention_mask": [1] * len(ids),
        "labels": [-100] * len(prefix) + answer,
    }


def token_preflight(tok, splits, locked, max_seq):
    """Validate actual tokenizer and response-only supervision before GPU model load."""
    report = {}
    for name, rows in {**splits, "locked": locked}.items():
        lengths, answers = [], []
        for row in rows:
            prefix = prompt_ids(tok, row)
            encoded = encode_row(tok, row, max_seq)
            labels = encoded["labels"]
            if not prefix or labels[:len(prefix)] != [-100] * len(prefix):
                raise ValueError("invalid prompt masking")
            answer = labels[len(prefix):]
            if answer[-1] != tok.eos_token_id or len(answer) < 2:
                raise ValueError("missing supervised answer/EOS")
            if answer != encoded["input_ids"][len(prefix):]:
                raise ValueError("label/input mismatch")
            if tok.decode(answer[:-1], skip_special_tokens=False) != canonical(row["target"]):
                raise ValueError(f"target token roundtrip failed: {row['id']}")
            lengths.append(len(encoded["input_ids"]))
            answers.append(len(answer))
        report[name] = {"count": len(rows), "max_sequence": max(lengths),
                        "max_answer_tokens": max(answers),
                        "min_answer_tokens": min(answers)}
    return report


def train(ctx):
    torch = check_t4()
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import (
        AutoModelForCausalLM,
        BitsAndBytesConfig,
        Trainer,
        TrainerCallback,
        TrainingArguments,
    )

    run, local, cfg = ctx["run"], ctx["local"], ctx["config"]
    adapter = run / "adapter"
    if (adapter / "_COMPLETE").is_file():
        meta = run / "adapter-integrity.json"
        actual = sha_file(adapter / "adapter_model.safetensors")
        if not meta.exists():
            raise RuntimeError(
                "adapter integrity record missing; choose a new RUN_LABEL rather than trusting unknown weights"
            )
        if json.loads(meta.read_text()).get("sha256") != actual:
            raise RuntimeError("adapter checksum mismatch")
        print("Completed adapter already saved; skipping training.")
        return adapter
    tok = tokenizer(ctx)
    tok.padding_side = "right"
    write_json(run / "tokenization-preflight.json",
               token_preflight(tok, ctx["splits"], ctx["locked"], cfg["max_seq"]))
    data = {
        k: Dataset.from_list(
            [encode_row(tok, r, cfg["max_seq"]) for r in ctx["splits"][k]]
        )
        for k in ("train.jsonl", "validation.jsonl")
    }
    qconfig = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )
    model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        revision=ctx["identity"]["base_revision"],
        quantization_config=qconfig,
        device_map={"": 0},
        dtype=torch.float16,
        attn_implementation="sdpa",
        trust_remote_code=False,
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(
        model,
        use_gradient_checkpointing=True,
        gradient_checkpointing_kwargs={"use_reentrant": False},
    )
    model = get_peft_model(
        model,
        LoraConfig(
            r=cfg["lora_rank"],
            lora_alpha=2 * cfg["lora_rank"],
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules=[
                "q_proj",
                "k_proj",
                "v_proj",
                "o_proj",
                "gate_proj",
                "up_proj",
                "down_proj",
            ],
        ),
    )
    model.print_trainable_parameters()

    # Assistant-only labels + batch padding to tensor-core-friendly multiples of eight.
    def collate(features):
        longest = ((max(len(f["input_ids"]) for f in features) + 7) // 8) * 8
        out = {}
        for k, pad in (
            ("input_ids", tok.pad_token_id),
            ("attention_mask", 0),
            ("labels", -100),
        ):
            out[k] = torch.tensor(
                [f[k] + [pad] * (longest - len(f[k])) for f in features],
                dtype=torch.long,
            )
        return out

    checkpoint_dir = run / "checkpoints"
    checkpoint_dir.mkdir(exist_ok=True)
    train_dir = local / "train"
    train_dir.mkdir(exist_ok=True)
    existing = sorted(
        (
            p
            for p in checkpoint_dir.glob("checkpoint-*")
            if p.name.split("-")[-1].isdigit() and (p / "_COMPLETE").is_file()
        ),
        key=lambda p: int(p.name.split("-")[-1]),
    )
    resume = None
    if existing:
        dest = train_dir / existing[-1].name
        shutil.copytree(existing[-1], dest, dirs_exist_ok=True)
        resume = str(dest)
        print("Resuming", existing[-1].name)

    class SaveDrive(TrainerCallback):
        def on_save(self, args, state, control, **kwargs):
            name = f"checkpoint-{state.global_step}"
            src = Path(args.output_dir) / name
            if not (src / "trainer_state.json").is_file():
                raise RuntimeError("incomplete trainer checkpoint")
            sync_dir(src, checkpoint_dir / name)
            saved = sorted(
                (
                    p
                    for p in checkpoint_dir.glob("checkpoint-*")
                    if (p / "_COMPLETE").is_file()
                ),
                key=lambda p: int(p.name.split("-")[-1]),
            )
            for old in saved[:-2]:
                shutil.rmtree(old)

    args = TrainingArguments(
        output_dir=str(train_dir),
        num_train_epochs=cfg["epochs"],
        per_device_train_batch_size=cfg["batch"],
        per_device_eval_batch_size=cfg["batch"],
        gradient_accumulation_steps=cfg["accum"],
        learning_rate=cfg["lr"],
        warmup_ratio=0.05,
        lr_scheduler_type="cosine",
        fp16=True,
        bf16=False,
        tf32=False,
        optim="paged_adamw_8bit",
        gradient_checkpointing=True,
        gradient_checkpointing_kwargs={"use_reentrant": False},
        group_by_length=True,
        eval_strategy="steps",
        eval_steps=cfg["save_steps"],
        save_strategy="steps",
        save_steps=cfg["save_steps"],
        save_total_limit=2,
        logging_steps=10,
        report_to="none",
        seed=cfg["seed"],
        data_seed=cfg["seed"],
        eval_accumulation_steps=2,
        prediction_loss_only=True,
        remove_unused_columns=False,
        dataloader_num_workers=0,
        max_grad_norm=0.3,
        load_best_model_at_end=False,
    )
    trainer = Trainer(
        model=model,
        args=args,
        train_dataset=data["train.jsonl"],
        eval_dataset=data["validation.jsonl"],
        data_collator=collate,
        processing_class=tok,
        callbacks=[SaveDrive()],
    )
    trainer.train(resume_from_checkpoint=resume)
    print(
        "Peak allocated GPU GiB:", round(torch.cuda.max_memory_allocated() / 2**30, 2)
    )
    saved = local / "final-adapter"
    model.save_pretrained(saved, safe_serialization=True)
    tok.save_pretrained(saved)
    sync_dir(saved, adapter)
    write_json(
        run / "adapter-integrity.json",
        {
            "sha256": sha_file(adapter / "adapter_model.safetensors"),
            "base_revision": ctx["identity"]["base_revision"],
        },
    )
    write_json(
        run / "training_metrics.json",
        {"log_history": trainer.state.log_history, "steps": trainer.state.global_step},
    )
    del trainer, model, data
    clean()
    return adapter


def load_fp16(ctx):
    torch = check_t4()
    from transformers import AutoModelForCausalLM

    return AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        revision=ctx["identity"]["base_revision"],
        device_map={"": 0},
        dtype=torch.float16,
        attn_implementation="sdpa",
        trust_remote_code=False,
    ).eval()


def decode_completion(tok, ids):
    """Do not silently strip special tokens or accept truncated generations."""
    try:
        stop = ids.index(tok.eos_token_id)
    except ValueError:
        return "", {"eos": False, "raw": tok.decode(ids, skip_special_tokens=False),
                    "tokens": len(ids)}
    raw = tok.decode(ids[:stop], skip_special_tokens=False)
    return raw, {"eos": True, "raw": raw, "tokens": stop + 1}


def evaluate_hf(ctx, model, tok, rows, name):
    torch = check_t4()
    run = ctx["run"]
    cache_file = run / f"{name}.predictions.json"
    row_hash = digest(rows)
    # Bind cache to exact dataset, evaluation algorithm, base and adapter.
    adapter_meta = run / "adapter-integrity.json"
    identity = digest({"recipe": ctx["identity"], "eval": "token-ids-eos-v2",
                       "model": name.split("-")[0],
                       "adapter": sha_file(adapter_meta) if adapter_meta.exists() else None})
    if cache_file.exists():
        past = json.loads(cache_file.read_text())
        if (past.get("row_hash") == row_hash and past.get("identity") == identity
                and set(past.get("predictions", {})) == {r["id"] for r in rows}
                and set(past.get("diagnostics", {})) == {r["id"] for r in rows}):
            print("Using saved", name)
            return past["predictions"], past["performance"]
    tok.padding_side = "left"
    ordered = sorted(rows, key=lambda r: (r["suite"], len(r["prompt"])))
    pred = {}
    diagnostics = {}
    sizes = []
    i = 0
    batch = ctx["config"]["eval_batch"]
    t0 = time.perf_counter()
    tokens = 0
    while i < len(ordered):
        # same-suite batches, no CPU fallback; adapt GPU batch only on OOM.
        subset = ordered[i : i + batch]
        subset = [r for r in subset if r["suite"] == subset[0]["suite"]]
        try:
            enc = tok.pad(
                [{"input_ids": prompt_ids(tok, r)} for r in subset],
                padding=True, return_attention_mask=True, return_tensors="pt"
            ).to("cuda")
            with torch.inference_mode():
                out = model.generate(
                    **enc,
                    max_new_tokens=256 if subset[0]["suite"] == "intent" else 128,
                    do_sample=False,
                    pad_token_id=tok.pad_token_id,
                    eos_token_id=tok.eos_token_id,
                    use_cache=True,
                )
            suffix = out[:, enc.input_ids.shape[1] :]
            for r, seq in zip(subset, suffix):
                values = seq.tolist()
                pred[r["id"]], diagnostics[r["id"]] = decode_completion(tok, values)
                tokens += diagnostics[r["id"]]["tokens"]
            sizes.append(len(subset))
            i += len(subset)
            del enc, out, suffix
            print(f"\r{name}: {i}/{len(ordered)} batch={batch}", end="", flush=True)
        except torch.cuda.OutOfMemoryError:
            if batch <= 1:
                raise
            batch = max(1, batch // 2)
            clean()
    print()
    perf = {
        "seconds": round(time.perf_counter() - t0, 2),
        "generated_tokens": tokens,
        "missing_eos": sum(not d["eos"] for d in diagnostics.values()),
        "batch_min": min(sizes),
        "batch_max": max(sizes),
    }
    write_json(
        cache_file, {"row_hash": row_hash, "identity": identity, "predictions": pred,
                     "diagnostics": diagnostics, "performance": perf}
    )
    return pred, perf


def evaluation_sets(ctx):
    return {
        "validation": ctx["splits"]["validation.jsonl"],
        "dataset_test": ctx["splits"]["test.jsonl"],
        "locked": ctx["locked"],
    }


def evaluate_sets(ctx, model, tok, label):
    scores = {}
    performance = {}
    for name, rows in evaluation_sets(ctx).items():
        pred, perf = evaluate_hf(ctx, model, tok, rows, f"{label}-{name}")
        scores[name] = summarize(rows, pred)
        performance[name] = perf
    reasons = [f"{k}: {r}" for k, v in scores.items() for r in gate(v)[1]]
    return {
        "scores": scores,
        "performance": performance,
        "passed": not reasons,
        "reasons": reasons,
    }


def merge_and_evaluate(ctx, adapter):
    from peft import PeftModel

    run, local = ctx["run"], ctx["local"]
    tok = tokenizer(ctx)
    baseline = load_fp16(ctx)
    base = evaluate_sets(ctx, baseline, tok, "base")
    # Merge into original *pinned* FP16 weights, not an unrelated quantized base.
    merged = (
        PeftModel.from_pretrained(baseline, str(adapter), is_trainable=False)
        .merge_and_unload(safe_merge=True)
        .eval()
    )
    merged.config.use_cache = True
    candidate = evaluate_sets(ctx, merged, tok, "merged")
    for label, score in candidate["scores"].items():
        for suite, metric in score.items():
            if metric["strict"] < base["scores"][label][suite]["strict"] - 0.01:
                candidate["reasons"].append(f"baseline regression: {label}/{suite}")
    candidate["passed"] = not candidate["reasons"]
    report = {"base": base, "merged": candidate}
    write_json(run / "hf-evaluation.json", report)
    if candidate["passed"]:
        dest = local / "merged"
        dest.mkdir(exist_ok=True)
        merged.save_pretrained(dest, safe_serialization=True, max_shard_size="2GB")
        tok.save_pretrained(dest)
        print("HF gates passed; GGUF stage enabled.")
    else:
        print("HF quality gate blocked:", candidate["reasons"])
        dest = None
    del merged, baseline
    clean()
    return report, dest


def cmd_logged(args, log, env=None):
    print("Running:", args[0], args[1:3], flush=True)
    with open(log, "a", encoding="utf-8") as f:
        f.write("\n" + str(args) + "\n")
        f.flush()
        # No arbitrary 20-minute deadline. Keep progress visible, incremental build remains resumable.
        p = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=env,
        )
        assert p.stdout is not None
        try:
            for line in p.stdout:
                f.write(line)
                f.flush()
                print(line, end="", flush=True)
            if p.wait() != 0:
                raise RuntimeError(f"command failed: {args[0]}; log {log}")
        finally:
            if p.poll() is None:
                p.terminate()
                p.wait(timeout=10)


def build_gguf(ctx, merged):
    import sys

    check_t4()
    run, local = ctx["run"], ctx["local"]
    llama = local.parent.parent / "llama-b5554"
    log = run / "gguf-build.log"
    if not llama.exists():
        cmd_logged(
            [
                "git",
                "clone",
                "--depth",
                "1",
                "--branch",
                LLAMA_REF,
                "https://github.com/ggml-org/llama.cpp.git",
                str(llama),
            ],
            log,
        )
    if (
        subprocess.check_output(
            ["git", "-C", str(llama), "rev-parse", "HEAD"], text=True
        ).strip()
        != LLAMA_COMMIT
    ):
        raise RuntimeError("llama.cpp commit mismatch")
    build = llama / "build-t4"
    cmd_logged(
        [
            "cmake",
            "-S",
            str(llama),
            "-B",
            str(build),
            "-DCMAKE_BUILD_TYPE=Release",
            "-DGGML_CUDA=ON",
            "-DCMAKE_CUDA_ARCHITECTURES=75",
            "-DGGML_NATIVE=OFF",
            "-DBUILD_SHARED_LIBS=OFF",
            "-DLLAMA_CURL=OFF",
            "-DLLAMA_BUILD_TESTS=OFF",
        ],
        log,
    )
    # Limit parallelism by CPU quota to avoid exhausting Colab RAM.
    n = max(
        1,
        min(
            4,
            len(os.sched_getaffinity(0)),
            int(os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") / 2**30 // 3),
        ),
    )
    cmd_logged(
        [
            "cmake",
            "--build",
            str(build),
            "--target",
            "llama-server",
            "llama-quantize",
            "-j",
            str(n),
        ],
        log,
    )
    f16 = local / "merged-f16.gguf"
    gguf = local / "JARVIS-Core-v2-Q4_K_M.gguf"
    if not gguf.exists():
        env = dict(os.environ, PYTHONPATH=str(llama / "gguf-py"))
        cmd_logged(
            [
                sys.executable,
                str(llama / "convert_hf_to_gguf.py"),
                str(merged),
                "--outfile",
                str(f16) + ".partial",
                "--outtype",
                "f16",
            ],
            log,
            env=env,
        )
        Path(str(f16) + ".partial").replace(f16)
        cmd_logged(
            [
                str(build / "bin/llama-quantize"),
                str(f16),
                str(gguf) + ".partial",
                "Q4_K_M",
            ],
            log,
        )
        Path(str(gguf) + ".partial").replace(gguf)
        f16.unlink()
    print("GGUF SHA-256:", sha_file(gguf))
    return gguf, build / "bin/llama-server"


def evaluate_gguf(ctx, gguf, server):
    import requests
    from concurrent.futures import ThreadPoolExecutor
    import socket

    check_t4()
    run = ctx["run"]
    log = run / "gguf-runtime.log"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    help_text = subprocess.check_output(
        [str(server), "--help"], text=True, stderr=subprocess.STDOUT
    )
    args = [
        str(server),
        "-m",
        str(gguf),
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "-ngl",
        "99",
        "-c",
        "8192",
        "-np",
        "4",
        "-b",
        "1024",
        "-ub",
        "512",
        "--alias",
        "jarvis-core-v2-test",
    ]
    if "--jinja" in help_text:
        args.append("--jinja")
    if "--reasoning-budget" in help_text:
        args.extend(["--reasoning-budget", "0"])
    with open(log, "w") as fp:
        process = subprocess.Popen(args, stdout=fp, stderr=subprocess.STDOUT)
        try:
            for _ in range(180):
                if process.poll() is not None:
                    raise RuntimeError("CUDA server startup failed")
                try:
                    if requests.get(url + "/health", timeout=2).status_code == 200:
                        break
                except requests.RequestException:
                    pass
                time.sleep(1)
            else:
                raise RuntimeError("CUDA server health timeout")
            import re

            offload = re.findall(
                r"offloaded (\d+)/(\d+) layers to GPU", log.read_text()
            )
            if not offload or not any(int(a) == int(b) > 0 for a, b in offload):
                raise RuntimeError("full CUDA offload not verified")

            def call(row):
                try:
                    response = requests.post(
                        url + "/v1/chat/completions",
                        json={
                            "model": "jarvis-core-v2-test",
                            "messages": messages(row),
                            "temperature": 0,
                            "max_tokens": 160 if row["suite"] == "intent" else 96,
                            "chat_template_kwargs": {"enable_thinking": False},
                        },
                        timeout=120,
                    )
                    response.raise_for_status()
                    choice = response.json()["choices"][0]
                    return row["id"], choice["message"]["content"] if choice[
                        "finish_reason"
                    ] != "length" else ""
                except (
                    requests.RequestException,
                    KeyError,
                    ValueError,
                    TypeError,
                    IndexError,
                ):
                    return row["id"], ""

            scores = {}
            perf = {}
            for label, rows in evaluation_sets(ctx).items():
                started = time.perf_counter()
                with ThreadPoolExecutor(max_workers=4) as pool:
                    pred = dict(pool.map(call, rows))
                scores[label] = summarize(rows, pred)
                perf[label] = {"seconds": round(time.perf_counter() - started, 2)}
                write_json(
                    run / f"gguf-{label}.predictions.json",
                    {"row_hash": digest(rows), "predictions": pred},
                )
                print("GGUF", label, scores[label])
            reasons = [f"{k}: {r}" for k, v in scores.items() for r in gate(v)[1]]
            return {
                "scores": scores,
                "performance": perf,
                "passed": not reasons,
                "reasons": reasons,
                "full_gpu_offload": True,
            }
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def finalize(ctx, gguf, hf_report, gguf_report):
    if (
        not hf_report["merged"]["passed"]
        or not gguf_report["passed"]
        or not gguf_report.get("full_gpu_offload")
    ):
        raise RuntimeError("quality gates did not pass")
    # Quantization cannot degrade strict pass rates by more than 2 percentage points per suite.
    for label, ref in hf_report["merged"]["scores"].items():
        for suite, metric in ref.items():
            if gguf_report["scores"][label][suite]["strict"] < metric["strict"] - 0.02:
                raise RuntimeError(f"quantization regression: {label}/{suite}")
    run = ctx["run"]
    sha = sha_file(gguf)
    filename = gguf.name
    dest = run / filename
    if not dest.exists() or sha_file(dest) != sha:
        tmp = dest.with_suffix(".partial")
        shutil.copyfile(gguf, tmp)
        if sha_file(tmp) != sha:
            raise RuntimeError("GGUF copy checksum mismatch")
        tmp.replace(dest)
    tag = f"jarvis-core-v2-{ctx['identity']['dataset']['created_at']}-{sha[:12]}"
    manifest = {
        "format": "jarvis.release.v2",
        "status": "candidate",
        "repository": REPO,
        "release_tag": tag,
        "artifact_filename": filename,
        "artifact_sha256": sha,
        "artifact_bytes": dest.stat().st_size,
        "model_id": tag,
        "base": BASE_MODEL,
        "base_revision": ctx["identity"]["base_revision"],
        "dataset_id": ctx["identity"]["dataset"]["dataset_id"],
        "dataset_sha256": ctx["identity"]["recipe"]["dataset_sha256"],
        "recipe_sha256": digest(ctx["identity"]["recipe"]),
        "schema_hashes": ctx["identity"]["schema_hashes"],
        "prompt_hashes": ctx["identity"]["prompt_hashes"],
        "llama_commit": LLAMA_COMMIT,
        "context_window": 2048,
        "offline_qualified": True,
        "production_certified": False,
        "certified_profiles": [],
    }
    write_json(run / "candidate.json", manifest)
    # Only aggregate metrics (not training examples or predictions) leave Drive.
    write_json(
        run / "evaluation.json",
        {
            "hf": hf_report,
            "gguf": gguf_report,
            "candidate": manifest,
            "limitations": [
                "synthetic diagnostic holdout; independent human evaluation required",
                "T4 latency is not Xeon CPU latency",
                "no cloud model compared",
                "not production certification",
            ],
        },
    )
    return manifest, dest


def publish(ctx, manifest, artifact, token, consent):
    import requests

    if not consent or ctx["identity"]["dataset"].get("publication_safe") is not True:
        raise RuntimeError(
            "Public repository: explicitly approve public-model publication and use a publication-safe dataset"
        )
    if not manifest.get("offline_qualified") or manifest.get("production_certified"):
        raise RuntimeError("candidate qualification mismatch")
    if not token:
        raise RuntimeError(
            "Set Colab secret JARVIS_GITHUB_TOKEN (fine-grained Contents read/write for this repo)."
        )
    if sha_file(artifact) != manifest["artifact_sha256"]:
        raise RuntimeError("artifact changed")
    session = requests.Session()
    session.headers.update(
        {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
    )
    api = f"https://api.github.com/repos/{REPO}"
    tag = manifest["release_tag"]
    r = session.get(f"{api}/releases/tags/{tag}", timeout=30)
    if r.status_code == 404:
        drafts = session.get(f"{api}/releases", params={"per_page": 100}, timeout=30)
        drafts.raise_for_status()
        matches = [e for e in drafts.json() if e.get("tag_name") == tag]
        if len(matches) > 1:
            raise RuntimeError("ambiguous candidate release")
        if matches:
            release = matches[0]
        else:
            r = session.post(
                f"{api}/releases",
                json={
                    "tag_name": tag,
                    "target_commitish": "main",
                    "name": tag,
                    "draft": True,
                    "prerelease": True,
                    "body": "Offline-qualified JARVIS Core V2 candidate. Not production-approved. CPU/cloud qualification and operator review required.",
                },
                timeout=30,
            )
            r.raise_for_status()
            release = r.json()
    else:
        r.raise_for_status()
        release = r.json()
    assets = {a["name"]: a for a in release.get("assets", [])}
    files = [artifact, ctx["run"] / "candidate.json", ctx["run"] / "evaluation.json"]
    for path in files:
        path = Path(path)
        existing = assets.get(path.name)
        if existing:
            expected = "sha256:" + sha_file(path)
            # Never replace or silently reuse an unverifiable existing asset.
            if (
                existing.get("digest") != expected
                or existing.get("size") != path.stat().st_size
            ):
                raise RuntimeError(f"existing asset differs: {path.name}")
            continue
        if not release.get("draft"):
            raise RuntimeError("published release immutable; asset missing")
        upload_url = release["upload_url"].split("{", 1)[0]
        with path.open("rb") as f:
            res = session.post(
                upload_url,
                params={"name": path.name},
                headers={
                    "Content-Type": "application/octet-stream",
                    "Content-Length": str(path.stat().st_size),
                },
                data=f,
                timeout=(20, 1800),
            )
        res.raise_for_status()
        if res.json().get("size") != path.stat().st_size:
            raise RuntimeError("uploaded size mismatch")
        if res.json().get("digest") and res.json()["digest"] != "sha256:" + sha_file(
            path
        ):
            raise RuntimeError("uploaded digest mismatch")
        print("Uploaded", path.name)
    if release.get("draft"):
        r = session.patch(
            f"{api}/releases/{release['id']}",
            json={"draft": False, "prerelease": True, "make_latest": "false"},
            timeout=30,
        )
        r.raise_for_status()
        release = r.json()
    write_json(
        ctx["run"] / "published.json",
        {"tag": tag, "url": release["html_url"], "release_id": release["id"]},
    )
    print("Published candidate:", release["html_url"])
    return release["html_url"]


def reuse_candidate(ctx):
    run = ctx["run"]
    if not (run / "candidate.json").is_file():
        return None
    m = json.loads((run / "candidate.json").read_text())
    report = json.loads((run / "evaluation.json").read_text())
    f = run / "JARVIS-Core-v2-Q4_K_M.gguf"
    if (
        m.get("recipe_sha256") != digest(ctx["identity"]["recipe"])
        or m.get("base_revision") != ctx["identity"]["base_revision"]
        or not m.get("offline_qualified")
        or not f.is_file()
        or sha_file(f) != m.get("artifact_sha256")
        or report.get("candidate") != m
        or not report.get("hf", {}).get("merged", {}).get("passed")
        or not report.get("gguf", {}).get("passed")
    ):
        raise RuntimeError("saved candidate integrity/identity mismatch")
    print("Completed candidate already present. Training and compilation skipped.")
    return m, f

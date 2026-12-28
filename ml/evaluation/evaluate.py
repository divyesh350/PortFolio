"""
File: evaluate.py
Description: CLI runner for evaluating Qwen3-1.7B baseline vs fine-tuned JARVIS Core
             from Hugging Face weights, a llama.cpp OpenAI-compatible server, or
             pre-captured prediction JSONL files.

Responsibilities:
    - Generate greedy non-thinking predictions (`enable_thinking=False`) when given a
      live HF model or llama.cpp endpoint.
    - Compute all 13 metrics via `metrics.py` and write JSON + Markdown reports.
    - Refuse to fabricate scores if predictions/models are absent.

Dependencies:
    - httpx (for llama_server mode)
    - torch/transformers/peft (for hf mode only)

Used by:
    - ml/notebooks/train_jarvis_core.ipynb
    - CI / manual promotion review

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.evaluation.metrics import (
    compute_evaluation_metrics,
    evaluate_promotion_gate,
    render_comparison_markdown,
)


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def _predict_llama_server(
    eval_records: list[dict[str, Any]],
    *,
    base_url: str,
    model_name: str,
    timeout_s: float = 30.0,
) -> list[str]:
    import httpx

    preds: list[str] = []
    with httpx.Client(timeout=timeout_s) as client:
        for rec in eval_records:
            messages = rec["messages"][:-1]
            resp = client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                json={
                    "model": model_name,
                    "messages": messages,
                    "temperature": 0.0,
                    "max_tokens": 512,
                    "chat_template_kwargs": {"enable_thinking": False},
                },
            )
            resp.raise_for_status()
            data = resp.json()
            content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            preds.append(str(content))
    return preds


def _predict_hf_model(
    eval_records: list[dict[str, Any]],
    *,
    model_id_or_path: str,
    adapter_dir: str | None = None,
    max_new_tokens: int = 512,
) -> list[str]:
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(model_id_or_path, trust_remote_code=False)
    model = AutoModelForCausalLM.from_pretrained(
        model_id_or_path,
        torch_dtype=torch.float16,
        device_map="auto",
        trust_remote_code=False,
    )
    if adapter_dir:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, adapter_dir)
    model.eval()

    preds: list[str] = []
    for rec in eval_records:
        messages = rec["messages"][:-1]
        try:
            prompt = tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
                enable_thinking=False,
            )
        except TypeError:
            prompt = tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=True,
            )
        inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
        with torch.no_grad():
            out = model.generate(
                **inputs,
                max_new_tokens=max_new_tokens,
                do_sample=False,
                pad_token_id=tokenizer.eos_token_id,
            )
        gen_ids = out[0][inputs["input_ids"].shape[1] :]
        preds.append(tokenizer.decode(gen_ids, skip_special_tokens=True).strip())
    return preds


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate JARVIS Core vs baseline.")
    parser.add_argument("--eval-file", required=True)
    parser.add_argument("--mode", choices=["predictions", "llama_server", "hf"], required=True)
    parser.add_argument("--model-name", default="JARVIS-Core-v1")
    parser.add_argument("--model-path", default="")
    parser.add_argument("--adapter-dir", default="")
    parser.add_argument("--server-url", default="http://127.0.0.1:8080/v1")
    parser.add_argument("--predictions-file", default="")
    parser.add_argument("--baseline-report", default="")
    parser.add_argument("--output-json", required=True)
    parser.add_argument("--output-md", default="")
    args = parser.parse_args()

    eval_records = _read_jsonl(Path(args.eval_file))
    if args.mode == "predictions":
        rows = _read_jsonl(Path(args.predictions_file))
        preds = [str(r.get("prediction", "")) for r in rows]
    elif args.mode == "llama_server":
        preds = _predict_llama_server(
            eval_records,
            base_url=args.server_url,
            model_name=args.model_name,
        )
    else:
        preds = _predict_hf_model(
            eval_records,
            model_id_or_path=args.model_path,
            adapter_dir=args.adapter_dir or None,
        )

    summary = compute_evaluation_metrics(eval_records, preds, model_name=args.model_name)
    out_payload: dict[str, Any] = {"summary": summary.to_dict()}

    if args.baseline_report and Path(args.baseline_report).is_file():
        from ml.evaluation.metrics import EvaluationSummary

        base_raw = json.loads(Path(args.baseline_report).read_text(encoding="utf-8"))
        base_data = base_raw.get("summary", base_raw)
        baseline = EvaluationSummary(**base_data)
        gate = evaluate_promotion_gate(baseline, summary)
        out_payload["baseline"] = baseline.to_dict()
        out_payload["promotion_gate"] = gate
        if args.output_md:
            Path(args.output_md).write_text(
                render_comparison_markdown(baseline, summary, gate),
                encoding="utf-8",
            )

    out_path = Path(args.output_json)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_payload, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(out_payload, indent=2))


if __name__ == "__main__":
    main()

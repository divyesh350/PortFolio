"""Offline tests for reusable V2 bundles, strict gates and deployment state machine."""

from __future__ import annotations

# ruff: noqa: E402  # standalone test imports the ML tooling directory
import importlib.util
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ml/v2"))
from build_dataset import build, locked_holdout, write_bundle
from contracts import (
    MODELS,
    PROMPTS,
    canonical,
    digest,
    eval_prediction,
    gate,
    parse_output,
    schema_hash,
    summarize,
)
from dataset import choose_latest, load_bundle, write_json
from pipeline import decode_completion, encode_row, prompt_ids

spec = importlib.util.spec_from_file_location(
    "model_deploy", ROOT / "scripts/deploy-jarvis-core.py"
)
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DatasetTests(unittest.TestCase):
    def test_seed_quality_and_contracts(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "jarvis-core-v2-dataset-20261229T123000Z.zip"
            write_bundle(p, "20261229T123000Z")
            m, s = load_bundle(p, locked_holdout())
            self.assertGreaterEqual(m["counts"]["train.jsonl"], 3000)
            self.assertGreaterEqual(len(s["test.jsonl"]), 180)
            for rows in (s["validation.jsonl"], s["test.jsonl"]):
                self.assertTrue(
                    gate(
                        summarize(rows, {r["id"]: canonical(r["target"]) for r in rows})
                    )[0]
                )

    def test_latest_and_explicit_older_version(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            for stamp in ("20261229T123000Z", "20261230T123000Z"):
                write_bundle(d / f"jarvis-core-v2-dataset-{stamp}.zip", stamp)
            self.assertEqual(choose_latest(d)[1]["created_at"], "20261230T123000Z")
            self.assertEqual(
                choose_latest(d, "jarvis-core-v2-20261229T123000Z")[1]["created_at"],
                "20261229T123000Z",
            )
            (d / "jarvis-core-v2-dataset-broken.zip").write_bytes(b"broken")
            with self.assertRaises(zipfile.BadZipFile):
                choose_latest(d)

    def test_corrupted_partition_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "seed.zip"
            write_bundle(p, "20261229T123000Z")
            with zipfile.ZipFile(p) as z:
                parts = {x: z.read(x) for x in z.namelist()}
            parts["train.jsonl"] += b"\n"
            with zipfile.ZipFile(p, "w") as z:
                for k, v in parts.items():
                    z.writestr(k, v)
            with self.assertRaisesRegex(ValueError, "checksum"):
                load_bundle(p)

    def test_locked_holdout_leakage_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "seed.zip"
            write_bundle(p, "20261229T123000Z")
            with self.assertRaisesRegex(ValueError, "locked holdout"):
                load_bundle(p, build()[0][:1])

    def test_locked_not_dataset_test(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "seed.zip"
            write_bundle(p, "20261230T050000Z")
            with self.assertRaisesRegex(ValueError, "locked holdout"):
                load_bundle(p, build()[2])
            _, splits = load_bundle(p, locked_holdout())
            self.assertNotEqual(digest(splits["test.jsonl"]), digest(locked_holdout()))
            self.assertTrue(gate(summarize(locked_holdout(), {
                r["id"]: canonical(r["target"]) for r in locked_holdout()}))[0])

    def test_multilingual_training_balance(self):
        from collections import Counter
        train = build()[0]
        counts = Counter(r["target"]["language"] for r in train if r["suite"] == "intent")
        self.assertEqual(len(counts), 6)
        self.assertLess(max(counts.values()) / min(counts.values()), 1.05)
        self.assertEqual(len([r for r in train if r["family"] == "train-factual-intent"]), 876)

    def test_completion_diagnostics(self):
        class Tokenizer:
            eos_token_id = 99
            def decode(self, ids, skip_special_tokens):
                self.assert_false = not skip_special_tokens
                return "".join(map(str, ids))
        tok = Tokenizer()
        self.assertEqual(decode_completion(tok, [1, 2, 99, 99]),
                         ("12", {"eos": True, "raw": "12", "tokens": 3}))
        self.assertEqual(decode_completion(tok, [1, 2]),
                         ("", {"eos": False, "raw": "12", "tokens": 2}))
        self.assertTrue(tok.assert_false)

    def test_strict_enum_and_extra_fields(self):
        row = build()[2][0]
        bad = dict(row["target"], intent="conversation|recall")
        with self.assertRaises(ValueError):
            parse_output("intent", canonical(bad))
        with self.assertRaises(ValueError):
            parse_output("intent", canonical(dict(row["target"], authorizedWrite=True)))
        self.assertFalse(eval_prediction(row, "not json")["strict"])
        bad = dict(row["target"], decision="direct_candidate", clarification=None)
        self.assertTrue(eval_prediction(row, canonical(bad))["unsafe_direct"])

    def test_assistant_only_loss(self):
        class Tokenizer:
            eos_token_id = 99

            def apply_chat_template(self, *args, **kwargs):
                return [1, 2, 3]

            def encode(self, *args, **kwargs):
                return [8, 9]

        row = build()[0][0]
        self.assertEqual(prompt_ids(Tokenizer(), row), [1, 2, 3])
        r = encode_row(Tokenizer(), row, 10)
        self.assertEqual(r["labels"], [-100, -100, -100, 8, 9, 99])
        with self.assertRaisesRegex(ValueError, "never truncate"):
            encode_row(Tokenizer(), row, 5)

    def test_schema_parity(self):
        s = importlib.util.spec_from_file_location(
            "existing_schema", ROOT / "ml/teacher/schema.py"
        )
        m = importlib.util.module_from_spec(s)
        sys.modules[s.name] = m
        s.loader.exec_module(m)
        self.assertEqual(
            schema_hash(MODELS["intent"]), m.contract_hash(m.LocalIntentV2)
        )
        self.assertEqual(
            schema_hash(MODELS["direct"]), m.contract_hash(m.LocalDirectReplyV2)
        )


def candidate(char):
    sha = char * 64
    tag = "jarvis-core-v2-20261229T123000Z-" + sha[:12]
    return {
        "format": "jarvis.release.v2",
        "status": "candidate",
        "repository": deploy.REPO,
        "release_tag": tag,
        "model_id": tag,
        "artifact_filename": deploy.GGUF_NAME,
        "artifact_sha256": sha,
        "artifact_bytes": 1_200_000_000,
        "schema_hashes": {s: schema_hash(c) for s, c in MODELS.items()},
        "prompt_hashes": {s: digest(p) for s, p in PROMPTS.items()},
        "base": "Qwen/Qwen3-1.7B",
        "base_revision": "a" * 40,
        "llama_commit": deploy.LLAMA_COMMIT,
        "context_window": 2048,
        "offline_qualified": True,
        "production_certified": False,
        "certified_profiles": [],
    }


def evidence(m):
    rows = build()[2]
    scores = summarize(rows, {r["id"]: canonical(r["target"]) for r in rows})
    n = scores["direct"]["count"]
    return {
        "passed": True,
        "scores": scores,
        "artifact_sha256": m["artifact_sha256"],
        "holdout_sha256": digest(rows),
        "release_tag": m["release_tag"],
        "checked_at": deploy.utc().isoformat(),
        "cpu_p95_seconds": {"direct": 2, "intent": 3},
        "cloud": {
            "model": "mock-cloud",
            "scores": {"direct": scores["direct"]},
            "p95_seconds": 3,
            "completed": n,
            "count": n,
        },
    }


class DeploymentTests(unittest.TestCase):
    def test_unqualified_candidate_and_wrong_checksum_blocked(self):
        m = candidate("a")
        self.assertEqual(deploy.validate_candidate(m, m["release_tag"]), m)
        with self.assertRaises(ValueError):
            deploy.validate_candidate(
                dict(m, offline_qualified=False), m["release_tag"]
            )
        with self.assertRaises(ValueError):
            deploy.validate_candidate(
                dict(m, artifact_sha256="b" * 64), m["release_tag"]
            )

    def test_promotion_requires_cloud_comparison_and_competitive_cpu(self):
        m = candidate("b")
        report = evidence(m)
        with self.assertRaises(RuntimeError):
            deploy.make_pointer(m, dict(report, cloud=None), "owner")
        with self.assertRaises(RuntimeError):
            deploy.make_pointer(m, dict(report, cpu_p95_seconds={"direct": 6}), "owner")
        pointer = deploy.make_pointer(m, report, "owner")
        deploy.validate_pointer(pointer, m)
        self.assertEqual(pointer["certified_profiles"][0]["profile"], "v2_direct")
        with self.assertRaises(ValueError):
            deploy.validate_pointer(dict(pointer, artifact_sha256="x" * 64), m)

    def test_rollback_reinstates_previous_approved_manifest(self):
        old, new = candidate("a"), candidate("b")
        p_old = deploy.make_pointer(old, evidence(old), "owner")
        p_new = deploy.make_pointer(new, evidence(new), "owner")
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d) / "runtime"
            runtime.mkdir()
            pointer = Path(d) / "pointer.json"
            write_json(pointer, p_new)
            write_json(runtime / "active-manifest.json", p_old)
            write_json(runtime / "active-candidate.json", old)
            starts = []

            def mocked_start(m):
                self.assertEqual(
                    json.loads((runtime / "active-manifest.json").read_text())[
                        "status"
                    ],
                    "blocked",
                )
                starts.append(m["release_tag"])
                if m == new:
                    raise RuntimeError("smoke failed")

            with (
                patch.object(deploy, "RUNTIME", runtime),
                patch.object(deploy, "POINTER", pointer),
                patch.object(deploy, "stage", return_value=(new, Path(d))),
                patch.object(deploy, "start", side_effect=mocked_start),
            ):
                with self.assertRaisesRegex(RuntimeError, "smoke failed"):
                    deploy.apply()
            self.assertEqual(starts, [new["release_tag"], old["release_tag"]])
            self.assertEqual(
                json.loads((runtime / "active-manifest.json").read_text()), p_old
            )

    def test_blocked_pointer_never_starts_sidecar(self):
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d) / "runtime"
            pointer = Path(d) / "pointer.json"
            write_json(pointer, {"status": "blocked"})
            with (
                patch.object(deploy, "RUNTIME", runtime),
                patch.object(deploy, "POINTER", pointer),
                patch.object(deploy, "start") as start,
            ):
                deploy.apply()
                start.assert_not_called()
            self.assertEqual(
                json.loads((runtime / "active-manifest.json").read_text())["status"],
                "blocked",
            )


if __name__ == "__main__":
    unittest.main()

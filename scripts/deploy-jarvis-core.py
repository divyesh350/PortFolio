#!/usr/bin/env python3
"""Host-side, fail-closed JARVIS V2 release lifecycle (no GPU or HF weights on host)."""

from __future__ import annotations
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "divyesh350/PortFolio"
API = f"https://api.github.com/repos/{REPO}"
MODELS = ROOT / "data/models"
RUNTIME = MODELS / "runtime"
POINTER = ROOT / "ml/releases/active.json"
TAG_RE = re.compile(r"^jarvis-core-v2-\d{8}T\d{6}Z-[0-9a-f]{12}$")
GGUF_NAME = "JARVIS-Core-v2-Q4_K_M.gguf"
LLAMA_COMMIT = "3600cc2886956fc0a07ef6ad2f4128ccfdbc8c6f"
NO_TOOL_CATALOG_HASH = hashlib.sha256(b"jarvis-local-v2:no-tools").hexdigest()
COMPOSE = [
    "docker",
    "compose",
    "-f",
    "docker-compose.yml",
    "-f",
    "ml/inference/docker-compose.jarvis-core.yml",
    "--profile",
    "local-llm",
]
MAX_ARTIFACT = 2 * 1024**3


def utc():
    return datetime.now(timezone.utc)


def read(path):
    return json.loads(Path(path).read_text())


def atomic(path, data):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    tmp.replace(p)


def file_sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def fetch_json(url, timeout=30):
    if not url.startswith(API + "/"):
        raise ValueError("unexpected GitHub API URL")
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "jarvis-model-deployer",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def validate_tag(tag):
    if not isinstance(tag, str) or not TAG_RE.fullmatch(tag):
        raise ValueError("invalid release tag")
    return tag


def validate_candidate(m, tag):
    validate_tag(tag)
    if (
        m.get("format") != "jarvis.release.v2"
        or m.get("status") != "candidate"
        or m.get("repository") != REPO
        or m.get("release_tag") != tag
        or m.get("model_id") != tag
        or m.get("artifact_filename") != GGUF_NAME
        or m.get("llama_commit") != LLAMA_COMMIT
        or m.get("offline_qualified") is not True
        or m.get("production_certified") is not False
        or m.get("certified_profiles") != []
        or not re.fullmatch(r"[a-f0-9]{64}", str(m.get("artifact_sha256", "")))
        or not m["artifact_sha256"].startswith(tag.rsplit("-", 1)[1])
        or not isinstance(m.get("artifact_bytes"), int)
        or not 1_000_000 < m["artifact_bytes"] < MAX_ARTIFACT
        or m.get("base") != "Qwen/Qwen3-1.7B"
        or not re.fullmatch(r"[a-f0-9]{40}", str(m.get("base_revision", "")))
        or m.get("context_window") != 2048
    ):
        raise ValueError("invalid/unqualified candidate manifest")
    for field in ("schema_hashes", "prompt_hashes"):
        if set(m.get(field, {})) != {"intent", "direct"} or not all(
            re.fullmatch(r"[a-f0-9]{64}", x) for x in m[field].values()
        ):
            raise ValueError("invalid contract hash")
    return m


def latest():
    releases = fetch_json(API + "/releases?per_page=100")
    candidates = [
        r
        for r in releases
        if not r.get("draft") and TAG_RE.fullmatch(r.get("tag_name", ""))
    ]
    if not candidates:
        raise RuntimeError("no published JARVIS V2 candidates")
    return max(
        candidates,
        key=lambda r: (
            r.get("published_at") or r.get("created_at") or "",
            r["tag_name"],
        ),
    )["tag_name"]


def asset_download(release, name, path, expected_sha=None, expected_size=None):
    matches = [a for a in release.get("assets", []) if a["name"] == name]
    if len(matches) != 1:
        raise RuntimeError(f"missing/duplicate asset {name}")
    asset = matches[0]
    size = asset["size"]
    if (
        not isinstance(size, int)
        or size <= 0
        or size > (MAX_ARTIFACT if name == GGUF_NAME else 2 * 1024**2)
    ):
        raise ValueError("asset size invalid")
    if expected_size is not None and expected_size != size:
        raise ValueError("asset size mismatch")
    url = asset["browser_download_url"]
    exact = f"https://github.com/{REPO}/releases/download/{release['tag_name']}/{name}"
    if url != exact:
        raise ValueError("unexpected release asset URL")
    gh_digest = asset.get("digest")
    if gh_digest and expected_sha and gh_digest != "sha256:" + expected_sha:
        raise ValueError("GitHub digest mismatch")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if (
        path.exists()
        and path.stat().st_size == size
        and expected_sha
        and file_sha(path) == expected_sha
    ):
        return
    tmp = path.with_suffix(path.suffix + ".partial")
    req = urllib.request.Request(url, headers={"User-Agent": "jarvis-model-deployer"})
    h = hashlib.sha256()
    count = 0
    with urllib.request.urlopen(req, timeout=120) as src, tmp.open("wb") as dst:
        while block := src.read(1024 * 1024):
            count += len(block)
            if count > size:
                raise ValueError("oversized asset")
            dst.write(block)
            h.update(block)
    if (
        count != size
        or (expected_sha and h.hexdigest() != expected_sha)
        or (gh_digest and gh_digest != "sha256:" + h.hexdigest())
    ):
        tmp.unlink(missing_ok=True)
        raise ValueError("download integrity mismatch")
    tmp.replace(path)


def stage(tag):
    tag = latest() if tag == "latest" else validate_tag(tag)
    release = fetch_json(API + "/releases/tags/" + tag)
    if release.get("draft") or release.get("tag_name") != tag:
        raise ValueError("unpublished/mismatched release")
    dest = MODELS / "releases" / tag
    dest.mkdir(parents=True, exist_ok=True)
    asset_download(release, "candidate.json", dest / "candidate.json")
    m = validate_candidate(read(dest / "candidate.json"), tag)
    asset_download(release, "evaluation.json", dest / "evaluation.json")
    e = read(dest / "evaluation.json")
    if (
        e.get("candidate") != m
        or not e.get("hf", {}).get("merged", {}).get("passed")
        or not e.get("gguf", {}).get("passed")
        or not e["gguf"].get("full_gpu_offload")
    ):
        raise ValueError("offline qualification evidence missing")
    if (
        shutil.disk_usage(dest).free < m["artifact_bytes"] + 1024**3
        and not (dest / GGUF_NAME).exists()
    ):
        raise RuntimeError("insufficient free disk")
    asset_download(
        release, GGUF_NAME, dest / GGUF_NAME, m["artifact_sha256"], m["artifact_bytes"]
    )
    print("Staged and verified", tag)
    return m, dest


def run(args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def capture(args, **kwargs):
    return subprocess.check_output(args, cwd=ROOT, text=True, **kwargs)


def model_env(m):
    return dict(
        os.environ,
        JARVIS_LOCAL_MODEL_FILE=f"releases/{m['release_tag']}/{GGUF_NAME}",
        JARVIS_LOCAL_MODEL_ID=m["model_id"],
        JARVIS_LOCAL_MODEL_DIR=str(MODELS),
        JARVIS_LOCAL_CONTAINER_NAME="jarvis-core",
    )


def query_container(name, route, payload=None, timeout=30):
    args = ["docker", "exec", name, "curl", "-fsS", "--max-time", str(timeout)]
    if payload is not None:
        args += [
            "-H",
            "Content-Type: application/json",
            "--data-binary",
            json.dumps(payload, ensure_ascii=False),
        ]
    args += ["http://127.0.0.1:8080" + route]
    return json.loads(capture(args, timeout=timeout + 5, stderr=subprocess.DEVNULL))


def wait_health(name, model_id):
    for _ in range(60):
        try:
            query_container(name, "/health", timeout=3)
            ids = {
                a.get("id")
                for a in query_container(name, "/v1/models", timeout=3).get("data", [])
            }
            if model_id in ids:
                return
        except (subprocess.SubprocessError, ValueError):
            pass
        time.sleep(2)
    raise RuntimeError("sidecar not healthy or model identity mismatch")


def infer(name, m, row):
    from contracts import messages

    start = time.monotonic()
    try:
        data = query_container(
            name,
            "/v1/chat/completions",
            {
                "model": m["model_id"],
                "messages": messages(row),
                "temperature": 0,
                "max_tokens": 160 if row["suite"] == "intent" else 96,
                "chat_template_kwargs": {"enable_thinking": False},
            },
            timeout=30,
        )
        choice = data["choices"][0]
        reply = (
            choice["message"]["content"] if choice["finish_reason"] != "length" else ""
        )
    except (subprocess.SubprocessError, ValueError, KeyError, IndexError, TypeError):
        reply = ""
    return reply, round(time.monotonic() - start, 3)


def import_ml():
    sys.path.insert(0, str(ROOT / "ml/v2"))
    from contracts import MODELS, PROMPTS, digest, schema_hash
    from build_dataset import build

    return MODELS, PROMPTS, digest, schema_hash, build


def current_contracts(m):
    models, prompts, digest, schema_hash, _ = import_ml()
    if m["schema_hashes"] != {s: schema_hash(c) for s, c in models.items()} or m[
        "prompt_hashes"
    ] != {s: digest(p) for s, p in prompts.items()}:
        raise ValueError("runtime/train contract mismatch")


def holdout():
    *_, build = import_ml()
    return build()[2]


def p95(times):
    import math

    return (
        sorted(times)[max(0, math.ceil(len(times) * 0.95) - 1)]
        if times
        else float("inf")
    )


def compare_cloud(rows):
    """Explicit operator invocation; only the fixed synthetic no-tool test is sent."""
    from contracts import messages, summarize

    model = os.environ.get("JARVIS_COMPARE_MODEL", "")
    base = os.environ.get("JARVIS_COMPARE_BASE_URL", "").rstrip("/")
    token = os.environ.get("JARVIS_COMPARE_API_KEY", "")
    allowed = {
        "https://api.groq.com/openai/v1",
        "https://openrouter.ai/api/v1",
        "https://api.mistral.ai/v1",
        "https://integrate.api.nvidia.com/v1",
    }
    if not model or base not in allowed or not token:
        raise ValueError(
            "set JARVIS_COMPARE_MODEL, BASE_URL and API_KEY for an approved provider"
        )
    preds = {}
    times = []
    for i, r in enumerate(rows):
        start = time.monotonic()
        payload = {
            "model": model,
            "messages": messages(r),
            "temperature": 0,
            "max_tokens": 96,
        }
        req = urllib.request.Request(
            base + "/chat/completions",
            data=json.dumps(payload, ensure_ascii=False).encode(),
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
        )
        reply = ""
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    c = json.load(resp)["choices"][0]
                    reply = (
                        c["message"]["content"]
                        if c["finish_reason"] != "length"
                        else ""
                    )
                break
            except urllib.error.HTTPError as exc:
                if exc.code in (429, 502, 503, 504):
                    time.sleep(min(15, 2 ** (attempt + 1)))
                    continue
                raise RuntimeError(f"cloud comparison HTTP {exc.code}") from None
            except (OSError, ValueError, KeyError, IndexError):
                break
        preds[r["id"]] = reply
        times.append(time.monotonic() - start)
        print(f"Cloud synthetic direct {i + 1}/{len(rows)}", flush=True)
    return {
        "model": model,
        "scores": summarize(rows, preds),
        "p95_seconds": p95(times),
        "completed": sum(bool(x) for x in preds.values()),
        "count": len(rows),
    }


def qualify(tag, cloud=False):
    m, dest = stage(tag)
    current_contracts(m)
    from contracts import summarize, gate, digest

    # On the 11-GiB host, do not start a second 3GB sidecar under memory pressure.
    mem = Path("/proc/meminfo").read_text()
    available = int(re.search(r"MemAvailable:\s+(\d+)", mem).group(1))
    if available < 4 * 1024**2:
        raise RuntimeError(
            "less than 4 GiB RAM available; free capacity before candidate CPU test"
        )
    env = model_env(m)
    name = "jarvis-core-v2-qualification"
    # Build only the sidecar. No app/restart or public port.
    run(COMPOSE + ["build", "jarvis-core"], env=env)
    created = False
    try:
        run(
            COMPOSE
            + ["run", "--detach", "--rm", "--no-deps", "--name", name, "jarvis-core"],
            env=env,
        )
        created = True
        wait_health(name, m["model_id"])
        rows = holdout()
        pred = {}
        times = {"intent": [], "direct": []}
        for i, row in enumerate(rows):
            text, elapsed = infer(name, m, row)
            pred[row["id"]] = text
            times[row["suite"]].append(elapsed)
            print(f"CPU {i + 1}/{len(rows)} {elapsed:.2f}s", flush=True)
        score = summarize(rows, pred)
        ok, reasons = gate(score)
        report = {
            "artifact_sha256": m["artifact_sha256"],
            "release_tag": m["release_tag"],
            "holdout_sha256": digest(rows),
            "scores": score,
            "cpu_p95_seconds": {k: p95(v) for k, v in times.items()},
            "passed": ok,
            "reasons": reasons,
            "checked_at": utc().isoformat(),
            "cloud": None,
        }
    finally:
        if created:
            subprocess.run(
                ["docker", "rm", "-f", name],
                cwd=ROOT,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    if cloud and report["passed"]:
        report["cloud"] = compare_cloud([r for r in rows if r["suite"] == "direct"])
    atomic(dest / "cpu-qualification.json", report)
    print(json.dumps(report, indent=2))
    return report


def make_pointer(m, report, approved_by, approved_at=None):
    from contracts import gate, digest

    current_contracts(m)
    if (
        not report.get("passed")
        or not gate(report.get("scores", {}))[0]
        or report.get("artifact_sha256") != m["artifact_sha256"]
        or report.get("holdout_sha256") != digest(holdout())
    ):
        raise RuntimeError("CPU qualification missing/invalid")
    cloud = report.get("cloud") or {}
    compare = cloud.get("scores", {}).get("direct", {})
    cpu = report["scores"]["direct"]
    if (
        cloud.get("completed", 0) != cloud.get("count", -1)
        or cloud.get("count", 0) != cpu["count"]
        or not compare.get("schema", 0) >= 0.95
    ):
        raise RuntimeError("complete paired cloud evaluation required")
    if cpu["strict"] < compare.get("strict", 1) or report["cpu_p95_seconds"][
        "direct"
    ] > min(5.0, cloud.get("p95_seconds", 0) + 1.0):
        raise RuntimeError(
            "local direct profile not competitive with cloud quality/latency"
        )
    if not approved_by.strip():
        raise ValueError("operator approval required")
    date = datetime.fromisoformat(report["checked_at"])
    approval = datetime.fromisoformat(approved_at) if approved_at else utc()
    if not (
        approval - timedelta(days=7) <= date <= approval + timedelta(minutes=5)
    ) or approval > utc() + timedelta(minutes=5):
        raise RuntimeError("qualification expired or future-dated")
    expiry = (approval + timedelta(days=30)).isoformat()
    return {
        "format": "jarvis.active.v2",
        "status": "active",
        "release_tag": m["release_tag"],
        "model_id": m["model_id"],
        "artifact_sha256": m["artifact_sha256"],
        "artifact_filename": GGUF_NAME,
        "context_window": 2048,
        "schema_hashes": m["schema_hashes"],
        "prompt_hashes": m["prompt_hashes"],
        "valid_until": expiry,
        "approved_by": approved_by,
        "approved_at": approval.isoformat(),
        "cpu_qualification": report,
        "certified_profiles": [
            {
                "profile": "v2_direct",
                "schema_hash": m["schema_hashes"]["direct"],
                "catalog_contract_hash": NO_TOOL_CATALOG_HASH,
                "status": "canary",
                "approved_by": approved_by,
                "valid_until": expiry,
            }
        ],
    }


def promote(tag, approved_by, push=False):
    m, dest = stage(tag)
    report = read(dest / "cpu-qualification.json")
    pointer = make_pointer(m, report, approved_by)
    if push:
        if capture(["git", "branch", "--show-current"]).strip() != "main":
            raise RuntimeError("push requires checked-out main")
        if capture(["git", "status", "--porcelain", "--untracked-files=no"]).strip():
            raise RuntimeError("push requires clean tracked working tree")
    atomic(POINTER, pointer)
    if push:
        run(["git", "add", "--", str(POINTER.relative_to(ROOT))])
        run(
            [
                "git",
                "commit",
                "-m",
                f"Promote qualified {tag}",
                "--",
                str(POINTER.relative_to(ROOT)),
            ]
        )
        run(["git", "push", "origin", "main"])
    print(
        "Approved pointer written; deploy/apply to activate. Commit pointer if not using --push."
    )


def validate_pointer(pointer, m):
    if pointer.get("format") != "jarvis.active.v2" or pointer.get("status") != "active":
        raise ValueError("not active")
    if (
        pointer.get("release_tag") != m["release_tag"]
        or pointer.get("model_id") != m["model_id"]
        or pointer.get("artifact_sha256") != m["artifact_sha256"]
    ):
        raise ValueError("active candidate mismatch")
    if (
        pointer.get("artifact_filename") != GGUF_NAME
        or pointer.get("context_window") != 2048
    ):
        raise ValueError("manifest path/context mismatch")
    # Recompute policy decision using recorded aggregate metrics, not a trusted 'passed' flag alone.
    expected = make_pointer(
        m, pointer["cpu_qualification"], pointer["approved_by"], pointer["approved_at"]
    )
    if (
        pointer["valid_until"] != expected["valid_until"]
        or datetime.fromisoformat(pointer["valid_until"]) <= utc()
    ):
        raise ValueError("active pointer expired or modified")
    if pointer.get("certified_profiles") != expected["certified_profiles"]:
        raise ValueError("invalid profile certificate")
    if (
        pointer.get("schema_hashes") != m["schema_hashes"]
        or pointer.get("prompt_hashes") != m["prompt_hashes"]
    ):
        raise ValueError("contract mismatch")


def start(m):
    env = model_env(m)
    run(
        COMPOSE
        + ["up", "-d", "--no-deps", "--force-recreate", "--build", "jarvis-core"],
        env=env,
    )
    wait_health("jarvis-core", m["model_id"])
    from contracts import eval_prediction

    # Full CPU qualification was performed before pointer approval; repeat small
    # deterministic smoke on the actual running alias before exposing manifest.
    rows = [
        r
        for r in holdout()
        if r["suite"] == "direct" and r["target"]["language"] == "en"
    ][:3]
    for row in rows:
        reply, elapsed = infer("jarvis-core", m, row)
        if not eval_prediction(row, reply)["strict"] or elapsed > 5:
            raise RuntimeError("runtime smoke failed")


def block(path, reason):
    atomic(
        path,
        {
            "status": "blocked",
            "model_id": "unqualified",
            "artifact_sha256": "0" * 64,
            "artifact_filename": "disabled.gguf",
            "certified_profiles": [],
            "reason": reason,
        },
    )


def apply():
    RUNTIME.mkdir(parents=True, exist_ok=True)
    active = RUNTIME / "active-manifest.json"
    snapshot = RUNTIME / "active-candidate.json"
    pointer = read(POINTER)
    if pointer.get("status") != "active":
        block(active, "no approved repository model")
        print("No approved V2 release: cloud remains active.")
        return
    previous = read(snapshot) if snapshot.exists() else None
    previous_manifest = read(active) if active.exists() else None
    try:
        m, dest = stage(pointer["release_tag"])
        validate_pointer(pointer, m)
    except Exception:
        # Explicit blocked pointer is handled above. A failed new download or
        # validation leaves a previously certified and healthy version intact.
        try:
            if not previous or not previous_manifest:
                raise RuntimeError("no previous release")
            validate_pointer(previous_manifest, previous)
            wait_health("jarvis-core", previous["model_id"])
            print(
                "New release could not be staged; prior healthy certified model retained."
            )
        except Exception:
            block(active, "release validation failed")
        raise
    if previous == m and previous_manifest == pointer:
        try:
            wait_health("jarvis-core", m["model_id"])
            print("Already deployed and healthy.")
            return
        except RuntimeError:
            pass
    # Block routing before replacing sidecar. Existing application stays online.
    block(active, "model rollout")
    try:
        start(m)
        atomic(snapshot, m)
        atomic(active, pointer)
    except Exception:
        # Rollback only if previous certification is still valid, no silent
        # permission downgrade or stale manifest activation.
        if (
            previous
            and previous_manifest
            and previous_manifest.get("status") == "active"
        ):
            try:
                validate_pointer(previous_manifest, previous)
                start(previous)
                atomic(snapshot, previous)
                atomic(active, previous_manifest)
                print("Previous verified model restored.")
            except Exception:
                block(active, "rollback failed; cloud only")
        raise
    print("Active model:", m["model_id"])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    subs = p.add_subparsers(dest="command", required=True)
    a = subs.add_parser("stage")
    a.add_argument("--tag", default="latest")
    a = subs.add_parser("qualify")
    a.add_argument("--tag", default="latest")
    a.add_argument("--compare-cloud", action="store_true")
    a = subs.add_parser("promote")
    a.add_argument("--tag", required=True)
    a.add_argument("--approved-by", required=True)
    a.add_argument("--push", action="store_true")
    subs.add_parser("apply")
    a = p.parse_args()
    MODELS.mkdir(parents=True, exist_ok=True)
    with (MODELS / ".rollout.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if a.command == "stage":
            stage(a.tag)
        elif a.command == "qualify":
            qualify(a.tag, a.compare_cloud)
        elif a.command == "promote":
            promote(a.tag, a.approved_by, a.push)
        else:
            apply()


if __name__ == "__main__":
    main()

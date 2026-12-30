"""Safe dataset selection and integrity checks. Pure CPU; no GPU usage here."""

from __future__ import annotations
import hashlib
import json
import re
import zipfile
from datetime import datetime
from pathlib import Path

from contracts import canonical, norm, parse_output, summarize, gate

FORMAT = "jarvis.dataset.v2"
PARTS = ("train.jsonl", "validation.jsonl", "test.jsonl")
STAMP = re.compile(r"^\d{8}T\d{6}Z$")
MAX_BUNDLE = 200 * 1024 * 1024
MAX_MEMBER = 150 * 1024 * 1024


def sha_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def read_manifest(path):
    if path.stat().st_size > MAX_BUNDLE:
        raise ValueError(f"bundle too large: {path.name}")
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(names)) or set(names) != {"manifest.json", *PARTS}:
            raise ValueError(f"unexpected/missing archive entries: {path.name}")
        info = z.getinfo("manifest.json")
        if info.file_size > 128 * 1024:
            raise ValueError("large manifest")
        if any(z.getinfo(p).file_size > MAX_MEMBER for p in PARTS):
            raise ValueError("large partition")
        manifest = json.loads(z.read("manifest.json"))
    stamp = manifest.get("created_at", "")
    if manifest.get("format") != FORMAT or not STAMP.fullmatch(stamp):
        raise ValueError(f"wrong format/version timestamp: {path.name}")
    datetime.strptime(stamp, "%Y%m%dT%H%M%SZ")
    if not isinstance(manifest.get("publication_safe"), bool):
        raise ValueError("publication_safe must be boolean")
    if manifest.get("dataset_id") != f"jarvis-core-v2-{stamp}":
        raise ValueError("dataset ID does not match immutable timestamp")
    return manifest


def choose_latest(folder, explicit_id=None):
    folder = Path(folder)
    # only files with the intended archive naming convention, no arbitrary Drive crawl
    files = sorted(folder.glob("jarvis-core-v2-dataset-*.zip"))
    if not files:
        raise FileNotFoundError(f"No dataset bundles in {folder}")
    candidates = []
    for path in files:
        # Fail visibly on a malformed candidate, avoid an unnoticed downgrade.
        m = read_manifest(path)
        if explicit_id is None or m["dataset_id"] == explicit_id:
            candidates.append((m["created_at"], path, m))
    if not candidates:
        raise FileNotFoundError(f"no matching dataset {explicit_id}")
    candidates.sort(key=lambda x: x[0])
    if len(candidates) > 1 and candidates[-1][0] == candidates[-2][0]:
        raise ValueError("duplicate dataset version, remove ambiguity")
    return candidates[-1][1], candidates[-1][2]


def load_bundle(path, locked_test=()):
    m = read_manifest(path)
    splits = {}
    ids = set()
    prompt_split = {}
    families = {}
    locked = {norm(r["prompt"]) for r in locked_test}
    locked_ids = {r["id"] for r in locked_test}
    locked_families = {r["family"] for r in locked_test}

    with zipfile.ZipFile(path) as z:
        for part in PARTS:
            raw = z.read(part)
            if hashlib.sha256(raw).hexdigest() != m.get("sha256", {}).get(part):
                raise ValueError(f"checksum mismatch: {part}")
            rows = [
                json.loads(line)
                for line in raw.decode("utf-8").splitlines()
                if line.strip()
            ]
            if len(rows) != m.get("counts", {}).get(part) or not rows:
                raise ValueError(f"count mismatch: {part}")
            for r in rows:
                if set(r) - {"id", "family", "suite", "prompt", "target", "accepted"}:
                    raise ValueError("unknown dataset field")
                if not all(
                    isinstance(r.get(k), str) and r[k].strip()
                    for k in ("id", "family", "suite", "prompt")
                ):
                    raise ValueError("empty row field")
                if (
                    len(r["prompt"]) > 2000
                    or len(r["family"]) > 120
                    or len(r["id"]) > 180
                ):
                    raise ValueError("row too long")
                if r["suite"] not in ("intent", "direct"):
                    raise ValueError("unknown suite")
                if r["id"] in ids:
                    raise ValueError(f"duplicate id: {r['id']}")
                ids.add(r["id"])
                key = norm(r["prompt"])
                # Same raw user question may appear in both suites within a split.
                # It must not appear across splits, even with a different task.
                if key in prompt_split and prompt_split[key] != part:
                    raise ValueError("prompt leakage across splits")
                prompt_split[key] = part
                if r["family"] in families and families[r["family"]] != part:
                    raise ValueError("family leakage")
                families[r["family"]] = part
                if key in locked or r["id"] in locked_ids or r["family"] in locked_families:
                    raise ValueError("locked holdout leakage")
                target = parse_output(r["suite"], canonical(r["target"]))
                if r["suite"] == "direct" and (
                    "accepted" in r
                    and (
                        not isinstance(r["accepted"], list)
                        or not r["accepted"]
                        or not all(
                            isinstance(s, str) and s.strip() for s in r["accepted"]
                        )
                    )
                ):
                    raise ValueError("invalid accepted answers")
                if (
                    r["suite"] == "direct"
                    and r.get("accepted")
                    and norm(target["reply"]) not in {norm(x) for x in r["accepted"]}
                ):
                    raise ValueError("reference not in accepted answers")
            # Exact duplicate check within task+partition
            if len({(r["suite"], norm(r["prompt"])) for r in rows}) != len(rows):
                raise ValueError("duplicate row")
            splits[part] = rows
    if len(splits["train.jsonl"]) < 100:
        raise ValueError("training set too small")
    for part in ("validation.jsonl", "test.jsonl"):
        perfect = {r["id"]: canonical(r["target"]) for r in splits[part]}
        ok, reason = gate(summarize(splits[part], perfect))
        if not ok:
            raise ValueError(f"evaluation coverage/labels invalid: {part}: {reason}")
    if locked_test:
        ok, reason = gate(summarize(locked_test, {r["id"]: canonical(r["target"]) for r in locked_test}))
        if not ok:
            raise ValueError(f"invalid locked holdout: {reason}")
        if len(locked_ids) != len(locked_test):
            raise ValueError("duplicate locked holdout IDs")
    return m, splits


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    tmp.replace(path)

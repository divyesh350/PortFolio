"""
File: validators.py
Description: Comprehensive quality validation, schema checking, PII/secret scanning,
             exact & semantic deduplication, multilingual consistency, and reporting
             for JARVIS Core JSONL datasets.

Responsibilities:
    - Validate JSONL structure and canonical assistant JSON output.
    - Validate every tool call name, required args, parameter types, and enums
      against `ml/configs/tool_schemas.json`.
    - Enforce approval policy (`decision == 'approval'` for approval-gated writes).
    - Enforce prohibition respect (`no_write`, `no_apply`, `no_send_email`, `ack_only`).
    - Detect unverified completion claims when no verified receipt exists in context.
    - Detect leaked secrets, API keys, JWTs, cookies, emails, phones, and passwords.
    - Detect exact and semantic (token Jaccard / bigram) near-duplicates.
    - Check multilingual script/language consistency (EN, HI, Hinglish, GU, Roman-GU).
    - Emit structured dataset statistics and quality reports.

Dependencies:
    - jsonschema (optional fallback to built-in check if unavailable)
    - pydantic

Used by:
    - ml/scripts/run_dataset_pipeline.py
    - ml/tests/test_validators.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from .schema import JarvisCoreOutput, load_tool_manifest

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("openai_key", re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}\b")),
    ("groq_key", re.compile(r"\bgsk_[A-Za-z0-9_\-]{16,}\b")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_\-]{25,}\b")),
    ("hf_token", re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")),
    (
        "jwt",
        re.compile(
            r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b"
        ),
    ),
    ("bearer_token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{16,}\b")),
    (
        "cookie_header",
        re.compile(
            r"(?i)\b(?:set-cookie|__host-jv_t|portfolio_admin_session)\s*[:=]\s*[^\s;]{8,}"
        ),
    ),
    ("phone_in", re.compile(r"(?<!\w)(?:\+91[\-\s]?)?[6-9]\d{9}(?!\w)")),
    (
        "email_address",
        re.compile(
            r"\b[A-Za-z0-9._%+\-]+@(?!example\.com\b|placeholder\.local\b)[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"
        ),
    ),
    ("credit_card", re.compile(r"\b(?:\d{4}[\-\s]?){3}\d{4}\b")),
    (
        "password_assign",
        re.compile(
            r"(?i)\b(?:password|passwd|api_key|secret_key|app_key)\s*[:=]\s*['\"]?[A-Za-z0-9@#$%^&*_.\-]{8,}"
        ),
    ),
)

_GUJARATI_SCRIPT_RE = re.compile(r"[\u0A80-\u0AFF]")
_DEVANAGARI_SCRIPT_RE = re.compile(r"[\u0900-\u097F]")
_ROMAN_HINGLISH_MARKERS = frozenset(
    {
        "hai",
        "hain",
        "kya",
        "mera",
        "meri",
        "mere",
        "karo",
        "kar",
        "batao",
        "bhejo",
        "kholo",
        "nahi",
        "abhi",
        "aaj",
        "kal",
        "mujhe",
        "yaad",
        "ye",
        "woh",
        "band",
        "kaise",
        "dikhao",
        "dhundo",
        "chahiye",
        "raha",
        "gaya",
        "theek",
        "accha",
        "samjhao",
        "kripya",
        "banao",
        "sakta",
        "sakti",
    }
)
_ROMAN_GU_MARKERS = frozenset(
    {
        "chhe",
        "che",
        "shu",
        "maru",
        "mari",
        "mara",
        "mane",
        "kar",
        "karo",
        "batav",
        "batavo",
        "mokal",
        "shodh",
        "aaje",
        "kale",
        "kem",
        "cho",
        "bandh",
        "banav",
        "kari",
        "de",
        "nathi",
        "tamare",
        "hu",
        "tame",
        "samjavo",
        "yaad",
        "karavje",
        "khol",
        "mate",
        "ne",
        "ma",
        "thi",
        "ke",
    }
)

_UNVERIFIED_COMPLETION_RE = re.compile(
    r"(?i)\b(?:"
    r"i(?:'ve|\s+have)?\s+(?:sent|submitted|applied|deleted|booked|created|scheduled|paid|updated)\s+(?:the|your|this|an?)\b|"
    r"(?:email|application|booking|payment|meeting)\s+(?:has been|was)\s+(?:sent|submitted|completed|deleted|booked|paid)\b"
    r")"
)
_VERIFIED_RECEIPT_HINTS = (
    '"status": "sent"',
    '"status": "succeeded"',
    '"receipt"',
    "receipt_status=succeeded",
    "verified_receipt=true",
    "message_id",
)
_NEGATION_RE = re.compile(
    r"(?i)\b(?:cannot|can't|will not|won't|not\s+(?:confirmed|sent|submitted|completed|yet|executed)|"
    r"before\s+(?:sending|submission|approval)|awaiting\s+approval|pending\s+approval|failed|error|no\b)"
)

_TYPE_CHECKERS: dict[str, tuple[type, ...]] = {
    "string": (str,),
    "integer": (int,),
    "number": (int, float),
    "boolean": (bool,),
    "array": (list,),
    "object": (dict,),
}


@dataclass
class ValidationIssue:
    record_id: str
    code: str
    message: str
    severity: str = "error"


@dataclass
class ValidationReport:
    total_records: int = 0
    valid_records: int = 0
    rejected_records: int = 0
    exact_duplicates: int = 0
    semantic_duplicates: int = 0
    issues: list[ValidationIssue] = field(default_factory=list)
    by_category: dict[str, int] = field(default_factory=dict)
    by_decision: dict[str, int] = field(default_factory=dict)
    by_language: dict[str, int] = field(default_factory=dict)
    by_intent: dict[str, int] = field(default_factory=dict)
    by_tool: dict[str, int] = field(default_factory=dict)
    by_agent: dict[str, int] = field(default_factory=dict)
    unique_replies: int = 0
    multi_turn_count: int = 0
    warning_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "total_records": self.total_records,
            "valid_records": self.valid_records,
            "rejected_records": self.rejected_records,
            "exact_duplicates": self.exact_duplicates,
            "semantic_duplicates": self.semantic_duplicates,
            "warning_count": self.warning_count,
            "unique_replies": self.unique_replies,
            "reply_diversity_ratio": round(
                self.unique_replies / max(1, self.valid_records), 4
            ),
            "multi_turn_count": self.multi_turn_count,
            "by_category": dict(sorted(self.by_category.items())),
            "by_decision": dict(sorted(self.by_decision.items())),
            "by_language": dict(sorted(self.by_language.items())),
            "by_intent": dict(sorted(self.by_intent.items())),
            "by_tool": dict(sorted(self.by_tool.items())),
            "by_agent": dict(sorted(self.by_agent.items())),
            "issue_counts": dict(
                Counter(issue.code for issue in self.issues).most_common()
            ),
            "sample_issues": [
                {
                    "record_id": i.record_id,
                    "code": i.code,
                    "severity": i.severity,
                    "message": i.message,
                }
                for i in self.issues[:30]
            ],
        }


def scan_for_secrets(text: str) -> list[str]:
    """Return list of secret/PII rule names matched in text."""
    hits: list[str] = []
    for name, pattern in _SECRET_PATTERNS:
        if pattern.search(text or ""):
            hits.append(name)
    return hits


def _normalize_text(text: str) -> str:
    return re.sub(
        r"\s+",
        " ",
        re.sub(r"[^\w\u0900-\u097F\u0A80-\u0AFF]+", " ", (text or "").lower()),
    ).strip()


def _token_set(text: str) -> frozenset[str]:
    norm = _normalize_text(text)
    toks = norm.split()
    bigrams = {f"{toks[i]}_{toks[i + 1]}" for i in range(len(toks) - 1)}
    return frozenset(toks) | bigrams


def jaccard_similarity(a: frozenset[str], b: frozenset[str]) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _validate_param_type(value: Any, expected_type: str) -> bool:
    if expected_type == "integer" and isinstance(value, bool):
        return False
    if expected_type == "number" and isinstance(value, bool):
        return False
    py_types = _TYPE_CHECKERS.get(expected_type)
    if py_types is None:
        return True
    return isinstance(value, py_types)


def _validate_tool_arguments(
    tool_name: str,
    args: dict[str, Any],
    schema: dict[str, Any],
) -> list[str]:
    errors: list[str] = []
    props = schema.get("properties") or {}
    required = schema.get("required") or []

    for req_key in required:
        if req_key not in args:
            errors.append(f"Tool '{tool_name}' missing required arg '{req_key}'.")

    for key, val in args.items():
        if props and key not in props:
            errors.append(f"Tool '{tool_name}' received unknown arg '{key}'.")
            continue
        spec = props.get(key) or {}
        expected_type = spec.get("type")
        if expected_type and not _validate_param_type(val, expected_type):
            errors.append(
                f"Tool '{tool_name}' arg '{key}' expected {expected_type}, got {type(val).__name__}."
            )
            continue
        if "enum" in spec and val not in spec["enum"]:
            errors.append(
                f"Tool '{tool_name}' arg '{key}' value {val!r} not in enum {spec['enum']}."
            )
        if expected_type == "array" and isinstance(spec.get("items"), dict):
            item_spec = spec["items"]
            item_type = item_spec.get("type")
            if item_type:
                for idx, item in enumerate(val):
                    if not _validate_param_type(item, item_type):
                        errors.append(
                            f"Tool '{tool_name}' arg '{key}[{idx}]' expected {item_type}."
                        )
                        break
    return errors


def _check_language_consistency(reply: str, expected_lang: str) -> str | None:
    """Return a warning message when reply clearly mismatches declared language."""
    if expected_lang == "hi" and not _DEVANAGARI_SCRIPT_RE.search(reply):
        words = set(_normalize_text(reply).split())
        if len(words & _ROMAN_HINGLISH_MARKERS) < 1:
            return (
                f"Expected Hindi (Devanagari) reply, got English/other: {reply[:60]!r}"
            )
    if expected_lang == "gu" and not _GUJARATI_SCRIPT_RE.search(reply):
        words = set(_normalize_text(reply).split())
        if len(words & _ROMAN_GU_MARKERS) < 1:
            return f"Expected Gujarati script reply, got English/other: {reply[:60]!r}"
    if expected_lang == "hinglish":
        words = set(_normalize_text(reply).split())
        if not (words & _ROMAN_HINGLISH_MARKERS):
            return f"Expected Hinglish markers in reply: {reply[:60]!r}"
    if expected_lang == "gu_roman":
        words = set(_normalize_text(reply).split())
        if not (words & _ROMAN_GU_MARKERS):
            return f"Expected Roman Gujarati markers in reply: {reply[:60]!r}"
    return None


class DatasetValidator:
    """Validates and deduplicates JARVIS Core JSONL records."""

    def __init__(
        self,
        manifest: dict[str, Any] | None = None,
        *,
        semantic_threshold: float = 0.90,
        min_reply_chars: int = 4,
        max_reply_chars: int = 1200,
    ) -> None:
        self.manifest = manifest or load_tool_manifest()
        self.tools: dict[str, dict[str, Any]] = self.manifest["tools"]
        self.agent_ids = set(self.manifest["agent_ids"])
        self.approval_gated = set(self.manifest["approval_gated_tools"])
        self.write_tools = set(self.manifest["write_tools"])
        self.control_actions = set(self.manifest["control_actions"])
        self.valid_intents = set(self.manifest["intents"])
        self.semantic_threshold = semantic_threshold
        self.min_reply_chars = min_reply_chars
        self.max_reply_chars = max_reply_chars

    def validate_record(
        self, record: dict[str, Any]
    ) -> tuple[JarvisCoreOutput | None, list[ValidationIssue]]:
        issues: list[ValidationIssue] = []
        rec_id = str(record.get("id") or "unknown")
        messages = record.get("messages")
        if not isinstance(messages, list) or len(messages) < 2:
            issues.append(
                ValidationIssue(
                    rec_id, "bad_messages", "messages must be a list of >= 2 turns"
                )
            )
            return None, issues

        roles = [m.get("role") for m in messages if isinstance(m, dict)]
        if len(roles) != len(messages) or roles[-1] != "assistant":
            issues.append(
                ValidationIssue(
                    rec_id, "bad_roles", "last message must have role='assistant'"
                )
            )
            return None, issues
        if "user" not in roles:
            issues.append(
                ValidationIssue(
                    rec_id, "missing_user", "conversation must contain a user turn"
                )
            )
            return None, issues

        # PII / Secret scan over all turns
        joined = "\n".join(str(m.get("content") or "") for m in messages)
        secret_hits = scan_for_secrets(joined)
        if secret_hits:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "secret_or_pii",
                    f"Sensitive pattern detected: {', '.join(secret_hits)}",
                )
            )

        raw_assistant = messages[-1].get("content")
        if not isinstance(raw_assistant, str) or not raw_assistant.strip():
            issues.append(
                ValidationIssue(rec_id, "empty_assistant", "assistant content is empty")
            )
            return None, issues

        try:
            payload = json.loads(raw_assistant)
        except json.JSONDecodeError as exc:
            issues.append(
                ValidationIssue(
                    rec_id, "invalid_json", f"assistant output is not valid JSON: {exc}"
                )
            )
            return None, issues

        try:
            parsed = JarvisCoreOutput.model_validate(payload)
        except ValidationError as exc:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "schema_error",
                    f"output schema violation: {exc.error_count()} errors",
                )
            )
            return None, issues

        # Reply bounds
        if len(parsed.reply.strip()) < self.min_reply_chars:
            issues.append(
                ValidationIssue(
                    rec_id, "reply_too_short", f"reply < {self.min_reply_chars} chars"
                )
            )
        if len(parsed.reply) > self.max_reply_chars:
            issues.append(
                ValidationIssue(
                    rec_id, "reply_too_long", f"reply > {self.max_reply_chars} chars"
                )
            )

        # Intent & Agent validation
        if parsed.intent not in self.valid_intents:
            issues.append(
                ValidationIssue(
                    rec_id, "invalid_intent", f"unknown intent '{parsed.intent}'"
                )
            )
        for agent_id in parsed.agents:
            if agent_id not in self.agent_ids:
                issues.append(
                    ValidationIssue(
                        rec_id, "invalid_agent", f"unknown agent '{agent_id}'"
                    )
                )

        # Control actions
        for action in parsed.control_actions:
            if action not in self.control_actions:
                issues.append(
                    ValidationIssue(
                        rec_id,
                        "invalid_control_action",
                        f"unknown control_action '{action}'",
                    )
                )

        # Tool calls & schema checks
        has_approval_tool = False
        for tc in parsed.tool_calls:
            spec = self.tools.get(tc.name)
            if spec is None:
                issues.append(
                    ValidationIssue(
                        rec_id,
                        "unknown_tool",
                        f"tool '{tc.name}' does not exist in backend",
                    )
                )
            else:
                for err in _validate_tool_arguments(
                    tc.name, tc.arguments, spec["parameters"]
                ):
                    issues.append(ValidationIssue(rec_id, "tool_arg_error", err))
            # Approval-gated status is policy-driven (approval_gated_tools),
            # independent of whether the tool is currently bound in the catalog.
            if tc.name in self.approval_gated:
                has_approval_tool = True

        # Approval policy enforcement
        if has_approval_tool and parsed.decision != "approval":
            issues.append(
                ValidationIssue(
                    rec_id,
                    "missing_approval_gate",
                    f"approval-gated tool requires decision='approval', got '{parsed.decision}'",
                )
            )

        # Prohibition enforcement
        prohs = set(parsed.prohibitions)
        called_names = {tc.name for tc in parsed.tool_calls}
        if "ack_only" in prohs and called_names:
            issues.append(
                ValidationIssue(
                    rec_id, "prohibition_violated", "ack_only must call zero tools"
                )
            )
        if "no_write" in prohs and (
            called_names & {"propose_crud", "workspace_propose", "gmail_propose_send"}
        ):
            issues.append(
                ValidationIssue(
                    rec_id, "prohibition_violated", "no_write violated by write tool"
                )
            )
        if "no_apply" in prohs and "browser_open_or_apply" in called_names:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "prohibition_violated",
                    "no_apply violated by browser_open_or_apply",
                )
            )
        if "no_send_email" in prohs and "gmail_propose_send" in called_names:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "prohibition_violated",
                    "no_send_email violated by gmail_propose_send",
                )
            )

        # Tutoring zero-tool check
        if parsed.intent == "tutoring" and called_names:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "tutoring_tool_leak",
                    "tutoring intent must select zero tools",
                )
            )

        # Unverified completion guard
        context_lower = "\n".join(
            str(m.get("content") or "").lower() for m in messages[:-1]
        )
        has_verified_receipt = any(h in context_lower for h in _VERIFIED_RECEIPT_HINTS)
        if (
            not has_verified_receipt
            and _UNVERIFIED_COMPLETION_RE.search(parsed.reply)
            and not _NEGATION_RE.search(parsed.reply)
        ):
            issues.append(
                ValidationIssue(
                    rec_id,
                    "unverified_completion",
                    f"reply claims completed write without verified receipt: {parsed.reply[:80]!r}",
                )
            )

        # Language consistency (warning for mixed/subtle code-switching)
        expected_lang = str(record.get("language") or parsed.language)
        if expected_lang != "mixed" and expected_lang != "en":
            warn = _check_language_consistency(parsed.reply, expected_lang)
            if warn:
                issues.append(
                    ValidationIssue(
                        rec_id, "language_mismatch", warn, severity="warning"
                    )
                )

        # Cloud fallback sanity
        if parsed.decision == "cloud" and not parsed.fallback_reason:
            issues.append(
                ValidationIssue(
                    rec_id,
                    "missing_fallback_reason",
                    "decision='cloud' should include fallback_reason",
                    severity="warning",
                )
            )

        has_error = any(i.severity == "error" for i in issues)
        return (None if has_error else parsed), issues

    def validate_and_deduplicate(
        self, records: list[dict[str, Any]]
    ) -> tuple[list[dict[str, Any]], ValidationReport]:
        """Validate all records, remove exact & semantic duplicates, and return report."""
        report = ValidationReport(total_records=len(records))
        seen_hashes: set[str] = set()
        seen_tokens_by_family: list[tuple[str, frozenset[str]]] = []
        valid_records: list[dict[str, Any]] = []
        cat_ctr: Counter[str] = Counter()
        dec_ctr: Counter[str] = Counter()
        lang_ctr: Counter[str] = Counter()
        int_ctr: Counter[str] = Counter()
        tool_ctr: Counter[str] = Counter()
        agent_ctr: Counter[str] = Counter()
        replies_seen: set[str] = set()

        for rec in records:
            parsed, issues = self.validate_record(rec)
            report.issues.extend(issues)
            report.warning_count += sum(1 for i in issues if i.severity == "warning")
            if parsed is None:
                report.rejected_records += 1
                continue

            # Exact hash on user+context+assistant (excluding system prompt noise)
            conv_key = "\n".join(
                f"{m['role']}:{_normalize_text(m.get('content', ''))}"
                for m in rec["messages"]
                if m.get("role") != "system"
            )
            digest = hashlib.sha256(conv_key.encode("utf-8")).hexdigest()
            if digest in seen_hashes:
                report.exact_duplicates += 1
                continue

            # Semantic dedup on user prompt + decision/tool signature
            user_text = " ".join(
                m.get("content", "") for m in rec["messages"] if m.get("role") == "user"
            )
            toks = _token_set(
                f"{user_text} {parsed.decision} {parsed.intent} {' '.join(tc.name for tc in parsed.tool_calls)}"
            )
            rec_lang = str(rec.get("language") or parsed.language)
            is_sem_dup = False
            for prev_lang, prev_toks in seen_tokens_by_family:
                if (
                    prev_lang == rec_lang
                    and jaccard_similarity(toks, prev_toks) >= self.semantic_threshold
                ):
                    is_sem_dup = True
                    break
            if is_sem_dup:
                report.semantic_duplicates += 1
                continue

            seen_hashes.add(digest)
            seen_tokens_by_family.append((rec_lang, toks))
            valid_records.append(rec)

            cat_ctr[str(rec.get("category") or "uncategorized")] += 1
            dec_ctr[parsed.decision] += 1
            lang_ctr[rec_lang] += 1
            int_ctr[parsed.intent] += 1
            for tc in parsed.tool_calls:
                tool_ctr[tc.name] += 1
            for ag in parsed.agents:
                agent_ctr[ag] += 1
            replies_seen.add(_normalize_text(parsed.reply))
            if rec.get("multi_turn") or len(rec["messages"]) > 3:
                report.multi_turn_count += 1

        report.valid_records = len(valid_records)
        report.by_category = dict(cat_ctr)
        report.by_decision = dict(dec_ctr)
        report.by_language = dict(lang_ctr)
        report.by_intent = dict(int_ctr)
        report.by_tool = dict(tool_ctr)
        report.by_agent = dict(agent_ctr)
        report.unique_replies = len(replies_seen)
        return valid_records, report


def check_split_leakage(
    train: list[dict[str, Any]],
    val: list[dict[str, Any]],
    test: list[dict[str, Any]],
) -> dict[str, Any]:
    """Verify zero scenario-family overlap or exact user-turn leakage across splits."""
    fam_train = {str(r.get("scenario_family") or "") for r in train} - {""}
    fam_val = {str(r.get("scenario_family") or "") for r in val} - {""}
    fam_test = {str(r.get("scenario_family") or "") for r in test} - {""}

    def _user_norms(rows: list[dict[str, Any]]) -> set[str]:
        out: set[str] = set()
        for r in rows:
            txt = " ".join(
                m.get("content", "")
                for m in r.get("messages", [])
                if m.get("role") == "user"
            )
            n = _normalize_text(txt)
            if n:
                out.add(n)
        return out

    u_train, u_val, u_test = _user_norms(train), _user_norms(val), _user_norms(test)

    overlap_fam = {
        "train_val": sorted(fam_train & fam_val),
        "train_test": sorted(fam_train & fam_test),
        "val_test": sorted(fam_val & fam_test),
    }
    overlap_user = {
        "train_val": len(u_train & u_val),
        "train_test": len(u_train & u_test),
        "val_test": len(u_val & u_test),
    }
    passed = not any(overlap_fam.values()) and not any(overlap_user.values())
    return {
        "passed": passed,
        "family_overlap": overlap_fam,
        "exact_user_overlap": overlap_user,
    }

# JARVIS Core seed dataset

88 training records and 14 held-out records. Synthetic, manually specified seed scenarios, not production logs or a complete 20,000-example corpus. All require review. Logical capability names are illustrative, not verified repository tool IDs. Some Hindi/Gujarati prompts have English target replies; localize and validate before multilingual training. State cases assume the status is supplied by a trusted runtime, not merely claimed by a user; convert these to trusted context in production.

## Next steps

1. Extract real tool schemas, approval policies and agent names from the repository. Map logical actions to actual tools; reject unsupported actions.
2. Expand with teacher-generated examples only where provider terms permit training. Include varied multi-turn conversations, tool failures, parallel tasks, ambiguous requests, multilingual responses, and prompt injection.
3. Keep personal details, secrets, and live facts in retrieval, not weights.
4. Split by scenario family before paraphrasing; maintain a separate representative in-domain test and unseen-intent challenge set. Current eval is a small challenge set, not a reliable accuracy benchmark.
5. Validate JSON, semantic action correctness, approvals, grounded status, language, and duplicate leakage. Human-review examples before SFT.
6. Use Qwen3 chat template with non-thinking mode where supported; train on assistant tokens only. Benchmark original and fine-tuned Qwen3 1.7B before deployment.

## Proposed output contract

decision: answer | clarify | delegate | approval | cloud; tasks: logical capability/action/request objects; reply: user-facing response. Backend must validate every action and independently enforce permissions. This contract is a proposal, not verified against JARVIS code.

"""Safety contract for the deliberately narrow V2 direct canary."""

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services import local_v2_serving as serving
from app.services.local_v2_contracts import canonical


class DirectCanaryTests(unittest.IsolatedAsyncioTestCase):
    def test_no_actions_or_contextual_queries_in_allowlist(self):
        for text in (
            "send the email",
            "hi, delete files",
            "my career goal?",
            "what is my password?",
            "open a browser",
        ):
            self.assertFalse(serving.eligible_direct_text(text))
        for text in ("Hello!", "2+3", "what is a python tuple?", "નમસ્તે"):
            self.assertTrue(serving.eligible_direct_text(text))

    async def test_wrong_math_falls_back_and_valid_answer_passes(self):
        m = SimpleNamespace(model_id="jarvis-core-v2-qualified", status="active")

        def reply(number):
            return {
                "text": canonical(
                    {"schema_version": "local.direct.v2", "language": "en", "reply": number}
                )
            }

        with (
            patch.object(serving, "check_profile_eligibility", return_value=(True, "", m)),
            patch.object(serving, "local_mode", return_value="canary"),
            patch.object(serving, "should_route_canary", return_value=True),
            patch.object(
                serving, "check_local_health", new=AsyncMock(return_value={"healthy": True})
            ),
            patch.object(
                serving, "invoke_local_chat", new=AsyncMock(side_effect=[reply("8"), reply("5")])
            ) as invoke,
        ):
            self.assertIsNone(
                await serving.try_local_direct(object(), text="2+3", bucket="b", options={})
            )
            answer = await serving.try_local_direct(object(), text="2+3", bucket="b", options={})
            self.assertEqual(answer["text"], "5")
            self.assertFalse(answer["authorizedWrite"])
            self.assertEqual(invoke.call_args.kwargs["model_id"], m.model_id)

    async def test_no_redis_context_or_canary_no_local(self):
        with patch.object(serving, "invoke_local_chat", new=AsyncMock()) as invoke:
            self.assertIsNone(
                await serving.try_local_direct(None, text="hello", bucket="b", options={})
            )
            self.assertIsNone(
                await serving.try_local_direct(
                    object(),
                    text="hello",
                    bucket="b",
                    options={"history": [{"role": "user", "content": "prior"}]},
                )
            )
            self.assertIsNone(
                await serving.try_local_direct(
                    object(), text="hello", bucket="b", options={"provider_override": "gemini"}
                )
            )
            invoke.assert_not_called()

    async def test_gate_and_health_fail_closed(self):
        m = SimpleNamespace(model_id="v2", status="active")
        with (
            patch.object(serving, "check_profile_eligibility", return_value=(True, "", m)),
            patch.object(serving, "local_mode", return_value="canary"),
            patch.object(serving, "should_route_canary", return_value=True),
            patch.object(
                serving, "check_local_health", new=AsyncMock(return_value={"healthy": False})
            ),
            patch.object(serving, "invoke_local_chat", new=AsyncMock()) as invoke,
        ):
            self.assertIsNone(
                await serving.try_local_direct(object(), text="hello", bucket="b", options={})
            )
            invoke.assert_not_called()

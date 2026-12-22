"""Authenticated Chromium acceptance against Next, FastAPI and disposable Postgres.

Start FastAPI on 127.0.0.1:8117 with a freshly provisioned test database and the
AUTH_SECRET below. Start Next with the same AUTH_SECRET and
FASTAPI_INTERNAL_URL=http://127.0.0.1:8117 on 127.0.0.1:3117.
Run with backend and Playwright libraries installed (PYTHONPATH=backend).
Set JARVIS_BROWSER_DB_IS_DISPOSABLE=1 to authorize fixture writes.
"""

from __future__ import annotations

import os
from pathlib import Path

from app.core.security import AdminSessionPayload, create_session_token
from playwright.sync_api import expect, sync_playwright

ORIGIN = os.environ.get("JARVIS_BROWSER_ORIGIN", "http://127.0.0.1:3117")
SECRET = "jarvis-local-browser-test-secret-only"


def main() -> None:
    if os.environ.get("JARVIS_BROWSER_DB_IS_DISPOSABLE") != "1":
        raise SystemExit(
            "This test writes a synthetic profile. Use only a disposable database."
        )

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME_EXECUTABLE"))
        context = browser.new_context()
        assert (
            context.request.get(ORIGIN + "/api/browser/candidate-profile").status == 401
        )
        staging_env = os.environ.get("JARVIS_BROWSER_STAGING_ENV")
        if staging_env:
            env = dict(
                line.split("=", 1)
                for line in Path(staging_env).read_text().splitlines()
                if line.strip() and not line.lstrip().startswith("#")
            )
            test_login = bool(env.get("JARVIS_TEST_EMAIL") or env.get("JARVIS_TEST_PASSWORD"))
            prefix = "JARVIS_TEST" if test_login else "STAGING_ADMIN"
            login = context.request.post(
                ORIGIN + "/api/auth/login",
                data={
                    "email": env[f"{prefix}_EMAIL"],
                    "password": env[f"{prefix}_PASSWORD"],
                },
            )
            assert login.ok, f"Staging login returned HTTP {login.status}"
        else:
            jwt = create_session_token(
                AdminSessionPayload(
                    sub="synthetic-user",
                    email="synthetic@example.test",
                    name="Synthetic",
                ),
                secret_override=SECRET,
            )
            context.add_cookies(
                [{"name": "portfolio_admin_session", "value": jwt, "url": ORIGIN}]
            )
        initial = context.request.get(ORIGIN + "/api/browser/candidate-profile")
        assert initial.ok, initial.text()
        seeded = context.request.put(
            ORIGIN + "/api/browser/candidate-profile",
            data={
                "version": initial.json()["version"],
                "customAnswersJson": {"Hidden": "Retained"},
            },
        )
        assert seeded.ok, seeded.text()

        first = context.new_page()
        first.goto(ORIGIN + "/browser#profile")
        name = first.get_by_role("textbox", name="Full Name", exact=True)
        name.fill("Synthetic Test User")
        salary = first.get_by_role("textbox", name="Minimum Target Salary (number)")
        salary.fill("5,00,000")
        first.get_by_role("textbox", name="Years Experience", exact=True).fill("0")
        save = first.get_by_role("button", name="Save Candidate Profile")
        with first.expect_response(
            lambda r: r.url.endswith("/candidate-profile") and r.request.method == "PUT"
        ) as saved:
            save.click()
        assert saved.value.status == 200
        assert saved.value.json()["targetSalaryMin"] == 500000
        assert saved.value.json()["customAnswersJson"] == {"Hidden": "Retained"}
        first.reload()
        expect(name).to_have_value("Synthetic Test User")
        expect(salary).to_have_value("500000")

        second = context.new_page()
        second.goto(ORIGIN + "/browser#profile")
        other_name = second.get_by_role("textbox", name="Full Name", exact=True)
        expect(other_name).to_have_value("Synthetic Test User")
        name.fill("First tab")
        other_name.fill("Second tab")
        with first.expect_response(
            lambda r: r.url.endswith("/candidate-profile") and r.request.method == "PUT"
        ) as winner:
            save.click()
        assert winner.value.status == 200
        with second.expect_response(
            lambda r: r.url.endswith("/candidate-profile") and r.request.method == "PUT"
        ) as loser:
            second.get_by_role("button", name="Save Candidate Profile").click()
        assert loser.value.status == 409
        expect(other_name).to_have_value("Second tab")
        persisted = context.request.get(ORIGIN + "/api/browser/candidate-profile")
        assert persisted.json()["fullName"] == "First tab"
        assert persisted.json()["customAnswersJson"] == {"Hidden": "Retained"}
        browser.close()


if __name__ == "__main__":
    main()

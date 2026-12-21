"""Run with Python Playwright against a local Next server using the test secret.

AUTH_SECRET=jarvis-local-browser-test-secret-only pnpm dev -H 127.0.0.1 -p 3117
python tests/browser/candidate_profile.py
Optional CHROME_EXECUTABLE points to a locally installed Chromium or Chrome.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

ORIGIN = "http://127.0.0.1:3117"
SECRET = b"jarvis-local-browser-test-secret-only"


def token() -> str:
    def encode(data: bytes) -> bytes:
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    claims = b'{"sub":"browser-test","email":"browser@example.test","name":"Browser Test"}'
    unsigned = encode(b'{"alg":"HS256"}') + b"." + encode(claims)
    return (unsigned + b"." + encode(hmac.digest(SECRET, unsigned, hashlib.sha256))).decode()


def main() -> None:
    profile = {
        "version": 1,
        "fullName": "Synthetic Test User",
        "phone": "+91 test phone string",
        "yearsExperience": 0,
        "targetRoles": ["Node.js Developer", "AI Full-Stack Developer"],
        "preferredLocations": ["Bengaluru", "Ahmedabad"],
        "workModes": ["Remote", "Hybrid", "On-site"],
        "customAnswersJson": {"Hidden question": "Hidden answer"},
    }
    pending_gets = []
    hold_get = False
    status_override = None
    save_success = "Candidate profile saved."

    def intercept(route):
        url = urlparse(route.request.url)
        if url.path == "/api/browser/providers":
            route.abort("failed")
            return
        if url.path != "/api/browser/candidate-profile":
            route.fulfill(json=[])
            return
        if route.request.method == "GET":
            if hold_get:
                pending_gets.append(route)
            else:
                route.fulfill(json=profile)
            return
        if status_override == "lost_write":
            draft = route.request.post_data_json
            route.fulfill(json={**draft, "version": draft["version"] + 1})
            return
        if status_override == "timeout":
            return
        if status_override:
            route.fulfill(status=status_override, json={"detail": "Unauthorized"})
            return
        draft = route.request.post_data_json
        if draft["version"] != profile["version"]:
            route.fulfill(status=409, json={"detail": "Stale version"})
            return
        salary = draft.pop("targetSalaryMin")
        if salary not in ("5,00,000", "500000"):
            route.fulfill(status=422, json={"detail": [{"loc": ["body", "targetSalaryMin"]}]})
            return
        assert "customAnswersJson" not in draft
        profile.update(draft)
        profile["version"] += 1
        profile["targetSalaryMin"] = 500000
        route.fulfill(json=profile)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROME_EXECUTABLE"))
        context = browser.new_context(viewport={"width": 1440, "height": 1050})
        context.add_cookies([{"name": "portfolio_admin_session", "value": token(), "url": ORIGIN}])
        context.route("**/api/**", intercept)

        context.add_init_script(
            "const timeout = AbortSignal.timeout.bind(AbortSignal); "
            "AbortSignal.timeout = (ms) => timeout(ms === 20000 && window.__jarvisProfileTimeoutTest ? 250 : ms);"
        )
        first = context.new_page()
        # Let the first Strict Mode mount receive its late response after cleanup.
        # Production fetch honors the abort signal. Ignoring it here tests the
        # loader's separate stale response guard as well.
        first.add_init_script("""
            const originalFetch = window.fetch.bind(window);
            window.fetch = (url, options) => {
              if (url === "/api/browser/candidate-profile" && !options?.method) {
                const { signal, ...rest } = options;
                return originalFetch(url, rest);
              }
              return originalFetch(url, options);
            };
        """)
        hold_get = True
        first.goto(ORIGIN + "/browser#profile")
        expect(first.get_by_role("tab", name="Profile", exact=True)).to_have_attribute(
            "aria-selected", "true"
        )
        name = first.get_by_role("textbox", name="Full Name", exact=True)
        expect(name).to_be_disabled()
        assert len(pending_gets) == 2
        pending_gets.pop().fulfill(json=profile)
        hold_get = False
        expect(name).to_have_value("Synthetic Test User")
        name.fill("Draft during stale response")
        with first.expect_response("**/api/browser/candidate-profile") as late_response:
            pending_gets.pop().fulfill(json={**profile, "fullName": "Obsolete name"})
        late_response.value.finished()
        first.evaluate("() => new Promise(resolve => requestAnimationFrame(resolve))")
        expect(name).to_have_value("Draft during stale response")
        name.fill("Synthetic Test User")
        expect(first.get_by_role("textbox", name="Years Experience", exact=True)).to_have_value("0")

        salary = first.get_by_role("textbox", name="Minimum Target Salary (number)")
        save = first.get_by_role("button", name="Save Candidate Profile")
        salary.fill("5,0,000")
        save.click()
        expect(
            first.get_by_text("Enter a non-negative whole number for Minimum Target Salary.")
        ).to_be_visible()
        expect(first.get_by_text(save_success)).to_have_count(0)
        salary.fill("5,00,000")
        status_override = "lost_write"
        save.click()
        expect(first.get_by_text("Could not verify the saved profile.", exact=False)).to_be_visible()
        expect(first.get_by_text(save_success)).to_have_count(0)
        expect(salary).to_have_value("5,00,000")
        status_override = None
        save.click()
        expect(first.get_by_text(save_success)).to_be_visible()
        first.reload()
        expect(first.get_by_role("tab", name="Profile", exact=True)).to_have_attribute(
            "aria-selected", "true"
        )
        expect(salary).to_have_value("500000")
        assert profile["customAnswersJson"] == {"Hidden question": "Hidden answer"}

        second = context.new_page()
        second.goto(ORIGIN + "/browser#profile")
        second.get_by_role("tab", name="Profile", exact=True).click()
        second_name = second.get_by_role("textbox", name="Full Name", exact=True)
        expect(second_name).to_have_value("Synthetic Test User")

        name.fill("First tab saved name")
        save.click()
        expect(first.get_by_text(save_success)).to_be_visible()
        second_name.fill("Second tab unsaved draft")
        second.get_by_role("button", name="Save Candidate Profile").click()
        expect(
            second.get_by_text("Another session saved a newer profile.", exact=False)
        ).to_be_visible()
        expect(second_name).to_have_value("Second tab unsaved draft")
        expect(second.get_by_text(save_success)).to_have_count(0)

        for status, message in (
            (401, "Sign in again to save your candidate profile."),
            ("timeout", "Save timed out."),
        ):
            status_override = status
            if status == "timeout":
                second.evaluate("window.__jarvisProfileTimeoutTest = true")
            second.get_by_role("button", name="Save Candidate Profile").click()
            expect(second.get_by_text(message, exact=False)).to_be_visible(timeout=25_000)
            expect(second_name).to_have_value("Second tab unsaved draft")
            expect(second.get_by_text(save_success)).to_have_count(0)
        browser.close()

    print("Candidate profile browser acceptance passed.")


if __name__ == "__main__":
    main()

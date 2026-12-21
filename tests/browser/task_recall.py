"""Mobile Life OS to Chat check. Use candidate_profile_postgres.py setup.

Run against an empty local disposable database with no provider credentials.
The synthetic task and chat remain in that database for inspection.
"""

import os
from urllib.parse import urlsplit
from uuid import uuid4

from app.core.security import AdminSessionPayload, create_session_token
from candidate_profile_postgres import ORIGIN, SECRET
from playwright.sync_api import expect, sync_playwright


def main() -> None:
    if os.environ.get("JARVIS_BROWSER_DB_IS_DISPOSABLE") != "1" or urlsplit(
        ORIGIN
    ).hostname not in {"127.0.0.1", "localhost"}:
        raise SystemExit("Requires a disposable loopback server")
    title = f"QA local task {uuid4().hex[:8]}"
    session = create_session_token(
        AdminSessionPayload(
            sub="synthetic-user", email="synthetic@example.test", name="Synthetic"
        ),
        secret_override=SECRET,
    )
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.getenv("CHROME_EXECUTABLE")
        )
        context = browser.new_context(viewport={"width": 390, "height": 844})
        context.add_cookies(
            [{"name": "portfolio_admin_session", "value": session, "url": ORIGIN}]
        )
        context.route(
            "**/*",
            lambda route: (
                route.continue_()
                if route.request.url.startswith(ORIGIN + "/")
                else route.abort()
            ),
        )
        page = context.new_page()
        page.goto(ORIGIN + "/life-os")
        page.get_by_placeholder("Task title…").fill(title)
        page.get_by_role("button", name="Add Task", exact=True).click()
        task = page.get_by_text(title, exact=True)
        expect(task).to_be_visible(timeout=10_000)
        page.reload()
        expect(task).to_be_visible(timeout=10_000)
        page.goto(ORIGIN + "/chat")
        page.get_by_placeholder("Message JARVIS…").fill("Show my pending tasks")
        page.get_by_role("button", name="Send", exact=True).click()
        expect(page.get_by_text(title, exact=False).first).to_be_visible(timeout=15_000)
        browser.close()


if __name__ == "__main__":
    main()

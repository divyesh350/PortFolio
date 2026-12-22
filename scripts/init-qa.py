"""Create fresh staging-only credentials. Never read production .env."""

import os
import secrets
from pathlib import Path


def main() -> None:
    target = Path(".env.staging")
    try:
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise SystemExit(
            "Existing .env.staging left unchanged. Edit it to rotate credentials."
        ) from None
    with os.fdopen(fd, "w") as output:
        output.write(
            f"STAGING_POSTGRES_PASSWORD={secrets.token_hex(32)}\n"
            f"STAGING_AUTH_SECRET={secrets.token_hex(48)}\n"
            "JARVIS_TEST_EMAIL=tester@example.test\n"
            f"JARVIS_TEST_PASSWORD={secrets.token_urlsafe(24)}\n"
            "STAGING_PORT=3330\n"
        )
    print("Created private .env.staging. Use its JARVIS_TEST_EMAIL and JARVIS_TEST_PASSWORD.")


if __name__ == "__main__":
    main()

"""Read-only phrasing must set the no_write prohibition."""

from app.services.neural.intent import extract_prohibitions


def test_read_only_and_do_not_mutate_are_no_write() -> None:
    assert "no_write" in extract_prohibitions(
        "This is a read-only question. Do not create, modify, delete or send anything."
    )
    assert "no_write" in extract_prohibitions("Please stay read only and do not send anything.")

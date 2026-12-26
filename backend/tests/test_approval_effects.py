"""A10 effect badges and destination routes come from the field registry."""

from app.services.approval_fields import destination_route, effect_badges


def test_life_os_effects_are_local_only() -> None:
    assert effect_badges("task", "life_os_crud", "create") == ["Local only"]
    assert destination_route("task") == "/life-os?tab=tasks"


def test_connected_effects_disclose_external_writes() -> None:
    assert "Sends email" in effect_badges("", "gmail_send")
    assert "Invites attendees" in effect_badges("", "workspace_write")
    assert "Submits application" in effect_badges("", "browser_apply_submit")

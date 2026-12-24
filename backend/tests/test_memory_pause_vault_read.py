"""Memory pause must not block an explicit vault note read."""

from app.services.neural.routing import _infer_pinned_tool, select_tools_for_agents


def test_paused_memory_vault_prompt_still_pins_read() -> None:
    sliced = select_tools_for_agents(["obsidian"])
    names = {tool["function"]["name"] for tool in sliced}
    assert "obsidian_read_note" in names
    assert "obsidian_search_vault" in names
    pinned = _infer_pinned_tool("Read the JARVIS Router Index note from the vault.", sliced)
    assert pinned == "obsidian_read_note"

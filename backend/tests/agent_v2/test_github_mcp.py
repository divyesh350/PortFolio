import pytest
from pydantic import ValidationError

from app.core.utils import AccountScope
from app.services.agent_runtime.adapters.github_mcp import Repo, extract_prs, trusted, user_key


def test_github_reads_are_scoped_and_fail_closed():
    assert user_key(AccountScope("one", "a")) != user_key(AccountScope("one", "b"))
    repo = Repo(owner="owner", repo="project")
    with pytest.raises(ValidationError):
        Repo(owner="owner", repo="project", action="write")
    with pytest.raises(ValueError):
        trusted("https://backend.composio.dev.example.com", {"backend.composio.dev"})
    with pytest.raises(ValueError):
        extract_prs({"successful": False, "data": []}, repo)
    assert extract_prs(
        {"data": [{"title": "Fix", "number": 3, "html_url": "https://untrusted.invalid"}]}, repo
    ) == [{"title": "Fix", "number": 3, "url": "https://github.com/owner/project/pull/3"}]

import pytest
from pydantic import ValidationError

from app.schemas.response_blocks import SourceItem
from app.services.agent_runtime.response_block_resolver import sanitize_block_url


@pytest.mark.parametrize(
    "url",
    [
        "/\\evil.example",
        "//evil.example",
        "https://user:pass@example.com",
        "/\n/evil.example",
        "javascript:alert(1)",
        "https://[invalid",
    ],
)
def test_unsafe_source_urls_rejected(url: str) -> None:
    assert sanitize_block_url(url) is None
    with pytest.raises(ValidationError):
        SourceItem(label="Source", url=url)


@pytest.mark.parametrize("url", ["/artifacts?id=123", "https://example.com/docs"])
def test_safe_source_urls_preserved(url: str) -> None:
    assert sanitize_block_url(url) == url
    assert SourceItem(label="Source", url=url).url == url

from app.services.background_agents import route_task


def test_delegate_research_and_scout():
    assert route_task("Research Bengaluru startups in the background") == (
        "Research",
        "Bengaluru startups",
    )
    assert route_task("Please run job scout") == ("Job Scout", "Search saved job preferences")


def test_do_not_dispatch_regular_chat_or_external_actions():
    assert route_task("What is research?") is None
    assert route_task("Research companies and email them") is None
    assert route_task("Submit this application") is None

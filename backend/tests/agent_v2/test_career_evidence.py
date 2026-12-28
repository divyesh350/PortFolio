from datetime import UTC, datetime, timedelta

from app.services.job_workflow import score_job_match


def test_missing_data_does_not_invent_title_salary_or_freshness():
    args = {
        "role": "QA",
        "company": "Company",
        "snippet": "",
        "location": None,
        "work_mode": None,
        "readiness": {},
    }
    score, reasons = score_job_match(**args)
    assert "Compensation not listed" in reasons
    assert "Posting date unavailable" in reasons
    assert not any("Title match present" in reason for reason in reasons)
    old, explained = score_job_match(
        **args, posted=datetime.now(UTC) - timedelta(days=47), salary="INR 40000 per month"
    )
    assert old < score
    assert "Listed compensation: INR 40000 per month" in explained

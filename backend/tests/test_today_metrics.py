"""Exercise the aggregate SQL with real rows, including an empty dashboard."""

from datetime import UTC, date, datetime

from sqlalchemy import create_engine

from app.services.today_metrics import today_metrics


def test_metrics_filter_inactive_void_and_out_of_period_records():
    stmt = today_metrics(date(2026, 12, 20), datetime(2026, 12, 1, tzinfo=UTC))
    with create_engine("sqlite://").connect() as db:
        for schema in [
            "HabitDefinition(name, isActive, tenantId, ownerId, quarantineReason)",
            "HabitLog(habitName, logDate, completed, tenantId, ownerId, quarantineReason)",
            "FinanceBudget(id, isActive, monthlyLimitPaise, tenantId, ownerId, quarantineReason)",
            "FinanceEntry(date, type, amountPaise, voidedAt, tenantId, ownerId, quarantineReason)",
            "KnowledgeEmbedding(id, isActive, tenantId, ownerId, status)",
            "ObsidianNoteIndex(id, tenantId, ownerId, quarantineReason)",
        ]:
            db.exec_driver_sql("CREATE TABLE " + schema)
        assert tuple(db.execute(stmt).one()) == (0,) * 7
        db.exec_driver_sql(
            "INSERT INTO HabitDefinition VALUES "
            "('Gym',1,'default','default',NULL),('Walk',0,'default','default',NULL),"
            "('Other',1,'default','other',NULL)"
        )
        db.exec_driver_sql("""INSERT INTO HabitLog VALUES
          ('Gym','2026-12-20',1,'default','default',NULL),
          ('Walk','2026-12-20',1,'default','default',NULL),
          ('Gym','2026-12-19',1,'default','default',NULL)""")
        db.exec_driver_sql(
            "INSERT INTO FinanceBudget VALUES "
            "(1,1,500,'default','default',NULL),(2,0,200,'default','default',NULL)"
        )
        db.exec_driver_sql("""INSERT INTO FinanceEntry VALUES
          ('2026-12-05','expense',50,NULL,'default','default',NULL),
          ('2026-12-07','expense',25,'void','default','default',NULL),
          ('2026-11-03','expense',120,NULL,'default','default',NULL),
          ('2026-12-06','income',300,NULL,'default','default',NULL)""")
        db.exec_driver_sql("""INSERT INTO KnowledgeEmbedding VALUES
          (1,1,'default','default','saved'),
          (2,0,'default','default','saved'),
          (3,1,'default','other-user','saved'),
          (4,1,'default','default','needs_review')""")
        db.exec_driver_sql(
            "INSERT INTO ObsidianNoteIndex VALUES "
            "(1,'default','default',NULL),(2,'default','default',NULL),"
            "(3,'default','other-user',NULL)"
        )
        assert tuple(db.execute(stmt).one()) == (1, 1, 1, 500, 50, 1, 2)

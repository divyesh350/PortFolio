"""Approval-gated domain tools. Execution stays behind the decision service."""

from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal

__all__ = ["execute_crud_proposal", "queue_crud_proposal"]

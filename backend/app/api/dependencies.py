"""Shared FastAPI dependencies. Route signatures still declare access explicitly."""

from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.session import get_db_session

SignedInAdmin = Annotated[AdminSessionPayload, Depends(require_admin)]
DatabaseSession = Annotated[AsyncSession, Depends(get_db_session)]

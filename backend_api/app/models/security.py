# app/models/security.py
#
# Module « Sécurité » (espace admin) : journal des incidents + IP bloquées.
# Les tables sont créées automatiquement au démarrage (Base.metadata.create_all).
from sqlalchemy import Boolean, Column, Index, Integer, String, Text, TIMESTAMP
from sqlalchemy.sql import func

from ..core.database import Base


class SecurityEvent(Base):
    """Un incident de sécurité détecté (application OU machine / serveur)."""

    __tablename__ = "security_events"

    id = Column(Integer, primary_key=True, index=True)

    # auth | web_attack | access | rate_limit | server | system | integrity | external
    category = Column(String(30), nullable=False, index=True)
    # ex. brute_force, sql_injection, ssh_brute_force, root_login, file_modified ...
    event_type = Column(String(60), nullable=False, index=True)
    # info | low | medium | high | critical
    severity = Column(String(10), nullable=False, default="low", index=True)
    # app = détecté par l'API ; host = détecté sur la machine Linux ; external = agent externe
    source = Column(String(20), nullable=False, default="app")

    ip = Column(String(64), nullable=True, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    email = Column(String(120), nullable=True)
    method = Column(String(10), nullable=True)
    path = Column(String(300), nullable=True)
    user_agent = Column(String(300), nullable=True)

    message = Column(String(500), nullable=False)
    details = Column(Text, nullable=True)  # JSON (texte)

    # Même incident répété : on incrémente au lieu de créer 1000 lignes.
    count = Column(Integer, nullable=False, default=1)
    dedupe_key = Column(String(200), nullable=True, index=True)

    # new | acknowledged | resolved
    status = Column(String(15), nullable=False, default="new", index=True)
    handled_by = Column(Integer, nullable=True)
    handled_at = Column(TIMESTAMP, nullable=True)

    created_at = Column(TIMESTAMP, server_default=func.now(), index=True)
    last_seen_at = Column(TIMESTAMP, server_default=func.now(), index=True)

    __table_args__ = (
        Index("ix_security_events_status_sev", "status", "severity"),
    )


class BlockedIP(Base):
    """Adresse IP bloquée par l'admin (ou automatiquement)."""

    __tablename__ = "security_blocked_ips"

    id = Column(Integer, primary_key=True, index=True)
    ip = Column(String(64), nullable=False, unique=True, index=True)
    reason = Column(String(300), nullable=True)
    blocked_by = Column(Integer, nullable=True)  # id admin (NULL = automatique)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    expires_at = Column(TIMESTAMP, nullable=True)  # NULL = permanent
    created_at = Column(TIMESTAMP, server_default=func.now())

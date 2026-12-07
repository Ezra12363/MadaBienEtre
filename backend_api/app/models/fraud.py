# app/models/fraud.py
#
# Module « Anti-fraude » (espace admin) : dossiers de fraude suspectée + historique.
# Les tables sont créées automatiquement au démarrage (Base.metadata.create_all).
#
# Principe (voir FRAUDE.docx) : l'application NE DÉCIDE JAMAIS toute seule qu'une personne
# est fraudeuse. Elle calcule un score de risque, ouvre un DOSSIER avec les preuves, et
# c'est l'administrateur qui tranche (confirmer la fraude / faux positif).
from sqlalchemy import JSON, Column, Float, Index, Integer, String, Text, TIMESTAMP
from sqlalchemy.sql import func

from ..core.database import Base


class FraudCase(Base):
    """Un dossier de fraude suspectée (un par personne + catégorie, tant qu'il est ouvert)."""

    __tablename__ = "fraud_cases"

    id = Column(Integer, primary_key=True, index=True)

    # Personne suspectée (client ou thérapeute) et, si connue, l'autre partie.
    subject_user_id = Column(Integer, nullable=True, index=True)
    subject_role = Column(String(12), nullable=True)  # CLIENT | THERAPIST
    counterpart_user_id = Column(Integer, nullable=True)

    # Dernière réservation / dernier paiement concerné(s)
    booking_id = Column(Integer, nullable=True, index=True)
    payment_id = Column(Integer, nullable=True)

    # payment | booking | negotiation | presence | identity | review | messaging | account | withdrawal
    category = Column(String(30), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    summary = Column(Text, nullable=True)

    risk_score = Column(Float, nullable=False, default=0.0)          # 0.0 -> 1.0
    risk_level = Column(String(10), nullable=False, default="low", index=True)  # low | medium | high | critical

    # [{code, label, weight, category, kind, subject, evidence, detail}, ...]
    signals = Column(JSON, nullable=True)

    # new | investigating | confirmed | dismissed
    status = Column(String(15), nullable=False, default="new", index=True)
    # rules = règles métier + score | manual = ouvert par un admin
    source = Column(String(20), nullable=False, default="rules")

    occurrences = Column(Integer, nullable=False, default=1)
    dedupe_key = Column(String(120), nullable=True, index=True)

    decision_note = Column(Text, nullable=True)
    decided_by = Column(Integer, nullable=True)
    decided_at = Column(TIMESTAMP, nullable=True)

    last_notified_level = Column(String(10), nullable=True)
    last_notified_at = Column(TIMESTAMP, nullable=True)

    created_at = Column(TIMESTAMP, server_default=func.now(), index=True)
    updated_at = Column(TIMESTAMP, server_default=func.now())
    last_seen_at = Column(TIMESTAMP, server_default=func.now(), index=True)

    __table_args__ = (
        Index("ix_fraud_cases_status_level", "status", "risk_level"),
    )


class FraudCaseEvent(Base):
    """Historique d'un dossier. AJOUT SEUL : l'API n'expose ni modification ni suppression
    (audit log non modifiable, par les utilisateurs comme par les admins)."""

    __tablename__ = "fraud_case_events"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, nullable=False, index=True)
    actor_id = Column(Integer, nullable=True)  # NULL = système
    # opened | updated | escalated | notified | rescored | status_changed | note | account_suspended
    action = Column(String(30), nullable=False)
    message = Column(String(500), nullable=True)
    data = Column(JSON, nullable=True)
    created_at = Column(TIMESTAMP, server_default=func.now(), index=True)

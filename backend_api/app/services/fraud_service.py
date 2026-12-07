# app/services/fraud_service.py
"""
Anti-fraude Mada Bien-Être (voir FRAUDE.docx).

Principe : on NE punit jamais automatiquement. Le moteur
  1. collecte des SIGNAUX (règles métier + détection statistique de comportements aberrants) ;
  2. calcule un SCORE DE RISQUE (0 -> 1) en combinant les signaux ;
  3. ouvre / met à jour un DOSSIER (FraudCase) avec les preuves, SEULEMENT s'il y a au moins
     un signal de comportement (un contexte seul — compte récent, pas d'historique — ne suffit pas) ;
  4. notifie les administrateurs (cloche + push) avec les actions Vérifier / Approuver / Rejeter ;
  5. l'ADMIN décide (fraude confirmée / faux positif). Tout est tracé dans fraud_case_events.

Aucune fonction « publique » ne lève d'exception vers l'appelant : la surveillance ne doit
JAMAIS faire échouer une réservation, un paiement ou un avis.

Points d'entrée :
  analyze_booking(db, booking)            lecture seule (endpoint /ai/fraud-detection)
  schedule_check(booking_id, user_ids)    déclenché en arrière-plan par les événements métier
  scan_recent(hours)                      balayage périodique (fraud_scan_loop) / bouton « Lancer une analyse »
  set_status(db, case, status, admin, note)   décision de l'admin
"""
from __future__ import annotations

import logging
import math
import re
import statistics
import threading
import time
from datetime import datetime, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from ..core.config import settings
from ..core.database import SessionLocal
from ..core.user_name import user_display_name
from ..models.booking import Booking
from ..models.fraud import FraudCase, FraudCaseEvent
from ..models.negotiation import Negotiation
from ..models.notification import Notification
from ..models.payment import Payment
from ..models.review import Review
from ..models.therapist import Withdrawal
from ..models.user import User

logger = logging.getLogger(__name__)


# ============================================================
# RÉGLAGES (surchargeables dans .env / config.py)
# ============================================================

def _cfg(name: str, default):
    return getattr(settings, name, default)


def enabled() -> bool:
    return bool(_cfg("FRAUD_ENABLED", True))


def min_score() -> float:
    return float(_cfg("FRAUD_CASE_MIN_SCORE", 0.45))


LEVELS = ("low", "medium", "high", "critical")
LEVEL_LABELS = {"low": "Faible", "medium": "Moyen", "high": "Élevé", "critical": "Critique"}
LEVEL_RANK = {lvl: i for i, lvl in enumerate(LEVELS)}
STATUSES = ("new", "investigating", "confirmed", "dismissed")
OPEN_STATUSES = ("new", "investigating")

CATEGORY_LABELS = {
    "payment": "Paiement",
    "booking": "Réservation",
    "negotiation": "Négociation",
    "presence": "Présence / GPS",
    "identity": "Identité / comptes multiples",
    "review": "Avis",
    "messaging": "Messagerie",
    "account": "Compte",
    "withdrawal": "Retrait",
}

# Anti-spam : une notification max par dossier toutes les N secondes (sauf escalade de niveau)
NOTIFY_COOLDOWN_SECONDS = int(_cfg("FRAUD_NOTIFY_COOLDOWN_SECONDS", 1800))

_case_lock = threading.Lock()
_hook_lock = threading.Lock()
_last_hook: Dict[str, float] = {}


def level_for(score: float) -> str:
    if score >= 0.85:
        return "critical"
    if score >= 0.65:
        return "high"
    if score >= 0.45:
        return "medium"
    return "low"


def _now() -> datetime:
    return datetime.utcnow()


def iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() + "Z" if dt else None


# ============================================================
# OUTILS
# ============================================================

def sig(
    code: str,
    label: str,
    weight: float,
    category: str,
    *,
    subject: str,
    kind: str = "behavior",
    evidence: Optional[Dict[str, Any]] = None,
    detail: str = "",
) -> Dict[str, Any]:
    """Un signal. kind = 'behavior' (comportement suspect) | 'context' (simple contexte, jamais suffisant seul)."""
    return {
        "code": code,
        "label": label,
        "weight": round(min(max(float(weight), 0.0), 0.95), 2),
        "category": category,
        "kind": kind,
        "subject": subject,  # client | therapist
        "evidence": evidence or {},
        "detail": detail,
    }


def combine(signals: Iterable[Dict[str, Any]]) -> float:
    """Combinaison « ou-bruité » : plusieurs signaux faibles pèsent, sans jamais dépasser 1."""
    p = 1.0
    for s in signals:
        p *= 1.0 - float(s["weight"])
    return round(1.0 - p, 3)


def _ids(rows, n: int = 8) -> List[int]:
    out = []
    for r in rows:
        out.append(int(r[0] if isinstance(r, (tuple, list)) or hasattr(r, "_mapping") else r))
        if len(out) >= n:
            break
    return out


def _haversine_km(lat1, lon1, lat2, lon2) -> float:
    r = 6371.0
    p1, p2 = math.radians(float(lat1)), math.radians(float(lat2))
    dp = p2 - p1
    dl = math.radians(float(lon2) - float(lon1))
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _mask_phone(phone: Optional[str]) -> str:
    digits = re.sub(r"\D", "", phone or "")
    return ("•••• " + digits[-3:]) if len(digits) >= 3 else "••••"


def _name(db: Session, user_id: Optional[int]) -> str:
    if not user_id:
        return "Inconnu"
    try:
        u = db.query(User).filter(User.id == user_id).first()
        return (user_display_name(u) if u else None) or f"Utilisateur #{user_id}"
    except Exception:  # noqa: BLE001
        return f"Utilisateur #{user_id}"


# ============================================================
# RÈGLES — CLIENT
# ============================================================

def _client_signals(db: Session, client_id: int, now: datetime) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    C = "client"

    # Annulations répétées (24 h)
    q24 = db.query(Booking.id).filter(
        Booking.client_id == client_id,
        Booking.status == "cancelled_by_client",
        Booking.updated_at >= now - timedelta(hours=24),
    )
    n24 = q24.count()
    if n24 >= 3:
        out.append(sig(
            "client_cancel_burst", f"{n24} annulations en 24 h", 0.35 + 0.05 * min(n24 - 3, 5), "booking",
            subject=C, evidence={"count": n24, "window": "24 h", "booking_ids": _ids(q24.limit(8).all())},
            detail="Le client annule de façon répétée : possible blocage volontaire des thérapeutes.",
        ))

    # Annulations après affectation d'un thérapeute (30 j)
    q30 = db.query(Booking.id).filter(
        Booking.client_id == client_id,
        Booking.status == "cancelled_by_client",
        Booking.therapist_id.isnot(None),
        Booking.updated_at >= now - timedelta(days=30),
    )
    n30 = q30.count()
    if n30 >= 3:
        out.append(sig(
            "client_cancel_after_assign", f"{n30} annulations après acceptation du thérapeute (30 j)", 0.30, "booking",
            subject=C, evidence={"count": n30, "window": "30 j", "booking_ids": _ids(q30.limit(8).all())},
            detail="Annulations alors qu'un thérapeute était déjà engagé (déplacement perdu).",
        ))

    # Rafale de réservations
    n1h = db.query(Booking.id).filter(
        Booking.client_id == client_id, Booking.created_at >= now - timedelta(hours=1)
    ).count()
    rows24 = db.query(Booking.id, Booking.status).filter(
        Booking.client_id == client_id, Booking.created_at >= now - timedelta(hours=24)
    ).all()
    total24 = len(rows24)
    done24 = sum(1 for _i, st in rows24 if st == "completed")
    if n1h >= 5:
        out.append(sig(
            "client_booking_flood", f"{n1h} réservations créées en 1 heure", 0.35, "booking",
            subject=C, evidence={"count": n1h, "window": "1 h"},
            detail="Création massive de réservations : possible blocage de thérapeutes ou test automatisé.",
        ))
    elif total24 >= 8 and done24 / max(total24, 1) < 0.2:
        out.append(sig(
            "client_booking_flood", f"{total24} réservations en 24 h, presque aucune honorée", 0.40, "booking",
            subject=C, evidence={"count": total24, "completed": done24, "window": "24 h"},
        ))

    # Ne finalise jamais
    total_all = db.query(Booking.id).filter(Booking.client_id == client_id).count()
    if total_all >= 6:
        completed_all = db.query(Booking.id).filter(
            Booking.client_id == client_id, Booking.status == "completed"
        ).count()
        if completed_all == 0:
            out.append(sig(
                "client_no_completion", f"{total_all} réservations, aucune terminée", 0.30, "booking",
                subject=C, evidence={"total": total_all, "completed": 0},
            ))

    # Paiements échoués / test de cartes
    failed = db.query(Payment.id, Payment.created_at).filter(
        Payment.user_id == client_id, Payment.status == "failed",
        Payment.created_at >= now - timedelta(hours=24),
    ).all()
    if len(failed) >= 3:
        last_hour = [1 for _i, ts in failed if ts and ts >= now - timedelta(hours=1)]
        if len(last_hour) >= 3:
            out.append(sig(
                "client_card_testing", f"{len(last_hour)} paiements refusés en 1 heure", 0.50, "payment",
                subject=C, evidence={"count": len(last_hour), "window": "1 h", "payment_ids": [f[0] for f in failed][:8]},
                detail="Séries d'échecs rapprochés : typique d'un test de cartes volées.",
            ))
        else:
            out.append(sig(
                "client_payment_failures", f"{len(failed)} paiements échoués en 24 h", 0.30, "payment",
                subject=C, evidence={"count": len(failed), "window": "24 h", "payment_ids": [f[0] for f in failed][:8]},
            ))

    # Remboursements à répétition
    pays30 = db.query(Payment).filter(
        Payment.user_id == client_id, Payment.created_at >= now - timedelta(days=30)
    ).all()
    refunds = [
        p for p in pays30
        if p.status == "refunded" or isinstance((p.payment_metadata or {}).get("refund_request"), dict)
    ]
    if len(refunds) >= 3:
        out.append(sig(
            "client_refund_abuse", f"{len(refunds)} demandes de remboursement en 30 jours", 0.40, "payment",
            subject=C, evidence={"count": len(refunds), "window": "30 j", "payment_ids": [p.id for p in refunds][:8]},
            detail="Remboursements répétés : vérifier la réalité des prestations contestées.",
        ))

    # Réservations sans souci mais comportement contextuel
    client = db.query(User).filter(User.id == client_id).first()
    if client is not None:
        created = getattr(client, "created_at", None)
        if created and (now - created.replace(tzinfo=None)).days < 7:
            out.append(sig("client_new_account", "Compte client récent (< 7 jours)", 0.15, "account",
                           subject=C, kind="context"))
    if total_all and not db.query(Booking.id).filter(
        Booking.client_id == client_id, Booking.status == "completed"
    ).count():
        out.append(sig("client_no_history", "Aucune prestation terminée", 0.10, "account", subject=C, kind="context"))
    return out


def _reviewer_signals(db: Session, reviewer_id: int, now: datetime) -> List[Dict[str, Any]]:
    """Faux avis / avis négatifs répétés laissés par une même personne."""
    rows = db.query(Review.id, Review.therapist_id, Review.rating).filter(
        Review.reviewer_id == reviewer_id, Review.created_at >= now - timedelta(days=7)
    ).all()
    low = [r for r in rows if r[2] is not None and r[2] <= 2]
    if len(low) >= 3:
        return [sig(
            "reviewer_negative_burst", f"{len(low)} avis très négatifs en 7 jours", 0.35, "review",
            subject="client",
            evidence={"count": len(low), "review_ids": [r[0] for r in low][:8],
                      "therapist_ids": sorted({r[1] for r in low})[:8]},
            detail="Avis négatifs en série : possible dénigrement injustifié ou chantage au remboursement.",
        )]
    return []


# ============================================================
# RÈGLES — THÉRAPEUTE
# ============================================================

_PHONE_RE = re.compile(r"(?<!\d)(?:\+?261|0)[\s.\-]?3[2-8](?:[\s.\-]?\d){7}(?!\d)")
_OFFAPP_RE = re.compile(
    r"(hors\s+(de\s+)?l['’ ]?app|sans\s+commission|ivelan['’ ]?ny\s+app|tsy\s+mila\s+app|"
    r"whatsapp|viber|telegram|direct(ement)?\s+avec\s+moi|en\s+direct\s+sans)",
    re.I,
)


def _therapist_signals(db: Session, therapist_id: int, now: datetime) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    T = "therapist"

    # Annulations après acceptation (7 j)
    q = db.query(Booking.id).filter(
        Booking.therapist_id == therapist_id,
        Booking.status == "cancelled_by_therapist",
        Booking.updated_at >= now - timedelta(days=7),
    )
    n = q.count()
    if n >= 3:
        out.append(sig(
            "therapist_cancel_burst", f"{n} annulations de réservations acceptées en 7 jours", 0.40, "booking",
            subject=T, evidence={"count": n, "window": "7 j", "booking_ids": _ids(q.limit(8).all())},
            detail="Le thérapeute accepte puis annule : clients laissés sans service.",
        ))

    # Accepte beaucoup mais ne termine presque jamais (30 j, issues définitives seulement)
    rows = db.query(Booking.status).filter(
        Booking.therapist_id == therapist_id,
        Booking.created_at >= now - timedelta(days=30),
        Booking.status.in_(["completed", "cancelled_by_therapist", "expired"]),  # seulement les issues définitives
    ).all()
    total = len(rows)
    done = sum(1 for (s,) in rows if s == "completed")
    if total >= 5 and done / total < 0.30:
        out.append(sig(
            "therapist_low_completion", f"Seulement {done} prestation(s) terminée(s) sur {total} acceptée(s) (30 j)", 0.35,
            "booking", subject=T, evidence={"accepted": total, "completed": done, "window": "30 j"},
        ))

    # Rafale de demandes de retrait
    wd = db.query(Withdrawal.id).filter(
        Withdrawal.therapist_id == therapist_id, Withdrawal.created_at >= now - timedelta(hours=24)
    )
    wn = wd.count()
    if wn >= 3:
        out.append(sig(
            "therapist_withdrawal_burst", f"{wn} demandes de retrait en 24 h", 0.35, "withdrawal",
            subject=T, evidence={"count": wn, "window": "24 h", "withdrawal_ids": _ids(wd.limit(8).all())},
        ))

    # Contact / paiement hors application (messagerie de réservation)
    try:
        from ..models.chat_message import ChatMessage

        msgs = db.query(ChatMessage.id, ChatMessage.booking_id, ChatMessage.content).filter(
            ChatMessage.sender_id == therapist_id,
            ChatMessage.deleted_at.is_(None),
            ChatMessage.created_at >= now - timedelta(days=7),
        ).order_by(ChatMessage.id.desc()).limit(300).all()
        hits, kinds = [], set()
        for mid, bid, content in msgs:
            text = content or ""
            if _PHONE_RE.search(text):
                hits.append((mid, bid))
                kinds.add("numéro de téléphone")
            elif _OFFAPP_RE.search(text):
                hits.append((mid, bid))
                kinds.add("incitation à sortir de l'application")
        if len(hits) >= 2:
            out.append(sig(
                "therapist_off_platform", f"{len(hits)} message(s) proposant un contact hors application", 0.30 if len(hits) < 4 else 0.40,
                "messaging", subject=T,
                evidence={"count": len(hits), "types": sorted(kinds), "message_ids": [h[0] for h in hits][:8],
                          "booking_ids": sorted({h[1] for h in hits if h[1]})[:8]},
                detail="À vérifier selon les conditions de la plateforme (commission contournée ?). Le contenu des messages n'est pas copié dans le dossier.",
            ))
    except Exception:  # noqa: BLE001
        logger.debug("Analyse messagerie impossible", exc_info=True)

    # Profil
    t = db.query(User).filter(User.id == therapist_id).first()
    if t is not None:
        vs = getattr(t, "verification_status", None)
        has_jobs = db.query(Booking.id).filter(
            Booking.therapist_id == therapist_id, Booking.status.in_(["confirmed", "in_progress", "completed"])
        ).count() > 0
        if vs == "rejected" and has_jobs:
            out.append(sig("therapist_rejected_active", "Thérapeute refusé qui continue d'avoir des réservations", 0.50,
                           "account", subject=T, evidence={"verification_status": vs}))
        elif vs == "pending" and has_jobs:
            out.append(sig("therapist_unverified", "Thérapeute non vérifié avec des réservations", 0.20, "account",
                           subject=T, kind="context", evidence={"verification_status": vs}))

    # Avis reçus
    out.extend(_review_signals_for_therapist(db, therapist_id, now))
    return out


def _review_signals_for_therapist(db: Session, therapist_id: int, now: datetime) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    rows = db.query(Review.id, Review.reviewer_id, Review.rating, Review.created_at).filter(
        Review.therapist_id == therapist_id, Review.created_at >= now - timedelta(days=7)
    ).all()
    burst = [r for r in rows if r[3] and r[3] >= now - timedelta(hours=2)]
    if len(burst) >= 4:
        out.append(sig(
            "review_burst", f"{len(burst)} avis reçus en 2 heures", 0.30, "review", subject="therapist",
            evidence={"count": len(burst), "window": "2 h", "review_ids": [r[0] for r in burst][:8]},
            detail="Afflux d'avis anormal : possible campagne de faux avis (positifs ou négatifs).",
        ))
    reviewer_ids = {r[1] for r in rows if r[1]}
    if reviewer_ids:
        fresh = db.query(User.id).filter(
            User.id.in_(reviewer_ids), User.created_at >= now - timedelta(days=7)
        ).all()
        if len(fresh) >= 3:
            out.append(sig(
                "review_new_accounts", f"{len(fresh)} avis laissés par des comptes créés depuis moins de 7 jours", 0.40,
                "review", subject="therapist",
                evidence={"count": len(fresh), "reviewer_ids": [f[0] for f in fresh][:8]},
                detail="Comptes récents qui notent le même thérapeute : possible auto-notation via comptes multiples.",
            ))
    return out


# ============================================================
# RÈGLES — RÉSERVATION / PAIEMENT
# ============================================================

def _booking_signals(db: Session, b: Booking, now: datetime) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []

    # Prix anormal (seulement si l'échantillon de comparaison est suffisant)
    if b.final_price and b.massage_type_id:
        avg, cnt = db.query(func.avg(Booking.final_price), func.count(Booking.id)).filter(
            Booking.massage_type_id == b.massage_type_id,
            Booking.status == "completed",
            Booking.id != b.id,
        ).first()
        if cnt and cnt >= 5 and avg and float(avg) > 0:
            ratio = float(b.final_price) / float(avg)
            ev = {"booking_id": b.id, "price": float(b.final_price), "average": round(float(avg)), "ratio": round(ratio, 2)}
            if ratio > 3:
                out.append(sig("price_too_high", "Prix final anormalement élevé (> 3× la moyenne)", 0.30, "negotiation",
                               subject="therapist", evidence=ev))
            elif ratio < 0.3:
                out.append(sig("price_too_low", "Prix final anormalement bas (< 30 % de la moyenne)", 0.20, "negotiation",
                               subject="client", evidence=ev))

    # Négociation interminable
    rounds = db.query(Negotiation.id).filter(Negotiation.booking_id == b.id).count()
    if rounds >= 8:
        out.append(sig("negotiation_churn", f"{rounds} propositions de prix sur une même réservation", 0.15, "negotiation",
                       subject="client", evidence={"booking_id": b.id, "count": rounds}))

    # Présence : position du thérapeute à l'instant du démarrage vs adresse du client
    # (seulement quand la réservation est « in_progress » : l'endpoint « complete » sert aussi à ACCEPTER
    # une demande à distance et pose alors actual_start_time sans que le thérapeute soit sur place.)
    if (
        b.status == "in_progress"
        and b.actual_start_time
        and b.client_latitude is not None
        and b.client_longitude is not None
        and b.therapist_id
    ):
        if now - b.actual_start_time <= timedelta(minutes=15):
            t = db.query(User).filter(User.id == b.therapist_id).first()
            if t is not None and t.latitude is not None and t.longitude is not None:
                km = _haversine_km(t.latitude, t.longitude, b.client_latitude, b.client_longitude)
                limit = float(_cfg("FRAUD_PRESENCE_MAX_KM", 1.5))
                if km > limit:
                    out.append(sig(
                        "therapist_start_far", f"Massage démarré à {km:.1f} km de l'adresse du client", 0.45, "presence",
                        subject="therapist",
                        evidence={"booking_id": b.id, "distance_km": round(km, 2), "max_km": limit},
                        detail="Le GPS peut être imprécis : demander une confirmation au client avant toute conclusion.",
                    ))

    # Durée de prestation incohérente
    # (écart < 1 s = acceptation directe via l'endpoint « complete » qui pose début ET fin d'un coup :
    # ce n'est pas une durée mesurée, on l'ignore pour éviter les faux positifs.)
    if b.status == "completed" and b.actual_start_time and b.actual_end_time:
        seconds = (b.actual_end_time - b.actual_start_time).total_seconds()
        minutes = seconds / 60.0
        planned = float(b.scheduled_duration_minutes or 60)
        if seconds >= 1 and minutes < max(5.0, 0.4 * planned):
            out.append(sig(
                "therapist_short_session",
                f"Prestation terminée après {max(minutes, 0):.0f} min (prévu {planned:.0f} min)",
                0.50 if minutes < 2 else 0.40, "presence", subject="therapist",
                evidence={"booking_id": b.id, "minutes": round(minutes, 1), "planned": planned},
                detail="Possible « terminé » déclaré sans que la prestation ait eu lieu.",
            ))

    # Paiements de la réservation
    pays = db.query(Payment).filter(Payment.booking_id == b.id).all()
    completed = [p for p in pays if p.status == "completed"]
    if len(completed) >= 2:
        out.append(sig("payment_duplicate", f"{len(completed)} paiements validés pour la même réservation", 0.30, "payment",
                       subject="client", evidence={"booking_id": b.id, "payment_ids": [p.id for p in completed][:8]}))
    nf = sum(1 for p in pays if p.status == "failed")
    if nf:
        out.append(sig("payment_failed_ctx", f"{nf} paiement(s) échoué(s) sur cette réservation", 0.10, "payment",
                       subject="client", kind="context", evidence={"booking_id": b.id}))
    if any(p.status == "refunded" for p in pays):
        out.append(sig("payment_refunded_ctx", "Paiement remboursé sur cette réservation", 0.15, "payment",
                       subject="client", kind="context", evidence={"booking_id": b.id}))

    # Adresse manifestement bidon
    addr = (getattr(b, "address", None) or "").lower()
    if addr and any(k in addr for k in ("fake", "unknown", "inconnu", "test test", "xxx")):
        out.append(sig("address_suspicious", "Adresse manifestement fictive", 0.15, "booking", subject="client",
                       kind="context", evidence={"booking_id": b.id}))
    return out


def _shared_phone_signals(db: Session, user_id: int) -> List[Dict[str, Any]]:
    """Même numéro de paiement utilisé par plusieurs comptes (bonus / remboursements multiples)."""
    phones = [
        r[0] for r in db.query(Payment.payer_phone).filter(
            Payment.user_id == user_id, Payment.payer_phone.isnot(None), Payment.payer_phone != ""
        ).distinct().all()
    ]
    for ph in phones[:5]:
        users = [r[0] for r in db.query(Payment.user_id).filter(Payment.payer_phone == ph).distinct().all()]
        if len(users) >= 3:
            return [sig(
                "shared_payer_phone", f"Un même numéro de paiement ({_mask_phone(ph)}) utilisé par {len(users)} comptes", 0.40,
                "identity", subject="both",
                evidence={"phone": _mask_phone(ph), "accounts": len(users), "user_ids": users[:8]},
                detail="Comptes multiples probables. Ne pas sanctionner sur la seule base du numéro (famille, point de paiement partagé).",
            )]
    return []


# ============================================================
# DÉTECTION STATISTIQUE (comportements aberrants — « IA » sans dataset étiqueté)
# ============================================================

_pop_cache: Dict[str, Tuple[float, Dict[str, Tuple[float, float]]]] = {}


def _population(db: Session, status: str, column) -> Tuple[Optional[float], Optional[float]]:
    """Médiane et MAD du nombre d'annulations (30 j) par utilisateur actif. Mis en cache 10 min."""
    key = status
    now = time.time()
    cached = _pop_cache.get(key)
    if cached and now - cached[0] < 600:
        return cached[1]["v"]
    since = _now() - timedelta(days=30)
    counts = [
        r[0] for r in db.query(func.count(Booking.id)).filter(
            Booking.created_at >= since, column.isnot(None)
        ).group_by(column).all()
    ]
    canc = [
        r[0] for r in db.query(func.count(Booking.id)).filter(
            Booking.status == status, Booking.updated_at >= since, column.isnot(None)
        ).group_by(column).all()
    ]
    # utilisateurs actifs sans annulation comptent pour 0
    canc = canc + [0] * max(len(counts) - len(canc), 0)
    if len(canc) < 8:
        value = (None, None)  # population trop petite : pas de conclusion statistique
    else:
        med = statistics.median(canc)
        mad = statistics.median([abs(x - med) for x in canc])
        value = (float(med), float(mad))
    _pop_cache[key] = (now, {"v": value})
    return value


def _outlier_signals(db: Session, user_id: int, role: str, now: datetime) -> List[Dict[str, Any]]:
    if role == "CLIENT":
        status, col, subject = "cancelled_by_client", Booking.client_id, "client"
    else:
        status, col, subject = "cancelled_by_therapist", Booking.therapist_id, "therapist"
    med, mad = _population(db, status, col)
    if med is None or mad is None:
        return []
    x = db.query(Booking.id).filter(
        col == user_id, Booking.status == status, Booking.updated_at >= now - timedelta(days=30)
    ).count()
    if x < 5:
        return []
    z = (x - med) / (1.4826 * mad + 0.5)
    if z >= 3.5:
        return [sig(
            "behavior_outlier", f"Nombre d'annulations très supérieur à la normale de la plateforme ({x} en 30 j)", 0.30,
            "account", subject=subject,
            evidence={"count": x, "window": "30 j", "platform_median": med, "robust_z": round(z, 1)},
            detail="Détection statistique (écart à la médiane de tous les utilisateurs).",
        )]
    return []


# ============================================================
# ÉVALUATION D'UNE PERSONNE
# ============================================================

def _role_of(user: Optional[User]) -> Optional[str]:
    if user is None:
        return None
    role = getattr(user, "role", None)
    role = getattr(role, "value", role)
    role = str(role or "").upper()
    return role if role in ("CLIENT", "THERAPIST") else None


def evaluate_subject(
    db: Session, user_id: int, role: str, *, booking: Optional[Booking] = None, now: Optional[datetime] = None
) -> Dict[str, Any]:
    now = now or _now()
    subject = "client" if role == "CLIENT" else "therapist"
    signals: List[Dict[str, Any]] = []

    if role == "CLIENT":
        signals += _client_signals(db, user_id, now)
        signals += _reviewer_signals(db, user_id, now)
    else:
        signals += _therapist_signals(db, user_id, now)

    if booking is not None:
        signals += [s for s in _booking_signals(db, booking, now) if s["subject"] == subject]

    signals += [s for s in _shared_phone_signals(db, user_id)]
    signals += _outlier_signals(db, user_id, role, now)

    # un seul signal par code (garde le plus lourd)
    best: Dict[str, Dict[str, Any]] = {}
    for s in signals:
        if s["code"] not in best or s["weight"] > best[s["code"]]["weight"]:
            best[s["code"]] = s
    signals = sorted(best.values(), key=lambda s: -s["weight"])

    score = combine(signals)
    has_behavior = any(s["kind"] == "behavior" for s in signals)
    return {
        "subject_user_id": user_id,
        "role": role,
        "signals": signals,
        "risk_score": score,
        "risk_level": level_for(score),
        "has_behavior": has_behavior,
        "qualifies": has_behavior and score >= min_score(),
    }


def recommendations_for(level: str) -> List[str]:
    if level in ("high", "critical"):
        return [
            "Examiner le dossier et les preuves avant toute décision",
            "Contacter la personne concernée pour obtenir sa version",
            "Vérifier les paiements / réservations liés auprès du prestataire de paiement",
            "Suspendre le compte seulement si la fraude est confirmée",
        ]
    if level == "medium":
        return ["Surveiller ce compte", "Vérifier les informations liées à la réservation", "Confirmer par téléphone si nécessaire"]
    return []


def analyze_booking(db: Session, booking: Booking) -> Dict[str, Any]:
    """Lecture seule (aucun dossier créé) : utilisé par POST /ai/fraud-detection."""
    parts = []
    client = db.query(User).filter(User.id == booking.client_id).first()
    if client is not None:
        parts.append(evaluate_subject(db, client.id, "CLIENT", booking=booking))
    if booking.therapist_id:
        therapist = db.query(User).filter(User.id == booking.therapist_id).first()
        if therapist is not None:
            parts.append(evaluate_subject(db, therapist.id, "THERAPIST", booking=booking))

    signals, seen = [], set()
    for p in parts:
        for s in p["signals"]:
            if s["code"] not in seen:
                seen.add(s["code"])
                signals.append(s)
    score = max([p["risk_score"] for p in parts] or [0.0])
    level = level_for(score)
    case = (
        db.query(FraudCase)
        .filter(FraudCase.booking_id == booking.id)
        .order_by(FraudCase.id.desc())
        .first()
    )
    return {
        "is_fraudulent": score > 0.7,
        "risk_score": round(score, 2),
        "risk_level": level,
        "confidence": 0.8,
        "flags": [s["label"] for s in signals],
        "signals": signals,
        "recommendations": recommendations_for(level),
        "flag_count": len(signals),
        "case_id": case.id if case else None,
    }


# ============================================================
# DOSSIERS
# ============================================================

def add_event(
    db: Session, case_id: int, action: str, message: str = "", *, actor_id: Optional[int] = None,
    data: Optional[Dict[str, Any]] = None,
) -> None:
    db.add(FraudCaseEvent(
        case_id=case_id, actor_id=actor_id, action=action, message=(message or "")[:500],
        data=data or None, created_at=_now(),
    ))


def _category_of(signals: List[Dict[str, Any]]) -> str:
    behaviors = [s for s in signals if s["kind"] == "behavior"] or signals
    return behaviors[0]["category"] if behaviors else "account"


def _title_and_summary(db: Session, ev: Dict[str, Any]) -> Tuple[str, str]:
    behaviors = [s for s in ev["signals"] if s["kind"] == "behavior"] or ev["signals"]
    top = behaviors[0]["label"] if behaviors else "Activité suspecte"
    who = _name(db, ev["subject_user_id"])
    role = "Client" if ev["role"] == "CLIENT" else "Thérapeute"
    title = f"{top}"[:190]
    summary = f"{role} {who} — " + " ; ".join(s["label"] for s in ev["signals"][:4])
    return title, summary


def upsert_case(
    db: Session, ev: Dict[str, Any], *, booking_id: Optional[int] = None, payment_id: Optional[int] = None
) -> Tuple[Optional[FraudCase], str]:
    """Crée ou met à jour le dossier. Retourne (dossier, 'created' | 'updated' | 'escalated' | 'ignored')."""
    if not ev["qualifies"]:
        return None, "ignored"

    category = _category_of(ev["signals"])
    key = f"{ev['subject_user_id']}:{category}"
    codes = {s["code"] for s in ev["signals"] if s["kind"] == "behavior"}
    now = _now()

    with _case_lock:
        last = (
            db.query(FraudCase).filter(FraudCase.dedupe_key == key).order_by(FraudCase.id.desc()).first()
        )
        title, summary = _title_and_summary(db, ev)
        counterpart = None
        if booking_id:
            b = db.query(Booking).filter(Booking.id == booking_id).first()
            if b is not None:
                counterpart = b.therapist_id if ev["role"] == "CLIENT" else b.client_id

        if last is not None and last.status in OPEN_STATUSES:
            old_level = last.risk_level
            old_score = last.risk_score or 0.0
            last.signals = ev["signals"]
            flag_modified(last, "signals")
            last.risk_score = max(old_score, ev["risk_score"])
            last.risk_level = level_for(last.risk_score)
            last.title, last.summary = title, summary
            last.occurrences = (last.occurrences or 1) + 1
            last.last_seen_at = now
            last.updated_at = now
            if booking_id:
                last.booking_id = booking_id
            if payment_id:
                last.payment_id = payment_id
            if counterpart:
                last.counterpart_user_id = counterpart
            escalated = LEVEL_RANK[last.risk_level] > LEVEL_RANK.get(old_level, 0)
            if escalated:
                add_event(db, last.id, "escalated",
                          f"Niveau de risque : {LEVEL_LABELS[old_level]} → {LEVEL_LABELS[last.risk_level]}",
                          data={"score": last.risk_score})
            db.commit()
            db.refresh(last)
            return last, ("escalated" if escalated else "updated")

        if last is not None and last.status in ("dismissed", "confirmed"):
            known = {s["code"] for s in (last.signals or []) if s.get("kind") == "behavior"}
            if codes.issubset(known):
                # même profil de signaux que le dossier déjà tranché par l'admin : on ne rouvre pas
                return last, "ignored"

        case = FraudCase(
            subject_user_id=ev["subject_user_id"], subject_role=ev["role"], counterpart_user_id=counterpart,
            booking_id=booking_id, payment_id=payment_id, category=category, title=title, summary=summary,
            risk_score=ev["risk_score"], risk_level=ev["risk_level"], signals=ev["signals"],
            status="new", source="rules", occurrences=1, dedupe_key=key,
            created_at=now, updated_at=now, last_seen_at=now,
        )
        db.add(case)
        db.commit()
        db.refresh(case)
        add_event(db, case.id, "opened", f"Dossier ouvert automatiquement (score {round(case.risk_score * 100)} %)",
                  data={"codes": sorted(codes)})
        db.commit()
        return case, "created"


# ============================================================
# NOTIFICATION ADMIN
# ============================================================

_LEVEL_BADGE = {"medium": "À vérifier", "high": "Anomalie", "critical": "Anomalie"}


def notify_case(case_id: int, reason: str = "created") -> None:
    """Cloche + push des admins. Anti-spam : cooldown par dossier, sauf escalade de niveau."""
    db = SessionLocal()
    try:
        case = db.query(FraudCase).filter(FraudCase.id == case_id).first()
        if case is None or case.status not in OPEN_STATUSES:
            return
        now = _now()
        escalated = LEVEL_RANK[case.risk_level] > LEVEL_RANK.get(case.last_notified_level or "low", -1)
        if case.last_notified_at and not escalated:
            if (now - case.last_notified_at).total_seconds() < NOTIFY_COOLDOWN_SECONDS:
                return
        if case.last_notified_at and case.last_notified_level == case.risk_level and reason == "updated":
            if (now - case.last_notified_at).total_seconds() < NOTIFY_COOLDOWN_SECONDS * 4:
                return

        who = _name(db, case.subject_user_id)
        role = "Client" if case.subject_role == "CLIENT" else "Thérapeute"
        icon = "🚨" if case.risk_level in ("high", "critical") else "⚠️"
        pct = round((case.risk_score or 0) * 100)
        title = f"{icon} Fraude suspectée — risque {LEVEL_LABELS[case.risk_level].lower()}"
        body = f"{role} {who} : {case.title} (score {pct} %). Ouvrez le dossier pour voir les preuves."

        data = {
            "kind": "fraud_case",
            "screen": "FraudCaseDetail",
            "target_screen": "FraudCaseDetail",
            "target_params": {"caseId": case.id},
            "case_id": case.id,
            "booking_id": case.booking_id,
            "payment_id": case.payment_id,
            "user_id": case.subject_user_id,
            "risk_level": case.risk_level,
            "risk_score": case.risk_score,
            "category": case.category,
            "badge": _LEVEL_BADGE.get(case.risk_level, "À vérifier"),
            "actions": ["verify", "approve", "reject", "handled"],
            "action_labels": {"approve": "Confirmer la fraude", "reject": "Faux positif"},
            "at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        from .notification_service import send_admin_notification

        sent = send_admin_notification(
            title=title, body=body[:300], notification_type="fraud_case", data=data,
            priority="high" if case.risk_level in ("high", "critical") else "normal",
            booking_id=case.booking_id,
        )
        case.last_notified_at = now
        case.last_notified_level = case.risk_level
        add_event(db, case.id, "notified", f"Notification envoyée à {sent} administrateur(s)", data={"reason": reason})
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("Notification de fraude impossible (case=%s)", case_id)
    finally:
        db.close()


# ============================================================
# DÉCISION DE L'ADMIN
# ============================================================

def _sync_notifications(db: Session, case: FraudCase, admin_id: int, action: str) -> None:
    """Quand l'admin tranche depuis le dossier, les notifications de la cloche passent en « traité »."""
    try:
        rows = (
            db.query(Notification).filter(Notification.type == "fraud_case")
            .order_by(Notification.id.desc()).limit(500).all()
        )
        for n in rows:
            d = dict(n.data or {})
            if d.get("case_id") == case.id and not d.get("handled"):
                d.update({"handled": True, "handled_action": action, "handled_by": admin_id,
                          "handled_at": _now().strftime("%Y-%m-%dT%H:%M:%SZ")})
                n.data = d
                flag_modified(n, "data")
                n.is_read = True
                n.read_at = n.read_at or _now()
    except Exception:  # noqa: BLE001
        logger.exception("Synchronisation des notifications de fraude impossible")


def set_status(db: Session, case: FraudCase, status: str, admin: User, note: str = "") -> FraudCase:
    if status not in STATUSES:
        raise ValueError("Statut inconnu.")
    previous = case.status
    now = _now()
    case.status = status
    case.updated_at = now
    note = (note or "").strip()
    if status in ("confirmed", "dismissed"):
        case.decided_by = admin.id
        case.decided_at = now
        case.decision_note = note or case.decision_note
    elif status == "new":
        case.decided_by, case.decided_at = None, None
    labels = {
        "new": "Dossier rouvert", "investigating": "Enquête en cours",
        "confirmed": "Fraude confirmée", "dismissed": "Classé : faux positif",
    }
    add_event(db, case.id, "status_changed", f"{labels[status]}" + (f" — {note}" if note else ""),
              actor_id=admin.id, data={"from": previous, "to": status})
    if status in ("confirmed", "dismissed", "investigating"):
        _sync_notifications(db, case, admin.id, {"confirmed": "approve", "dismissed": "reject", "investigating": "handled"}[status])
    db.commit()
    db.refresh(case)
    return case


def recheck_case(db: Session, case: FraudCase, admin: Optional[User] = None) -> Dict[str, Any]:
    """Relance l'analyse du dossier avec les données actuelles (bouton « Vérifier »)."""
    role = case.subject_role or "CLIENT"
    booking = db.query(Booking).filter(Booking.id == case.booking_id).first() if case.booking_id else None
    ev = evaluate_subject(db, case.subject_user_id, role, booking=booking)
    case.signals = ev["signals"]
    flag_modified(case, "signals")
    case.risk_score = ev["risk_score"]
    case.risk_level = ev["risk_level"]
    case.updated_at = _now()
    add_event(db, case.id, "rescored",
              f"Analyse relancée : score {round(ev['risk_score'] * 100)} % ({LEVEL_LABELS[ev['risk_level']]})",
              actor_id=admin.id if admin else None)
    db.commit()
    db.refresh(case)
    return ev


# ============================================================
# DÉCLENCHEURS
# ============================================================

def _check_users(db: Session, booking_id: Optional[int], user_ids: Iterable[int], trigger: str) -> Dict[str, int]:
    stats: Dict[str, Any] = {"analyzed": 0, "created": 0, "updated": 0, "escalated": 0, "evals": []}
    booking = db.query(Booking).filter(Booking.id == booking_id).first() if booking_id else None
    targets: List[Tuple[int, str]] = []
    seen = set()

    def add(uid):
        if uid and uid not in seen:
            seen.add(uid)
            role = _role_of(db.query(User).filter(User.id == uid).first())
            if role:
                targets.append((uid, role))

    if booking is not None:
        add(booking.client_id)
        add(booking.therapist_id)
    for uid in user_ids or ():
        add(uid)

    for uid, role in targets:
        ev = evaluate_subject(db, uid, role, booking=booking if booking is not None and uid in (booking.client_id, booking.therapist_id) else None)
        stats["analyzed"] += 1
        stats["evals"].append({
            "user_id": uid, "role": role, "score": ev["risk_score"], "level": ev["risk_level"],
            "qualifies": ev["qualifies"], "codes": [x["code"] for x in ev["signals"] if x["kind"] == "behavior"],
        })
        case, outcome = upsert_case(db, ev, booking_id=booking.id if booking is not None else None)
        if case is not None and outcome in ("created", "escalated", "updated"):
            if outcome in stats:
                stats[outcome] += 1
            if outcome in ("created", "escalated"):
                notify_case(case.id, outcome)
            elif outcome == "updated":
                notify_case(case.id, "updated")
    return stats


def _run_check(booking_id: Optional[int], user_ids: Tuple[int, ...], trigger: str) -> None:
    db = SessionLocal()
    try:
        _check_users(db, booking_id, user_ids, trigger)
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("Analyse anti-fraude impossible (trigger=%s booking=%s)", trigger, booking_id)
    finally:
        db.close()


def schedule_check(
    booking_id: Optional[int] = None, user_ids: Iterable[int] = (), trigger: str = ""
) -> None:
    """À appeler APRÈS le commit d'un événement métier. Lance l'analyse en arrière-plan, ne lève jamais."""
    try:
        if not enabled():
            return
        ids = tuple(int(u) for u in (user_ids or ()) if u)
        key = f"{booking_id}|{ids}|{trigger}"
        now = time.time()
        with _hook_lock:
            if now - _last_hook.get(key, 0) < 15:  # anti-rafale
                return
            _last_hook[key] = now
            if len(_last_hook) > 2000:
                for k in [k for k, v in _last_hook.items() if now - v > 120]:
                    _last_hook.pop(k, None)
        threading.Thread(target=_run_check, args=(booking_id, ids, trigger), daemon=True).start()
    except Exception:  # noqa: BLE001
        logger.exception("schedule_check")


def scan_recent(hours: Optional[int] = None, limit: int = 1000) -> Dict[str, Any]:
    """Balayage : toutes les personnes actives sur la période. Appelé périodiquement et via l'API admin.

    Retourne un compte rendu lisible : combien de comptes ont été analysés, combien de dossiers ouverts,
    combien d'erreurs, et les comptes au score le plus élevé (même sous le seuil) pour que l'admin
    voie que l'analyse a bien tourné, même quand il n'y a aucune fraude.
    """
    hours = int(hours or _cfg("FRAUD_SCAN_HOURS", 48))
    started = time.time()
    db = SessionLocal()
    totals: Dict[str, Any] = {
        "considered": 0, "analyzed": 0, "created": 0, "updated": 0, "escalated": 0,
        "errors": 0, "below_threshold": 0, "first_error": None, "top": [],
    }
    evals: List[Dict[str, Any]] = []
    try:
        since = _now() - timedelta(hours=hours)
        users: set = set()

        def _add(rows):
            for r in rows:
                for v in (r if isinstance(r, (tuple, list)) or hasattr(r, "_mapping") else (r,)):
                    if v:
                        users.add(int(v))

        # created_at OU updated_at : certaines anciennes lignes n'ont pas de updated_at
        _add(db.query(Booking.client_id, Booking.therapist_id).filter(
            (Booking.updated_at >= since) | (Booking.created_at >= since)).limit(5000).all())
        _add(db.query(Payment.user_id).filter(Payment.created_at >= since).limit(3000).all())
        _add(db.query(Review.therapist_id, Review.reviewer_id).filter(Review.created_at >= since).limit(2000).all())
        _add(db.query(Withdrawal.therapist_id).filter(Withdrawal.created_at >= since).limit(1000).all())

        ordered = sorted(users)
        totals["considered"] = len(ordered)
        for uid in ordered[:limit]:
            try:
                st = _check_users(db, None, [uid], "scan")
                for k in ("analyzed", "created", "updated", "escalated"):
                    totals[k] += st.get(k, 0)
                evals.extend(st.get("evals", []))
            except Exception as exc:  # noqa: BLE001
                db.rollback()
                totals["errors"] += 1
                totals["first_error"] = totals["first_error"] or f"{type(exc).__name__}: {exc}"[:200]
                logger.exception("Analyse anti-fraude impossible pour user=%s", uid)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        totals["errors"] += 1
        totals["first_error"] = totals["first_error"] or f"{type(exc).__name__}: {exc}"[:200]
        logger.exception("Balayage anti-fraude impossible")
    finally:
        try:
            top = sorted(evals, key=lambda e: -e["score"])[:5]
            for e in top:
                e["name"] = _name(db, e["user_id"])
                e["percent"] = round(e["score"] * 100)
            totals["top"] = [e for e in top if e["score"] > 0]
            totals["below_threshold"] = sum(1 for e in evals if not e["qualifies"])
        except Exception:  # noqa: BLE001
            logger.exception("Résumé du balayage impossible")
        db.close()
    totals["hours"] = hours
    totals["truncated"] = totals["considered"] > limit
    totals["duration_s"] = round(time.time() - started, 1)
    return totals


async def fraud_scan_loop() -> None:
    """Boucle de fond (démarrée dans main.py) : balayage toutes les FRAUD_SCAN_SECONDS."""
    import asyncio

    if not enabled():
        return
    interval = max(60, int(_cfg("FRAUD_SCAN_SECONDS", 600)))
    await asyncio.sleep(60)
    loop = asyncio.get_running_loop()
    while True:
        try:
            await loop.run_in_executor(None, scan_recent)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("fraud_scan_loop")
        await asyncio.sleep(interval)

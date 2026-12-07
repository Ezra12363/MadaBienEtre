# app/api/fraud.py
#
# API du menu admin « Fraude » : /admin/fraud/...
#   GET    /overview              compteurs, niveau d'alerte, courbe 7 jours, catégories, comptes les plus signalés
#   GET    /cases                 liste filtrable (statut, niveau, catégorie, rôle, recherche)
#   GET    /cases/{id}            dossier complet : signaux + preuves, personne, réservations/paiements liés, historique
#   PATCH  /cases/{id}/status     décision de l'admin : investigating | confirmed | dismissed | new
#   POST   /cases/{id}/note       ajouter une note à l'historique
#   POST   /cases/{id}/rescan     relancer l'analyse avec les données actuelles
#   POST   /cases/{id}/suspend    suspendre le compte de la personne (action explicite de l'admin)
#   POST   /scan                  lancer un balayage immédiat
#
# Rappel (FRAUDE.docx) : l'application ne tranche jamais seule. Les dossiers sont des ALERTES avec
# preuves ; seul l'admin confirme la fraude ou classe le dossier en « faux positif ».
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import case as sa_case, func, or_
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..core.dependencies import get_current_admin
from ..core.user_name import user_display_name
from ..models.booking import Booking
from ..models.fraud import FraudCase, FraudCaseEvent
from ..models.payment import Payment
from ..models.user import User
from ..services import fraud_service as fs

router = APIRouter(prefix="/admin/fraud", tags=["Admin - Fraude"])


def _now() -> datetime:
    return datetime.utcnow()


def _role_str(user: Optional[User]) -> Optional[str]:
    if user is None:
        return None
    role = getattr(user, "role", None)
    return str(getattr(role, "value", role) or "").upper() or None


def _user_brief(u: Optional[User]) -> Optional[Dict[str, Any]]:
    if u is None:
        return None
    return {
        "id": u.id,
        "name": user_display_name(u) or f"Utilisateur #{u.id}",
        "email": u.email,
        "phone": u.phone,
        "role": _role_str(u),
        "is_active": bool(u.is_active),
        "verification_status": getattr(u, "verification_status", None),
        "created_at": fs.iso(getattr(u, "created_at", None)),
        "profile_image": getattr(u, "profile_image", None),
    }


def _users_map(db: Session, ids) -> Dict[int, User]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u for u in db.query(User).filter(User.id.in_(ids)).all()}


def _case_dict(c: FraudCase, users: Dict[int, User]) -> Dict[str, Any]:
    subject = users.get(c.subject_user_id)
    return {
        "id": c.id,
        "reference": f"FR-{c.id:05d}",
        "subject_user_id": c.subject_user_id,
        "subject_role": c.subject_role,
        "subject_name": (user_display_name(subject) if subject else None) or (f"Utilisateur #{c.subject_user_id}" if c.subject_user_id else "Inconnu"),
        "subject_active": bool(subject.is_active) if subject else None,
        "counterpart_user_id": c.counterpart_user_id,
        "booking_id": c.booking_id,
        "payment_id": c.payment_id,
        "category": c.category,
        "category_label": fs.CATEGORY_LABELS.get(c.category, c.category),
        "title": c.title,
        "summary": c.summary,
        "risk_score": round(float(c.risk_score or 0.0), 3),
        "risk_percent": round(float(c.risk_score or 0.0) * 100),
        "risk_level": c.risk_level,
        "risk_label": fs.LEVEL_LABELS.get(c.risk_level, c.risk_level),
        "status": c.status,
        "source": c.source,
        "occurrences": c.occurrences,
        "signal_count": len(c.signals or []),
        "decision_note": c.decision_note,
        "decided_by": c.decided_by,
        "decided_at": fs.iso(c.decided_at),
        "created_at": fs.iso(c.created_at),
        "last_seen_at": fs.iso(c.last_seen_at),
    }


def _get_case(db: Session, case_id: int) -> FraudCase:
    case = db.query(FraudCase).filter(FraudCase.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Dossier de fraude introuvable.")
    return case


# ============================================================
# VUE D'ENSEMBLE
# ============================================================

@router.get("/overview")
def overview(db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    counts = {s: 0 for s in fs.STATUSES}
    for status, n in db.query(FraudCase.status, func.count(FraudCase.id)).group_by(FraudCase.status).all():
        counts[status] = n

    open_by_level = {lvl: 0 for lvl in fs.LEVELS}
    for lvl, n in (
        db.query(FraudCase.risk_level, func.count(FraudCase.id))
        .filter(FraudCase.status.in_(fs.OPEN_STATUSES))
        .group_by(FraudCase.risk_level)
        .all()
    ):
        open_by_level[lvl] = n

    open_total = sum(open_by_level.values())
    crit, high, med = open_by_level["critical"], open_by_level["high"], open_by_level["medium"]
    if crit:
        threat = {"level": "critical", "label": "Critique", "message": f"{crit} dossier(s) critique(s) à examiner immédiatement."}
    elif high:
        threat = {"level": "high", "label": "Élevé", "message": f"{high} dossier(s) à risque élevé à examiner."}
    elif med:
        threat = {"level": "elevated", "label": "Surveillé", "message": f"{med} dossier(s) à risque moyen à vérifier."}
    else:
        threat = {"level": "normal", "label": "Normal", "message": "Aucun dossier de fraude ouvert."}

    now = _now()
    since = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
    per_day: Dict[str, int] = {}
    for (created,) in db.query(FraudCase.created_at).filter(FraudCase.created_at >= since).all():
        if created:
            per_day[created.strftime("%Y-%m-%d")] = per_day.get(created.strftime("%Y-%m-%d"), 0) + 1
    timeline = []
    for i in range(7):
        d = (since + timedelta(days=i)).strftime("%Y-%m-%d")
        timeline.append({"day": d, "count": per_day.get(d, 0)})

    categories = [
        {"category": c, "label": fs.CATEGORY_LABELS.get(c, c), "count": n}
        for c, n in db.query(FraudCase.category, func.count(FraudCase.id))
        .filter(FraudCase.status.in_(fs.OPEN_STATUSES))
        .group_by(FraudCase.category)
        .order_by(func.count(FraudCase.id).desc())
        .all()
    ]

    top_rows = (
        db.query(FraudCase.subject_user_id, func.count(FraudCase.id), func.max(FraudCase.risk_score))
        .filter(FraudCase.subject_user_id.isnot(None))
        .group_by(FraudCase.subject_user_id)
        .order_by(func.count(FraudCase.id).desc(), func.max(FraudCase.risk_score).desc())
        .limit(5)
        .all()
    )
    users = _users_map(db, [r[0] for r in top_rows])
    top_subjects = [
        {
            "user_id": uid,
            "name": (user_display_name(users[uid]) if uid in users else None) or f"Utilisateur #{uid}",
            "role": _role_str(users.get(uid)),
            "cases": n,
            "max_percent": round(float(mx or 0) * 100),
        }
        for uid, n, mx in top_rows
    ]

    return {
        "counts": counts,
        "open_total": open_total,
        "open_by_level": open_by_level,
        "last_24h": db.query(FraudCase.id).filter(FraudCase.created_at >= now - timedelta(hours=24)).count(),
        "threat": threat,
        "timeline": timeline,
        "categories": categories,
        "top_subjects": top_subjects,
        "enabled": fs.enabled(),
        "min_score_percent": round(fs.min_score() * 100),
    }


# ============================================================
# LISTE
# ============================================================

@router.get("/cases")
def list_cases(
    status: Optional[str] = Query(None),          # new | investigating | confirmed | dismissed | open
    level: Optional[str] = Query(None),           # low | medium | high | critical
    category: Optional[str] = Query(None),
    role: Optional[str] = Query(None),            # CLIENT | THERAPIST
    user_id: Optional[int] = Query(None),
    booking_id: Optional[int] = Query(None),
    q: Optional[str] = Query(None),
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    query = db.query(FraudCase)
    if status == "open":
        query = query.filter(FraudCase.status.in_(fs.OPEN_STATUSES))
    elif status in fs.STATUSES:
        query = query.filter(FraudCase.status == status)
    if level in fs.LEVELS:
        query = query.filter(FraudCase.risk_level == level)
    if category:
        query = query.filter(FraudCase.category == category)
    if role in ("CLIENT", "THERAPIST"):
        query = query.filter(FraudCase.subject_role == role)
    if user_id:
        query = query.filter(FraudCase.subject_user_id == user_id)
    if booking_id:
        query = query.filter(FraudCase.booking_id == booking_id)
    if q and q.strip():
        term = q.strip()
        like = f"%{term}%"
        conds = [FraudCase.title.ilike(like), FraudCase.summary.ilike(like)]
        digits = term.lstrip("#").replace("FR-", "").replace("fr-", "")
        if digits.isdigit():
            conds += [FraudCase.id == int(digits), FraudCase.booking_id == int(digits), FraudCase.subject_user_id == int(digits)]
        query = query.filter(or_(*conds))

    total = query.count()
    # niveau le plus grave d'abord, puis le plus récent
    level_order = sa_case(
        (FraudCase.risk_level == "critical", 0),
        (FraudCase.risk_level == "high", 1),
        (FraudCase.risk_level == "medium", 2),
        else_=3,
    )
    rows = query.order_by(level_order, FraudCase.last_seen_at.desc(), FraudCase.id.desc()).offset(offset).limit(limit).all()
    users = _users_map(db, [r.subject_user_id for r in rows])
    return {"total": total, "items": [_case_dict(r, users) for r in rows]}


# ============================================================
# DÉTAIL
# ============================================================

def _booking_brief(b: Booking, users: Dict[int, User]) -> Dict[str, Any]:
    return {
        "id": b.id,
        "status": b.status,
        "price": float(b.final_price or b.client_price_proposed or 0),
        "address": b.address,
        "scheduled_date": fs.iso(b.scheduled_date),
        "created_at": fs.iso(b.created_at),
        "actual_start_time": fs.iso(b.actual_start_time),
        "actual_end_time": fs.iso(b.actual_end_time),
        "client_id": b.client_id,
        "client_name": user_display_name(users.get(b.client_id)) if users.get(b.client_id) else None,
        "therapist_id": b.therapist_id,
        "therapist_name": user_display_name(users.get(b.therapist_id)) if users.get(b.therapist_id) else None,
        "cancellation_reason": b.cancellation_reason,
    }


def _payment_brief(p: Payment) -> Dict[str, Any]:
    return {
        "id": p.id,
        "booking_id": p.booking_id,
        "amount": float(p.amount or 0),
        "method": p.method,
        "provider": p.provider,
        "status": p.status,
        "created_at": fs.iso(p.created_at),
        "has_refund_request": isinstance((p.payment_metadata or {}).get("refund_request"), dict),
    }


@router.get("/cases/{case_id}")
def case_detail(case_id: int, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    case = _get_case(db, case_id)
    signals: List[Dict[str, Any]] = list(case.signals or [])

    # Réservations / paiements cités dans les preuves
    booking_ids, payment_ids = set(), set()
    if case.booking_id:
        booking_ids.add(case.booking_id)
    if case.payment_id:
        payment_ids.add(case.payment_id)
    for s in signals:
        ev = s.get("evidence") or {}
        for b in ev.get("booking_ids") or []:
            booking_ids.add(b)
        if ev.get("booking_id"):
            booking_ids.add(ev["booking_id"])
        for p in ev.get("payment_ids") or []:
            payment_ids.add(p)
    bookings = (
        db.query(Booking).filter(Booking.id.in_(list(booking_ids)[:20])).order_by(Booking.id.desc()).all()
        if booking_ids else []
    )
    payments = (
        db.query(Payment).filter(Payment.id.in_(list(payment_ids)[:20])).order_by(Payment.id.desc()).all()
        if payment_ids else []
    )
    users = _users_map(
        db,
        [case.subject_user_id, case.counterpart_user_id]
        + [b.client_id for b in bookings] + [b.therapist_id for b in bookings],
    )

    events = (
        db.query(FraudCaseEvent).filter(FraudCaseEvent.case_id == case.id).order_by(FraudCaseEvent.id.desc()).limit(100).all()
    )
    actor_ids = [e.actor_id for e in events if e.actor_id]
    actors = _users_map(db, actor_ids)

    others = (
        db.query(FraudCase)
        .filter(FraudCase.subject_user_id == case.subject_user_id, FraudCase.id != case.id)
        .order_by(FraudCase.id.desc()).limit(8).all()
    )

    data = _case_dict(case, users)
    data.update(
        {
            "signals": signals,
            "recommendations": fs.recommendations_for(case.risk_level),
            "subject": _user_brief(users.get(case.subject_user_id)),
            "counterpart": _user_brief(users.get(case.counterpart_user_id)),
            "bookings": [_booking_brief(b, users) for b in bookings],
            "payments": [_payment_brief(p) for p in payments],
            "related_cases": [_case_dict(o, users) for o in others],
            "events": [
                {
                    "id": e.id,
                    "action": e.action,
                    "message": e.message,
                    "actor_id": e.actor_id,
                    "actor_name": (user_display_name(actors[e.actor_id]) if e.actor_id in actors else None) or ("Système" if not e.actor_id else f"Admin #{e.actor_id}"),
                    "created_at": fs.iso(e.created_at),
                }
                for e in events
            ],
            "decided_by_name": _name_of(db, case.decided_by),
        }
    )
    return data


def _name_of(db: Session, user_id: Optional[int]) -> Optional[str]:
    if not user_id:
        return None
    u = db.query(User).filter(User.id == user_id).first()
    return user_display_name(u) if u else None


# ============================================================
# DÉCISION / NOTE / ANALYSE / SUSPENSION
# ============================================================

class StatusBody(BaseModel):
    status: str = Field(..., pattern="^(new|investigating|confirmed|dismissed)$")
    note: Optional[str] = Field(None, max_length=500)


@router.patch("/cases/{case_id}/status")
def change_status(
    case_id: int, body: StatusBody, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)
):
    case = _get_case(db, case_id)
    if body.status == case.status:
        raise HTTPException(status_code=400, detail="Le dossier a déjà ce statut.")
    fs.set_status(db, case, body.status, admin, body.note or "")
    return case_detail(case_id, db, admin)


class NoteBody(BaseModel):
    note: str = Field(..., min_length=1, max_length=500)


@router.post("/cases/{case_id}/note")
def add_note(case_id: int, body: NoteBody, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    case = _get_case(db, case_id)
    fs.add_event(db, case.id, "note", body.note.strip(), actor_id=admin.id)
    db.commit()
    return case_detail(case_id, db, admin)


@router.post("/cases/{case_id}/rescan")
def rescan(case_id: int, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    case = _get_case(db, case_id)
    if not case.subject_user_id:
        raise HTTPException(status_code=400, detail="Ce dossier n'est lié à aucune personne.")
    fs.recheck_case(db, case, admin)
    return case_detail(case_id, db, admin)


class SuspendBody(BaseModel):
    reason: Optional[str] = Field(None, max_length=300)


@router.post("/cases/{case_id}/suspend")
def suspend_subject(
    case_id: int, body: SuspendBody, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)
):
    """Suspend le compte de la personne concernée. Action EXPLICITE de l'admin (jamais automatique)."""
    case = _get_case(db, case_id)
    user = db.query(User).filter(User.id == case.subject_user_id).first() if case.subject_user_id else None
    if user is None:
        raise HTTPException(status_code=404, detail="Compte introuvable.")
    if _role_str(user) == "ADMIN":
        raise HTTPException(status_code=400, detail="Un compte administrateur ne peut pas être suspendu ici.")
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Ce compte est déjà désactivé.")
    user.is_active = False
    fs.add_event(
        db, case.id, "account_suspended",
        "Compte suspendu" + (f" — {body.reason.strip()}" if body.reason and body.reason.strip() else ""),
        actor_id=admin.id,
    )
    db.commit()
    try:
        from ..services.account_notifications import notify_account_deactivated

        notify_account_deactivated(user, admin=admin)
    except Exception:  # noqa: BLE001
        pass
    return case_detail(case_id, db, admin)


@router.post("/scan")
def scan_now(
    hours: int = Query(720, ge=1, le=2160), admin: User = Depends(get_current_admin)
):
    """Balayage immédiat (30 jours par défaut). Les dossiers ouverts notifient les admins.
    Retourne un compte rendu : comptes analysés, dossiers créés, erreurs, comptes au score le plus élevé."""
    try:
        return fs.scan_recent(hours)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Analyse impossible : {exc}")

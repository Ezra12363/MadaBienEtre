# app/api/security.py
#
# API du menu admin « Sécurité » : /admin/security/...
#   GET    /overview          niveau de menace, compteurs, courbe 24 h, top IP
#   GET    /events            journal filtrable (gravité, catégorie, statut, recherche)
#   PATCH  /events/{id}       marquer « pris en compte » / « résolu »
#   POST   /events/ack-all    tout marquer comme pris en compte
#   GET    /host              état de la machine / du serveur Linux
#   GET    /blocked-ips       IP bloquées
#   POST   /blocked-ips       bloquer une IP
#   DELETE /blocked-ips/{id}  débloquer
#   POST   /ingest            (clé X-Security-Key) événements envoyés par fail2ban / Wazuh / script
import hmac
import ipaddress
import json
from collections import Counter
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..core.config import settings
from ..core.database import get_db
from ..core.dependencies import get_current_admin
from ..models.security import BlockedIP, SecurityEvent
from ..models.user import User
from ..services import host_monitor, security_monitor as sm

router = APIRouter(prefix="/admin/security", tags=["Admin - Sécurité"])

CATEGORIES = ("auth", "web_attack", "access", "rate_limit", "server", "system", "integrity", "external")


def _now() -> datetime:
    return datetime.utcnow()


def _iso(dt: Optional[datetime]) -> Optional[str]:
    # Les dates sont stockées en UTC « naïf » : on ajoute Z pour que l'app convertisse en heure locale.
    return dt.isoformat() + "Z" if dt else None


def _event_dict(e: SecurityEvent) -> Dict[str, Any]:
    try:
        details = json.loads(e.details) if e.details else None
    except ValueError:
        details = {"raw": e.details}
    return {
        "id": e.id, "category": e.category, "event_type": e.event_type, "severity": e.severity,
        "source": e.source, "ip": e.ip, "user_id": e.user_id, "email": e.email,
        "method": e.method, "path": e.path, "user_agent": e.user_agent,
        "message": e.message, "details": details, "count": e.count, "status": e.status,
        "handled_by": e.handled_by, "handled_at": _iso(e.handled_at),
        "created_at": _iso(e.created_at), "last_seen_at": _iso(e.last_seen_at),
    }


def _threat_level(open_counts: Dict[str, int]) -> Dict[str, Any]:
    """Niveau global déduit des incidents NON traités des dernières 24 h."""
    crit, high, med = open_counts.get("critical", 0), open_counts.get("high", 0), open_counts.get("medium", 0)
    if crit:
        return {"level": "critical", "label": "Critique", "message": f"{crit} incident(s) critique(s) à traiter immédiatement."}
    if high >= 3:
        return {"level": "high", "label": "Élevé", "message": f"{high} incidents de gravité haute non traités."}
    if high:
        return {"level": "elevated", "label": "Surveillé", "message": f"{high} incident(s) de gravité haute à vérifier."}
    if med >= 10:
        return {"level": "elevated", "label": "Surveillé", "message": f"{med} incidents moyens non traités."}
    return {"level": "normal", "label": "Normal", "message": "Aucun incident grave non traité."}


# ============================================================
# VUE D'ENSEMBLE
# ============================================================

@router.get("/overview")
def overview(
    hours: int = Query(24, ge=1, le=168),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    since = _now() - timedelta(hours=hours)
    rows = (
        db.query(SecurityEvent.severity, SecurityEvent.status, SecurityEvent.category,
                 SecurityEvent.ip, SecurityEvent.event_type, SecurityEvent.count, SecurityEvent.last_seen_at)
        .filter(SecurityEvent.last_seen_at >= since)
        .all()
    )
    by_sev, open_by_sev, by_cat, by_type = Counter(), Counter(), Counter(), Counter()
    ips = Counter()
    timeline = Counter()
    for sev, status, cat, ip, etype, cnt, seen in rows:
        by_sev[sev] += 1
        by_cat[cat] += 1
        if sev != "info":
            by_type[etype] += cnt or 1
        if status == "new" and sev != "info":
            open_by_sev[sev] += 1
        if ip and sev != "info" and not (etype.endswith("_login") and sev == "info"):
            ips[ip] += cnt or 1
        if sev != "info":
            timeline[seen.replace(minute=0, second=0, microsecond=0)] += 1

    # courbe : une valeur par heure, même vide
    end = _now().replace(minute=0, second=0, microsecond=0)
    points = []
    steps = min(hours, 48)
    for i in range(steps - 1, -1, -1):
        h = end - timedelta(hours=i)
        points.append({"t": _iso(h), "count": timeline.get(h, 0)})

    blocked_ids = {
        r[0] for r in db.query(BlockedIP.ip).filter(BlockedIP.is_active == True).all()  # noqa: E712
    }
    top_ips = [{"ip": ip, "count": n, "blocked": ip in blocked_ids, "private": sm.is_private_ip(ip)}
               for ip, n in ips.most_common(8)]

    unhandled_total = (
        db.query(func.count(SecurityEvent.id))
        .filter(SecurityEvent.status == "new", SecurityEvent.severity != "info")
        .scalar() or 0
    )
    host = host_monitor.system_snapshot()
    return {
        "period_hours": hours,
        "threat": _threat_level(dict(open_by_sev)),
        "totals": {
            "events": sum(by_sev.values()),
            "critical": by_sev.get("critical", 0), "high": by_sev.get("high", 0),
            "medium": by_sev.get("medium", 0), "low": by_sev.get("low", 0), "info": by_sev.get("info", 0),
            "unhandled": unhandled_total,
            "blocked_ips": len(blocked_ids),
        },
        "by_category": dict(by_cat),
        "top_types": [{"event_type": t, "count": n} for t, n in by_type.most_common(6)],
        "top_ips": top_ips,
        "timeline": points,
        "host": {
            "hostname": host["hostname"], "os": host["os"], "is_linux": host["is_linux"],
            "load_percent": host["load_percent"], "memory": host["memory"], "disk": host["disk"],
            "unexpected_ports": host["unexpected_ports"], "auth_log_readable": host["auth_log"]["readable"],
            "monitoring_enabled": host["monitoring_enabled"], "last_scan": host["last_scan"],
            "last_error": host["last_error"],
        },
        "settings": {
            "auto_block": settings.SECURITY_AUTO_BLOCK,
            "brute_force_threshold": settings.SECURITY_BRUTE_FORCE_THRESHOLD,
            "ingest_enabled": bool(settings.SECURITY_INGEST_KEY),
            "rate_limit_per_minute": settings.RATE_LIMIT_REQUESTS,
        },
    }


# ============================================================
# JOURNAL
# ============================================================

@router.get("/events")
def list_events(
    severity: Optional[str] = Query(None, description="critical|high|medium|low|info (séparés par des virgules)"),
    category: Optional[str] = None,
    status: Optional[str] = Query(None, description="new|acknowledged|resolved"),
    source: Optional[str] = Query(None, description="app|host|external"),
    q: Optional[str] = Query(None, max_length=100),
    hours: Optional[int] = Query(None, ge=1, le=24 * 365),
    include_info: bool = False,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    qry = db.query(SecurityEvent)
    if severity:
        qry = qry.filter(SecurityEvent.severity.in_([s.strip() for s in severity.split(",") if s.strip()]))
    elif not include_info:
        qry = qry.filter(SecurityEvent.severity != "info")
    if category:
        qry = qry.filter(SecurityEvent.category == category)
    if status:
        qry = qry.filter(SecurityEvent.status == status)
    if source:
        qry = qry.filter(SecurityEvent.source == source)
    if hours:
        qry = qry.filter(SecurityEvent.last_seen_at >= _now() - timedelta(hours=hours))
    if q:
        like = f"%{q.strip()}%"
        qry = qry.filter(or_(SecurityEvent.message.ilike(like), SecurityEvent.ip.ilike(like),
                             SecurityEvent.email.ilike(like), SecurityEvent.path.ilike(like),
                             SecurityEvent.event_type.ilike(like)))
    total = qry.count()
    rows = qry.order_by(SecurityEvent.last_seen_at.desc()).offset(offset).limit(limit).all()
    blocked = {r[0] for r in db.query(BlockedIP.ip).filter(BlockedIP.is_active == True).all()}  # noqa: E712
    items = []
    for e in rows:
        d = _event_dict(e)
        d["ip_blocked"] = bool(e.ip and e.ip in blocked)
        items.append(d)
    return {"total": total, "limit": limit, "offset": offset, "items": items}


class EventStatusBody(BaseModel):
    status: str = Field(..., pattern="^(new|acknowledged|resolved)$")


@router.patch("/events/{event_id}")
def update_event(event_id: int, body: EventStatusBody, db: Session = Depends(get_db),
                 admin: User = Depends(get_current_admin)):
    ev = db.query(SecurityEvent).filter(SecurityEvent.id == event_id).first()
    if not ev:
        raise HTTPException(404, "Incident introuvable.")
    ev.status = body.status
    ev.handled_by = admin.id if body.status != "new" else None
    ev.handled_at = _now() if body.status != "new" else None
    db.commit()
    return _event_dict(ev)


@router.post("/events/ack-all")
def ack_all(max_severity: str = Query("high", pattern="^(info|low|medium|high|critical)$"),
            db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    """Marque comme « pris en compte » tous les incidents `new` jusqu'à la gravité donnée.
    Par défaut les incidents CRITIQUES ne sont pas inclus : ils exigent un traitement individuel."""
    allowed = list(sm.SEVERITIES[: sm.SEVERITY_RANK[max_severity] + 1])
    n = (
        db.query(SecurityEvent)
        .filter(SecurityEvent.status == "new", SecurityEvent.severity.in_(allowed))
        .update({SecurityEvent.status: "acknowledged", SecurityEvent.handled_by: admin.id,
                 SecurityEvent.handled_at: _now()}, synchronize_session=False)
    )
    db.commit()
    return {"updated": n}


@router.get("/host")
def host_status(admin: User = Depends(get_current_admin)):
    return host_monitor.system_snapshot()


# ============================================================
# IP BLOQUÉES
# ============================================================

def _blocked_dict(b: BlockedIP) -> Dict[str, Any]:
    return {
        "id": b.id, "ip": b.ip, "reason": b.reason, "blocked_by": b.blocked_by,
        "automatic": b.blocked_by is None, "expires_at": _iso(b.expires_at),
        "created_at": _iso(b.created_at),
        "expired": bool(b.expires_at and b.expires_at <= _now()),
    }


@router.get("/blocked-ips")
def list_blocked(db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    rows = db.query(BlockedIP).filter(BlockedIP.is_active == True).order_by(BlockedIP.created_at.desc()).all()  # noqa: E712
    return {"items": [_blocked_dict(b) for b in rows if not (b.expires_at and b.expires_at <= _now())]}


class BlockBody(BaseModel):
    ip: str = Field(..., max_length=64)
    reason: Optional[str] = Field(None, max_length=300)
    minutes: Optional[int] = Field(None, ge=1, le=60 * 24 * 365, description="Vide = permanent")


@router.post("/blocked-ips", status_code=201)
def block(body: BlockBody, request: Request, db: Session = Depends(get_db),
          admin: User = Depends(get_current_admin)):
    try:
        ip = str(ipaddress.ip_address(body.ip.strip()))
    except ValueError:
        raise HTTPException(400, "Adresse IP invalide.")
    if ip == sm.client_ip(request):
        raise HTTPException(400, "Vous ne pouvez pas bloquer votre propre adresse IP.")
    if not sm.block_ip(ip, body.reason or "Bloquée par un administrateur", admin.id, body.minutes):
        raise HTTPException(500, "Impossible de bloquer cette IP.")
    sm.record_event("access", "ip_blocked", "info", f"IP {ip} bloquée par {admin.email}",
                    ip=ip, user_id=admin.id, email=admin.email, dedupe=False, notify=False)
    b = db.query(BlockedIP).filter(BlockedIP.ip == ip).first()
    return _blocked_dict(b)


@router.delete("/blocked-ips/{blocked_id}")
def unblock(blocked_id: int, db: Session = Depends(get_db), admin: User = Depends(get_current_admin)):
    b = db.query(BlockedIP).filter(BlockedIP.id == blocked_id).first()
    if not b:
        raise HTTPException(404, "Entrée introuvable.")
    b.is_active = False
    db.commit()
    sm.invalidate_blocked_cache()
    sm.record_event("access", "ip_unblocked", "info", f"IP {b.ip} débloquée par {admin.email}",
                    ip=b.ip, user_id=admin.id, email=admin.email, dedupe=False, notify=False)
    return {"ok": True}


# ============================================================
# INGEST — fail2ban, Wazuh, OSSEC, script cron... (autres machines Linux)
# ============================================================

class IngestBody(BaseModel):
    event_type: str = Field(..., max_length=60, pattern=r"^[a-zA-Z0-9_.-]+$")
    message: str = Field(..., max_length=500)
    severity: str = Field("high", pattern="^(info|low|medium|high|critical)$")
    category: str = Field("external", pattern="^(auth|web_attack|access|rate_limit|server|system|integrity|external)$")
    ip: Optional[str] = Field(None, max_length=64)
    host: Optional[str] = Field(None, max_length=100)
    details: Optional[Dict[str, Any]] = None


@router.post("/ingest", status_code=202)
def ingest(body: IngestBody, x_security_key: Optional[str] = Header(None)):
    """Reçoit un incident d'un agent externe. Authentifié par la clé SECURITY_INGEST_KEY
    (pas par un compte admin) : ne JAMAIS mettre cette clé dans l'application mobile."""
    key = settings.SECURITY_INGEST_KEY
    if not key or not x_security_key or not hmac.compare_digest(key, x_security_key):
        raise HTTPException(401, "Clé invalide.")
    details = dict(body.details or {})
    if body.host:
        details["host"] = body.host
    event_id = sm.record_event(body.category, body.event_type, body.severity,
                               (f"[{body.host}] " if body.host else "") + body.message,
                               source="external", ip=body.ip, details=details or None)
    return {"accepted": True, "id": event_id}

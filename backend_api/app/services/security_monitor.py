# app/services/security_monitor.py
#
# Cœur du menu admin « Sécurité » : enregistre les incidents détectés par
# l'application (connexions suspectes, attaques web, accès interdits...) et
# bloque les IP. Aucune fonction ici ne lève d'exception : la surveillance ne
# doit JAMAIS faire échouer une requête normale.
from __future__ import annotations

import ipaddress
import json
import logging
import re
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from typing import Any, Deque, Dict, Optional, Tuple
from urllib.parse import unquote_plus

from sqlalchemy import case

from ..core.config import settings
from ..core.database import SessionLocal

logger = logging.getLogger(__name__)

SEVERITIES = ("info", "low", "medium", "high", "critical")
SEVERITY_RANK = {s: i for i, s in enumerate(SEVERITIES)}

# Délai pendant lequel un même incident répété est regroupé en une seule ligne.
DEDUPE_WINDOW_SECONDS = 300
# Gravité minimale qui déclenche une notification (push + in-app) aux admins.
NOTIFY_MIN_SEVERITY = "high"
# Anti-spam des notifications : 1 notification max par (type, ip) toutes les 10 min.
NOTIFY_COOLDOWN_SECONDS = 600

_lock = threading.Lock()
_dedupe_cache: Dict[str, Tuple[int, float]] = {}      # clé -> (id événement, timestamp)
_notify_cache: Dict[str, float] = {}                   # clé -> timestamp dernière notif
_failed_by_ip: Dict[str, Deque[float]] = {}
_failed_by_email: Dict[str, Deque[float]] = {}
_attack_by_ip: Dict[str, Deque[float]] = {}

# IP bloquées (cache rafraîchi toutes les 30 s pour ne pas interroger la base à chaque requête)
_blocked_cache: Dict[str, Optional[datetime]] = {}
_blocked_loaded_at: float = 0.0
_BLOCKED_TTL = 30.0


# ============================================================
# OUTILS
# ============================================================

def client_ip(request) -> str:
    """IP du client. X-Forwarded-For n'est lu QUE si SECURITY_TRUST_PROXY=True
    (sinon n'importe qui pourrait falsifier son IP)."""
    try:
        if settings.SECURITY_TRUST_PROXY:
            xff = request.headers.get("x-forwarded-for")
            if xff:
                return xff.split(",")[0].strip()[:64]
        return (request.client.host if request.client else "unknown")[:64]
    except Exception:  # noqa: BLE001
        return "unknown"


def is_private_ip(ip: Optional[str]) -> bool:
    try:
        addr = ipaddress.ip_address(ip or "")
        return addr.is_private or addr.is_loopback or addr.is_link_local
    except ValueError:
        return True  # "unknown" etc. : on ne bloque jamais automatiquement


def _clip(value: Optional[str], size: int) -> Optional[str]:
    if value is None:
        return None
    value = str(value)
    return value if len(value) <= size else value[: size - 1] + "…"


def _naive_utcnow() -> datetime:
    return datetime.utcnow()


# ============================================================
# ENREGISTREMENT DES INCIDENTS
# ============================================================

def record_event(
    category: str,
    event_type: str,
    severity: str,
    message: str,
    *,
    source: str = "app",
    ip: Optional[str] = None,
    user_id: Optional[int] = None,
    email: Optional[str] = None,
    method: Optional[str] = None,
    path: Optional[str] = None,
    user_agent: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    dedupe: bool = True,
    count: int = 1,
    notify: Optional[bool] = None,
) -> Optional[int]:
    """Enregistre un incident. Retourne son id (ou None). Ne lève jamais."""
    if not settings.SECURITY_MONITOR_ENABLED:
        return None
    if severity not in SEVERITY_RANK:
        severity = "low"

    key = f"{event_type}|{ip or '-'}|{(path or '-')[:80]}|{email or '-'}"
    now = time.time()
    db = SessionLocal()
    try:
        from ..models.security import SecurityEvent

        if dedupe:
            with _lock:
                cached = _dedupe_cache.get(key)
                if cached and now - cached[1] < DEDUPE_WINDOW_SECONDS:
                    event_id = cached[0]
                    hit = True
                else:
                    hit = False
            if hit:
                updated = (
                    db.query(SecurityEvent)
                    .filter(SecurityEvent.id == event_id)
                    .update(
                        {
                            SecurityEvent.count: SecurityEvent.count + count,
                            SecurityEvent.last_seen_at: _naive_utcnow(),
                            # un incident déjà « résolu » qui se répète est rouvert
                            SecurityEvent.status: case(
                                (SecurityEvent.status == "resolved", "new"),
                                else_=SecurityEvent.status,
                            ),
                        },
                        synchronize_session=False,
                    )
                )
                db.commit()
                if updated:
                    return event_id

        event = SecurityEvent(
            category=category,
            event_type=event_type,
            severity=severity,
            source=source,
            ip=_clip(ip, 64),
            user_id=user_id,
            email=_clip(email, 120),
            method=_clip(method, 10),
            path=_clip(path, 300),
            user_agent=_clip(user_agent, 300),
            message=_clip(message, 500),
            details=json.dumps(details, ensure_ascii=False, default=str) if details else None,
            count=count,
            dedupe_key=_clip(key, 200),
            status="new",
            created_at=_naive_utcnow(),
            last_seen_at=_naive_utcnow(),
        )
        db.add(event)
        db.commit()
        db.refresh(event)
        event_id = event.id
        with _lock:
            _dedupe_cache[key] = (event_id, now)
            if len(_dedupe_cache) > 5000:  # évite la fuite mémoire
                for k in [k for k, v in _dedupe_cache.items() if now - v[1] > DEDUPE_WINDOW_SECONDS]:
                    _dedupe_cache.pop(k, None)
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("Enregistrement de l'incident de sécurité impossible")
        return None
    finally:
        db.close()

    # Notification des admins (une seule fois par incident / cooldown)
    should_notify = (
        notify
        if notify is not None
        else SEVERITY_RANK[severity] >= SEVERITY_RANK[NOTIFY_MIN_SEVERITY]
    )
    if should_notify:
        _notify_admins(event_type, severity, message, ip, event_id)
    return event_id


def _notify_admins(event_type: str, severity: str, message: str, ip: Optional[str], event_id: int) -> None:
    nkey = f"{event_type}|{ip or '-'}"
    now = time.time()
    with _lock:
        last = _notify_cache.get(nkey)
        if last and now - last < NOTIFY_COOLDOWN_SECONDS:
            return
        _notify_cache[nkey] = now
    try:
        from .notification_service import send_admin_notification

        icon = "🚨" if severity == "critical" else "⚠️"
        send_admin_notification(
            title=f"{icon} Alerte sécurité",
            body=_clip(message, 200) or "Incident de sécurité détecté",
            notification_type="security_alert",
            data={"security_event_id": event_id, "severity": severity, "event_type": event_type},
            priority="high",
        )
    except Exception:  # noqa: BLE001
        logger.exception("Notification d'alerte sécurité impossible")


# ============================================================
# CONNEXIONS (brute force)
# ============================================================

def _sliding(store: Dict[str, Deque[float]], key: str, window: int) -> int:
    now = time.time()
    with _lock:
        dq = store.setdefault(key, deque())
        dq.append(now)
        while dq and now - dq[0] > window:
            dq.popleft()
        if len(store) > 10000:
            for k in [k for k, v in store.items() if not v or now - v[-1] > window]:
                store.pop(k, None)
        return len(dq)


def register_failed_login(request, email: Optional[str], reason: str = "bad_credentials") -> None:
    """À appeler à chaque échec de connexion."""
    try:
        ip = client_ip(request)
        ua = request.headers.get("user-agent")
        window = settings.SECURITY_BRUTE_FORCE_WINDOW
        limit = settings.SECURITY_BRUTE_FORCE_THRESHOLD
        by_ip = _sliding(_failed_by_ip, ip, window)
        by_email = _sliding(_failed_by_email, (email or "").lower(), window) if email else 0

        record_event(
            "auth", "login_failed", "low",
            f"Échec de connexion ({reason}) pour « {email or '?'} »",
            ip=ip, email=email, method="POST", path="/login", user_agent=ua,
            details={"reason": reason},
        )

        if by_ip >= limit or by_email >= limit:
            who = f"l'IP {ip}" if by_ip >= limit else f"le compte {email}"
            record_event(
                "auth", "brute_force", "critical",
                f"Attaque par force brute probable sur {who} : "
                f"{max(by_ip, by_email)} échecs en {window // 60} min",
                ip=ip, email=email, method="POST", path="/login", user_agent=ua,
                details={"failures_ip": by_ip, "failures_account": by_email, "window_s": window},
            )
            _maybe_auto_block(ip, "Force brute sur la connexion")
    except Exception:  # noqa: BLE001
        logger.exception("register_failed_login")


def register_successful_login(request, user) -> None:
    """Connexion réussie : on trace celles des administrateurs (info) et on
    signale une connexion admin depuis une IP jamais vue."""
    try:
        role = getattr(user, "role", "")
        role = getattr(role, "value", role)
        if str(role).upper() != "ADMIN":
            return
        ip = client_ip(request)
        record_event(
            "auth", "admin_login", "info",
            f"Connexion administrateur : {getattr(user, 'email', '?')}",
            ip=ip, user_id=user.id, email=getattr(user, "email", None),
            method="POST", path="/login", user_agent=request.headers.get("user-agent"),
            dedupe=False, notify=False,
        )
        # Nouvelle IP pour cet admin ?
        from ..models.security import SecurityEvent

        db = SessionLocal()
        try:
            seen = (
                db.query(SecurityEvent.id)
                .filter(
                    SecurityEvent.event_type == "admin_login",
                    SecurityEvent.user_id == user.id,
                    SecurityEvent.ip == ip,
                )
                .count()
            )
        finally:
            db.close()
        if seen <= 1:  # la ligne qu'on vient d'écrire = la seule
            record_event(
                "auth", "admin_new_ip", "medium",
                f"Connexion admin {getattr(user, 'email', '?')} depuis une nouvelle IP : {ip}",
                ip=ip, user_id=user.id, email=getattr(user, "email", None),
                user_agent=request.headers.get("user-agent"), notify=False,
            )
    except Exception:  # noqa: BLE001
        logger.exception("register_successful_login")


# ============================================================
# ATTAQUES WEB (analyse de l'URL / des en-têtes)
# ============================================================

# (type, gravité, libellé, regex) — appliquées à l'URL décodée (chemin + query).
_ATTACK_RULES = [
    ("sql_injection", "high", "Tentative d'injection SQL",
     re.compile(
         r"(\bunion\b[\s/*+]+(all[\s/*+]+)?select\b|\bselect\b.+\bfrom\b.+\b(information_schema|pg_catalog|users)\b|"
         r"['\"]\s*(or|and)\s+['\"]?\d+['\"]?\s*=\s*['\"]?\d+|;\s*(drop|delete|insert|update)\s+\w+|"
         r"\bsleep\s*\(\s*\d+\s*\)|\bpg_sleep\s*\(|\bbenchmark\s*\(|--\s*$|/\*.*\*/)", re.I)),
    ("xss", "medium", "Tentative d'injection de script (XSS)",
     re.compile(r"(<\s*script\b|javascript\s*:|\bon(error|load|click|mouseover)\s*=|<\s*(iframe|svg|img)[^>]*\bon\w+\s*=)", re.I)),
    ("path_traversal", "high", "Tentative de lecture de fichiers (path traversal)",
     re.compile(r"(\.\./|\.\.\\|%2e%2e[/\\%]|/etc/(passwd|shadow|hosts)|/proc/self|\bwin\.ini\b|boot\.ini)", re.I)),
    ("command_injection", "critical", "Tentative d'exécution de commande système",
     re.compile(r"(;|\||&&|`|\$\()\s*(cat|ls|id|whoami|uname|wget|curl|nc|ncat|bash|sh|python|perl|rm|chmod|powershell)\b", re.I)),
    ("template_injection", "medium", "Tentative d'injection de template / JNDI",
     re.compile(r"(\$\{jndi:|\{\{.*\}\}|\$\{.*\})", re.I)),
    ("scanner_probe", "medium", "Recherche de fichiers sensibles (scan automatique)",
     re.compile(
         r"(/\.env\b|/\.git(/|$)|/\.aws|/\.ssh|/wp-(login|admin|content)|/xmlrpc\.php|/phpmyadmin|/pma/|/adminer|"
         r"/cgi-bin/|/vendor/phpunit|/actuator|/server-status|/\.DS_Store|/config\.(php|json|yml)|/backup\.(sql|zip|tar)|/id_rsa|"
         r"/boaform|/HNAP1|/setup\.cgi|/shell\b|/eval-stdin\.php)", re.I)),
]

_SCANNER_UA = re.compile(
    r"(sqlmap|nikto|nmap|masscan|acunetix|nessus|openvas|dirbuster|gobuster|wfuzz|hydra|havij|zgrab|nuclei|burp|"
    r"metasploit|w3af|zap/|python-requests/2\.[0-9]+\.[0-9]+ \(scan)", re.I)


def inspect_request(request) -> Optional[Dict[str, str]]:
    """Retourne la 1re règle d'attaque qui correspond (ou None)."""
    try:
        raw = request.url.path + ("?" + request.url.query if request.url.query else "")
        text = unquote_plus(unquote_plus(raw))  # double décodage : %252e%252e
        if len(text) > 4000:
            text = text[:4000]
        for etype, sev, label, rx in _ATTACK_RULES:
            m = rx.search(text)
            if m:
                return {"type": etype, "severity": sev, "label": label, "match": m.group(0)[:80]}
        ua = request.headers.get("user-agent", "")
        m = _SCANNER_UA.search(ua)
        if m:
            return {"type": "scanner_tool", "severity": "high",
                    "label": "Outil de piratage / scanner détecté", "match": m.group(0)[:80]}
    except Exception:  # noqa: BLE001
        logger.exception("inspect_request")
    return None


def report_attack(request, rule: Dict[str, str]) -> None:
    try:
        ip = client_ip(request)
        record_event(
            "web_attack", rule["type"], rule["severity"],
            f"{rule['label']} depuis {ip} sur {request.method} {request.url.path[:120]}",
            ip=ip, method=request.method, path=request.url.path,
            user_agent=request.headers.get("user-agent"),
            details={"pattern": rule["match"], "query": (request.url.query or "")[:300]},
        )
        n = _sliding(_attack_by_ip, ip, 600)
        if n >= 5:
            record_event(
                "web_attack", "repeated_attacks", "critical",
                f"{n} attaques détectées en 10 min depuis l'IP {ip}",
                ip=ip, user_agent=request.headers.get("user-agent"),
                details={"attacks_10min": n},
            )
            _maybe_auto_block(ip, "Attaques web répétées")
    except Exception:  # noqa: BLE001
        logger.exception("report_attack")


def report_access_denied(request, user=None, kind: str = "admin_forbidden") -> None:
    """Un utilisateur non-admin a tenté d'atteindre une route admin, ou un token invalide."""
    try:
        ip = client_ip(request)
        if kind == "admin_forbidden":
            record_event(
                "access", "admin_forbidden", "high",
                f"Accès admin refusé à {getattr(user, 'email', '?')} sur {request.url.path[:120]}",
                ip=ip, user_id=getattr(user, "id", None), email=getattr(user, "email", None),
                method=request.method, path=request.url.path,
                user_agent=request.headers.get("user-agent"),
            )
        else:
            record_event(
                "access", "invalid_token", "medium",
                f"Jeton d'authentification invalide / falsifié sur {request.url.path[:120]}",
                ip=ip, method=request.method, path=request.url.path,
                user_agent=request.headers.get("user-agent"),
            )
    except Exception:  # noqa: BLE001
        logger.exception("report_access_denied")


def report_rate_limit(request) -> None:
    ip = client_ip(request)
    record_event(
        "rate_limit", "rate_limit_exceeded", "medium",
        f"Trop de requêtes depuis {ip} (limite de débit atteinte) — possible attaque DoS",
        ip=ip, method=request.method, path=request.url.path,
        user_agent=request.headers.get("user-agent"),
    )


# ============================================================
# IP BLOQUÉES
# ============================================================

def _reload_blocked(force: bool = False) -> None:
    global _blocked_loaded_at, _blocked_cache
    now = time.time()
    if not force and now - _blocked_loaded_at < _BLOCKED_TTL:
        return
    db = SessionLocal()
    try:
        from ..models.security import BlockedIP

        rows = db.query(BlockedIP.ip, BlockedIP.expires_at).filter(BlockedIP.is_active == True).all()  # noqa: E712
        cache = {ip: exp for ip, exp in rows}
        with _lock:
            _blocked_cache = cache
            _blocked_loaded_at = now
    except Exception:  # noqa: BLE001
        _blocked_loaded_at = now  # ne retente pas à chaque requête si la table n'existe pas encore
    finally:
        db.close()


def is_ip_blocked(ip: str) -> bool:
    if not settings.SECURITY_MONITOR_ENABLED or not ip:
        return False
    _reload_blocked()
    exp_known = ip in _blocked_cache
    if not exp_known:
        return False
    exp = _blocked_cache.get(ip)
    return exp is None or exp > _naive_utcnow()


def invalidate_blocked_cache() -> None:
    _reload_blocked(force=True)


def block_ip(ip: str, reason: str, admin_id: Optional[int] = None, minutes: Optional[int] = None) -> bool:
    db = SessionLocal()
    try:
        from ..models.security import BlockedIP

        expires = _naive_utcnow() + timedelta(minutes=minutes) if minutes else None
        row = db.query(BlockedIP).filter(BlockedIP.ip == ip).first()
        if row:
            row.is_active = True
            row.reason = _clip(reason, 300)
            row.blocked_by = admin_id
            row.expires_at = expires
        else:
            db.add(BlockedIP(ip=ip, reason=_clip(reason, 300), blocked_by=admin_id, expires_at=expires, is_active=True))
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("block_ip")
        return False
    finally:
        db.close()
    invalidate_blocked_cache()
    return True


def _maybe_auto_block(ip: str, reason: str) -> None:
    if not settings.SECURITY_AUTO_BLOCK or is_private_ip(ip) or is_ip_blocked(ip):
        return
    if block_ip(ip, f"Blocage automatique : {reason}", None, settings.SECURITY_AUTO_BLOCK_MINUTES):
        record_event(
            "access", "ip_auto_blocked", "high",
            f"IP {ip} bloquée automatiquement ({settings.SECURITY_AUTO_BLOCK_MINUTES} min) : {reason}",
            ip=ip, dedupe=False,
        )


# ============================================================
# MAINTENANCE
# ============================================================

def purge_old_events() -> int:
    """Supprime les événements résolus/anciens au-delà de la période de conservation."""
    db = SessionLocal()
    try:
        from ..models.security import SecurityEvent

        limit = _naive_utcnow() - timedelta(days=max(7, settings.SECURITY_RETENTION_DAYS))
        n = db.query(SecurityEvent).filter(SecurityEvent.last_seen_at < limit).delete(synchronize_session=False)
        db.commit()
        return n
    except Exception:  # noqa: BLE001
        db.rollback()
        return 0
    finally:
        db.close()

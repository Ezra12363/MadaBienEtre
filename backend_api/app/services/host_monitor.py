# app/services/host_monitor.py
#
# Surveillance de la MACHINE / du SERVEUR Linux qui héberge le backend.
#   * journal d'authentification (SSH : échecs, force brute, connexion root,
#     sudo, nouveaux comptes)  -> /var/log/auth.log (Debian/Ubuntu) ou /var/log/secure (RHEL)
#   * ports réseau en écoute inattendus (porte dérobée / service exposé)
#   * intégrité de fichiers critiques (.env, code d'authentification...)
#   * santé : charge CPU, mémoire, disque (saturation = déni de service / minage)
#
# Tout est en LECTURE SEULE. Sur un système non-Linux (Windows de dev), les
# contrôles indisponibles sont simplement marqués « indisponible ».
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import platform
import re
import shutil
import socket
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..core.config import settings
from .security_monitor import is_private_ip, purge_old_events, record_event

logger = logging.getLogger(__name__)

BACKEND_ROOT = Path(__file__).resolve().parents[2]

# ------------------------------------------------------------
# Expressions du journal SSH / sudo (sshd, sudo, useradd...)
# ------------------------------------------------------------
_IP = r"(?P<ip>[0-9a-fA-F:.]+)"
RX_FAILED = re.compile(r"Failed (?:password|publickey|keyboard-interactive/pam) for (?:invalid user )?(?P<user>\S+) from " + _IP)
RX_INVALID = re.compile(r"Invalid user (?P<user>\S*) from " + _IP)
RX_ACCEPTED = re.compile(r"Accepted (?P<method>\w[\w-]*) for (?P<user>\S+) from " + _IP)
RX_PAM_FAIL = re.compile(r"authentication failure;.*rhost=" + _IP + r"(?:\s+user=(?P<user>\S+))?")
RX_SUDO_CMD = re.compile(r"sudo:\s+(?P<user>\S+)\s*:.*COMMAND=(?P<cmd>.+)$")
RX_SUDO_FAIL = re.compile(r"sudo:.*(?:authentication failure|incorrect password attempts|NOT in sudoers)")
RX_NEW_USER = re.compile(r"useradd\[\d+\]: new user: name=(?P<user>[^,\s]+)")
RX_USER_DEL = re.compile(r"userdel\[\d+\]: delete user '(?P<user>[^']+)'")
RX_PASSWD_CHANGE = re.compile(r"passwd\[\d+\]: pam_unix\(passwd:chauthtok\): password changed for (?P<user>\S+)")
RX_ROOT_SESSION = re.compile(r"session opened for user root")

SSH_BRUTE_THRESHOLD = 5  # échecs d'une même IP pendant un cycle d'analyse

_state: Dict[str, Any] = {
    "log_path": None,
    "offset": None,
    "inode": None,
    "baseline": {},          # fichier -> sha256
    "known_ports": None,
    "last_scan": None,
    "last_error": None,
    "ssh_failed_24h": 0,
    "events_seen": 0,
    "auth_log_readable": False,
}


# ============================================================
# 1) JOURNAL D'AUTHENTIFICATION
# ============================================================

def _find_auth_log() -> Optional[str]:
    candidates = [settings.SECURITY_AUTH_LOG] if settings.SECURITY_AUTH_LOG else ["/var/log/auth.log", "/var/log/secure"]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def parse_auth_lines(lines: List[str]) -> Dict[str, Any]:
    """Analyse des lignes du journal. Fonction pure (testable sans serveur)."""
    failed: Dict[str, Counter] = defaultdict(Counter)   # ip -> {user: n}
    accepted: List[Dict[str, str]] = []
    sudo_cmds: List[Dict[str, str]] = []
    sudo_fails = 0
    new_users: List[str] = []
    del_users: List[str] = []
    pwd_changes: List[str] = []

    for line in lines:
        m = RX_FAILED.search(line) or RX_INVALID.search(line)
        if m:
            failed[m.group("ip")][m.group("user") or "?"] += 1
            continue
        m = RX_PAM_FAIL.search(line)
        if m and "sshd" in line:
            failed[m.group("ip")][m.group("user") or "?"] += 1
            continue
        m = RX_ACCEPTED.search(line)
        if m:
            accepted.append({"user": m.group("user"), "ip": m.group("ip"), "method": m.group("method")})
            continue
        m = RX_SUDO_CMD.search(line)
        if m:
            sudo_cmds.append({"user": m.group("user"), "cmd": m.group("cmd").strip()[:160]})
            continue
        if RX_SUDO_FAIL.search(line):
            sudo_fails += 1
            continue
        m = RX_NEW_USER.search(line)
        if m:
            new_users.append(m.group("user"))
            continue
        m = RX_USER_DEL.search(line)
        if m:
            del_users.append(m.group("user"))
            continue
        m = RX_PASSWD_CHANGE.search(line)
        if m:
            pwd_changes.append(m.group("user"))
    return {
        "failed": failed, "accepted": accepted, "sudo_cmds": sudo_cmds, "sudo_fails": sudo_fails,
        "new_users": new_users, "del_users": del_users, "pwd_changes": pwd_changes,
    }


def _emit_from_parsed(p: Dict[str, Any]) -> int:
    n = 0
    for ip, users in p["failed"].items():
        total = sum(users.values())
        top = ", ".join(f"{u} ({c})" for u, c in users.most_common(5))
        _state["ssh_failed_24h"] += total
        if total >= SSH_BRUTE_THRESHOLD:
            record_event(
                "server", "ssh_brute_force", "critical",
                f"Attaque SSH par force brute sur le serveur : {total} échecs depuis {ip} (comptes visés : {top})",
                source="host", ip=ip, count=total, details={"users": dict(users), "private_ip": is_private_ip(ip)},
            )
        else:
            record_event(
                "server", "ssh_failed_login", "medium",
                f"Échec(s) de connexion SSH depuis {ip} : {top}",
                source="host", ip=ip, count=total, details={"users": dict(users)},
            )
        n += 1
    for a in p["accepted"]:
        if a["user"] == "root":
            record_event(
                "server", "ssh_root_login", "critical",
                f"Connexion SSH directe en ROOT acceptée depuis {a['ip']} ({a['method']})",
                source="host", ip=a["ip"], dedupe=False,
            )
        else:
            record_event(
                "server", "ssh_login", "info",
                f"Connexion SSH réussie de « {a['user']} » depuis {a['ip']} ({a['method']})",
                source="host", ip=a["ip"], notify=False,
            )
        n += 1
    for u in p["new_users"]:
        record_event("server", "new_system_user", "high", f"Nouveau compte Linux créé sur le serveur : « {u} »",
                     source="host", dedupe=False)
        n += 1
    for u in p["del_users"]:
        record_event("server", "system_user_deleted", "medium", f"Compte Linux supprimé : « {u} »",
                     source="host", dedupe=False)
        n += 1
    for u in p["pwd_changes"]:
        record_event("server", "system_password_changed", "medium", f"Mot de passe Linux modifié pour « {u} »",
                     source="host", dedupe=False)
        n += 1
    if p["sudo_fails"]:
        record_event("server", "sudo_failure", "high",
                     f"{p['sudo_fails']} tentative(s) sudo refusée(s) (élévation de privilèges)",
                     source="host", count=p["sudo_fails"])
        n += 1
    for c in p["sudo_cmds"]:
        cmd = c["cmd"].lower()
        risky = any(k in cmd for k in ("useradd", "usermod", "passwd", "visudo", "chmod 777", "authorized_keys",
                                       "nc ", "ncat", "bash -i", "/dev/tcp", "curl ", "wget ", "iptables -f", "ufw disable"))
        if risky:
            record_event("server", "sudo_risky_command", "high",
                         f"Commande sensible exécutée avec sudo par « {c['user']} » : {c['cmd']}",
                         source="host", dedupe=False)
            n += 1
    return n


def scan_auth_log() -> None:
    path = _state["log_path"] or _find_auth_log()
    _state["log_path"] = path
    if not path:
        _state["auth_log_readable"] = False
        return
    try:
        st = os.stat(path)
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            if _state["offset"] is None or _state["inode"] != st.st_ino or st.st_size < _state["offset"]:
                # 1er passage (ou rotation du journal) : on repart de la fin / du début
                _state["offset"] = st.st_size if _state["offset"] is None else 0
                _state["inode"] = st.st_ino
            fh.seek(_state["offset"])
            data = fh.read(2_000_000)  # 2 Mo max par cycle
            _state["offset"] = fh.tell()
        _state["auth_log_readable"] = True
        if data:
            _state["events_seen"] += _emit_from_parsed(parse_auth_lines(data.splitlines()))
    except PermissionError:
        _state["auth_log_readable"] = False
        _state["last_error"] = (
            f"Lecture de {path} refusée : ajoutez l'utilisateur du backend au groupe « adm » "
            f"(sudo usermod -aG adm <utilisateur>) ou utilisez fail2ban + /admin/security/ingest."
        )
    except Exception as exc:  # noqa: BLE001
        _state["auth_log_readable"] = False
        _state["last_error"] = f"Journal d'authentification : {exc}"


# ============================================================
# 2) PORTS EN ÉCOUTE
# ============================================================

def listening_ports() -> Optional[List[int]]:
    """Ports TCP en écoute (lecture de /proc/net/tcp[6]) — Linux uniquement."""
    ports = set()
    found = False
    for fname in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(fname) as fh:
                next(fh, None)
                for line in fh:
                    parts = line.split()
                    if len(parts) > 3 and parts[3] == "0A":  # état LISTEN
                        ports.add(int(parts[1].rsplit(":", 1)[1], 16))
                found = True
        except (OSError, ValueError):
            continue
    return sorted(ports) if found else None


def _expected_ports() -> set:
    out = set()
    for tok in (settings.SECURITY_EXPECTED_PORTS or "").split(","):
        tok = tok.strip()
        if tok.isdigit():
            out.add(int(tok))
    return out


def scan_ports() -> None:
    ports = listening_ports()
    if ports is None:
        return
    expected = _expected_ports()
    unexpected = [p for p in ports if p not in expected and p < 32768]  # ports éphémères exclus
    previous = _state["known_ports"]
    _state["known_ports"] = ports
    if previous is None:
        # 1er passage : on signale quand même ce qui n'est pas dans la liste autorisée
        new_ports = unexpected
    else:
        new_ports = [p for p in unexpected if p not in previous]
    for port in new_ports:
        record_event(
            "server", "unexpected_port", "high",
            f"Port TCP {port} ouvert (en écoute) sur le serveur alors qu'il n'est pas autorisé — "
            f"possible porte dérobée ou service exposé",
            source="host", path=f"tcp/{port}", details={"port": port, "expected": sorted(expected)},
        )


# ============================================================
# 3) INTÉGRITÉ DES FICHIERS
# ============================================================

def _watched_files() -> List[Path]:
    return [
        BACKEND_ROOT / ".env",
        BACKEND_ROOT / "app" / "main.py",
        BACKEND_ROOT / "app" / "core" / "security.py",
        BACKEND_ROOT / "app" / "core" / "dependencies.py",
        BACKEND_ROOT / "app" / "core" / "config.py",
        BACKEND_ROOT / "app" / "api" / "auth.py",
        BACKEND_ROOT / "app" / "api" / "admin.py",
    ]


def _sha256(path: Path) -> Optional[str]:
    try:
        h = hashlib.sha256()
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def scan_integrity() -> None:
    base = _state["baseline"]
    for path in _watched_files():
        digest = _sha256(path)
        key = str(path.relative_to(BACKEND_ROOT))
        if key not in base:
            base[key] = digest
            continue
        if digest != base[key]:
            gone = digest is None
            base[key] = digest
            record_event(
                "integrity", "file_deleted" if gone else "file_modified", "critical",
                f"Fichier critique {'supprimé' if gone else 'modifié'} pendant l'exécution : {key}",
                source="host", path=key, dedupe=False,
                details={"hint": "Si ce n'est pas un déploiement de votre part, le serveur est peut-être compromis."},
            )


# ============================================================
# 4) SANTÉ DE LA MACHINE
# ============================================================

def _read_meminfo() -> Optional[Dict[str, float]]:
    try:
        info = {}
        with open("/proc/meminfo") as fh:
            for line in fh:
                k, v = line.split(":", 1)
                info[k] = float(v.strip().split()[0]) * 1024
        total = info["MemTotal"]
        avail = info.get("MemAvailable", info.get("MemFree", 0))
        return {"total": total, "available": avail, "used_percent": round((1 - avail / total) * 100, 1)}
    except Exception:  # noqa: BLE001
        return None


def system_snapshot() -> Dict[str, Any]:
    """Photographie de l'état de la machine (utilisée par l'écran admin)."""
    snap: Dict[str, Any] = {
        "hostname": socket.gethostname(),
        "os": f"{platform.system()} {platform.release()}",
        "python": platform.python_version(),
        "is_linux": platform.system() == "Linux",
        "cpu_count": os.cpu_count(),
        "load": None, "load_percent": None, "memory": _read_meminfo(), "disk": None,
        "uptime_hours": None, "listening_ports": None, "unexpected_ports": [],
        "auth_log": {"path": _state["log_path"], "readable": _state["auth_log_readable"]},
        "ssh_failed_since_start": _state["ssh_failed_24h"],
        "integrity": {"watched": len(_state["baseline"]), "files": sorted(_state["baseline"].keys())},
        "last_scan": _state["last_scan"], "last_error": _state["last_error"],
        "monitoring_enabled": bool(settings.SECURITY_HOST_MONITOR),
    }
    try:
        load = os.getloadavg()
        snap["load"] = [round(x, 2) for x in load]
        snap["load_percent"] = round(load[0] / max(1, os.cpu_count() or 1) * 100, 1)
    except (OSError, AttributeError):
        pass
    try:
        du = shutil.disk_usage(str(BACKEND_ROOT))
        snap["disk"] = {"total": du.total, "free": du.free, "used_percent": round(du.used / du.total * 100, 1)}
    except OSError:
        pass
    try:
        with open("/proc/uptime") as fh:
            snap["uptime_hours"] = round(float(fh.read().split()[0]) / 3600, 1)
    except (OSError, ValueError):
        pass
    ports = listening_ports()
    if ports is not None:
        expected = _expected_ports()
        snap["listening_ports"] = ports
        snap["unexpected_ports"] = [p for p in ports if p not in expected and p < 32768]
    return snap


def scan_health() -> None:
    snap = system_snapshot()
    if snap["load_percent"] is not None and snap["load_percent"] >= 150:
        record_event("system", "high_cpu_load", "medium",
                     f"Charge CPU très élevée ({snap['load_percent']} %) — attaque DoS ou processus malveillant (minage) possible",
                     source="host", details={"load": snap["load"]})
    mem = snap["memory"]
    if mem and mem["used_percent"] >= 92:
        record_event("system", "high_memory", "medium", f"Mémoire presque saturée ({mem['used_percent']} %)", source="host")
    disk = snap["disk"]
    if disk and disk["used_percent"] >= 92:
        record_event("system", "disk_full", "high",
                     f"Disque presque plein ({disk['used_percent']} %) — les journaux et la base risquent de s'arrêter",
                     source="host")


# ============================================================
# BOUCLE D'ARRIÈRE-PLAN
# ============================================================

def run_scan_once() -> None:
    if not settings.SECURITY_HOST_MONITOR:
        return
    for step in (scan_auth_log, scan_ports, scan_integrity, scan_health):
        try:
            step()
        except Exception:  # noqa: BLE001
            logger.exception("Étape de surveillance %s en échec", step.__name__)
    _state["last_scan"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


async def host_monitor_loop() -> None:
    """Lancée au démarrage (lifespan). Les contrôles bloquants tournent dans un thread."""
    if not settings.SECURITY_MONITOR_ENABLED or not settings.SECURITY_HOST_MONITOR:
        logger.info("Surveillance de la machine désactivée")
        return
    interval = max(10, settings.SECURITY_HOST_SCAN_SECONDS)
    logger.info("Surveillance sécurité de la machine démarrée (toutes les %ss)", interval)
    cycles = 0
    while True:
        try:
            await asyncio.to_thread(run_scan_once)
            cycles += 1
            if cycles % max(1, 86400 // interval) == 0:  # ~1 fois par jour
                await asyncio.to_thread(purge_old_events)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("host_monitor_loop")
        await asyncio.sleep(interval)

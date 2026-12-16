# app/services/messenger_group_calls.py
# ============================================================================
# ✏️ NOUVEAU FICHIER — Appels vocaux ET vidéo de GROUPE (conversations « group »).
#
# Comme pour les appels 1-1 (messenger_calls.py) : SIGNALISATION uniquement.
# L'audio / la vidéo passent en WebRTC pair-à-pair (maillage « mesh » : chaque
# participant est relié directement à chacun des autres, jamais via ce serveur).
# Le maillage est adapté aux petits groupes → MAX_PARTICIPANTS (6 par défaut).
#
#   A ── gcall_start ──► serveur ── gcall_incoming (+ push) ──► autres membres
#   B ── gcall_join  ──► serveur ── gcall_joined (liste des présents) ──► B
#                                 ── gcall_peer_joined ──► A (et les autres présents)
#   B crée une offre WebRTC vers CHAQUE présent (le nouvel arrivant appelle) :
#   B ── gcall_signal {to:A, offer} ──► A ── gcall_signal {to:B, answer} ──► B
#   (candidats ICE échangés des deux côtés), puis gcall_leave.
#
# Évènements client → serveur
#   {type:"gcall_start",  conversation_id, video?: bool}
#   {type:"gcall_join",   conversation_id}
#   {type:"gcall_leave",  conversation_id}
#   {type:"gcall_signal", conversation_id, to?: user_id, signal:"offer|answer|candidate|media", data}
#        (« media » sans `to` = diffusé à tous : caméra activée / coupée)
#
# Évènements serveur → client
#   gcall_incoming     un membre démarre un appel (sonnerie)
#   gcall_joined       confirmation pour MOI : liste des participants déjà présents
#   gcall_peer_joined  quelqu'un rejoint l'appel
#   gcall_peer_left    quelqu'un quitte l'appel
#   gcall_signal       offre / réponse / candidat ICE d'un participant
#   gcall_room         état de la « salle » pour TOUS les membres (bandeau « Rejoindre »)
#   gcall_ended        l'appel est terminé (durée)
#   error              refus (ex. groupe plein, déjà en communication)
#
# ⚠️ État en mémoire (1 worker uvicorn), comme messenger_hub / messenger_calls.
#    Avec plusieurs workers, il faudrait un pub/sub Redis.
#
# Variables d'environnement (optionnelles) :
#   MESSENGER_GROUP_CALL_MAX   nombre maximum de participants (défaut 6)
# ============================================================================
import asyncio
import logging
import os
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..core.database import SessionLocal
from ..models.messenger import MessengerConversation
from ..models.user import User
from . import messenger_calls as direct_calls
from . import messenger_permissions as perm
from . import messenger_service as svc
from .messenger_hub import hub

logger = logging.getLogger(__name__)

MAX_PARTICIPANTS = max(2, int(os.getenv("MESSENGER_GROUP_CALL_MAX", "6")))
NO_ANSWER_TIMEOUT_SECONDS = 60      # personne ne rejoint : l'appel est clos
DISCONNECT_GRACE_SECONDS = 10       # coupure réseau : on laisse le temps de se reconnecter

_rooms: Dict[int, Dict[str, Any]] = {}   # conversation_id -> salle d'appel
_in_room: Dict[int, int] = {}            # user_id -> conversation_id


# --------------------------------------------------------------------------- utilitaires
def is_in_group_call(user_id: int) -> bool:
    """Utilisé aussi par messenger_calls.py : un appel 1-1 est refusé pendant un appel de groupe."""
    return user_id in _in_room


def _fmt_duration(seconds: int) -> str:
    return f"{seconds // 60}:{seconds % 60:02d}"


def can_group_call(db: Session, user: User, conv: MessengerConversation) -> Tuple[bool, str]:
    """Appel de groupe : conversations de type « group » uniquement (pas les annonces),
    réservé aux membres actifs. Aucun numéro de téléphone n'est jamais exposé."""
    if conv.type != "group":
        return False, "Les appels de groupe ne sont possibles que dans un groupe de discussion."
    if not getattr(user, "is_active", False):
        return False, "Ce compte n'est pas disponible."
    if perm.get_member(db, conv.id, user.id) is None:
        return False, "Vous ne faites pas partie de ce groupe."
    return True, ""


def _public_participants(room: Dict[str, Any], exclude: Optional[int] = None) -> List[Dict[str, Any]]:
    return [dict(b) for uid, b in room["users"].items() if uid in room["participants"] and uid != exclude]


def room_info(conversation_id: int) -> Dict[str, Any]:
    """État d'appel d'une conversation (bandeau « Appel en cours · Rejoindre »)."""
    room = _rooms.get(conversation_id)
    if room is None:
        return {"active": False, "conversation_id": conversation_id}
    return {
        "active": True,
        "conversation_id": conversation_id,
        "call_id": room["id"],
        "video": room["video"],
        "count": len(room["participants"]),
        "max": MAX_PARTICIPANTS,
        "started_at": svc._iso(room["started_at"]),   # noqa: SLF001
        "starter_id": room["starter_id"],
        "participants": _public_participants(room),
    }


async def _broadcast_room(room: Dict[str, Any]) -> None:
    payload = {"type": "gcall_room", **room_info(room["conversation_id"])}
    await hub.send_to_users(room["member_ids"], payload)


def _brief(user: User) -> Dict[str, Any]:
    return svc.user_brief(user)


# --------------------------------------------------------------------------- démarrer
async def start(db: Session, user: User, conversation_id: int, video: bool = False) -> None:
    conv, _member = svc.require_member(db, conversation_id, user)
    ok, why = can_group_call(db, user, conv)
    if not ok:
        raise HTTPException(403, why)
    if conversation_id in _rooms:
        raise HTTPException(409, "Un appel est déjà en cours dans ce groupe : rejoignez-le.")
    if user.id in _in_room or user.id in direct_calls._busy:   # noqa: SLF001
        raise HTTPException(409, "Vous êtes déjà en communication.")

    members = [m for m in conv.members if m.left_at is None]
    member_ids = [m.user_id for m in members]
    room = {
        "id": int(datetime.utcnow().timestamp() * 1000),   # identifiant d'appel (mémoire)
        "conversation_id": conv.id,
        "title": conv.title or "Groupe",
        "video": bool(video),
        "starter_id": user.id,
        "participants": {user.id: datetime.utcnow()},
        "users": {user.id: _brief(user)},
        "member_ids": member_ids,
        "started_at": datetime.utcnow(),
        "answered_at": None,        # passe à une date dès que quelqu'un d'autre rejoint
        "task": None,
    }
    _rooms[conv.id] = room
    _in_room[user.id] = conv.id
    room["task"] = asyncio.create_task(_no_answer_timeout(conv.id))

    # 1) confirmation pour l'appelant (personne à relier pour l'instant)
    await hub.send_to_user(user.id, {
        "type": "gcall_joined", "conversation_id": conv.id, "call_id": room["id"],
        "video": room["video"], "title": room["title"], "ice_servers": direct_calls.ice_servers(),
        "participants": [], "started_at": svc._iso(room["started_at"]),   # noqa: SLF001
    })

    # 2) sonnerie chez les autres membres (WebSocket) + push pour ceux qui n'ont pas l'appli ouverte
    incoming = {
        "type": "gcall_incoming", "conversation_id": conv.id, "call_id": room["id"],
        "title": room["title"], "video": room["video"], "starter": _brief(user),
    }
    muted = {m.user_id for m in members if m.is_muted}
    ring_ids = [uid for uid in member_ids if uid != user.id and uid not in muted and uid not in _in_room
                and uid not in direct_calls._busy]   # noqa: SLF001
    await hub.send_to_users(ring_ids, incoming)
    _push_incoming(room, user, [uid for uid in ring_ids if not hub.is_foreground(uid)])
    await _broadcast_room(room)


def _push_incoming(room: Dict[str, Any], starter: User, targets: List[int]) -> None:
    if not targets:
        return
    try:
        from .push_notifications import push_service
        title = "Appel vidéo de groupe" if room["video"] else "Appel vocal de groupe"
        body = f"{starter.display_name} appelle dans « {room['title']} »"
        data = {"type": "messenger_call", "group": True, "conversation_id": room["conversation_id"],
                "call_id": room["id"]}
        for uid in targets[:200]:
            asyncio.create_task(push_service.send_to_user(uid, title, body, data, channel_id="calls"))
    except Exception:  # noqa: BLE001
        logger.warning("Push d'appel de groupe impossible", exc_info=True)


# --------------------------------------------------------------------------- rejoindre
async def join(db: Session, user: User, conversation_id: int) -> None:
    conv, _member = svc.require_member(db, conversation_id, user)
    ok, why = can_group_call(db, user, conv)
    if not ok:
        raise HTTPException(403, why)
    room = _rooms.get(conversation_id)
    if room is None:
        raise HTTPException(409, "Cet appel est terminé.")
    if user.id in direct_calls._busy:   # noqa: SLF001
        raise HTTPException(409, "Vous êtes déjà en communication.")
    other = _in_room.get(user.id)
    if other is not None and other != conversation_id:
        raise HTTPException(409, "Vous êtes déjà dans un autre appel.")
    if user.id not in room["participants"] and len(room["participants"]) >= MAX_PARTICIPANTS:
        raise HTTPException(409, f"Appel complet ({MAX_PARTICIPANTS} participants maximum).")

    rejoin = user.id in room["participants"]     # reconnexion d'un même utilisateur (autre appareil / réseau)
    existing = _public_participants(room, exclude=user.id)
    room["participants"][user.id] = datetime.utcnow()
    room["users"][user.id] = _brief(user)
    if user.id not in room["member_ids"]:
        room["member_ids"].append(user.id)
    _in_room[user.id] = conversation_id

    if room["answered_at"] is None:
        room["answered_at"] = datetime.utcnow()
        if room.get("task"):
            room["task"].cancel()

    await hub.send_to_user(user.id, {
        "type": "gcall_joined", "conversation_id": conversation_id, "call_id": room["id"],
        "video": room["video"], "title": room["title"], "ice_servers": direct_calls.ice_servers(),
        "participants": existing, "started_at": svc._iso(room["started_at"]),   # noqa: SLF001
    })
    others = [p["id"] for p in existing]
    if rejoin:
        await hub.send_to_users(others, {"type": "gcall_peer_left", "conversation_id": conversation_id,
                                         "user_id": user.id, "reason": "rejoin"})
    await hub.send_to_users(others, {"type": "gcall_peer_joined", "conversation_id": conversation_id,
                                     "user": _brief(user)})
    await _broadcast_room(room)


# --------------------------------------------------------------------------- quitter
async def leave(user_id: int, conversation_id: int, reason: str = "hangup") -> None:
    room = _rooms.get(conversation_id)
    if room is None or user_id not in room["participants"]:
        return
    room["participants"].pop(user_id, None)
    if _in_room.get(user_id) == conversation_id:
        _in_room.pop(user_id, None)

    remaining = list(room["participants"].keys())
    await hub.send_to_users(remaining, {"type": "gcall_peer_left", "conversation_id": conversation_id,
                                        "user_id": user_id, "reason": reason})
    # Plus personne, ou un seul participant resté seul APRÈS une vraie conversation : fin de l'appel.
    if not remaining or (len(remaining) == 1 and room["answered_at"] is not None):
        await finish(conversation_id, reason)
    else:
        await _broadcast_room(room)


async def _no_answer_timeout(conversation_id: int) -> None:
    try:
        await asyncio.sleep(NO_ANSWER_TIMEOUT_SECONDS)
    except asyncio.CancelledError:
        return
    room = _rooms.get(conversation_id)
    if room is not None and room["answered_at"] is None:
        await finish(conversation_id, "no_answer")


async def on_user_disconnected(user_id: int) -> None:
    """Dernière connexion fermée : on laisse 10 s pour se reconnecter avant de le retirer de l'appel."""
    conv_id = _in_room.get(user_id)
    if conv_id is None:
        return
    await asyncio.sleep(DISCONNECT_GRACE_SECONDS)
    if _in_room.get(user_id) == conv_id and not hub.is_online(user_id):
        await leave(user_id, conv_id, "disconnected")


# --------------------------------------------------------------------------- signalisation
async def relay_signal(user: User, conversation_id: int, to: Optional[int], signal: str, data: Any) -> None:
    room = _rooms.get(conversation_id)
    if room is None or user.id not in room["participants"]:
        return
    if signal not in ("offer", "answer", "candidate", "media"):
        return
    payload = {"type": "gcall_signal", "conversation_id": conversation_id, "signal": signal,
               "data": data, "from": user.id}
    if to is None:
        if signal == "media":   # caméra activée / coupée : diffusé à tous
            await hub.send_to_users(list(room["participants"].keys()), payload, exclude_user_id=user.id)
        return
    if to in room["participants"] and to != user.id:
        await hub.send_to_user(int(to), payload)


# --------------------------------------------------------------------------- fin d'appel
def pending_incoming(user_id: int) -> List[Dict[str, Any]]:
    """Appels de groupe en cours pour lesquels cet utilisateur n'est pas encore dans l'appel
    (appli ouverte via la notification push)."""
    out = []
    for room in _rooms.values():
        if user_id in room["member_ids"] and user_id not in room["participants"]:
            starter = room["users"].get(room["starter_id"]) or {}
            out.append({
                "type": "gcall_incoming", "conversation_id": room["conversation_id"], "call_id": room["id"],
                "title": room["title"], "video": room["video"], "starter": starter,
            })
    return out


async def finish(conversation_id: int, reason: str) -> None:
    room = _rooms.pop(conversation_id, None)
    if room is None:
        return
    if room.get("task"):
        room["task"].cancel()
    for uid in list(room["participants"].keys()):
        if _in_room.get(uid) == conversation_id:
            _in_room.pop(uid, None)

    duration = 0
    if room["answered_at"] is not None:
        duration = max(0, int((datetime.utcnow() - room["answered_at"]).total_seconds()))

    db = SessionLocal()
    try:
        conv = db.query(MessengerConversation).filter_by(id=conversation_id).first()
        starter = db.query(User).filter_by(id=room["starter_id"]).first()
        if conv is not None and starter is not None:
            kind = "vidéo de groupe" if room["video"] else "de groupe"
            if room["answered_at"] is not None:
                text = f"Appel {kind} · {_fmt_duration(duration)}"
            else:
                text = f"Appel {kind} manqué"
            msg = svc._create_message(  # noqa: SLF001
                db, conv, starter, message_type="call", content=text, allow_reply=False
            )
            await svc.publish_new_message(db, conv, msg)
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("Appel de groupe : clôture impossible")
    finally:
        db.close()

    await hub.send_to_users(room["member_ids"], {
        "type": "gcall_ended", "conversation_id": conversation_id, "call_id": room["id"],
        "duration_seconds": duration, "reason": reason, "video": room["video"],
    })
    await hub.send_to_users(room["member_ids"], {"type": "gcall_room", "active": False,
                                                  "conversation_id": conversation_id})

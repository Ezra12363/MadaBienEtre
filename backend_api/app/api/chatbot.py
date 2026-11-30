
# app/api/chatbot.py
from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..core.dependencies import get_current_user
from ..models.chat_message import ChatMessage
from ..models.messenger import MessengerConversation, MessengerMember
from ..models.user import User
from ..schemas.ai import ChatbotRequest, ChatbotResponse
from ..services import messenger_service as svc
from ..services.ai.chatbot_service import (
    ChatbotService,
    _history,
    _remember,
    get_chatbot_response,
)

router = APIRouter(prefix="/chatbot", tags=["Chatbot AI"])

_faq_service = ChatbotService()


def _normalize_chatbot_response(
    result: Any,
    conversation_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Garantit que la réponse respecte le schéma ChatbotResponse.
    Compatible avec un dictionnaire ou un modèle Pydantic.
    """

    if isinstance(result, dict):
        payload = dict(result)
    elif hasattr(result, "model_dump"):
        # Pydantic v2
        payload = result.model_dump()
    elif hasattr(result, "dict"):
        # Pydantic v1
        payload = result.dict()
    else:
        raise HTTPException(
            status_code=500,
            detail="Le service chatbot a retourné un format invalide.",
        )

    if not isinstance(payload.get("response"), str):
        raise HTTPException(
            status_code=500,
            detail="La réponse du chatbot est absente ou invalide.",
        )

    # Conserver l'identifiant généré par le service lorsqu'il existe.
    payload["conversation_id"] = (
        payload.get("conversation_id")
        or conversation_id
        or str(uuid4())
    )

    # Champs attendus par le schéma de réponse.
    payload.setdefault("intent", None)
    payload.setdefault("confidence", None)
    payload.setdefault("suggestions", [])
    payload.setdefault("data", {})

    # Éviter les valeurs nulles pour les collections.
    if payload["suggestions"] is None:
        payload["suggestions"] = []

    if payload["data"] is None:
        payload["data"] = {}

    return payload


@router.post("/message", response_model=ChatbotResponse)
async def chatbot_message(
    request: ChatbotRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Message au chatbot IA :
    - FAQ et intelligence artificielle ;
    - historique de conversation ;
    - utilisateur authentifié ;
    - réponse normalisée selon ChatbotResponse.
    """

    try:
        result = await get_chatbot_response(
            message=request.message.strip(),
            user_id=current_user.id,
            conversation_id=request.conversation_id,
            db=db,
        )

        return _normalize_chatbot_response(
            result=result,
            conversation_id=request.conversation_id,
        )

    except HTTPException:
        raise

    except Exception as exc:
        # Conserver le détail dans les logs du serveur,
        # sans exposer les détails internes au client.
        import logging

        logging.getLogger(__name__).exception(
            "Erreur pendant le traitement du chatbot."
        )

        raise HTTPException(
            status_code=500,
            detail="Une erreur interne est survenue pendant le traitement du chatbot.",
        ) from exc


@router.post("/faq")
async def get_faq_answer(question: str):
    """Réponse FAQ uniquement, sans appel IA."""

    question = question.strip()

    if not question:
        raise HTTPException(
            status_code=422,
            detail="La question ne peut pas être vide.",
        )

    faq = _faq_service.match_faq(question)

    if faq:
        return {
            "question": question,
            "answer": faq["response"],
            "intent": faq.get("intent"),
            "source": "faq",
        }

    return {
        "question": question,
        "answer": (
            "Je suis désolé, je ne comprends pas votre question. "
            "Veuillez contacter le support client pour plus d'informations."
        ),
        "intent": "unknown",
        "source": "default",
    }


@router.get("/suggestions")
async def get_chat_suggestions(
    context: Optional[str] = None,
):
    """Suggestions de conversation."""

    suggestions = [
        "Quel type de massage me convient le mieux ?",
        "Quels sont les prix pratiqués ?",
        "Comment puis-je annuler une réservation ?",
        "Comment payer avec MVola ?",
        "Que faire en cas d'urgence ?",
        "Les masseurs sont-ils vérifiés ?",
        "Puis-je choisir le sexe du masseur ?",
        "Comment donner mon avis ?",
    ]

    return {
        "suggestions": suggestions,
        "context": context,
    }



# ============================================================
# DISCUSSIONS IA PERSISTANTES
# Aucune table dédiée : une discussion avec le chatbot est une conversation
# de la messagerie (messenger_conversations, type « ai », dont l'utilisateur
# est le seul membre) et ses messages sont dans chat_messages :
#   - message de l'utilisateur  -> message_type = "text"
#   - réponse de l'assistant IA -> message_type = "ai"
# (les deux avec sender_id = utilisateur : jamais comptés comme « non lus »).
# Elles apparaissent donc dans la liste « Messages » (GET /messenger/conversations).
# ============================================================

DEFAULT_TITLE = "Nouvelle discussion IA"
AI_TYPE = "ai"
AI_MESSAGE_TYPE = "ai"


class AIConversationCreate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=150)


class AIConversationMessageIn(BaseModel):
    message: str = Field(..., min_length=1, max_length=1000)


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return (dt.isoformat() + "Z") if dt else None


def _preview(text: str, limit: int = 90) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _msg_out(m: ChatMessage, suggestions: Optional[List[str]] = None) -> Dict[str, Any]:
    is_ai = m.message_type == AI_MESSAGE_TYPE
    return {
        "id": m.id,
        "role": "assistant" if is_ai else "user",
        "is_user": not is_ai,
        "content": m.content,
        "suggestions": suggestions or [],
        "created_at": _iso(m.created_at),
    }


def _conv_out(conv: MessengerConversation, member: Optional[MessengerMember]) -> Dict[str, Any]:
    return {
        "id": conv.id,
        "type": AI_TYPE,
        "title": conv.title or DEFAULT_TITLE,
        "is_pinned": bool(member and member.is_pinned),
        "is_archived": bool(member and member.is_archived),
        "last_message_at": _iso(conv.last_message_at),
    }


def _get_own(db: Session, conversation_id: int, user: User):
    """Discussion IA appartenant à l'utilisateur (sinon 404)."""
    row = (
        db.query(MessengerConversation, MessengerMember)
        .join(MessengerMember, MessengerMember.conversation_id == MessengerConversation.id)
        .filter(
            MessengerConversation.id == conversation_id,
            MessengerConversation.type == AI_TYPE,
            MessengerMember.user_id == user.id,
            MessengerMember.left_at.is_(None),
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Discussion introuvable.")
    return row


@router.post("/conversations")
async def create_ai_conversation(
    payload: AIConversationCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Crée une discussion IA (dans les tables de la messagerie)."""
    conv = MessengerConversation(
        type=AI_TYPE,
        title=(payload.title or "").strip() or DEFAULT_TITLE,
        created_by_id=current_user.id,
        members_can_chat=True,
        last_message_at=datetime.utcnow(),
    )
    db.add(conv)
    db.flush()
    member = MessengerMember(conversation_id=conv.id, user_id=current_user.id, role="owner")
    db.add(member)
    db.commit()
    db.refresh(conv)
    return _conv_out(conv, member)


@router.get("/conversations/{conversation_id}")
async def get_ai_conversation(
    conversation_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv, member = _get_own(db, conversation_id, current_user)
    msgs = (
        db.query(ChatMessage)
        .filter(
            ChatMessage.conversation_id == conv.id,
            ChatMessage.deleted_at.is_(None),
        )
        .order_by(ChatMessage.id)
        .all()
    )
    data = _conv_out(conv, member)
    data["messages"] = [_msg_out(m) for m in msgs]
    return data


@router.delete("/conversations/{conversation_id}")
async def delete_ai_conversation(
    conversation_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv, _member = _get_own(db, conversation_id, current_user)
    _history.pop(f"aiconv_{conv.id}", None)
    db.query(ChatMessage).filter(ChatMessage.conversation_id == conv.id).delete(
        synchronize_session=False
    )
    db.delete(conv)  # supprime aussi le membre (cascade)
    db.commit()
    return {"success": True}


@router.post("/conversations/{conversation_id}/message")
async def send_ai_conversation_message(
    conversation_id: int,
    payload: AIConversationMessageIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Enregistre la question dans chat_messages, interroge l'IA, enregistre la réponse."""
    conv, member = _get_own(db, conversation_id, current_user)
    text = payload.message.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Le message ne peut pas être vide.")

    mem_id = f"aiconv_{conv.id}"

    # Après un redémarrage du serveur l'historique mémoire est vide : on le
    # reconstruit depuis chat_messages pour que l'IA garde le fil.
    if mem_id not in _history:
        past = (
            db.query(ChatMessage)
            .filter(ChatMessage.conversation_id == conv.id, ChatMessage.deleted_at.is_(None))
            .order_by(ChatMessage.id.desc())
            .limit(10)
            .all()
        )
        for m in reversed(past):
            _remember(
                mem_id,
                "assistant" if m.message_type == AI_MESSAGE_TYPE else "user",
                m.content,
            )

    first_message = (conv.title or DEFAULT_TITLE) == DEFAULT_TITLE
    user_msg = svc._create_message(  # noqa: SLF001 — même écriture que la messagerie
        db, conv, current_user, content=text, message_type="text"
    )
    if first_message:
        conv.title = _preview(text, 60)
        db.commit()

    suggestions: List[str] = []
    intent = None
    try:
        result = await get_chatbot_response(
            message=text,
            user_id=current_user.id,
            conversation_id=mem_id,
            db=db,
        )
        result = _normalize_chatbot_response(result=result, conversation_id=mem_id)
        answer = result["response"]
        intent = result.get("intent")
        suggestions = [s for s in (result.get("suggestions") or []) if isinstance(s, str)]
    except Exception:
        import logging

        logging.getLogger(__name__).exception("Erreur chatbot (discussion %s)", conv.id)
        answer = "Désolé, une erreur est survenue. Veuillez réessayer."

    bot_msg = svc._create_message(  # noqa: SLF001
        db, conv, current_user, content=answer, message_type=AI_MESSAGE_TYPE
    )
    db.refresh(conv)

    return {
        "conversation": _conv_out(conv, member),
        "user_message": _msg_out(user_msg),
        "assistant_message": _msg_out(bot_msg, suggestions),
        "intent": intent,
    }

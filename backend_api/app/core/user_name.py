# app/core/user_name.py
"""
SOURCE UNIQUE pour le nom des utilisateurs.

Il n'existe plus de colonne « nom complet » unique :
  - `users.last_name`  = Nom
  - `users.first_name` = Prénom
L'affichage « Nom et prénom » = last_name + first_name (dans cet ordre).
"""
from typing import Any, Optional, Tuple


def _clean(v: Any) -> str:
    return "" if v is None else str(v).strip()


def compose_name(last_name: Any, first_name: Any) -> str:
    """Retourne « Nom Prénom » (les parties vides sont ignorées)."""
    return " ".join(p for p in (_clean(last_name), _clean(first_name)) if p)


def user_display_name(user: Any, default: Optional[str] = None) -> Optional[str]:
    """Nom affiché d'un objet user (ORM, SimpleNamespace, dict…). `default` si vide/None."""
    if user is None:
        return default
    if isinstance(user, dict):
        last, first = user.get("last_name"), user.get("first_name")
    else:
        last, first = getattr(user, "last_name", None), getattr(user, "first_name", None)
    return compose_name(last, first) or default


def name_fields(user: Any) -> dict:
    """Champs de nom à inclure dans une réponse API : last_name, first_name, display_name."""
    last = _clean(getattr(user, "last_name", None)) if user is not None else ""
    first = _clean(getattr(user, "first_name", None)) if user is not None else ""
    return {"last_name": last, "first_name": first, "display_name": compose_name(last, first)}


def split_name(raw: Any) -> Tuple[str, str]:
    """
    Découpe un nom unique (ex. nom Google) en (last_name, first_name).
    Convention : 1er mot = Nom, le reste = Prénom.
    """
    parts = _clean(raw).split()
    if not parts:
        return "", ""
    if len(parts) == 1:
        return parts[0], ""
    return parts[0], " ".join(parts[1:])

from fastapi import APIRouter, Depends, HTTPException, status, Query, Form, UploadFile, File  # ✅ Form/UploadFile/File ajoutés pour l'upload d'images
from fastapi.responses import FileResponse  # ✅ Ajouté
from sqlalchemy.orm import Session
from sqlalchemy import func, desc
from typing import Optional, List
from datetime import datetime, timedelta
import logging
import os  # ✅ Ajouté
from pathlib import Path
import uuid  # ✅ Ajouté : noms de fichiers uniques pour les images uploadées
# import 
from ..models.massage import MassageType
from ..core.user_name import name_fields
from ..schemas.massage import MassageTypeCreate, MassageTypeUpdate, MassageTypeResponse
from ..core.database import get_db
from ..core.dependencies import get_current_admin
from ..models.user import User
from ..models.booking import Booking
from ..models.payment import Payment
from ..models.review import Review
from ..models.sos import SOSAlert
from ..models.therapist_certificate import TherapistCertificate  # ✅ Ajouté
from ..schemas.user import UserResponse
from ..services.notification_service import send_notification
from ..services.account_notifications import (
    notify_account_activated,
    notify_account_deactivated,
    notify_account_updated,
    notify_therapist_rejected,
)
from pydantic import BaseModel

# ✅ IMPORT DES SERVICES DE CERTIFICATS
from ..services.certificate_service import (
    generate_certificate_for_therapist,
    revoke_certificate,
)

# ============================================================
# SCHEMA — mise à jour adresse/position par l'admin
# ============================================================
class RejectTherapistBody(BaseModel):
    reason: Optional[str] = None


def _therapist_payload(t: User) -> dict:
    """Dossier complet d'un thérapeute (liste des demandes + page de détail)."""
    return {
        "id": t.id,
        **name_fields(t),
        "email": t.email,
        "phone": t.phone,
        "bio": t.bio,
        "address": t.address,
        "profile_image": t.profile_image,
        "cin_number": t.cin_number,
        "identity_document_url": t.identity_document_url,
        "certificate_url": t.certificate_url,
        "certificate_professionnel": t.certificate_professionnel,
        "experience_years": t.experience_years,
        "base_price": float(t.base_price) if t.base_price else 0,
        "created_at": t.created_at,
        "is_active": bool(t.is_active),
        "verification_status": t.verification_status,
        "role": t.role,
    }


class AdminAddressUpdate(BaseModel):
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None

logger = logging.getLogger(__name__)

# ✅ ROUTER SANS PREFIX
router = APIRouter(tags=["Admin"])


def _safe_notify(user_id: int, title: str, body: str, notif_type: str, data: Optional[dict] = None):
    try:
        send_notification(user_id, title, body, notif_type, data)
    except Exception as exc:
        logger.error(
            "⚠️ Échec de l'envoi de notification (type=%s, user_id=%s) — "
            "l'action principale a néanmoins été appliquée : %s",
            notif_type, user_id, exc,
        )


# ============================================================
# 1. THÉRAPEUTES EN ATTENTE (AVEC CIN)
# ============================================================
@router.get("/admin/pending-therapists")
async def get_pending_therapists(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Thérapeutes en attente de validation - avec toutes les informations.

    Les nouveaux comptes sont créés DÉSACTIVÉS : on liste donc aussi les comptes
    inactifs (sinon un thérapeute fraîchement inscrit n'apparaîtrait jamais ici).
    """
    therapists = (
        db.query(User)
        .filter(
            User.role == "THERAPIST",
            User.verification_status == "pending",
            User.deleted_at.is_(None),
        )
        .order_by(User.created_at.desc())
        .all()
    )

    return [_therapist_payload(t) for t in therapists]


@router.get("/admin/therapist-application/{therapist_id}")
async def get_therapist_application(
    therapist_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Dossier d'un thérapeute, QUEL QUE SOIT son statut (en attente, approuvé, refusé).

    Sert à la page ApprovalDetailScreen ouverte depuis une notification, même si
    la demande a déjà été traitée.
    """
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST",
    ).first()

    if not therapist:
        raise HTTPException(status_code=404, detail="Therapist not found")

    return _therapist_payload(therapist)


# ============================================================
# 2. APPROUVER UN THÉRAPEUTE (AVEC GÉNÉRATION CERTIFICAT)
# ============================================================
# ============================================================
# PARAMÈTRES DE MODÉRATION (approbation / activation automatique)
# ============================================================
@router.get("/admin/settings")
async def get_admin_settings(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    from ..services.account_settings import get_settings
    return get_settings(db)


@router.put("/admin/settings")
async def update_admin_settings(
    body: dict,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    from ..services.account_settings import save_settings
    try:
        return save_settings(db, body, current_user.id)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Valeurs de paramètres invalides")


@router.put("/admin/approve-therapist/{therapist_id}")
async def approve_therapist(
    therapist_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ Approuver un thérapeute + générer automatiquement son certificat
    avec logo Zebutech, QR code, et le nom de l'admin qui a validé.
    """
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST"
    ).first()

    if not therapist:
        raise HTTPException(status_code=404, detail="Therapist not found")

    therapist.verification_status = "approved"
    therapist.is_active = True
    therapist.deleted_at = None
    db.commit()
    db.refresh(therapist)

    # ✅ NOUVEAU : récupérer toutes les spécialités (types de massage)
    # déclarées par le thérapeute, pour qu'elles apparaissent sur le
    # certificat officiel généré ci-dessous (ligne "SPÉCIALITÉ").
    from ..models.therapist import TherapistSpecialty

    specialty_rows = (
        db.query(MassageType.name)
        .join(TherapistSpecialty, TherapistSpecialty.massage_type_id == MassageType.id)
        .filter(TherapistSpecialty.therapist_id == therapist_id)
        .all()
    )
    specialty_names = [name for (name,) in specialty_rows]
    specialty_str = ", ".join(specialty_names) if specialty_names else None

    certificate = None
    try:
        certificate = generate_certificate_for_therapist(
            therapist=therapist,
            admin_id=current_user.id,
            admin_display_name=current_user.display_name,
            db=db,
            specialty=specialty_str,  # ✅ NOUVEAU
        )
        logger.info(
            "✅ Certificat généré pour therapist_id=%s, certificate_number=%s",
            therapist.id, certificate.certificate_number if certificate else "N/A"
        )
    except Exception as exc:
        logger.exception(
            "❌ Erreur lors de la génération du certificat pour therapist_id=%s : %s",
            therapist.id, exc
        )

    # Notification dans l'app (→ profil) + email détaillé (date, administrateur, certificat)
    notify_account_activated(
        therapist,
        admin=current_user,
        certificate_number=certificate.certificate_number if certificate else None,
        notification_type="therapist_approved",
        certificate=certificate,  # PDF joint à l'email envoyé au thérapeute
        db=db,
    )

    return {
        "message": "Therapist approved successfully",
        "certificate_number": certificate.certificate_number if certificate else None,
    }


# ============================================================
# 3. REJETER UN THÉRAPEUTE (AVEC RÉVOCATION)
# ============================================================
@router.put("/admin/reject-therapist/{therapist_id}")
async def reject_therapist(
    therapist_id: int,
    reason: Optional[str] = Query(None),
    body: Optional[RejectTherapistBody] = None,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Rejeter un thérapeute + révoquer le certificat si existant.

    Le motif peut arriver en query (?reason=) OU dans le corps JSON {"reason": "..."}
    (c'est ce que envoie l'application : auparavant le motif était perdu).
    """
    reason = (reason or (body.reason if body else None) or "").strip() or None
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST"
    ).first()

    if not therapist:
        raise HTTPException(status_code=404, detail="Therapist not found")

    therapist.verification_status = "rejected"
    db.commit()

    try:
        revoke_certificate(therapist.id, db)
        logger.info("✅ Certificat révoqué pour therapist_id=%s", therapist.id)
    except Exception as exc:
        logger.exception("❌ Erreur lors de la révocation du certificat: %s", exc)

    # Notification dans l'app (→ profil, avec le motif s'il existe) + email
    notify_therapist_rejected(therapist, admin=current_user, reason=reason)

    return {"message": "Therapist rejected"}


# ============================================================
# 4. ACTIVER UN UTILISATEUR
# ============================================================
@router.put("/admin/activate-user/{user_id}")
async def activate_user(
    user_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Activer un utilisateur"""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    was_active = bool(user.is_active)
    user.is_active = True
    user.deleted_at = None
    db.commit()
    if not was_active:
        notify_account_activated(user, admin=current_user)
    return {"message": "User activated"}


# ============================================================
# 5. DÉSACTIVER UN UTILISATEUR
# ============================================================
@router.put("/admin/deactivate-user/{user_id}")
async def deactivate_user(
    user_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Désactiver un utilisateur"""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    was_active = bool(user.is_active)
    user.is_active = False
    db.commit()
    if was_active:
        notify_account_deactivated(user, admin=current_user)
    return {"message": "User deactivated"}


# ============================================================
# 6. DASHBOARD
# ============================================================
@router.get("/admin/dashboard")
async def admin_dashboard(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Dashboard administrateur"""
    total_users = db.query(User).filter(User.deleted_at.is_(None)).count()
    total_therapists = db.query(User).filter(
        User.role == "THERAPIST",
        User.deleted_at.is_(None)
    ).count()
    pending_therapists = db.query(User).filter(
        User.role == "THERAPIST",
        User.verification_status == "pending"
    ).count()

    total_bookings = db.query(Booking).count()
    completed_bookings = db.query(Booking).filter(Booking.status == "completed").count()

    total_revenue = db.query(func.sum(Booking.final_price)).filter(
        Booking.status == "completed"
    ).scalar() or 0

    # Revenu du jour / du mois (minuit heure de Madagascar)
    from .stats import _day_start_db, _month_start_db
    end_ts = func.coalesce(Booking.actual_end_time, Booking.updated_at)
    today_revenue = db.query(func.sum(Booking.final_price)).filter(
        Booking.status == "completed", end_ts >= _day_start_db()
    ).scalar() or 0
    month_revenue = db.query(func.sum(Booking.final_price)).filter(
        Booking.status == "completed", end_ts >= _month_start_db()
    ).scalar() or 0

    active_sos = db.query(SOSAlert).filter(SOSAlert.status == "active").count()

    return {
        "users": {
            "total": total_users,
            "therapists": total_therapists,
            "pending_therapists": pending_therapists
        },
        "bookings": {
            "total": total_bookings,
            "completed": completed_bookings,
            "completion_rate": round((completed_bookings / total_bookings * 100) if total_bookings > 0 else 0, 2)
        },
        "revenue": {
            "total": float(total_revenue),
            "today": float(today_revenue),
            "month": float(month_revenue)
        },
        "sos": {
            "active": active_sos
        }
    }


# ============================================================
# 7. STATISTIQUES ADMIN
# ============================================================
@router.get("/admin/statistics")
async def admin_statistics(
    period: str = "month",
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Statistiques détaillées"""
    now = datetime.utcnow()

    if period == "day":
        start = now - timedelta(days=1)
    elif period == "week":
        start = now - timedelta(days=7)
    elif period == "month":
        start = now - timedelta(days=30)
    elif period == "year":
        start = now - timedelta(days=365)
    else:
        start = now - timedelta(days=30)

    new_users = db.query(User).filter(
        User.created_at >= start,
        User.deleted_at.is_(None)
    ).count()

    new_bookings = db.query(Booking).filter(Booking.created_at >= start).count()

    # Même date de fin que /stats/admin : actual_end_time, sinon updated_at
    # (sinon les réservations terminées sans actual_end_time étaient oubliées).
    end_ts = func.coalesce(Booking.actual_end_time, Booking.updated_at)
    revenue = db.query(func.sum(Booking.final_price)).filter(
        Booking.status == "completed",
        end_ts >= start
    ).scalar() or 0

    # Les avis masqués par la modération ne comptent pas
    reviews = db.query(Review).filter(
        Review.created_at >= start,
        Review.is_hidden == False  # noqa: E712
    ).count()
    avg_rating = db.query(func.avg(Review.rating)).filter(
        Review.created_at >= start,
        Review.is_hidden == False  # noqa: E712
    ).scalar() or 0

    # Taux de complétion : parmi les réservations créées sur la période
    completed_in_period = db.query(Booking).filter(
        Booking.created_at >= start,
        Booking.status == "completed"
    ).count()
    completion_rate = round(
        (completed_in_period / new_bookings * 100) if new_bookings > 0 else 0, 1
    )

    return {
        "period": period,
        "new_users": new_users,
        "new_bookings": new_bookings,
        "completion_rate": completion_rate,
        "revenue": float(revenue),
        "reviews": reviews,
        "average_rating": round(float(avg_rating), 2),
        "start_date": start,
        "end_date": now
    }


# ============================================================
# 8. REVENUS
# ============================================================
@router.get("/admin/revenues")
async def admin_revenues(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Revenus détaillés"""
    payment_methods = db.query(
        Payment.method,
        func.count(Payment.id).label('count'),
        func.sum(Payment.amount).label('total')
    ).filter(
        Payment.status == "completed"
    ).group_by(Payment.method).all()

    # 12 derniers mois, du plus ancien au plus récent, regroupés en Python
    # (indépendant du SGBD) et exprimés en heure de Madagascar.
    from .stats import _month_keys, _window_start_db, _mkey, _month_label
    keys = _month_keys(12)
    end_ts = func.coalesce(Booking.actual_end_time, Booking.updated_at)
    series = {k: 0.0 for k in keys}
    for price, ts in db.query(Booking.final_price, end_ts).filter(
        Booking.status == "completed",
        end_ts >= _window_start_db(12)
    ).all():
        k = _mkey(ts)
        if k in series:
            series[k] += float(price or 0)

    total_revenue = db.query(func.sum(Booking.final_price)).filter(
        Booking.status == "completed"
    ).scalar() or 0

    return {
        "total_revenue": float(total_revenue),
        "by_payment_method": [
            {
                "method": r[0],
                "count": r[1],
                "total": float(r[2] or 0)
            }
            for r in payment_methods
        ],
        "monthly": [
            {
                "month": k,
                "label": _month_label(k),
                "revenue": series[k]
            }
            for k in keys
        ]
    }


# ============================================================
# 9. NOMBRE D'UTILISATEURS
# ============================================================
@router.get("/admin/users-count")
async def get_users_count(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Nombre d'utilisateurs"""
    return {
        "total": db.query(User).filter(User.deleted_at.is_(None)).count(),
        "clients": db.query(User).filter(User.role == "CLIENT", User.deleted_at.is_(None)).count(),
        "therapists": db.query(User).filter(User.role == "THERAPIST", User.deleted_at.is_(None)).count(),
        "admins": db.query(User).filter(User.role == "ADMIN", User.deleted_at.is_(None)).count()
    }


# ============================================================
# 10. NOMBRE DE RÉSERVATIONS
# ============================================================
@router.get("/admin/bookings-count")
async def get_bookings_count(
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """Nombre de réservations par statut"""
    statuses = ['pending', 'negotiating', 'confirmed', 'in_progress', 'completed', 'cancelled_by_client', 'cancelled_by_therapist', 'expired']

    result = {}
    for status_value in statuses:
        count = db.query(Booking).filter(Booking.status == status_value).count()
        result[status_value] = count

    return result


# ============================================================
# 11. OBTENIR L'ADRESSE/POSITION D'UN UTILISATEUR
# ============================================================
@router.get("/admin/users/{user_id}/address")
async def get_user_address(
    user_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    user = db.query(User).filter(
        User.id == user_id,
        User.deleted_at.is_(None)
    ).first()

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    return {
        "id": user.id,
        **name_fields(user),
        "role": user.role,
        "address": user.address,
        "latitude": float(user.latitude) if user.latitude is not None else None,
        "longitude": float(user.longitude) if user.longitude is not None else None,
    }


# ============================================================
# 12. METTRE À JOUR L'ADRESSE/POSITION D'UN UTILISATEUR
# ============================================================
@router.put("/admin/users/{user_id}/address")
async def update_user_address(
    user_id: int,
    payload: AdminAddressUpdate,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    user = db.query(User).filter(
        User.id == user_id,
        User.deleted_at.is_(None)
    ).first()

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    old_address = user.address
    if payload.address is not None:
        user.address = payload.address
    if payload.latitude is not None:
        user.latitude = payload.latitude
    if payload.longitude is not None:
        user.longitude = payload.longitude

    db.commit()
    db.refresh(user)

    _safe_notify(
        user.id,
        "Adresse mise à jour",
        "Votre adresse et votre position ont été mises à jour par l'administrateur.",
        "profile_updated",
        {"user_id": user.id}
    )
    # ✉️ Email (la notification dans l'application est déjà envoyée ci-dessus)
    if payload.address is not None and (old_address or "") != (payload.address or ""):
        notify_account_updated(
            user,
            admin=current_user,
            changes=[("Adresse", old_address, payload.address)],
            in_app=False,
        )

    return {
        "message": "Adresse mise à jour avec succès",
        "id": user.id,
        "address": user.address,
        "latitude": float(user.latitude) if user.latitude is not None else None,
        "longitude": float(user.longitude) if user.longitude is not None else None,
    }


# ============================================================
# ✅ NOUVEAU : OBTENIR LES INFOS CERTIFICAT D'UN THÉRAPEUTE (Admin)
# ============================================================
@router.get("/admin/therapist-certificate/{therapist_id}")
async def get_therapist_certificate_info(
    therapist_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ Récupère les informations du certificat d'un thérapeute pour l'admin.
    Retourne le numéro, la date, le statut, le nom du validateur,
    et les URLs de téléchargement du CIN et du certificat.
    """
    # Vérifier que le thérapeute existe
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST",
        User.deleted_at.is_(None)
    ).first()
    
    if not therapist:
        raise HTTPException(status_code=404, detail="Thérapeute non trouvé")
    
    # Récupérer le certificat valide
    certificate = db.query(TherapistCertificate).filter(
        TherapistCertificate.therapist_id == therapist_id,
        TherapistCertificate.status == "valid"
    ).order_by(TherapistCertificate.issued_at.desc()).first()
    
    certificate_info = None
    if certificate:
        # Récupérer le nom de l'admin qui a validé
        verifier_name = None
        if certificate.verifier:
            verifier_name = certificate.verifier.display_name
        
        certificate_info = {
            "certificate_number": certificate.certificate_number,
            "issued_at": certificate.issued_at.isoformat(),
            "status": certificate.status,
            "verified_by": verifier_name,
            "download_url": f"/admin/therapist-certificate/{therapist_id}/download"
        }
    
    # URLs pour le CIN (URL relative, utilisée par le frontend)
    cin_url = therapist.identity_document_url if therapist.identity_document_url else None
    
    return {
        "therapist_id": therapist_id,
        "therapist_name": therapist.display_name,
        "certificate": certificate_info,
        "cin_url": cin_url
    }


# ============================================================
# ✅ NOUVEAU : TÉLÉCHARGER LE CERTIFICAT D'UN THÉRAPEUTE (Admin)
# ============================================================
@router.get("/admin/therapist-certificate/{therapist_id}/download")
async def download_therapist_certificate(
    therapist_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ Permet à l'admin de télécharger le certificat PDF d'un thérapeute.
    """
    # Vérifier que le thérapeute existe
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST"
    ).first()
    
    if not therapist:
        raise HTTPException(status_code=404, detail="Thérapeute non trouvé")
    
    # Récupérer le certificat valide
    certificate = db.query(TherapistCertificate).filter(
        TherapistCertificate.therapist_id == therapist_id,
        TherapistCertificate.status == "valid"
    ).order_by(TherapistCertificate.issued_at.desc()).first()
    
    if not certificate:
        raise HTTPException(status_code=404, detail="Aucun certificat valide trouvé pour ce thérapeute")
    
    from ..services.certificate_service import ensure_certificate_pdf

    pdf_path = ensure_certificate_pdf(certificate, db)
    if not pdf_path:
        raise HTTPException(status_code=404, detail="Fichier PDF introuvable")
    
    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        filename=f"{certificate.certificate_number}.pdf",
        headers={
            "Content-Disposition": f"attachment; filename=\"{certificate.certificate_number}.pdf\"",
            "Cache-Control": "private, no-store, max-age=0",
            "Pragma": "no-cache",
            "Vary": "Authorization",
        }
    )
# ============================================================
# 13. GESTION DES TYPES DE MASSAGE (Admin)
# ============================================================
#
# ✅ CRUD complet avec upload RÉEL des fichiers icon/image :
#    - Les requêtes create/update sont en multipart/form-data
#      (et non plus en JSON) car elles transportent des fichiers.
#    - Les images sont stockées sur disque dans MASSAGE_UPLOAD_DIR.
#    - Seul le CHEMIN relatif (ex: /uploads/massage_types/xxx.jpg)
#      est enregistré dans les colonnes icon_url / image_url.
#    - Il faut monter ce dossier en StaticFiles dans main.py
#      (déjà fait : voir app/main.py).
#
# 🐛 CORRECTIF (create/update qui plantaient en envoyant les 2 images) :
#    1. Les contraintes Pydantic posées directement sur des Form(...)
#       (ex: Form(..., min_length=1), Form(60, ge=15)) combinées à des
#       File()/UploadFile dans LE MÊME endpoint sont une source connue
#       de bugs selon les versions de FastAPI/Starlette (validation qui
#       échoue de façon incohérente, notamment avec plusieurs fichiers).
#       → Toutes les contraintes ont été retirées des Form(...) et sont
#       désormais vérifiées À LA MAIN, en pur Python, juste après
#       réception des données. C'est 100% fiable, quelle que soit la
#       version installée.
#    2. La lecture des fichiers utilisait `file.file.read()` (accès
#       synchrone). On utilise maintenant `await file.read()` (API
#       standard de Starlette/FastAPI pour UploadFile), avec un
#       `await file.seek(0)` défensif avant lecture — plus sûr et plus
#       fiable, en particulier avec deux fichiers dans la même requête.
#    3. Toute la logique (validation + sauvegarde fichiers + écriture
#       en base) est maintenant entourée d'un try/except qui logue la
#       trace complète et fait un `db.rollback()` en cas d'erreur, pour
#       ne jamais laisser la base dans un état incohérent et pour que
#       l'erreur réelle apparaisse clairement dans les logs serveur.

VALID_MASSAGE_CATEGORIES = (
    'relaxant', 'therapeutique', 'sportif', 'reflexologie', 'prenatal', 'personnalise'
)

# Dossier où sont physiquement stockées les images (relatif à la racine du backend)
# ============================================================
# STOCKAGE CENTRALISÉ DES IMAGES
# app/api/admin.py -> parents[2] = racine du backend
# ============================================================
BACKEND_ROOT = Path(__file__).resolve().parents[2]
UPLOAD_ROOT = BACKEND_ROOT / "uploads"
MASSAGE_UPLOAD_DIR = UPLOAD_ROOT / "massage_types"
MASSAGE_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

logger.info("📁 Massage upload directory: %s", MASSAGE_UPLOAD_DIR)

ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}

# ✅ NOUVEAU : mapping Content-Type → extension. Sur le Web, le nom de
# fichier envoyé (construit côté client à partir d'une URI "blob:"/
# "data:") n'a pas toujours une extension fiable ; en revanche, le
# navigateur remplit correctement le Content-Type du Blob envoyé.
# On s'appuie donc sur les DEUX signaux (extension ET content-type)
# pour ne rejeter que les formats vraiment non supportés.
ALLOWED_IMAGE_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}

MAX_IMAGE_SIZE = 15 * 1024 * 1024  # 15 Mo


async def _save_massage_image(file: UploadFile, old_url: Optional[str] = None) -> str:
    """
    Valide et sauvegarde un fichier image uploadé sur le disque.
    Supprime l'ancien fichier (s'il y en avait un) et retourne
    l'URL relative à stocker en base de données.
    """
    ext = os.path.splitext(file.filename or "")[1].lower()
    content_type = (file.content_type or "").lower().split(";")[0].strip()

    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        # ✅ Repli : extension absente/non reconnue (fréquent sur Web avec
        # un nom généré depuis une URI blob:) → on retente en se basant
        # sur le Content-Type réel envoyé par le navigateur.
        if content_type in ALLOWED_IMAGE_CONTENT_TYPES:
            ext = ALLOWED_IMAGE_CONTENT_TYPES[content_type]
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Format d'image non autorisé pour '{file.filename}' "
                    f"(content-type reçu : '{content_type or 'inconnu'}'). "
                    f"Formats acceptés : jpg, jpeg, png, webp"
                )
            )

    # ✅ Lecture async standard (plus fiable que file.file.read() en sync,
    # surtout avec plusieurs fichiers dans la même requête multipart).
    try:
        await file.seek(0)
    except Exception:
        pass  # certains backends de fichier ne supportent pas seek, on ignore

    contents = await file.read()

    if not contents:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Le fichier '{file.filename}' est vide ou n'a pas pu être lu"
        )

    if len(contents) > MAX_IMAGE_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"L'image '{file.filename}' est trop volumineuse (5 Mo maximum)"
        )

    os.makedirs(MASSAGE_UPLOAD_DIR, exist_ok=True)

    filename = f"{uuid.uuid4().hex}{ext}"
    filepath = MASSAGE_UPLOAD_DIR / filename

    try:
        with open(filepath, "wb") as buffer:
            buffer.write(contents)
        logger.info("💾 Image massage enregistrée: %s", filepath)
    except OSError as exc:
        logger.exception("❌ Échec d'écriture du fichier image %s : %s", filepath, exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Impossible d'enregistrer le fichier image sur le serveur"
        )

    # IMPORTANT: l'ancien fichier n'est PAS supprimé ici.
    # Il sera supprimé uniquement après db.commit() pour éviter de perdre
    # l'ancienne image si la transaction SQL échoue.

    await file.close()

    return f"/uploads/massage_types/{filename}"


def _delete_massage_image(url: Optional[str]) -> None:
    """Supprime un fichier local d'après son URL relative, sans jamais lever d'erreur."""
    if not url or not url.startswith("/uploads/massage_types/"):
        return
    relative = url[len("/uploads/"):]
    local_path = UPLOAD_ROOT / relative
    if local_path.is_file():
        try:
            local_path.unlink()
            logger.info("🗑️ Image supprimée: %s", local_path)
        except OSError as exc:
            logger.warning("⚠️ Impossible de supprimer l'ancien fichier %s : %s", local_path, exc)


def _validate_massage_type_fields(
    name: str,
    duration_min: int,
    duration_max: int,
    min_price: float,
    recommended_price: Optional[float],
    category: str,
    display_order: int,
) -> str:
    """
    Validation manuelle (et non via les contraintes de Form()) de tous
    les champs texte/numériques du formulaire. Retourne le nom nettoyé
    (trim) ou lève une HTTPException 400 avec un message clair.
    """
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Le nom du type de massage est obligatoire")
    if len(clean_name) > 100:
        raise HTTPException(status_code=400, detail="Le nom ne doit pas dépasser 100 caractères")

    if category not in VALID_MASSAGE_CATEGORIES:
        raise HTTPException(
            status_code=400,
            detail=f"Catégorie invalide : '{category}' "
                   f"(valeurs acceptées : {', '.join(VALID_MASSAGE_CATEGORIES)})"
        )

    if duration_min is None or duration_min < 15:
        raise HTTPException(status_code=400, detail="La durée minimale doit être au moins de 15 minutes")

    if duration_max is None or duration_max < 15:
        raise HTTPException(status_code=400, detail="La durée maximale doit être au moins de 15 minutes")

    if duration_min > duration_max:
        raise HTTPException(
            status_code=400,
            detail="La durée minimale doit être inférieure ou égale à la durée maximale"
        )

    if min_price is None or min_price < 0:
        raise HTTPException(status_code=400, detail="Le prix minimum est invalide")

    if recommended_price is not None and recommended_price < 0:
        raise HTTPException(status_code=400, detail="Le prix recommandé est invalide")

    if display_order is None or display_order < 0:
        raise HTTPException(status_code=400, detail="L'ordre d'affichage est invalide")

    return clean_name


@router.get("/admin/massage-types", response_model=List[MassageTypeResponse])
async def get_massage_types(
    is_active: Optional[bool] = Query(None, description="Filtrer par statut actif"),
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """✅ Récupère la liste de tous les types de massage."""
    query = db.query(MassageType)
    if is_active is not None:
        query = query.filter(MassageType.is_active == is_active)
    types = query.order_by(MassageType.display_order, MassageType.name).all()
    return types


@router.get("/admin/massage-types/{type_id}", response_model=MassageTypeResponse)
async def get_massage_type(
    type_id: int,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """✅ Récupère le détail d'un type de massage."""
    type_obj = db.query(MassageType).filter(MassageType.id == type_id).first()
    if not type_obj:
        raise HTTPException(status_code=404, detail="Type de massage non trouvé")
    return type_obj


@router.post("/admin/massage-types", status_code=status.HTTP_201_CREATED, response_model=MassageTypeResponse)
async def create_massage_type(
    name: str = Form(...),
    description: Optional[str] = Form(None),
    duration_min: int = Form(60),
    duration_max: int = Form(120),
    min_price: float = Form(30000),
    recommended_price: Optional[float] = Form(None),
    category: str = Form("relaxant"),
    is_active: bool = Form(True),
    display_order: int = Form(0),
    icon: Optional[UploadFile] = File(None, description="Fichier icône (jpg, png, webp - 5 Mo max)"),
    image: Optional[UploadFile] = File(None, description="Fichier image (jpg, png, webp - 5 Mo max)"),
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ Créer un nouveau type de massage (multipart/form-data).
    Les fichiers `icon` et `image` sont optionnels : s'ils sont fournis,
    ils sont uploadés sur le disque et leur chemin est enregistré en base.
    """
    clean_name = _validate_massage_type_fields(
        name, duration_min, duration_max, min_price, recommended_price, category, display_order
    )

    existing = db.query(MassageType).filter(MassageType.name == clean_name).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Un type de massage '{clean_name}' existe déjà"
        )

    icon_url = None
    image_url = None

    try:
        if icon and icon.filename:
            icon_url = await _save_massage_image(icon)

        if image and image.filename:
            image_url = await _save_massage_image(image)

        new_type = MassageType(
            name=clean_name,
            description=(description or "").strip() or None,
            duration_min=duration_min,
            duration_max=duration_max,
            min_price=min_price,
            recommended_price=recommended_price,
            category=category,
            icon_url=icon_url,
            image_url=image_url,
            is_active=is_active,
            display_order=display_order,
        )

        db.add(new_type)
        db.commit()
        db.refresh(new_type)

    except HTTPException:
        db.rollback()
        # Si l'écriture en base échoue après upload des fichiers, on
        # nettoie les fichiers déjà écrits pour ne pas les laisser orphelins.
        _delete_massage_image(icon_url)
        _delete_massage_image(image_url)
        raise
    except Exception as exc:
        db.rollback()
        _delete_massage_image(icon_url)
        _delete_massage_image(image_url)
        logger.exception("❌ Erreur inattendue lors de la création du type de massage : %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erreur lors de la création du type de massage : {exc}"
        )

    logger.info(f"✅ Type de massage créé par {current_user.display_name}: {new_type.name}")
    return new_type


@router.put("/admin/massage-types/{type_id}", response_model=MassageTypeResponse)
async def update_massage_type(
    type_id: int,
    name: str = Form(...),
    description: Optional[str] = Form(None),
    duration_min: int = Form(60),
    duration_max: int = Form(120),
    min_price: float = Form(30000),
    recommended_price: Optional[float] = Form(None),
    category: str = Form("relaxant"),
    is_active: bool = Form(True),
    display_order: int = Form(0),
    icon: Optional[UploadFile] = File(None, description="Nouveau fichier icône (remplace l'ancien)"),
    image: Optional[UploadFile] = File(None, description="Nouveau fichier image (remplace l'ancien)"),
    remove_icon: bool = Form(False, description="Supprimer l'icône actuelle sans la remplacer"),
    remove_image: bool = Form(False, description="Supprimer l'image actuelle sans la remplacer"),
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ Mettre à jour un type de massage existant (multipart/form-data).
    N'envoie un fichier `icon`/`image` que si tu veux le remplacer :
    sinon l'image actuellement en base est conservée telle quelle.
    """
    type_obj = db.query(MassageType).filter(MassageType.id == type_id).first()
    if not type_obj:
        raise HTTPException(status_code=404, detail="Type de massage non trouvé")

    clean_name = _validate_massage_type_fields(
        name, duration_min, duration_max, min_price, recommended_price, category, display_order
    )

    if clean_name != type_obj.name:
        existing = db.query(MassageType).filter(MassageType.name == clean_name).first()
        if existing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Un type de massage '{clean_name}' existe déjà"
            )

    old_icon_url = type_obj.icon_url
    old_image_url = type_obj.image_url
    new_icon_url = None
    new_image_url = None

    try:
        if icon and icon.filename:
            new_icon_url = await _save_massage_image(icon, old_url=type_obj.icon_url)
            type_obj.icon_url = new_icon_url
        elif remove_icon:
            _delete_massage_image(type_obj.icon_url)
            type_obj.icon_url = None

        if image and image.filename:
            new_image_url = await _save_massage_image(image, old_url=type_obj.image_url)
            type_obj.image_url = new_image_url
        elif remove_image:
            _delete_massage_image(type_obj.image_url)
            type_obj.image_url = None

        type_obj.name = clean_name
        type_obj.description = (description or "").strip() or None
        type_obj.duration_min = duration_min
        type_obj.duration_max = duration_max
        type_obj.min_price = min_price
        type_obj.recommended_price = recommended_price
        type_obj.category = category
        type_obj.is_active = is_active
        type_obj.display_order = display_order
        type_obj.updated_at = datetime.utcnow()

        db.commit()
        db.refresh(type_obj)

        # Supprimer les anciennes images UNIQUEMENT après commit réussi.
        if new_icon_url and old_icon_url and old_icon_url != new_icon_url:
            _delete_massage_image(old_icon_url)
        if new_image_url and old_image_url and old_image_url != new_image_url:
            _delete_massage_image(old_image_url)

    except HTTPException:
        db.rollback()
        _delete_massage_image(new_icon_url)
        _delete_massage_image(new_image_url)
        raise
    except Exception as exc:
        db.rollback()
        _delete_massage_image(new_icon_url)
        _delete_massage_image(new_image_url)
        logger.exception("❌ Erreur inattendue lors de la mise à jour du type de massage %s : %s", type_id, exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erreur lors de la mise à jour du type de massage : {exc}"
        )

    logger.info(f"✅ Type de massage {type_id} mis à jour par {current_user.display_name}")
    return type_obj


@router.delete("/admin/massage-types/{type_id}")
async def delete_massage_type(
    type_id: int,
    permanent: bool = Query(False, description="Suppression définitive"),
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """✅ Supprimer (soft delete ou définitif) un type de massage."""
    type_obj = db.query(MassageType).filter(MassageType.id == type_id).first()
    if not type_obj:
        raise HTTPException(status_code=404, detail="Type de massage non trouvé")

    if permanent:
        # Suppression définitive : on nettoie aussi les fichiers sur le disque
        _delete_massage_image(type_obj.icon_url)
        _delete_massage_image(type_obj.image_url)
        db.delete(type_obj)
        message = "Type de massage supprimé définitivement"
    else:
        type_obj.is_active = False
        type_obj.updated_at = datetime.utcnow()
        message = "Type de massage désactivé"

    db.commit()
    logger.info(f"✅ Type de massage {type_id} {message} par {current_user.display_name}")
    return {"message": message}

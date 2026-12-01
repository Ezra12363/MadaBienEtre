# app/api/therapists.py
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Query, status
from sqlalchemy.orm import Session
from sqlalchemy import func, or_
from typing import Optional, List
from pydantic import BaseModel
import logging

from ..core.database import get_db
from ..core.dependencies import get_current_user, get_current_admin, get_current_therapist
from ..models.user import User
from ..models.booking import Booking
from ..models.review import Review
from ..schemas.user import UserResponse, TherapistProfileResponse
from ..schemas.therapist import TherapistSpecialtyResponse, TherapistSpecialtiesUpdate
from ..services.upload_service import upload_image
from datetime import datetime, timedelta

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/therapists", tags=["Therapists"])


# ============================================================
# ✅ SCHEMA DÉDIÉ POUR LA LISTE (carte thérapeute côté client)
# ------------------------------------------------------------
# UserResponse ne contient pas "specialties" ni "name" ni
# "distance_km" : comme response_model filtre tout champ non
# déclaré, l'app mobile ne recevait jamais ces infos, même quand
# on les ajoutait au dict. On définit donc un schema propre pour
# cet endpoint précis, avec tous les champs réellement affichés
# par la carte "SearchMassageScreen".
# ============================================================
class TherapistSpecialtyItem(BaseModel):
    """✅ Une spécialité avec sa catégorie de massage (ex: 'Massage
    Suédois' → catégorie 'relaxant'), pour que la carte client puisse
    afficher la vraie catégorie de chaque type de massage proposé,
    et non plus juste le nom du soin."""
    id: int
    name: str
    category: Optional[str] = None


class TherapistCardResponse(BaseModel):
    id: int
    last_name: Optional[str] = None   # Nom
    first_name: Optional[str] = None  # Prénom
    display_name: Optional[str] = None  # last_name + first_name
    name: Optional[str] = None  # = display_name (alias pratique pour le frontend)
    email: Optional[str] = None
    phone: Optional[str] = None
    role: Optional[str] = None
    is_active: Optional[bool] = None
    profile_image: Optional[str] = None
    rating: float = 0.0
    total_reviews: int = 0
    verification_status: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    bio: Optional[str] = None
    experience_years: int = 0
    is_online: bool = False
    is_available: bool = True
    # ✅ AJOUTÉ : statut réel de disponibilité "maintenant", calculé
    # côté serveur à partir des DEUX colonnes de la base
    # (is_online ET is_available) — un thérapeute hors ligne ne
    # doit jamais apparaître "disponible", même si is_available=True.
    available_now: bool = False
    service_radius: int = 10
    base_price: Optional[float] = None
    identity_document_url: Optional[str] = None
    certificate_url: Optional[str] = None
    certificate_professionnel: Optional[str] = None
    commission_rate: float = 10.0
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    cin_number: Optional[str] = None
    distance_meters: float = 0
    distance_km: float = 0
    specialties: List[TherapistSpecialtyItem] = []
    # ✅ AJOUTÉ : catégories distinctes couvertes par ce thérapeute
    # (ex: ["relaxant", "sportif"]), pour un filtrage par catégorie
    # réellement fiable côté client (au lieu de deviner via le nom
    # du soin).
    categories: List[str] = []

    class Config:
        from_attributes = True



# ============================================================
# 1. ✅ LISTE DES THÉRAPEUTES AVEC FILTRES + certificate_professionnel
# ============================================================
@router.get(
    "/",
    response_model=List[TherapistCardResponse],
    summary="Liste des thérapeutes avec filtres"
)
async def get_therapists(
    online_only: bool = Query(False, description="Uniquement les thérapeutes en ligne"),
    verified_only: bool = Query(False, description="Uniquement les thérapeutes vérifiés"),
    available_only: bool = Query(False, description="Uniquement les thérapeutes disponibles"),
    min_rating: Optional[float] = Query(None, ge=0, le=5, description="Note minimale"),
    limit: int = Query(20, ge=1, le=200, description="Nombre maximum de résultats"),
    skip: int = Query(0, ge=0, description="Nombre d'éléments à sauter"),
    latitude: Optional[float] = Query(None, ge=-90, le=90, description="Latitude"),
    longitude: Optional[float] = Query(None, ge=-180, le=180, description="Longitude"),
    radius_km: int = Query(10, ge=1, le=100, description="Rayon en kilomètres"),
    search: Optional[str] = Query(None, description="Recherche par nom ou email"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    ✅ Liste des thérapeutes avec filtres complets
    """
    try:
        logger.info(f"📤 get_therapists appelé avec limit={limit}, online_only={online_only}")
        
        query = db.query(User).filter(
            User.role == "THERAPIST",
            User.deleted_at.is_(None),
            User.is_active == True,
            # ✅ CORRECTIF : cette route est celle utilisée par l'écran
            # client (SearchMassageScreen) — un thérapeute NON approuvé
            # par l'admin (pending / rejected) ne doit JAMAIS être
            # visible côté client, même sans passer "verified_only=true"
            # explicitement. C'était optionnel avant, donc un thérapeute
            # tout juste inscrit (statut "pending") apparaissait déjà
            # dans les résultats de recherche.
            User.verification_status == "approved",
        )
        
        if online_only:
            query = query.filter(User.is_online == True)
        
        # ℹ️ "verified_only" est conservé pour compatibilité avec
        # d'anciens appels, mais n'a plus d'effet : seuls les
        # thérapeutes approuvés sont désormais renvoyés dans tous les
        # cas (voir filtre ci-dessus).
        
        if available_only:
            query = query.filter(User.is_available == True)
        
        if min_rating is not None and min_rating > 0:
            query = query.filter(User.rating >= min_rating)
        
        if search:
            search_term = f"%{search}%"
            query = query.filter(
                or_(
                    User.name_search(search_term),
                    User.email.ilike(search_term)
                )
            )
        
        if latitude is not None and longitude is not None:
            try:
                query = query.filter(
                    func.ST_DWithin(
                        User.last_location,
                        func.ST_SetSRID(func.ST_MakePoint(longitude, latitude), 4326),
                        radius_km * 1000
                    )
                )
                query = query.order_by(
                    func.ST_Distance(
                        User.last_location,
                        func.ST_SetSRID(func.ST_MakePoint(longitude, latitude), 4326)
                    ).asc()
                )
            except Exception as e:
                logger.warning(f"Erreur filtre distance: {e}")
        
        if latitude is None or longitude is None:
            query = query.order_by(User.rating.desc(), User.total_reviews.desc())
        
        therapists = query.offset(skip).limit(limit).all()
        
        logger.info(f"✅ {len(therapists)} thérapeutes trouvés")

        from ..models.therapist import TherapistSpecialty
        from ..models.massage import MassageType

        # ✅ CORRECTIF : récupérer les spécialités (types de massage)
        # de TOUS les thérapeutes de la page en UNE seule requête
        # (au lieu de laisser le frontend deviner un champ "specialties"
        # qui n'a jamais existé dans la réponse — les cartes affichaient
        # donc toujours une liste de spécialités vide).
        therapist_ids = [t.id for t in therapists]
        specialties_by_therapist = {}
        categories_by_therapist = {}
        if therapist_ids:
            specialty_rows = (
                db.query(
                    TherapistSpecialty.therapist_id,
                    MassageType.id,
                    MassageType.name,
                    MassageType.category,
                )
                .join(MassageType, TherapistSpecialty.massage_type_id == MassageType.id)
                .filter(TherapistSpecialty.therapist_id.in_(therapist_ids))
                .all()
            )
            for tid, massage_type_id, massage_type_name, massage_type_category in specialty_rows:
                specialties_by_therapist.setdefault(tid, []).append({
                    "id": massage_type_id,
                    "name": massage_type_name,
                    # ✅ AJOUTÉ : catégorie réelle du type de massage
                    # (relaxant, thérapeutique, sportif, ...), affichée
                    # sur la carte client à côté de chaque spécialité.
                    "category": (massage_type_category or "").lower() or None,
                })
                if massage_type_category:
                    categories_by_therapist.setdefault(tid, set()).add(massage_type_category.lower())

        # ✅ AJOUTÉ : un thérapeute peut être "en ligne" ET "disponible"
        # en base tout en ayant bloqué la période actuelle (congé,
        # empêchement — voir BlockedDate dans availability.py). On
        # récupère donc, en UNE requête groupée, les blocages qui
        # couvrent l'instant présent pour tous les thérapeutes de la
        # page, afin que "available_now" reflète vraiment le planning.
        from ..models.availability import BlockedDate
        now = datetime.utcnow()
        blocked_now_ids = set()
        if therapist_ids:
            blocked_now_rows = (
                db.query(BlockedDate.therapist_id)
                .filter(
                    BlockedDate.therapist_id.in_(therapist_ids),
                    BlockedDate.start_date <= now,
                    BlockedDate.end_date >= now,
                )
                .all()
            )
            blocked_now_ids = {row[0] for row in blocked_now_rows}

        # ✅ Convertir les objets User en dictionnaires compatibles avec TherapistCardResponse
        result = []
        for therapist in therapists:
            distance_meters = None
            if latitude is not None and longitude is not None:
                try:
                    distance_meters = db.query(
                        func.ST_Distance(
                            User.last_location,
                            func.ST_SetSRID(func.ST_MakePoint(longitude, latitude), 4326)
                        )
                    ).filter(User.id == therapist.id).scalar()
                    if distance_meters:
                        distance_meters = round(distance_meters, 2)
                except:
                    distance_meters = None

            distance_meters = distance_meters or 0
            distance_km = round(distance_meters / 1000, 2) if distance_meters else 0

            result.append({
                "id": therapist.id,
                "last_name": therapist.last_name,
                "first_name": therapist.first_name,
                "display_name": therapist.display_name,
                # Affichage « Nom et prénom » = last_name + first_name
                "name": therapist.display_name,
                "email": therapist.email,
                "phone": therapist.phone,
                "role": therapist.role,
                "is_active": therapist.is_active,
                "profile_image": therapist.profile_image,
                "rating": float(therapist.rating) if therapist.rating else 0.0,
                "total_reviews": therapist.total_reviews or 0,
                "verification_status": therapist.verification_status or "pending",
                "created_at": therapist.created_at,
                "updated_at": therapist.updated_at,
                "bio": therapist.bio,
                "experience_years": therapist.experience_years or 0,
                "is_online": therapist.is_online or False,
                # ✅ CORRECTIF : "therapist.is_available or True" valait
                # TOUJOURS True (même quand is_available était False),
                # donc toutes les cartes affichaient "Disponible
                # maintenant" indépendamment du vrai statut en base.
                "is_available": bool(therapist.is_available),
                # ✅ AJOUTÉ : un thérapeute n'est vraiment "disponible
                # maintenant" que s'il est EN LIGNE *ET* marqué
                # disponible *ET* qu'il n'a pas bloqué la période
                # actuelle (congé/empêchement) — is_available seul ne
                # suffit pas.
                "available_now": (
                    bool(therapist.is_online)
                    and bool(therapist.is_available)
                    and therapist.id not in blocked_now_ids
                ),
                "service_radius": therapist.service_radius or 10,
                "base_price": float(therapist.base_price) if therapist.base_price else None,
                "identity_document_url": therapist.identity_document_url,
                "certificate_url": therapist.certificate_url,
                "certificate_professionnel": therapist.certificate_professionnel,  # ✅ AJOUTÉ
                "commission_rate": float(therapist.commission_rate) if therapist.commission_rate else 10.0,
                "address": therapist.address,
                "latitude": therapist.latitude,
                "longitude": therapist.longitude,
                "cin_number": therapist.cin_number,
                "distance_meters": distance_meters,
                # ✅ CORRECTIF : le frontend attend une distance en km
                # ("distance_km") pour trier/afficher — "distance_meters"
                # seul n'était jamais reconnu par le mapping du frontend.
                "distance_km": distance_km,
                # ✅ CORRECTIF : vraies spécialités depuis la base de
                # données (au lieu d'un tableau vide côté client),
                # chacune avec sa catégorie réelle de massage.
                "specialties": specialties_by_therapist.get(therapist.id, []),
                "categories": sorted(categories_by_therapist.get(therapist.id, set())),
            })

        return result
    except Exception as e:
        logger.error(f"❌ Erreur get_therapists: {e}")
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")


# ============================================================
# 2. ✅ PROFIL COMPLET D'UN THÉRAPEUTE + certificate_professionnel
# ============================================================
@router.get(
    "/{therapist_id}",
    response_model=TherapistProfileResponse,
    summary="Profil complet d'un thérapeute"
)
async def get_therapist_profile(
    therapist_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Profil complet d'un thérapeute avec statistiques"""
    try:
        therapist = db.query(User).filter(
            User.id == therapist_id,
            User.role == "THERAPIST",
            User.deleted_at.is_(None),
            User.is_active == True
        ).first()
        
        if not therapist:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Thérapeute non trouvé"
            )
        
        total_bookings = db.query(Booking).filter(
            Booking.therapist_id == therapist_id,
            Booking.status == "completed"
        ).count()
        
        total_revenue = db.query(func.sum(Booking.final_price)).filter(
            Booking.therapist_id == therapist_id,
            Booking.status == "completed"
        ).first()
        
        return TherapistProfileResponse(
            id=therapist.id,
            last_name=therapist.last_name,
            first_name=therapist.first_name,
            display_name=therapist.display_name,
            email=therapist.email,
            phone=therapist.phone,
            profile_image=therapist.profile_image,
            bio=therapist.bio,
            address=therapist.address,
            cin_number=therapist.cin_number,
            latitude=therapist.latitude,
            longitude=therapist.longitude,
            experience_years=therapist.experience_years or 0,
            rating=float(therapist.rating) if therapist.rating else 0.0,
            total_reviews=therapist.total_reviews or 0,
            is_online=therapist.is_online or False,
            # ✅ CORRECTIF : même bug que dans get_therapists — "x or True"
            # forçait toujours True.
            is_available=bool(therapist.is_available),
            service_radius=therapist.service_radius or 10,
            base_price=float(therapist.base_price) if therapist.base_price else None,
            verification_status=therapist.verification_status or "pending",
            total_bookings=total_bookings,
            total_revenue=float(total_revenue[0]) if total_revenue and total_revenue[0] else 0.0,
            response_rate=95.0,
            identity_document_url=therapist.identity_document_url,
            certificate_url=therapist.certificate_url,
            certificate_professionnel=therapist.certificate_professionnel,  # ✅ AJOUTÉ
            commission_rate=float(therapist.commission_rate) if therapist.commission_rate else 10.0,
            created_at=therapist.created_at,
            average_rating=float(therapist.rating) if therapist.rating else 0.0
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erreur get_therapist_profile: {e}")
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")


# ============================================================
# 3. ✅ CHANGER LE STATUT EN LIGNE (Thérapeute)
# ============================================================
@router.put(
    "/status",
    summary="Changer le statut en ligne"
)
async def toggle_online_status(
    is_online: bool = Query(..., description="Statut en ligne (true/false)"),
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """Changer le statut en ligne du thérapeute"""
    try:
        current_user.is_online = is_online
        current_user.updated_at = datetime.utcnow()
        db.commit()
        
        status_text = "en ligne" if is_online else "hors ligne"
        logger.info(f"Thérapeute {current_user.id} est maintenant {status_text}")
        
        return {
            "message": f"Statut mis à jour: {status_text}",
            "is_online": is_online
        }
    except Exception as e:
        logger.error(f"❌ Erreur toggle_online_status: {e}")
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")


# ============================================================
# 4. ✅ CANDIDATURE POUR DEVENIR THÉRAPEUTE
# ============================================================
@router.post("/apply")
async def apply_as_therapist(
    bio: str = Form(...),
    experience_years: int = Form(...),
    base_price: float = Form(...),
    service_radius: int = Form(10),
    cin_file: UploadFile = File(...),
    certificate_file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Candidature pour devenir thérapeute"""
    try:
        if current_user.role == "THERAPIST":
            raise HTTPException(status_code=400, detail="Déjà un thérapeute")
        
        cin_url = upload_image(cin_file, "cin")
        cert_url = upload_image(certificate_file, "certificates")
        
        current_user.role = "THERAPIST"
        current_user.bio = bio
        current_user.experience_years = experience_years
        current_user.base_price = base_price
        current_user.service_radius = service_radius
        current_user.verification_status = "pending"
        current_user.identity_document_url = cin_url
        current_user.certificate_url = cert_url
        current_user.updated_at = datetime.utcnow()
        
        db.commit()
        
        logger.info(f"✅ Candidature soumise par {current_user.display_name}")
        
        return {
            "message": "Candidature soumise avec succès",
            "verification_status": "pending"
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erreur apply_as_therapist: {e}")
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")


# ============================================================
# 5. ✅ METTRE À JOUR LES INFORMATIONS DU THÉRAPEUTE
# ============================================================
@router.put("/{therapist_id}")
async def update_therapist(
    therapist_id: int,
    bio: Optional[str] = None,
    base_price: Optional[float] = None,
    service_radius: Optional[int] = None,
    is_available: Optional[bool] = None,
    address: Optional[str] = None,
    latitude: Optional[float] = None,
    longitude: Optional[float] = None,
    cin_number: Optional[str] = None,
    certificate_professionnel: Optional[str] = None,  # ✅ AJOUTÉ
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    ✅ Mettre à jour les informations du thérapeute.
    Permet de modifier le numéro CIN et le certificat professionnel.
    """
    try:
        if current_user.id != therapist_id:
            raise HTTPException(status_code=403, detail="Non autorisé")
        
        if bio is not None:
            current_user.bio = bio
        if base_price is not None:
            current_user.base_price = base_price
        if service_radius is not None:
            current_user.service_radius = service_radius
        if is_available is not None:
            current_user.is_available = is_available
        if address is not None:
            current_user.address = address
        if latitude is not None:
            current_user.latitude = latitude
        if longitude is not None:
            current_user.longitude = longitude
        if cin_number is not None:
            current_user.cin_number = cin_number
        if certificate_professionnel is not None:  # ✅ AJOUTÉ
            current_user.certificate_professionnel = certificate_professionnel
        
        current_user.updated_at = datetime.utcnow()
        db.commit()
        db.refresh(current_user)
        
        logger.info(f"✅ Thérapeute {therapist_id} mis à jour avec succès")
        logger.info(f"   - cin_number: {current_user.cin_number}")
        logger.info(f"   - certificate_professionnel: {current_user.certificate_professionnel}")
        
        return {"message": "Thérapeute mis à jour avec succès"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Erreur update_therapist: {e}")
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")


# ============================================================
# 6. ✅ OBTENIR LE STATUT DE VÉRIFICATION
# ============================================================
@router.get("/status")
async def get_verification_status(
    current_user: User = Depends(get_current_therapist)
):
    """Obtenir le statut de vérification du thérapeute connecté"""
    return {
        "verification_status": current_user.verification_status,
        "is_active": current_user.is_active,
        "is_online": current_user.is_online,
        "is_available": current_user.is_available
    }


# ============================================================
# 7. ✅ OBTENIR LES GAINS DU THÉRAPEUTE
# ============================================================
@router.get("/earnings")
async def get_earnings(
    period: str = Query("month", description="Période: day, week, month, year"),
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    Gains du thérapeute (wallet) — basés sur les PAIEMENTS CONFIRMÉS.

    - available       : solde retirable (wallet)
    - net_earnings    : gains nets de la période (après commission)
    - commission_*    : commission Mada Bien-Être
    Un retrait en attente n'est jamais compté comme payé.
    """
    try:
        from ..models.payment import Payment
        from ..services import wallet_service

        now = datetime.utcnow()

        if period == "day":
            start_date = now.replace(hour=0, minute=0, second=0, microsecond=0)
        elif period == "week":
            start_date = now - timedelta(days=7)
        elif period == "month":
            start_date = now - timedelta(days=30)
        elif period == "year":
            start_date = now - timedelta(days=365)
        else:
            start_date = now - timedelta(days=30)

        payments = (
            db.query(Payment)
            .join(Booking, Booking.id == Payment.booking_id)
            .filter(
                Booking.therapist_id == current_user.id,
                Payment.status == "completed",
                Payment.completed_at >= start_date,
            )
            .all()
        )

        total_earnings = sum(float(p.amount or 0) for p in payments)
        commission = sum(float((p.payment_metadata or {}).get("commission_amount", 0)) for p in payments)
        net_earnings = sum(float((p.payment_metadata or {}).get("net_amount", 0)) for p in payments)

        summary = wallet_service.wallet_summary(db, current_user.id)

        return {
            "period": period,
            "total_bookings": len(payments),
            "total_earnings": total_earnings,
            "commission_rate": float(wallet_service.commission_rate_for(current_user)),
            "commission_amount": commission,
            "net_earnings": net_earnings,
            "start_date": start_date.isoformat() if start_date else None,
            "end_date": now.isoformat() if now else None,
            # --- wallet ---
            "available": summary["available"],
            "pending_withdrawals": summary["withdrawals_pending"],
            "withdrawn": summary["withdrawals_paid"],
            "lifetime_net": summary["total_earnings"],
            "pending_commission": summary["pending_commission"],
        }
    except Exception as e:
        logger.error(f"❌ Erreur get_earnings: {e}")
        raise HTTPException(status_code=500, detail=f"Erreur interne: {str(e)}")
    # app/api/therapists.py - AJOUTER CES ENDPOINTS

# ============================================================
# 8. SPÉCIALITÉS DU THÉRAPEUTE
# ============================================================

@router.get("/me/specialties", response_model=List[TherapistSpecialtyResponse])
async def get_my_specialties(
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    ✅ Récupère les spécialités du thérapeute connecté.
    """
    from ..models.therapist import TherapistSpecialty
    from ..models.massage import MassageType
    
    specialties = db.query(
        TherapistSpecialty,
        MassageType.name.label("massage_type_name")
    ).join(
        MassageType, 
        TherapistSpecialty.massage_type_id == MassageType.id
    ).filter(
        TherapistSpecialty.therapist_id == current_user.id
    ).all()
    
    result = []
    for specialty, massage_type_name in specialties:
        result.append({
            "id": specialty.id,
            "therapist_id": specialty.therapist_id,
            "massage_type_id": specialty.massage_type_id,
            "massage_type_name": massage_type_name,
            "created_at": specialty.created_at
        })
    
    return result


@router.put("/me/specialties")
async def update_my_specialties(
    data: TherapistSpecialtiesUpdate,
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    ✅ Met à jour les spécialités du thérapeute connecté.
    Remplace toutes les spécialités existantes par la nouvelle liste.
    """
    from ..models.therapist import TherapistSpecialty
    from ..models.massage import MassageType
    
    # Vérifier que tous les types de massage existent
    existing_types = db.query(MassageType).filter(
        MassageType.id.in_(data.massage_type_ids),
        MassageType.is_active == True
    ).all()
    
    if len(existing_types) != len(data.massage_type_ids):
        raise HTTPException(
            status_code=400,
            detail="Un ou plusieurs types de massage sont invalides ou inactifs"
        )
    
    # Supprimer toutes les spécialités existantes
    db.query(TherapistSpecialty).filter(
        TherapistSpecialty.therapist_id == current_user.id
    ).delete(synchronize_session=False)
    
    # Ajouter les nouvelles spécialités
    new_specialties = []
    for massage_type_id in data.massage_type_ids:
        specialty = TherapistSpecialty(
            therapist_id=current_user.id,
            massage_type_id=massage_type_id
        )
        db.add(specialty)
        new_specialties.append(specialty)
    
    db.commit()
    
    # Rafraîchir pour obtenir les IDs
    for specialty in new_specialties:
        db.refresh(specialty)
    
    # ✅ Recharger avec le nom du type de massage pour que le frontend
    # puisse afficher immédiatement la liste à jour (id + nom), sans
    # avoir à refaire un GET séparé.
    massage_types_by_id = {mt.id: mt.name for mt in existing_types}
    
    return {
        "message": "Spécialités mises à jour avec succès",
        "specialties": [
            {
                "id": s.id,
                "therapist_id": s.therapist_id,
                "massage_type_id": s.massage_type_id,
                "massage_type_name": massage_types_by_id.get(s.massage_type_id)
            }
            for s in new_specialties
        ]
    }


@router.post("/me/specialties/{massage_type_id}")
async def add_specialty(
    massage_type_id: int,
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    ✅ Ajoute une spécialité au thérapeute connecté (sans supprimer les existantes).
    """
    from ..models.therapist import TherapistSpecialty
    from ..models.massage import MassageType
    
    # Vérifier que le type de massage existe et est actif
    massage_type = db.query(MassageType).filter(
        MassageType.id == massage_type_id,
        MassageType.is_active == True
    ).first()
    
    if not massage_type:
        raise HTTPException(status_code=404, detail="Type de massage non trouvé ou inactif")
    
    # Vérifier si déjà existant
    existing = db.query(TherapistSpecialty).filter(
        TherapistSpecialty.therapist_id == current_user.id,
        TherapistSpecialty.massage_type_id == massage_type_id
    ).first()
    
    if existing:
        raise HTTPException(status_code=400, detail="Cette spécialité est déjà ajoutée")
    
    # Ajouter la spécialité
    specialty = TherapistSpecialty(
        therapist_id=current_user.id,
        massage_type_id=massage_type_id
    )
    
    db.add(specialty)
    db.commit()
    db.refresh(specialty)
    
    return {
        "message": "Spécialité ajoutée avec succès",
        "specialty": {
            "id": specialty.id,
            "therapist_id": specialty.therapist_id,
            "massage_type_id": specialty.massage_type_id,
            "massage_type_name": massage_type.name
        }
    }


@router.delete("/me/specialties/{massage_type_id}")
async def remove_specialty(
    massage_type_id: int,
    current_user: User = Depends(get_current_therapist),
    db: Session = Depends(get_db)
):
    """
    ✅ Supprime une spécialité du thérapeute connecté.
    """
    from ..models.therapist import TherapistSpecialty
    
    specialty = db.query(TherapistSpecialty).filter(
        TherapistSpecialty.therapist_id == current_user.id,
        TherapistSpecialty.massage_type_id == massage_type_id
    ).first()
    
    if not specialty:
        raise HTTPException(status_code=404, detail="Spécialité non trouvée")
    
    db.delete(specialty)
    db.commit()
    
    return {"message": "Spécialité supprimée avec succès"}


# ⚠️ Cette route générique doit rester déclarée APRÈS toutes les
# routes spécifiques ci-dessus ("/me/specialties", etc.). FastAPI
# fait correspondre les routes dans leur ORDRE DE DÉCLARATION, et
# "{therapist_id}" (segment générique) matche n'importe quelle
# chaîne, y compris "me" — s'il était déclaré avant, une requête sur
# "/therapists/me/specialties" tomberait dessus et échouerait avec
# une 422 ("me" n'étant pas un entier valide) au lieu d'atteindre
# la route "/me/specialties" ci-dessus.
@router.get("/{therapist_id}/specialties", response_model=List[TherapistSpecialtyResponse])
async def get_therapist_specialties(
    therapist_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    ✅ Récupère toutes les spécialités (types de massage) d'un thérapeute.
    Accessible à tout utilisateur connecté.
    """
    from ..models.therapist import TherapistSpecialty
    from ..models.massage import MassageType
    
    # Vérifier que le thérapeute existe
    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST",
        User.deleted_at.is_(None)
    ).first()
    
    if not therapist:
        raise HTTPException(status_code=404, detail="Thérapeute non trouvé")
    
    # Récupérer les spécialités avec le nom du type de massage
    specialties = db.query(
        TherapistSpecialty,
        MassageType.name.label("massage_type_name")
    ).join(
        MassageType, 
        TherapistSpecialty.massage_type_id == MassageType.id
    ).filter(
        TherapistSpecialty.therapist_id == therapist_id
    ).all()
    
    result = []
    for specialty, massage_type_name in specialties:
        result.append({
            "id": specialty.id,
            "therapist_id": specialty.therapist_id,
            "massage_type_id": specialty.massage_type_id,
            "massage_type_name": massage_type_name,
            "created_at": specialty.created_at
        })
    
    return result

# ============================================================
# ✅ NOUVEAU : [ADMIN] METTRE À JOUR LES SPÉCIALITÉS D'UN THÉRAPEUTE
# ============================================================
# ⚠️ Comme pour la route GET ci-dessus, cette route DOIT rester
# déclarée APRÈS "/me/specialties" (PUT) pour ne pas intercepter
# "/therapists/me/specialties" (voir explication plus haut).
@router.put("/{therapist_id}/specialties")
async def admin_update_therapist_specialties(
    therapist_id: int,
    data: TherapistSpecialtiesUpdate,
    current_user: User = Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    """
    ✅ [ADMIN] Remplace complètement les spécialités (types de massage)
    d'un thérapeute donné, quel que soit son propriétaire.

    Permet à l'administrateur de corriger/gérer lui-même les
    spécialités déclarées par un thérapeute (ex: depuis l'écran
    "Approbations" ou "Thérapeutes" du panneau admin).

    Si le thérapeute est déjà approuvé et possède un certificat
    officiel valide, ce certificat est régénéré automatiquement
    pour refléter la nouvelle liste de spécialités.
    """
    from ..models.therapist import TherapistSpecialty
    from ..models.massage import MassageType

    therapist = db.query(User).filter(
        User.id == therapist_id,
        User.role == "THERAPIST"
    ).first()

    if not therapist:
        raise HTTPException(status_code=404, detail="Thérapeute non trouvé")

    # Vérifier que tous les types de massage existent et sont actifs
    existing_types = db.query(MassageType).filter(
        MassageType.id.in_(data.massage_type_ids),
        MassageType.is_active == True
    ).all()

    if len(existing_types) != len(data.massage_type_ids):
        raise HTTPException(
            status_code=400,
            detail="Un ou plusieurs types de massage sont invalides ou inactifs"
        )

    # Remplacer toutes les spécialités existantes du thérapeute
    db.query(TherapistSpecialty).filter(
        TherapistSpecialty.therapist_id == therapist_id
    ).delete(synchronize_session=False)

    new_specialties = []
    for massage_type_id in data.massage_type_ids:
        specialty = TherapistSpecialty(
            therapist_id=therapist_id,
            massage_type_id=massage_type_id
        )
        db.add(specialty)
        new_specialties.append(specialty)

    db.commit()

    for specialty in new_specialties:
        db.refresh(specialty)

    massage_types_by_id = {mt.id: mt.name for mt in existing_types}

    logger.info(
        "✅ [ADMIN] Spécialités du thérapeute %s mises à jour par admin %s (%s spécialité(s))",
        therapist_id, current_user.id, len(new_specialties)
    )

    # --------------------------------------------------------
    # ✅ Régénérer le certificat officiel si déjà approuvé, pour que
    # la liste des spécialités affichée sur le certificat reste
    # synchronisée avec ce que l'admin vient de définir.
    # --------------------------------------------------------
    certificate_regenerated = False
    if therapist.verification_status == "approved":
        try:
            from ..services.certificate_service import (
                revoke_certificate,
                generate_certificate_for_therapist,
            )

            revoke_certificate(therapist_id, db)

            specialty_str = ", ".join(
                massage_types_by_id.get(mt_id, "")
                for mt_id in data.massage_type_ids
            ) or None

            generate_certificate_for_therapist(
                therapist=therapist,
                admin_id=current_user.id,
                admin_display_name=current_user.display_name,
                db=db,
                specialty=specialty_str,
            )
            certificate_regenerated = True
        except Exception as exc:
            logger.exception(
                "❌ Erreur lors de la régénération du certificat après modification "
                "des spécialités (therapist_id=%s) : %s", therapist_id, exc
            )

    return {
        "message": "Spécialités mises à jour avec succès",
        "certificate_regenerated": certificate_regenerated,
        "specialties": [
            {
                "id": s.id,
                "therapist_id": s.therapist_id,
                "massage_type_id": s.massage_type_id,
                "massage_type_name": massage_types_by_id.get(s.massage_type_id)
            }
            for s in new_specialties
        ]
    }
from typing import Dict, Any

from sqlalchemy.orm import Session

from ...models.booking import Booking
from .. import fraud_service


async def detect_fraud(booking: Booking, db: Session) -> Dict[str, Any]:
    """Détection de fraude pour une réservation (lecture seule, aucun dossier créé).

    Le calcul est fait par app/services/fraud_service.py : signaux de comportement
    (annulations en série, paiements refusés en rafale, remboursements répétés, présence GPS,
    durée de prestation incohérente, avis suspects, comptes multiples...) combinés en un score
    de risque. Le résultat reste compatible avec l'ancienne réponse
    (is_fraudulent, risk_score, confidence, flags, recommendations, flag_count) et ajoute
    risk_level, signals (preuves détaillées) et case_id (dossier admin éventuel).
    """
    return fraud_service.analyze_booking(db, booking)

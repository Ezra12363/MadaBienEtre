# app/core/config.py
import os
from typing import Optional, List
from dotenv import load_dotenv
from pydantic_settings import BaseSettings
from pydantic import ConfigDict

load_dotenv()

class Settings(BaseSettings):
    BASE_URL: str = os.getenv("BASE_URL", "http://localhost:8000")
    # Page où Stripe renvoie le client après le formulaire (web ET mobile). Vide = page de retour du backend.
    FRONTEND_URL: str = os.getenv("FRONTEND_URL", "")
    # Paiement par carte (Stripe) : "therapist_pays" = le thérapeute reçoit le montant total sur son solde et DOIT
    # régler la commission à l'admin (comme les espèces) ; "deduct" = commission retenue automatiquement.
    CARD_COMMISSION_MODE: str = os.getenv("CARD_COMMISSION_MODE", "therapist_pays")
    # Application
    APP_NAME: str = "Mada Bien-être API"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    API_VERSION: str = "1.0.0"
    
    # JWT
    SECRET_KEY: str = os.getenv("SECRET_KEY", "madabienetre_secret_key_2026")
    ALGORITHM: str = os.getenv("ALGORITHM", "HS256")
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", 1440))
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    
    # Database
    DATABASE_URL: str = os.getenv("DATABASE_URL", "postgresql+psycopg2://admin:admin@localhost:5432/db_madabienetre")
    DB_NAME: str = os.getenv("DB_NAME", "db_madabienetre")
    DB_USER: str = os.getenv("DB_USER", "admin")
    DB_PASSWORD: str = os.getenv("DB_PASSWORD", "admin")
    DB_HOST: str = os.getenv("DB_HOST", "localhost")
    DB_PORT: str = os.getenv("DB_PORT", "5432")
    DB_POOL_SIZE: int = 20
    DB_MAX_OVERFLOW: int = 40
    
    # Email
    # SMTP — par défaut Brevo (smtp-relay.brevo.com:587 STARTTLS)
    EMAIL_HOST: str = os.getenv("EMAIL_HOST", "smtp-relay.brevo.com")
    EMAIL_PORT: int = int(os.getenv("EMAIL_PORT", 587))
    EMAIL_USER: str = os.getenv("EMAIL_USER", "")          # Connexion SMTP Brevo (xxxx@smtp-brevo.com)
    EMAIL_PASSWORD: str = os.getenv("EMAIL_PASSWORD", "")  # Clé SMTP Brevo (xsmtpsib-...)
    EMAIL_FROM: str = os.getenv("EMAIL_FROM", "noreply@mada-bienetre.com")  # adresse VÉRIFIÉE dans Brevo
    EMAIL_FROM_NAME: str = os.getenv("EMAIL_FROM_NAME", "Mada Bien-être")
    EMAIL_USE_SSL: bool = os.getenv("EMAIL_USE_SSL", "False").lower() == "true"  # True seulement pour le port 465
    EMAIL_TIMEOUT: int = int(os.getenv("EMAIL_TIMEOUT", 15))
    
    # SMS
    SMS_ENABLED: bool = os.getenv("SMS_ENABLED", "False").lower() == "true"
    SMS_ACCOUNT_SID: Optional[str] = os.getenv("SMS_ACCOUNT_SID")
    SMS_AUTH_TOKEN: Optional[str] = os.getenv("SMS_AUTH_TOKEN")
    SMS_FROM_NUMBER: Optional[str] = os.getenv("SMS_FROM_NUMBER")
    # Indicatif pays ajouté aux numéros locaux (0341234567 -> +261341234567)
    SMS_DEFAULT_COUNTRY_CODE: str = os.getenv("SMS_DEFAULT_COUNTRY_CODE", "+261")

    # Connexion sociale (Client IDs séparés par des virgules : web, android, ios)
    GOOGLE_CLIENT_IDS: str = os.getenv("GOOGLE_CLIENT_IDS", "")
    APPLE_CLIENT_IDS: str = os.getenv("APPLE_CLIENT_IDS", "")
    
    # Cloudinary
    CLOUDINARY_CLOUD_NAME: str = os.getenv("CLOUDINARY_CLOUD_NAME", "")
    CLOUDINARY_API_KEY: str = os.getenv("CLOUDINARY_API_KEY", "")
    CLOUDINARY_API_SECRET: str = os.getenv("CLOUDINARY_API_SECRET", "")
    
    # Stripe
    STRIPE_SECRET_KEY: str = os.getenv("STRIPE_SECRET_KEY", "")
    STRIPE_PUBLISHABLE_KEY: str = os.getenv("STRIPE_PUBLISHABLE_KEY", "")
    STRIPE_WEBHOOK_SECRET: str = os.getenv("STRIPE_WEBHOOK_SECRET", "")
    
    # Mobile Money
    MOBILE_MONEY_API_KEY: Optional[str] = os.getenv("MOBILE_MONEY_API_KEY")
    MOBILE_MONEY_API_URL: Optional[str] = os.getenv("MOBILE_MONEY_API_URL")
    
    # Vanila Pay
    VANILA_PAY_API_KEY: Optional[str] = os.getenv("VANILA_PAY_API_KEY")
    VANILA_PAY_API_URL: str = os.getenv("VANILA_PAY_API_URL", "https://api.vanila-pay.com/v1")
    VANILA_PAY_MERCHANT_ID: Optional[str] = os.getenv("VANILA_PAY_MERCHANT_ID")
    # Secret de signature des webhooks Vanila Pay (HMAC-SHA256)
    VANILA_PAY_WEBHOOK_SECRET: str = os.getenv("VANILA_PAY_WEBHOOK_SECRET", "")
    # Chemins de l'API Vanila Pay (à adapter à la documentation officielle reçue)
    VANILA_PAY_CREATE_PATH: str = os.getenv("VANILA_PAY_CREATE_PATH", "/payments")
    VANILA_PAY_STATUS_PATH: str = os.getenv("VANILA_PAY_STATUS_PATH", "/payments/{id}")

    # Paiements — règles de la plateforme
    # Mode TEST : simule la confirmation du fournisseur (JAMAIS en production !)
    PAYMENT_SANDBOX: bool = os.getenv("PAYMENT_SANDBOX", "False").lower() == "true"
    # Commission Mada Bien-Être (%), utilisée si le thérapeute n'a pas de taux propre
    PLATFORM_COMMISSION_RATE: float = float(os.getenv("PLATFORM_COMMISSION_RATE", "10"))
    # Devise envoyée à Stripe (MGA = zéro décimale ; sinon « eur »...)
    STRIPE_CURRENCY: str = os.getenv("STRIPE_CURRENCY", "mga")
    # Si STRIPE_CURRENCY n'est pas « mga » (ex. eur / usd) : combien d'Ariary vaut 1 unité
    # de cette devise (ex. 5000 pour 1 EUR). Le montant est converti avant d'être envoyé à Stripe.
    STRIPE_MGA_PER_UNIT: float = float(os.getenv("STRIPE_MGA_PER_UNIT", "0") or 0)
    # Langue de la page Stripe Checkout (fr, en, auto...)
    STRIPE_LOCALE: str = os.getenv("STRIPE_LOCALE", "fr")
    # Retrait minimum (Ar)
    MIN_WITHDRAWAL_AMOUNT: float = float(os.getenv("MIN_WITHDRAWAL_AMOUNT", "5000"))
    # Acceptation du paiement en espèces
    PAYMENT_CASH_ENABLED: bool = os.getenv("PAYMENT_CASH_ENABLED", "True").lower() == "true"
    
    # OpenRouter AI
    OPENROUTER_API_KEY: str = os.getenv("OPENROUTER_API_KEY", "")
    OPENROUTER_BASE_URL: str = os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")
    OPENROUTER_MODEL: str = "mistralai/mistral-7b-instruct:free"
    
    # WebSocket
    WS_MAX_CONNECTIONS: int = 1000
    WS_PING_INTERVAL: int = 30
    WS_PING_TIMEOUT: int = 10
    
    # ✅ CORS — ajout de l'IP locale (10.230.25.30) pour permettre
    # au téléphone / émulateur d'accéder au backend en développement
    CORS_ORIGINS: List[str] = [
         "http://localhost:3000",
        "http://localhost:8081",
        "http://localhost:19000",
        "http://localhost:8000",
        "http://10.218.169.30:3000",
        "http://10.218.169.30:8081",
        "http://10.218.169.30:19000",
        "http://10.218.169.30:8000",
        "exp://10.218.169.30:19000",
        "exp://10.218.169.30:8081",
        "https://mada-bienetre.com",
        "https://*.mada-bienetre.com"
    ]
    CORS_ALLOW_CREDENTIALS: bool = True
    CORS_ALLOW_METHODS: List[str] = ["*"]
    CORS_ALLOW_HEADERS: List[str] = ["*"]
    
    # Rate Limiting
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_REQUESTS: int = 600  # ✅ 100 -> 600 req / période (polling + plusieurs onglets)
    RATE_LIMIT_PERIOD: int = 60
    
    # File Upload
    MAX_UPLOAD_SIZE: int = 10 * 1024 * 1024  # 10 MB
    ALLOWED_UPLOAD_EXTENSIONS: List[str] = [".jpg", ".jpeg", ".png", ".gif", ".pdf", ".doc", ".docx"]
    
    # Security
    BCRYPT_ROUNDS: int = 12
    OTP_EXPIRY_MINUTES: int = 10
    BOOKING_EXPIRY_MINUTES: int = 30
    OFFER_EXPIRY_MINUTES: int = 15
    
    # Logging
    LOG_LEVEL: str = os.getenv("LOG_LEVEL", "INFO")
    LOG_FILE: str = os.getenv("LOG_FILE", "app.log")
    
    # Sécurité (menu admin « Sécurité »)
    SECURITY_MONITOR_ENABLED: bool = os.getenv("SECURITY_MONITOR_ENABLED", "True").lower() == "true"
    # True seulement derrière un reverse-proxy de confiance (Nginx...) : lit X-Forwarded-For
    SECURITY_TRUST_PROXY: bool = os.getenv("SECURITY_TRUST_PROXY", "False").lower() == "true"
    # Échecs de connexion (même IP ou même email) avant alerte « brute force »
    SECURITY_BRUTE_FORCE_THRESHOLD: int = int(os.getenv("SECURITY_BRUTE_FORCE_THRESHOLD", "5"))
    SECURITY_BRUTE_FORCE_WINDOW: int = int(os.getenv("SECURITY_BRUTE_FORCE_WINDOW", "600"))  # secondes
    # Blocage automatique (désactivé par défaut : une IP partagée/NAT pourrait bloquer des innocents)
    SECURITY_AUTO_BLOCK: bool = os.getenv("SECURITY_AUTO_BLOCK", "False").lower() == "true"
    SECURITY_AUTO_BLOCK_MINUTES: int = int(os.getenv("SECURITY_AUTO_BLOCK_MINUTES", "60"))
    # Anti-fraude (menu admin « Fraude » + notifications) — voir services/fraud_service.py
    FRAUD_ENABLED: bool = os.getenv("FRAUD_ENABLED", "True").lower() == "true"
    # Score minimum (0 -> 1) pour ouvrir un dossier ; il faut en plus au moins un signal de comportement
    FRAUD_CASE_MIN_SCORE: float = float(os.getenv("FRAUD_CASE_MIN_SCORE", "0.45"))
    FRAUD_SCAN_SECONDS: int = int(os.getenv("FRAUD_SCAN_SECONDS", "600"))   # balayage automatique
    FRAUD_SCAN_HOURS: int = int(os.getenv("FRAUD_SCAN_HOURS", "48"))        # période analysée à chaque balayage
    FRAUD_NOTIFY_COOLDOWN_SECONDS: int = int(os.getenv("FRAUD_NOTIFY_COOLDOWN_SECONDS", "1800"))
    # Distance max (km) entre la position du thérapeute au démarrage du massage et l'adresse du client
    FRAUD_PRESENCE_MAX_KM: float = float(os.getenv("FRAUD_PRESENCE_MAX_KM", "1.5"))
    # Surveillance de la machine Linux (lecture de /var/log/auth.log, ports, fichiers...)
    SECURITY_HOST_MONITOR: bool = os.getenv("SECURITY_HOST_MONITOR", "True").lower() == "true"
    SECURITY_HOST_SCAN_SECONDS: int = int(os.getenv("SECURITY_HOST_SCAN_SECONDS", "30"))
    SECURITY_AUTH_LOG: str = os.getenv("SECURITY_AUTH_LOG", "")  # vide = auto (/var/log/auth.log ou /var/log/secure)
    # Ports que le serveur a le droit d'écouter (tout autre port ouvert déclenche une alerte)
    SECURITY_EXPECTED_PORTS: str = os.getenv("SECURITY_EXPECTED_PORTS", "22,80,443,8000,5432")
    # Clé partagée pour que fail2ban / Wazuh / un script envoient des événements (POST /admin/security/ingest)
    SECURITY_INGEST_KEY: str = os.getenv("SECURITY_INGEST_KEY", "")
    # Conservation du journal (jours)
    SECURITY_RETENTION_DAYS: int = int(os.getenv("SECURITY_RETENTION_DAYS", "90"))

    # Features
    FEATURE_PAYMENTS: bool = True
    FEATURE_AI: bool = True
    FEATURE_CHAT: bool = True
    FEATURE_SOS: bool = True
    FEATURE_PUSH_NOTIFICATIONS: bool = True
    
    model_config = ConfigDict(
        env_file=".env",
        case_sensitive=True,
        extra="ignore"
    )

settings = Settings()
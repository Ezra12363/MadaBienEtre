# app/core/user_name_migration.py
"""
Migration IDEMPOTENTE : `users.fullname`  ->  `users.last_name` + `users.first_name`.

Exécutée automatiquement au démarrage (voir init_database). Étapes :
  1. ajoute les colonnes last_name / first_name si elles manquent ;
  2. recopie les anciennes valeurs de `fullname` (1er mot -> last_name, reste -> first_name) ;
  3. SUPPRIME la colonne `fullname` de la base.
Aucune perte : les noms existants sont conservés (à corriger ensuite via l'écran profil / admin).
"""
import logging

from sqlalchemy import inspect, text

logger = logging.getLogger(__name__)


def ensure_user_name_schema(engine) -> None:
    try:
        inspector = inspect(engine)
        if "users" not in inspector.get_table_names():
            return  # create_all vient de créer la table avec le bon schéma

        existing = {c["name"] for c in inspector.get_columns("users")}

        with engine.begin() as conn:
            if "last_name" not in existing:
                conn.execute(text("ALTER TABLE users ADD COLUMN last_name VARCHAR(100)"))
                logger.info("Migration users : colonne 'last_name' ajoutée")
            if "first_name" not in existing:
                conn.execute(text("ALTER TABLE users ADD COLUMN first_name VARCHAR(100)"))
                logger.info("Migration users : colonne 'first_name' ajoutée")

            if "fullname" in existing:
                rows = conn.execute(
                    text("SELECT id, fullname FROM users WHERE last_name IS NULL OR last_name = ''")
                ).fetchall()
                for uid, full in rows:
                    parts = (full or "").strip().split()
                    last = parts[0] if parts else "Utilisateur"
                    first = " ".join(parts[1:]) if len(parts) > 1 else ""
                    conn.execute(
                        text("UPDATE users SET last_name = :l, first_name = :f WHERE id = :i"),
                        {"l": last[:100], "f": first[:100], "i": uid},
                    )
                conn.execute(text("ALTER TABLE users DROP COLUMN fullname"))
                logger.info("Migration users : colonne 'fullname' supprimée (%d ligne(s) migrée(s))", len(rows))

            conn.execute(text("UPDATE users SET first_name = '' WHERE first_name IS NULL"))
            conn.execute(text("UPDATE users SET last_name = 'Utilisateur' WHERE last_name IS NULL OR last_name = ''"))
            # NOT NULL (ignoré silencieusement si le SGBD refuse)
            for col in ("last_name", "first_name"):
                try:
                    conn.execute(text(f"ALTER TABLE users ALTER COLUMN {col} SET NOT NULL"))
                except Exception:  # noqa: BLE001
                    pass
    except Exception:  # noqa: BLE001
        logger.exception("Migration des noms utilisateurs impossible")

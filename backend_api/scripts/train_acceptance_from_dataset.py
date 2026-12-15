"""Entraîne le modèle de probabilité d'acceptation À PARTIR DU DATASET
`data/dataset_reservations_simule.csv` (le prix réel de chaque ligne sert à calculer les ratios).

Usage (depuis le dossier du backend) :
    python scripts/train_acceptance_from_dataset.py            # écrit models/acceptance_logistic_v1.joblib
    python scripts/train_acceptance_from_dataset.py --dry-run  # n'écrit rien, affiche seulement les résultats
"""
import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.ai import ml_models as ml  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="ne pas écrire les fichiers du dossier models/")
    args = parser.parse_args()

    t0 = time.time()
    df = ml.load_dataset()
    print(f"Dataset : {ml.DATASET_PATH.name} — {len(df)} réservations "
          f"(prix {df['price'].min():,.0f} – {df['price'].max():,.0f} Ar, distance {df['distance'].min()} – {df['distance'].max()} km)")

    result = ml.train_acceptance_model(df, full_report=True)
    meta, report = result["meta"], result["report"]
    m = meta["metrics"]
    print(f"Lignes d'entraînement : {meta['n_training_rows']} ({len(ml.CONCESSION_STEPS)} propositions par réservation)")
    print(f"Taux d'acceptation simulé : {meta['acceptance_rate']:.1%}")
    print(f"Test  accuracy={m['accuracy']:.3f}  precision={m['precision']:.3f}  recall={m['recall']:.3f}  f1={m['f1']:.3f}  AUC={m['auc']:.3f}")

    # Contrôle de bon sens : la probabilité doit monter avec le ratio
    from app.ai.ml_models import AcceptanceModel  # noqa: E402
    model = AcceptanceModel(result["pipeline"], meta, Path("."))
    t = meta["types"][0]
    print(f"\nProbabilité d'acceptation ({t}, 60 min, 4,5 km, 15 h, demande 0,5) :")
    for r in (0.6, 0.8, 0.9, 1.0, 1.1, 1.2, 1.4):
        print(f"  ratio {r:.1f} -> {model.predict_proba(t, r, 4.5, 15, 60, 0.5):6.1%}")

    if args.dry_run:
        print(f"\n(dry-run) rien d'écrit — {time.time() - t0:.1f} s")
        return
    path = ml.save_artifact(result, ml.ACCEPTANCE_MODEL_FILE)
    ml.save_report(report, "acceptance_training_report.json")
    print(f"\nModèle enregistré : {path} — {time.time() - t0:.1f} s")
    print("Redémarrez le backend pour charger le nouveau modèle.")


if __name__ == "__main__":
    main()

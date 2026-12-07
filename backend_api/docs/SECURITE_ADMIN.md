# Menu admin « Sécurité »

Admin → onglet **Gestion** → **Sécurité**. Tout est réel (rien de simulé) et rafraîchi toutes les 20 s.
Les incidents **élevés / critiques** déclenchent aussi une notification (push + in-app) à tous les admins.

## Ce qui est détecté

| Source | Incident | Gravité |
|---|---|---|
| Application | Échecs de connexion ; **force brute** (≥ 5 échecs / 10 min sur une IP ou un compte) | faible / critique |
| Application | Injection SQL, XSS, path traversal, injection de commande, scanners (`/.env`, `/wp-login`, sqlmap, nikto…) | moyenne → critique |
| Application | Utilisateur non-admin sur une route admin ; jeton invalide / falsifié | haute / moyenne |
| Application | Limite de débit dépassée (DoS) ; connexion admin depuis une **nouvelle IP** | moyenne |
| **Serveur Linux** | **SSH : échecs et force brute**, connexion **root**, `sudo` refusé ou commande sensible, **nouveau compte Linux**, mot de passe Linux changé | moyenne → critique |
| **Serveur Linux** | **Port TCP inattendu en écoute** (porte dérobée), fichier critique (`.env`, `auth.py`, `security.py`…) **modifié/supprimé** pendant l'exécution | haute / critique |
| **Serveur Linux** | CPU > 150 %, mémoire / disque > 92 % | moyenne / haute |
| Autres machines | tout ce que fail2ban / Wazuh / un script envoie à `POST /admin/security/ingest` | au choix |

Actions admin : *pris en compte*, *résolu*, *bloquer / débloquer une IP* (toutes les requêtes de l'IP reçoivent 403).

## Configuration (`.env` du backend)

```
SECURITY_INGEST_KEY=<chaîne aléatoire longue>   # active /admin/security/ingest  (python -c "import secrets;print(secrets.token_urlsafe(32))")
SECURITY_TRUST_PROXY=True      # SEULEMENT derrière Nginx/Caddy : lit X-Forwarded-For (sinon toutes les IP = celle du proxy)
SECURITY_EXPECTED_PORTS=22,80,443,8000,5432     # tout autre port en écoute = alerte
SECURITY_AUTO_BLOCK=False      # True = blocage auto 60 min après force brute / attaques répétées (IP publiques seulement)
SECURITY_HOST_MONITOR=True     # surveillance de la machine (SSH, ports, fichiers, charge)
SECURITY_AUTH_LOG=             # vide = /var/log/auth.log (Debian/Ubuntu) ou /var/log/secure (RHEL)
```

## Pour que la détection SERVEUR fonctionne

1. Le backend doit pouvoir **lire** `/var/log/auth.log` : `sudo usermod -aG adm <utilisateur-du-backend>` puis redémarrer le service. Sinon l'écran affiche « non lisible ».
2. Si le backend tourne dans **Docker**, la machine hôte n'est pas visible : montez `/var/log/auth.log` en lecture seule dans le conteneur **ou** utilisez fail2ban + `tools/security/security_agent.sh` sur l'hôte.
3. Plusieurs serveurs : copiez `tools/security/security_agent.sh` + `fail2ban-mada.conf` sur chacun.

## Limites (à connaître)

* Le backend voit ce qui passe par **l'API** et ce que **lit** le journal système. Il **ne remplace pas** un antivirus/EDR, ni un pare-feu (ufw), ni fail2ban/Wazuh : il les **complète** en centralisant les alertes pour l'admin.
* Un attaquant qui obtient **root** peut effacer les journaux et arrêter le backend : envoyez aussi les alertes à une machine externe (`/ingest`).
* Les motifs d'attaque web analysent l'URL et les en-têtes, **pas le corps** des requêtes POST.
* Le blocage d'IP ne protège pas contre une attaque DoS volumétrique (à traiter au niveau Nginx / Cloudflare).
* Les tables `security_events` et `security_blocked_ips` sont créées automatiquement au démarrage ; les incidents > 90 jours sont purgés.

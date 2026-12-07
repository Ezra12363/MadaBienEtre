#!/usr/bin/env bash
# Envoie un incident de sécurité au backend Mada Bien-être (menu admin « Sécurité »).
# À utiliser depuis fail2ban, un cron, Wazuh (active-response) ou à la main, sur N'IMPORTE QUELLE machine Linux.
#
#   export MADA_API="https://api.mada-bienetre.com"
#   export MADA_SECURITY_KEY="<valeur de SECURITY_INGEST_KEY du backend>"
#   ./security_agent.sh <type> <gravité> "<message>" [ip]
#
# ex. ./security_agent.sh ssh_ban high "fail2ban a banni 45.9.9.9 (sshd)" 45.9.9.9
set -euo pipefail
: "${MADA_API:?définir MADA_API}"; : "${MADA_SECURITY_KEY:?définir MADA_SECURITY_KEY}"
TYPE="${1:?type}"; SEV="${2:?gravité: info|low|medium|high|critical}"; MSG="${3:?message}"; IP="${4:-}"
python3 - "$TYPE" "$SEV" "$MSG" "$IP" "$(hostname)" <<'PY' | curl -fsS -m 10 -X POST "$MADA_API/admin/security/ingest" \
  -H "Content-Type: application/json" -H "X-Security-Key: $MADA_SECURITY_KEY" --data-binary @-
import json, sys
t, sev, msg, ip, host = sys.argv[1:6]
d = {"event_type": t, "severity": sev, "category": "server", "message": msg[:500], "host": host}
if ip: d["ip"] = ip
print(json.dumps(d))
PY
echo

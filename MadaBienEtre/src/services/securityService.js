// src/services/securityService.js
//
// Menu admin « Sécurité » : incidents (application + serveur Linux), IP bloquées.
// Toutes les méthodes renvoient { success, data } ou { success: false, error }
// et ne lèvent jamais (même convention que sosService).
import { get, post, patch, del } from './api';

const call = async (fn, fallback) => {
  try {
    const response = await fn();
    if (response?.error) {
      return { success: false, error: response.error.message || fallback };
    }
    return { success: true, data: response?.data };
  } catch (error) {
    return { success: false, error: error?.message || fallback };
  }
};

const BASE = '/admin/security';

const securityService = {
  getOverview: (hours = 24) =>
    call(() => get(`${BASE}/overview`, { hours }), 'Impossible de charger la vue sécurité'),

  // filters : { severity, category, status, source, q, hours, include_info, limit, offset }
  getEvents: (filters = {}) => {
    const params = {};
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '' && v !== 'all') params[k] = v;
    });
    return call(() => get(`${BASE}/events`, params), 'Impossible de charger les incidents');
  },

  setEventStatus: (id, status) =>
    call(() => patch(`${BASE}/events/${id}`, { status }), 'Mise à jour impossible'),

  acknowledgeAll: (maxSeverity = 'high') =>
    call(() => post(`${BASE}/events/ack-all?max_severity=${maxSeverity}`), 'Action impossible'),

  getHost: () => call(() => get(`${BASE}/host`), 'État du serveur indisponible'),

  getBlockedIPs: () => call(() => get(`${BASE}/blocked-ips`), 'Impossible de charger les IP bloquées'),

  blockIP: (ip, reason, minutes) =>
    call(
      () => post(`${BASE}/blocked-ips`, { ip, reason: reason || null, minutes: minutes || null }),
      'Blocage impossible'
    ),

  unblockIP: (id) => call(() => del(`${BASE}/blocked-ips/${id}`), 'Déblocage impossible'),
};

// ------------------------------------------------------------
// Libellés / couleurs partagés par les écrans
// ------------------------------------------------------------
export const SEVERITY_META = {
  critical: { label: 'Critique', color: '#D32F2F', icon: 'skull-outline' },
  high: { label: 'Élevée', color: '#F4511E', icon: 'warning-outline' },
  medium: { label: 'Moyenne', color: '#F5A623', icon: 'alert-circle-outline' },
  low: { label: 'Faible', color: '#2196F3', icon: 'information-circle-outline' },
  info: { label: 'Info', color: '#78909C', icon: 'document-text-outline' },
};

export const CATEGORY_META = {
  auth: { label: 'Connexions', icon: 'key-outline' },
  web_attack: { label: 'Attaques web', icon: 'bug-outline' },
  access: { label: 'Accès', icon: 'lock-closed-outline' },
  rate_limit: { label: 'Surcharge (DoS)', icon: 'speedometer-outline' },
  server: { label: 'Serveur Linux', icon: 'server-outline' },
  system: { label: 'Système', icon: 'hardware-chip-outline' },
  integrity: { label: 'Intégrité fichiers', icon: 'document-lock-outline' },
  external: { label: 'Agent externe', icon: 'git-network-outline' },
};

export const THREAT_META = {
  normal: { color: '#2E8B57', icon: 'shield-checkmark' },
  elevated: { color: '#F5A623', icon: 'shield-half' },
  high: { color: '#F4511E', icon: 'warning' },
  critical: { color: '#D32F2F', icon: 'skull' },
};

export const STATUS_META = {
  new: { label: 'Nouveau', color: '#D32F2F' },
  acknowledged: { label: 'Pris en compte', color: '#F5A623' },
  resolved: { label: 'Résolu', color: '#2E8B57' },
};

export default securityService;

// src/services/fraudService.js
//
// Menu admin « Fraude » : dossiers de fraude suspectée, preuves, décision de l'admin.
// Toutes les méthodes renvoient { success, data } ou { success: false, error } et ne lèvent jamais.
import { get, post, patch } from './api';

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

const BASE = '/admin/fraud';

const fraudService = {
  getOverview: () => call(() => get(`${BASE}/overview`), 'Impossible de charger la vue fraude'),

  // filters : { status ('open'|'new'|'investigating'|'confirmed'|'dismissed'), level, category, role, q, limit, offset }
  getCases: (filters = {}) => {
    const params = {};
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '' && v !== 'all') params[k] = v;
    });
    return call(() => get(`${BASE}/cases`, params), 'Impossible de charger les dossiers');
  },

  getCase: (id) => call(() => get(`${BASE}/cases/${id}`), 'Dossier introuvable'),

  setStatus: (id, status, note) =>
    call(() => patch(`${BASE}/cases/${id}/status`, { status, note: note || undefined }), 'Décision impossible'),

  addNote: (id, note) => call(() => post(`${BASE}/cases/${id}/note`, { note }), "Ajout de la note impossible"),

  rescan: (id) => call(() => post(`${BASE}/cases/${id}/rescan`), "Nouvelle analyse impossible"),

  suspend: (id, reason) =>
    call(() => post(`${BASE}/cases/${id}/suspend`, { reason: reason || undefined }), 'Suspension impossible'),

  // L'analyse peut dépasser les 15 s du délai par défaut : on laisse 2 minutes.
  scanNow: (hours = 720) =>
    call(() => post(`${BASE}/scan?hours=${hours}`, {}, { timeout: 120000 }), "L'analyse a échoué"),
};

export const LEVEL_META = {
  critical: { label: 'Critique', color: '#D32F2F', icon: 'skull-outline' },
  high: { label: 'Élevé', color: '#F4511E', icon: 'warning-outline' },
  medium: { label: 'Moyen', color: '#F5A623', icon: 'alert-circle-outline' },
  low: { label: 'Faible', color: '#78909C', icon: 'information-circle-outline' },
};

export const STATUS_META = {
  new: { label: 'Nouveau', color: '#D32F2F' },
  investigating: { label: 'En cours', color: '#F5A623' },
  confirmed: { label: 'Fraude confirmée', color: '#8E24AA' },
  dismissed: { label: 'Faux positif', color: '#2E8B57' },
};

export const CATEGORY_ICONS = {
  payment: 'card-outline',
  booking: 'calendar-outline',
  negotiation: 'pricetag-outline',
  presence: 'location-outline',
  identity: 'people-outline',
  review: 'star-outline',
  messaging: 'chatbubbles-outline',
  account: 'person-circle-outline',
  withdrawal: 'cash-outline',
};

export default fraudService;

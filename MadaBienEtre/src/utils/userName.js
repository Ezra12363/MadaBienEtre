// src/utils/userName.js
// ---------------------------------------------------------------------------
// SOURCE UNIQUE pour l'affichage "Nom + Prénom".
//
// Il n'existe plus de champ « nom complet » unique (ni en base, ni dans l'API).
// Chaque utilisateur possède deux champs :
//     last_name  = Nom
//     first_name = Prénom
// et l'affichage complet = last_name + first_name (dans cet ordre).
// L'API renvoie aussi `display_name` (déjà composé côté backend).
// ---------------------------------------------------------------------------

const clean = (v) => (v == null ? '' : String(v).trim());

/** Compose "Nom Prénom" à partir de deux valeurs. */
export const composeName = (lastName, firstName) =>
  [clean(lastName), clean(firstName)].filter(Boolean).join(' ');

/**
 * Nom complet affiché d'un utilisateur / thérapeute / client / pair de chat…
 * - priorité : last_name + first_name (ou lastName / firstName)
 * - sinon : display_name ou name (déjà composés par le backend, ex. `therapist_name`)
 */
export const getDisplayName = (obj, fallback = '') => {
  if (!obj) return fallback;
  if (typeof obj === 'string') return clean(obj) || fallback;
  const composed = composeName(
    obj.last_name ?? obj.lastName,
    obj.first_name ?? obj.firstName
  );
  return composed || clean(obj.display_name ?? obj.displayName ?? obj.name) || fallback;
};

/** Initiale pour les avatars. */
export const getInitial = (obj, fallback = 'U') =>
  (getDisplayName(obj, '') || fallback).charAt(0).toUpperCase();

/** Prénom seul (salutations…). */
export const getFirstName = (obj, fallback = '') => {
  if (!obj) return fallback;
  return clean(obj.first_name ?? obj.firstName) || fallback;
};

/** Nom de famille seul. */
export const getLastName = (obj, fallback = '') => {
  if (!obj) return fallback;
  return clean(obj.last_name ?? obj.lastName) || fallback;
};

/**
 * Découpe un nom unique (ex. nom renvoyé par Google/Apple) en { last_name, first_name }.
 * Convention : 1er mot = Nom, reste = Prénom.
 */
export const splitName = (full) => {
  const parts = clean(full).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { last_name: '', first_name: '' };
  if (parts.length === 1) return { last_name: parts[0], first_name: '' };
  return { last_name: parts[0], first_name: parts.slice(1).join(' ') };
};

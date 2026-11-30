// src/constants/heroImages.js
//
// Photos de fond de la bannière d'accueil — UNE PHOTO DIFFÉRENTE par espace :
//   - HERO_IMAGES_CLIENT    : détente / bien-être à la maison (côté client)
//   - HERO_IMAGES_THERAPIST : massage en cours, geste professionnel (côté thérapeute)
//
// Les sources de chaque liste sont essayées dans l'ordre ; si aucune ne charge,
// la bannière affiche son dégradé vert profond de repli (jamais de zone vide).
//
// 👉 Pour utiliser VOS photos (recommandé en production) :
//    1. Copiez-les dans frontend/assets/ (≈ 1600×900, < 400 Ko), ex. :
//         hero-client.jpg   et   hero-therapeute.jpg
//    2. Décommentez la ligne `require` correspondante ci-dessous.
//
// Photos par défaut : Unsplash (licence Unsplash, usage libre).

export const HERO_IMAGES_CLIENT = [
  // require('../../assets/hero-client.jpg'),
  {
    uri: 'https://plus.unsplash.com/premium_photo-1674675647713-1957309e5d1b?fm=jpg&q=70&w=1600&auto=format&fit=crop&ixlib=rb-4.1.0',
  },
];

export const HERO_IMAGES_THERAPIST = [
  // require('../../assets/hero-therapeute.jpg'),
  {
    uri: 'https://images.unsplash.com/photo-1761284758997-1074f2a33114?fm=jpg&q=70&w=1600&auto=format&fit=crop&ixlib=rb-4.1.0',
  },
];

// Alias de compatibilité (valeur par défaut de HeroBanner)
export const HERO_IMAGES = HERO_IMAGES_CLIENT;

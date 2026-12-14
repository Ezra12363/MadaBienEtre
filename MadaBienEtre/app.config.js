// app.config.js
import fs from "fs";
import path from "path";
import appJson from "./app.json";

// Plugin facultatif : ignoré tant que le paquet n'est pas installé.
const optionalPlugin = (name, options) => {
  try {
    require.resolve(name);
    return options ? [name, options] : name;
  } catch (_e) {
    return null;
  }
};

// google-services.json (Firebase / notifications push Android) : n'est utilisé que s'il existe,
// sinon « expo prebuild » échoue (ENOENT). Les notifications push Android ne marcheront
// qu'une fois ce fichier ajouté à la racine du projet.
const googleServicesPath = (p) => (p ? path.resolve(__dirname, p) : null);
const hasGoogleServices = (p) => {
  const full = googleServicesPath(p);
  return !!full && fs.existsSync(full);
};

export default ({ config }) => {
  const gsFile = appJson.expo.android?.googleServicesFile || config.android?.googleServicesFile;
  const gsOk = hasGoogleServices(gsFile);
  if (gsFile && !gsOk) {
    // eslint-disable-next-line no-console
    console.warn(`[app.config] ${gsFile} introuvable : build sans Firebase (push Android désactivé).`);
  }

  return {
    ...appJson.expo,
    ...config,

    // Deep link de l'application : sert au retour automatique après la page Stripe (mobile)
    scheme: appJson.expo.scheme || "madabienetre",

    ios: {
      ...appJson.expo.ios,
      ...config.ios,
      config: {
        ...appJson.expo.ios?.config,
        ...config.ios?.config,
        googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY_IOS,
      },
    },

    android: {
      ...appJson.expo.android,
      ...config.android,
      googleServicesFile: gsOk ? gsFile : undefined,
      config: {
        ...appJson.expo.android?.config,
        ...config.android?.config,
        googleMaps: {
          apiKey: process.env.GOOGLE_MAPS_API_KEY_ANDROID,
        },
      },
    },

    plugins: [
      ...(appJson.expo.plugins || []),
      "expo-notifications",
      // 🎤 Messages vocaux (expo-audio)
      optionalPlugin("expo-audio", {
        microphonePermission: "Mada Bien-être utilise le microphone pour vos messages vocaux et appels.",
      }),
      // 📞 Appels vocaux et vidéo WebRTC (development build requis)
      optionalPlugin("@config-plugins/react-native-webrtc", {
        cameraPermission: "Mada Bien-être utilise la caméra pour vos appels vidéo.",
        microphonePermission: "Mada Bien-être utilise le microphone pour vos appels vocaux et vidéo.",
      }),
      // ✅ Stripe : formulaire de carte intégré (CardField) sur Android / iOS
      // ⚠️ Doit être un tableau AVEC un objet d'options (la forme "chaîne seule" fait planter le plugin :
      // « Cannot read properties of undefined (reading 'merchantIdentifier') »).
      [
        "@stripe/stripe-react-native",
        {
          merchantIdentifier: "",
          enableGooglePay: false,
        },
      ],
      [
        "react-native-maps",
        {
          androidGoogleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY_ANDROID,
          iosGoogleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY_IOS,
        },
      ],
    ].filter(Boolean),

    extra: {
      ...appJson.expo.extra,
      googleMapsApiKeyAndroid: process.env.GOOGLE_MAPS_API_KEY_ANDROID,
      googleMapsApiKeyIos: process.env.GOOGLE_MAPS_API_KEY_IOS,
      googleMapsApiKeyWeb: process.env.GOOGLE_MAPS_API_KEY_WEB,
      eas: {
        projectId: "07021e9f-ca4c-41b3-94de-373a5d5a6bc7",
      },
    },
  };
};

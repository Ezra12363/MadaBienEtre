// src/utils/webrtc.js
// Appels vocaux ET vidéo : WebRTC pair-à-pair. Web = API du navigateur ; Android/iOS =
// `react-native-webrtc` (module natif : nécessite un development build,
// pas Expo Go). Sans module, isCallSupported() renvoie false (pas de crash).
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';

// Chargé à la demande (et non à l'import) : sur le web, navigator.mediaDevices
// n'existe qu'en HTTPS / localhost et peut apparaître après le chargement.
let nativeRTC;
const getRTC = () => {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return null;
    const PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!PC) return null;
    return {
      RTCPeerConnection: PC,
      RTCSessionDescription: window.RTCSessionDescription,
      RTCIceCandidate: window.RTCIceCandidate,
      mediaDevices: typeof navigator !== 'undefined' ? navigator.mediaDevices : null,
    };
  }
  if (nativeRTC === undefined) {
    // Expo Go / ancien build : le module natif est absent. On ne fait PAS require()
    // dans ce cas, car react-native-webrtc lève une erreur fatale dès son chargement.
    if (!NativeModules.WebRTCModule) {
      nativeRTC = null;
      return nativeRTC;
    }
    try {
      // eslint-disable-next-line global-require
      const mod = require('react-native-webrtc');
      nativeRTC = mod && mod.RTCPeerConnection ? mod : (mod && mod.default) || null;
    } catch (_e) {
      nativeRTC = null;
    }
  }
  return nativeRTC;
};

// Composant natif d'affichage vidéo (react-native-webrtc) ; null sur le web.
export const getRTCView = () => {
  if (Platform.OS === 'web') return null;
  const RTC = getRTC();
  return (RTC && RTC.RTCView) || null;
};

export const isCallSupported = () => {
  const RTC = getRTC();
  return Boolean(RTC && RTC.RTCPeerConnection && RTC.mediaDevices?.getUserMedia);
};

const ensureAndroidMic = async () => {
  if (Platform.OS !== 'android') return;
  const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (res !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('permission');
};

const ensureAndroidCamera = async () => {
  if (Platform.OS !== 'android') return;
  const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
  if (res !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('permission');
};

const VIDEO_CONSTRAINTS = {
  facingMode: 'user',
  width: { ideal: 640 },
  height: { ideal: 480 },
  frameRate: { ideal: 24, max: 30 },
};

/** Micro seul (appel vocal) ou micro + caméra (appel vidéo). */
export const getLocalMedia = async ({ video = false } = {}) => {
  const RTC = getRTC();
  if (!RTC || !RTC.mediaDevices?.getUserMedia) throw new Error('unsupported');
  await ensureAndroidMic();
  if (video) await ensureAndroidCamera();
  return RTC.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: video ? VIDEO_CONSTRAINTS : false,
  });
};

// Compatibilité : ancien nom (appel vocal)
export const getMicrophone = () => getLocalMedia({ video: false });

/** Flux -> valeur pour <RTCView streamURL> (natif). */
export const streamUrl = (stream) => (stream && stream.toURL ? stream.toURL() : null);

/* ---------------------------- sonnerie (web) ------------------------------ */
// Sur Android/iOS la sonnerie est une vibration (voir MessengerContext).
let ringCtx = null;
let ringTimer = null;

export const startRingtone = () => {
  if (Platform.OS !== 'web' || ringTimer) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    ringCtx = ringCtx || new Ctx();
    ringCtx.resume?.().catch(() => {});
    const beep = () => {
      try {
        const osc = ringCtx.createOscillator();
        const gain = ringCtx.createGain();
        osc.frequency.value = 440;
        gain.gain.value = 0.08;
        osc.connect(gain);
        gain.connect(ringCtx.destination);
        osc.start();
        osc.stop(ringCtx.currentTime + 0.6);
      } catch (_e) { /* noop */ }
    };
    beep();
    ringTimer = setInterval(beep, 2000);
  } catch (_e) { /* noop */ }
};

export const stopRingtone = () => {
  if (ringTimer) clearInterval(ringTimer);
  ringTimer = null;
};

/**
 * Crée une connexion audio (et vidéo si `video`).
 * handlers : { onCandidate(c), onConnected(), onFailed(), onRemoteStream(stream) }
 */
export const createCallPeer = ({
  iceServers, localStream, video = false, onCandidate, onConnected, onFailed, onRemoteStream,
}) => {
  const RTC = getRTC();
  const pc = new RTC.RTCPeerConnection({ iceServers: iceServers || [] });
  let connectedFired = false;
  let disconnectTimer = null;
  const fireConnected = () => {
    if (connectedFired) return;
    connectedFired = true;
    onConnected?.();
  };
  let remoteReady = false;
  const pending = [];
  let audioEl = null;

  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));

  pc.onicecandidate = (e) => {
    if (e.candidate) onCandidate?.(e.candidate.toJSON ? e.candidate.toJSON() : e.candidate);
  };
  let remoteStream = null;
  pc.ontrack = (e) => {
    let stream = e.streams?.[0];
    if (!stream && Platform.OS === 'web' && e.track && typeof MediaStream !== 'undefined') {
      remoteStream = remoteStream || new MediaStream();
      remoteStream.addTrack(e.track);
      stream = remoteStream;
    }
    if (!stream) return;
    // Appel vidéo : l'image ET le son distants sont joués par la vue vidéo.
    if (video) {
      onRemoteStream?.(stream);
      return;
    }
    // Android / iOS : react-native-webrtc joue l'audio distant tout seul.
    if (Platform.OS !== 'web') return;
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.setAttribute('playsinline', 'true');
      document.body.appendChild(audioEl);
    }
    audioEl.srcObject = stream;
    audioEl.play?.().catch(() => {});
  };

  const onState = (s) => {
    if (s === 'connected' || s === 'completed') {
      clearTimeout(disconnectTimer);
      fireConnected();
    } else if (s === 'disconnected') {
      // coupure brève fréquente sur mobile : on laisse 8 s pour se rétablir
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => onFailed?.(), 8000);
    } else if (s === 'failed') {
      clearTimeout(disconnectTimer);
      onFailed?.();
    }
  };
  // connectionState (récent) ET iceConnectionState (anciennes versions du module natif)
  pc.onconnectionstatechange = () => onState(pc.connectionState);
  pc.oniceconnectionstatechange = () => onState(pc.iceConnectionState);

  const flush = async () => {
    remoteReady = true;
    while (pending.length) {
      try {
        await pc.addIceCandidate(new RTC.RTCIceCandidate(pending.shift()));
      } catch (_e) { /* candidat périmé */ }
    }
  };

  return {
    async createOffer() {
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: video });
      await pc.setLocalDescription(offer);
      return { type: offer.type, sdp: offer.sdp };
    },
    async acceptOffer(offer) {
      await pc.setRemoteDescription(new RTC.RTCSessionDescription(offer));
      await flush();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      return { type: answer.type, sdp: answer.sdp };
    },
    async acceptAnswer(answer) {
      await pc.setRemoteDescription(new RTC.RTCSessionDescription(answer));
      await flush();
    },
    async addCandidate(candidate) {
      if (!remoteReady) {
        pending.push(candidate);
        return;
      }
      try {
        await pc.addIceCandidate(new RTC.RTCIceCandidate(candidate));
      } catch (_e) { /* ignoré */ }
    },
    localStream,
    setMuted(muted) {
      localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    },
    setCameraOff(off) {
      localStream.getVideoTracks().forEach((t) => { t.enabled = !off; });
    },
    // Caméra avant <-> arrière
    async switchCamera() {
      const track = localStream.getVideoTracks()[0];
      if (!track) return;
      if (Platform.OS !== 'web') {
        track._switchCamera?.();
        return;
      }
      try {
        const facing = track.getSettings?.().facingMode === 'environment' ? 'user' : 'environment';
        const fresh = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO_CONSTRAINTS, facingMode: facing } });
        const next = fresh.getVideoTracks()[0];
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
        if (sender && next) {
          next.enabled = track.enabled;
          await sender.replaceTrack(next);
          localStream.removeTrack(track);
          track.stop();
          localStream.addTrack(next);
        }
      } catch (_e) { /* pas de 2e caméra */ }
    },
    close() {
      clearTimeout(disconnectTimer);
      try { localStream.getTracks().forEach((t) => t.stop()); } catch (_e) { /* noop */ }
      try { pc.close(); } catch (_e) { /* noop */ }
      if (audioEl) {
        audioEl.srcObject = null;
        audioEl.remove?.();
        audioEl = null;
      }
    },
  };
};


/* ============================================================================
 * ✏️ NOUVEAU — Appel de GROUPE (maillage « mesh »)
 * Une connexion RTCPeerConnection PAR autre participant, toutes partageant le MÊME
 * flux local (micro + caméra). Contrairement à createCallPeer(), fermer un pair ne
 * coupe PAS le micro / la caméra locaux (ils servent aux autres pairs) : c'est
 * closeLocalMedia() qui les libère à la fin de l'appel.
 * handlers : { onCandidate(c), onFailed(), onRemoteStream(stream) }
 * ========================================================================== */
export const createMeshPeer = ({
  iceServers, localStream, video = false, onCandidate, onFailed, onRemoteStream, onConnected,
}) => {
  const RTC = getRTC();
  const pc = new RTC.RTCPeerConnection({ iceServers: iceServers || [] });
  let remoteReady = false;
  let disconnectTimer = null;
  let connectedFired = false;
  const pending = [];
  let audioEl = null;
  let remoteStream = null;

  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));

  pc.onicecandidate = (e) => {
    if (e.candidate) onCandidate?.(e.candidate.toJSON ? e.candidate.toJSON() : e.candidate);
  };

  pc.ontrack = (e) => {
    let stream = e.streams?.[0];
    if (!stream && Platform.OS === 'web' && e.track && typeof MediaStream !== 'undefined') {
      remoteStream = remoteStream || new MediaStream();
      remoteStream.addTrack(e.track);
      stream = remoteStream;
    }
    if (!stream) return;
    onRemoteStream?.(stream);
    // Appel vocal sur le web : on joue le son nous-mêmes (en vidéo, <video> le joue).
    // Android / iOS : react-native-webrtc joue l'audio distant tout seul.
    if (!video && Platform.OS === 'web') {
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.setAttribute('playsinline', 'true');
        document.body.appendChild(audioEl);
      }
      audioEl.srcObject = stream;
      audioEl.play?.().catch(() => {});
    }
  };

  const onState = (st) => {
    if (st === 'connected' || st === 'completed') {
      clearTimeout(disconnectTimer);
      if (!connectedFired) { connectedFired = true; onConnected?.(); }
    } else if (st === 'disconnected') {
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => onFailed?.(), 8000);
    } else if (st === 'failed') {
      clearTimeout(disconnectTimer);
      onFailed?.();
    }
  };
  pc.onconnectionstatechange = () => onState(pc.connectionState);
  pc.oniceconnectionstatechange = () => onState(pc.iceConnectionState);

  const flush = async () => {
    remoteReady = true;
    while (pending.length) {
      try { await pc.addIceCandidate(new RTC.RTCIceCandidate(pending.shift())); } catch (_e) { /* périmé */ }
    }
  };

  return {
    async createOffer() {
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: video });
      await pc.setLocalDescription(offer);
      return { type: offer.type, sdp: offer.sdp };
    },
    async acceptOffer(offer) {
      await pc.setRemoteDescription(new RTC.RTCSessionDescription(offer));
      await flush();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      return { type: answer.type, sdp: answer.sdp };
    },
    async acceptAnswer(answer) {
      await pc.setRemoteDescription(new RTC.RTCSessionDescription(answer));
      await flush();
    },
    async addCandidate(candidate) {
      if (!remoteReady) { pending.push(candidate); return; }
      try { await pc.addIceCandidate(new RTC.RTCIceCandidate(candidate)); } catch (_e) { /* ignoré */ }
    },
    // Caméra avant <-> arrière : on remplace la piste envoyée à CE pair (voir MessengerContext pour la boucle)
    replaceVideoTrack(track) {
      const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video');
      if (sender && track) sender.replaceTrack(track).catch(() => {});
    },
    close() {
      clearTimeout(disconnectTimer);
      try { pc.close(); } catch (_e) { /* noop */ }
      if (audioEl) {
        audioEl.srcObject = null;
        audioEl.remove?.();
        audioEl = null;
      }
    },
  };
};

/** Change de caméra (avant/arrière) sur le flux local ; retourne la nouvelle piste (web) ou null (natif : même piste). */
export const flipLocalCamera = async (localStream) => {
  const track = localStream?.getVideoTracks?.()[0];
  if (!track) return null;
  if (Platform.OS !== 'web') {
    track._switchCamera?.();
    return null;
  }
  try {
    const facing = track.getSettings?.().facingMode === 'environment' ? 'user' : 'environment';
    const fresh = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO_CONSTRAINTS, facingMode: facing } });
    const next = fresh.getVideoTracks()[0];
    if (!next) return null;
    next.enabled = track.enabled;
    localStream.removeTrack(track);
    track.stop();
    localStream.addTrack(next);
    return next;
  } catch (_e) {
    return null;
  }
};

/** Libère micro + caméra locaux. */
export const closeLocalMedia = (stream) => {
  try { stream?.getTracks().forEach((t) => t.stop()); } catch (_e) { /* noop */ }
};

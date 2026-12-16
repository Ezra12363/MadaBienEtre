// src/hooks/useGroupCall.js
// ============================================================================
// ✏️ NOUVEAU FICHIER — Appels vocaux ET vidéo de GROUPE (WebRTC en maillage).
//
// Branché dans MessengerContext (qui possède le WebSocket unique) :
//   const group = useGroupCall({ send, isBusy });
//   - group.handleEvent(msg)  : à appeler pour les évènements `gcall_*`
//   - group.startGroupCall / joinGroupCall / acceptIncoming / leaveGroupCall
//   - group.toggleMute / toggleCamera / switchCamera
//   - group.groupCall (état), group.groupStreams ({ local, remote:{userId:stream} }),
//     group.rooms ({ conversationId: info }) pour le bandeau « Appel en cours · Rejoindre »
//
// Principe : le NOUVEL ARRIVANT crée une offre WebRTC vers chaque participant déjà
// présent ; les présents attendent l'offre (pas de collision « glare »).
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Vibration } from 'react-native';

import {
  closeLocalMedia, createMeshPeer, flipLocalCamera, getLocalMedia, isCallSupported,
  startRingtone, stopRingtone,
} from '../utils/webrtc';

const RING_DISMISS_MS = 45000;
const EMPTY = { local: null, remote: {} };

export const useGroupCall = ({ send, isBusy }) => {
  const [groupCall, setGroupCallRaw] = useState(null);
  const [groupStreams, setGroupStreams] = useState(EMPTY);
  const [rooms, setRooms] = useState({}); // conversationId -> info de salle (active, count, video…)

  const callRef = useRef(null);
  const localRef = useRef(null);
  const peersRef = useRef({});          // userId -> pair WebRTC
  const earlyRef = useRef({});          // userId -> candidats ICE arrivés avant l'offre
  const iceRef = useRef([]);
  const timers = useRef({ tick: null, ring: null, end: null });

  const setGroupCall = useCallback((next) => {
    callRef.current = typeof next === 'function' ? next(callRef.current) : next;
    setGroupCallRaw(callRef.current);
  }, []);

  /* ------------------------------ utilitaires ------------------------------ */
  const stopRing = () => {
    if (Platform.OS === 'web') stopRingtone();
    else Vibration.cancel();
    clearTimeout(timers.current.ring);
  };

  const clearTick = () => {
    if (timers.current.tick) clearInterval(timers.current.tick);
    timers.current.tick = null;
  };

  const startTimer = () => {
    if (timers.current.tick) return;
    timers.current.tick = setInterval(
      () => setGroupCall((c) => (c ? { ...c, seconds: (c.seconds || 0) + 1 } : c)),
      1000
    );
  };

  const dropPeer = useCallback((uid) => {
    try { peersRef.current[uid]?.close(); } catch (_e) { /* noop */ }
    delete peersRef.current[uid];
    delete earlyRef.current[uid];
    setGroupStreams((s) => {
      if (!s.remote[uid]) return s;
      const remote = { ...s.remote };
      delete remote[uid];
      return { ...s, remote };
    });
  }, []);

  const cleanup = useCallback(() => {
    clearTick();
    stopRing();
    clearTimeout(timers.current.end);
    Object.keys(peersRef.current).forEach((uid) => {
      try { peersRef.current[uid]?.close(); } catch (_e) { /* noop */ }
    });
    peersRef.current = {};
    earlyRef.current = {};
    closeLocalMedia(localRef.current);
    localRef.current = null;
    setGroupStreams(EMPTY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishWithMessage = useCallback((message) => {
    cleanup();
    setGroupCall((c) => (c ? { ...c, status: 'ended', message } : c));
    clearTimeout(timers.current.end);
    timers.current.end = setTimeout(() => setGroupCall((x) => (x && x.status === 'ended' ? null : x)), 1800);
  }, [cleanup, setGroupCall]);

  const makePeer = useCallback((uid) => {
    const c = callRef.current;
    if (!c || !localRef.current) return null;
    try { peersRef.current[uid]?.close(); } catch (_e) { /* noop */ }
    const peer = createMeshPeer({
      iceServers: iceRef.current,
      localStream: localRef.current,
      video: !!c.video,
      onCandidate: (candidate) => send({
        type: 'gcall_signal', conversation_id: c.conversationId, to: uid, signal: 'candidate', data: candidate,
      }),
      onRemoteStream: (stream) => setGroupStreams((s) => ({ ...s, remote: { ...s.remote, [uid]: stream } })),
      onConnected: () => {
        setGroupCall((x) => (x ? { ...x, connected: true } : x));
        startTimer();
        // si ma caméra était déjà coupée, on le signale au pair qui vient de se connecter
        if (c.video && callRef.current?.cameraOff) {
          send({ type: 'gcall_signal', conversation_id: c.conversationId, to: uid, signal: 'media', data: { camera: false } });
        }
      },
      onFailed: () => dropPeer(uid),
    });
    peersRef.current[uid] = peer;
    return peer;
  }, [dropPeer, send, setGroupCall]);

  /** Ouvre le micro (et la caméra si vidéo). Vidéo refusée → on retente en audio seul. */
  const openMedia = useCallback(async (video) => {
    try {
      return { stream: await getLocalMedia({ video }), video };
    } catch (e) {
      if (!video) throw e;
      return { stream: await getLocalMedia({ video: false }), video: true, noCamera: true };
    }
  }, []);

  const unsupportedMessage = (video) => (Platform.OS === 'web'
    ? `Ce navigateur ne permet pas les appels ${video ? 'vidéo' : 'vocaux'}.`
    : `Les appels ${video ? 'vidéo' : 'vocaux'} nécessitent l'application complète (development build avec react-native-webrtc).`);

  /* ------------------------------ actions UI ------------------------------- */
  // Démarrer un appel dans le groupe
  const startGroupCall = useCallback(async (conversationId, { video = false, title = 'Groupe' } = {}) => {
    if (callRef.current || isBusy?.()) return { ok: false, error: 'Vous êtes déjà en communication.' };
    if (!isCallSupported()) return { ok: false, error: unsupportedMessage(video) };
    let media;
    try {
      media = await openMedia(video);
    } catch (_e) {
      return { ok: false, error: video ? "L'accès à la caméra ou au microphone est refusé." : "L'accès au microphone est refusé." };
    }
    localRef.current = media.stream;
    setGroupStreams({ local: video ? media.stream : null, remote: {} });
    setGroupCall({
      conversationId, title, video, incoming: false, status: 'joining', participants: [],
      seconds: 0, muted: false, cameraOff: !!media.noCamera, remoteCameraOff: {}, connected: false,
    });
    if (!send({ type: 'gcall_start', conversation_id: conversationId, video })) {
      cleanup();
      setGroupCall(null);
      return { ok: false, error: 'Connexion en cours, réessayez dans un instant.' };
    }
    return { ok: true };
  }, [cleanup, isBusy, openMedia, send, setGroupCall]);

  // Rejoindre un appel déjà en cours (bandeau du chat ou sonnerie)
  const joinGroupCall = useCallback(async (conversationId, { video = false, title = 'Groupe' } = {}) => {
    const current = callRef.current;
    const fromRing = current && current.incoming && current.status === 'ringing' && current.conversationId === conversationId;
    if (current && !fromRing) return { ok: false, error: 'Vous êtes déjà en communication.' };
    if (!current && isBusy?.()) return { ok: false, error: 'Vous êtes déjà en communication.' };
    if (!isCallSupported()) return { ok: false, error: unsupportedMessage(video) };
    stopRing();
    let media;
    try {
      media = await openMedia(video);
    } catch (_e) {
      if (fromRing) setGroupCall(null);
      return { ok: false, error: video ? "L'accès à la caméra ou au microphone est refusé." : "L'accès au microphone est refusé." };
    }
    localRef.current = media.stream;
    setGroupStreams({ local: video ? media.stream : null, remote: {} });
    setGroupCall({
      conversationId, title: current?.title || title, video, incoming: false, status: 'joining', participants: [],
      starter: current?.starter, seconds: 0, muted: false, cameraOff: !!media.noCamera, remoteCameraOff: {}, connected: false,
    });
    if (!send({ type: 'gcall_join', conversation_id: conversationId })) {
      cleanup();
      setGroupCall(null);
      return { ok: false, error: 'Connexion en cours, réessayez dans un instant.' };
    }
    return { ok: true };
  }, [cleanup, isBusy, openMedia, send, setGroupCall]);

  const acceptIncoming = useCallback(() => {
    const c = callRef.current;
    if (!c || !c.incoming || c.status !== 'ringing') return Promise.resolve({ ok: false });
    return joinGroupCall(c.conversationId, { video: c.video, title: c.title });
  }, [joinGroupCall]);

  // Raccrocher (ou refuser la sonnerie)
  const leaveGroupCall = useCallback(() => {
    const c = callRef.current;
    if (!c) return;
    if (c.status !== 'ringing') send({ type: 'gcall_leave', conversation_id: c.conversationId });
    cleanup();
    setGroupCall(null);
  }, [cleanup, send, setGroupCall]);

  const toggleMute = useCallback(() => {
    setGroupCall((c) => {
      if (!c) return c;
      const muted = !c.muted;
      localRef.current?.getAudioTracks().forEach((t) => { t.enabled = !muted; });
      return { ...c, muted };
    });
  }, [setGroupCall]);

  const toggleCamera = useCallback(() => {
    const c = callRef.current;
    if (!c || !c.video) return;
    const off = !c.cameraOff;
    localRef.current?.getVideoTracks().forEach((t) => { t.enabled = !off; });
    send({ type: 'gcall_signal', conversation_id: c.conversationId, signal: 'media', data: { camera: !off } });
    setGroupCall({ ...c, cameraOff: off });
  }, [send, setGroupCall]);

  const switchCamera = useCallback(async () => {
    const track = await flipLocalCamera(localRef.current);
    if (track) Object.values(peersRef.current).forEach((p) => p.replaceVideoTrack?.(track));
    setGroupStreams((s) => ({ ...s })); // force le rafraîchissement de l'aperçu
  }, []);

  /* ------------------------------ évènements WS ----------------------------- */
  const handleEvent = useCallback(async (msg) => {
    const c = callRef.current;

    if (msg.type === 'gcall_room') {
      setRooms((r) => {
        const next = { ...r };
        if (msg.active) next[msg.conversation_id] = msg; else delete next[msg.conversation_id];
        return next;
      });
      return;
    }

    if (msg.type === 'gcall_incoming') {
      if (c || isBusy?.()) return; // déjà en communication : le bandeau « Rejoindre » reste disponible
      setGroupCall({
        conversationId: msg.conversation_id, title: msg.title || 'Groupe', video: !!msg.video, incoming: true,
        status: 'ringing', starter: msg.starter, participants: [], seconds: 0, muted: false,
        cameraOff: false, remoteCameraOff: {}, connected: false,
      });
      if (Platform.OS === 'web') startRingtone();
      else Vibration.vibrate([0, 600, 900], true);
      clearTimeout(timers.current.ring);
      timers.current.ring = setTimeout(() => {
        setGroupCall((x) => (x && x.incoming && x.status === 'ringing' && x.conversationId === msg.conversation_id ? null : x));
        stopRing();
      }, RING_DISMISS_MS);
      return;
    }

    if (msg.type === 'gcall_joined') {
      if (!c || c.conversationId !== msg.conversation_id) return;
      iceRef.current = msg.ice_servers || [];
      const others = msg.participants || [];
      setGroupCall({ ...c, status: 'active', video: !!msg.video, title: msg.title || c.title, participants: others });
      // le nouvel arrivant appelle chaque participant déjà présent
      await Promise.all(others.map(async (u) => {
        try {
          const peer = makePeer(u.id);
          if (!peer) return;
          const offer = await peer.createOffer();
          send({ type: 'gcall_signal', conversation_id: msg.conversation_id, to: u.id, signal: 'offer', data: offer });
        } catch (_e) { dropPeer(u.id); }
      }));
      return;
    }

    if (msg.type === 'gcall_peer_joined') {
      if (!c || c.conversationId !== msg.conversation_id) return;
      dropPeer(msg.user.id); // (re)connexion : on repart d'un pair propre, l'offre arrive ensuite
      setGroupCall((x) => (x ? {
        ...x, participants: [...(x.participants || []).filter((p) => p.id !== msg.user.id), msg.user],
      } : x));
      return;
    }

    if (msg.type === 'gcall_peer_left') {
      if (!c || c.conversationId !== msg.conversation_id) return;
      dropPeer(msg.user_id);
      if (msg.reason === 'rejoin') return;
      setGroupCall((x) => {
        if (!x) return x;
        const rc = { ...(x.remoteCameraOff || {}) };
        delete rc[msg.user_id];
        return { ...x, participants: (x.participants || []).filter((p) => p.id !== msg.user_id), remoteCameraOff: rc };
      });
      return;
    }

    if (msg.type === 'gcall_signal') {
      if (!c || c.conversationId !== msg.conversation_id) return;
      const uid = msg.from;
      try {
        if (msg.signal === 'offer') {
          const peer = makePeer(uid);
          if (!peer) return;
          const answer = await peer.acceptOffer(msg.data);
          send({ type: 'gcall_signal', conversation_id: msg.conversation_id, to: uid, signal: 'answer', data: answer });
          (earlyRef.current[uid] || []).forEach((cand) => peer.addCandidate(cand));
          delete earlyRef.current[uid];
        } else if (msg.signal === 'answer') {
          await peersRef.current[uid]?.acceptAnswer(msg.data);
        } else if (msg.signal === 'candidate') {
          if (peersRef.current[uid]) await peersRef.current[uid].addCandidate(msg.data);
          else earlyRef.current[uid] = [...(earlyRef.current[uid] || []), msg.data];
        } else if (msg.signal === 'media') {
          setGroupCall((x) => (x ? {
            ...x, remoteCameraOff: { ...(x.remoteCameraOff || {}), [uid]: msg.data?.camera === false },
          } : x));
        }
      } catch (_e) {
        dropPeer(uid);
      }
      return;
    }

    if (msg.type === 'gcall_ended') {
      setRooms((r) => { const n = { ...r }; delete n[msg.conversation_id]; return n; });
      if (!c || c.conversationId !== msg.conversation_id) return;
      if (c.status === 'ringing') { stopRing(); cleanup(); setGroupCall(null); return; }
      finishWithMessage('Appel terminé');
      return;
    }

    // refus du serveur (groupe plein, déjà en communication, appel terminé…)
    if (msg.type === 'error' && c && c.status === 'joining') {
      finishWithMessage(typeof msg.detail === 'string' ? msg.detail : "L'appel a échoué");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanup, dropPeer, finishWithMessage, isBusy, makePeer, send, setGroupCall]);

  /** Au (re)démarrage du WebSocket : l'appel en cours est perdu côté serveur si on était hors ligne trop longtemps. */
  const reset = useCallback(() => {
    cleanup();
    setGroupCall(null);
    setRooms({});
  }, [cleanup, setGroupCall]);

  useEffect(() => () => {
    clearTimeout(timers.current.end);
    clearTimeout(timers.current.ring);
  }, []);

  return {
    groupCall, groupStreams, rooms,
    handleEvent, startGroupCall, joinGroupCall, acceptIncoming, leaveGroupCall,
    toggleMute, toggleCamera, switchCamera, reset,
    isGroupBusy: () => !!callRef.current,
  };
};

export default useGroupCall;

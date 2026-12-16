// src/context/MessengerContext.js
// ============================================================================
// Connexion WebSocket unique (/ws/messenger) pour TOUTE l'application :
//   - total de messages non lus (badge)
//   - évènements temps réel distribués aux écrans via subscribe()
//   - présence (en ligne / dernière connexion) et « en train d'écrire »
//   - appels vocaux et vidéo (sonnerie, acceptation, WebRTC, minuteur)
// Reconnexion automatique (backoff) et au retour de l'application au premier plan.
// ============================================================================
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import { AppState, Platform, Vibration, useWindowDimensions } from 'react-native';

import { post } from '../services/api';

import CallModal from '../components/messenger/CallModal';
import GroupCallModal from '../components/messenger/GroupCallModal';   // ✏️ NOUVEAU
import { useGroupCall } from '../hooks/useGroupCall';                  // ✏️ NOUVEAU
import messengerService from '../services/messengerService';
import notificationService from '../services/notificationService';
import {
  createCallPeer, getLocalMedia, isCallSupported, startRingtone, stopRingtone,
} from '../utils/webrtc';
import { buildWsUrl, cleanToken } from '../utils/wsUrl';
import { useAuth } from './AuthContext';
import { getDisplayName } from '../utils/userName';

const MessengerContext = createContext(null);

const PING_MS = 25000;
const MAX_BACKOFF_MS = 15000;

export const MessengerProvider = ({ children }) => {
  const { token, user } = useAuth();
  const { width: winW, height: winH } = useWindowDimensions();   // ✏️ NOUVEAU (grille d'appel de groupe)
  const [connected, setConnected] = useState(false);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [presence, setPresence] = useState({}); // userId -> { is_online, last_seen_at }
  const [call, setCall] = useState(null);
  const [callStreams, setCallStreams] = useState({ local: null, remote: null }); // flux vidéo (appel vidéo)

  const wsRef = useRef(null);
  const listeners = useRef(new Set());
  const retryRef = useRef(0);
  const timers = useRef({ ping: null, retry: null, tick: null });
  const aliveRef = useRef(false);
  const peerRef = useRef(null);
  const callRef = useRef(null);
  const localMediaRef = useRef(null);            // flux local (micro + caméra), ouvert avant l'acceptation en appel vidéo sortant
  const iceRef = useRef([]);
  const activeConvRef = useRef(null);            // conversation actuellement ouverte à l'écran
  const mutedRef = useRef({ ids: new Set(), at: 0 });
  const userIdRef = useRef(null);
  userIdRef.current = user?.id;

  const setActiveConversation = useCallback((id) => { activeConvRef.current = id || null; }, []);

  const setCallState = useCallback((next) => {
    callRef.current = typeof next === 'function' ? next(callRef.current) : next;
    setCall(callRef.current);
  }, []);

  /* ----------------------------- envoi / abonnement ---------------------- */
  const send = useCallback((payload) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  // ✏️ NOUVEAU : appels de GROUPE (voir hooks/useGroupCall.js)
  const isBusy1to1 = useCallback(() => !!callRef.current, []);
  const group = useGroupCall({ send, isBusy: isBusy1to1 });
  const groupRef = useRef(group);   // évite de recréer les callbacks WebSocket à chaque rendu
  groupRef.current = group;

  const refreshUnread = useCallback(async () => {
    const res = await messengerService.unread();
    if (res.success) setUnreadTotal(res.data?.total || 0);
  }, []);

  /* ------------------------------- appels -------------------------------- */
  const stopRing = () => {
    if (Platform.OS === 'web') stopRingtone();
    else Vibration.cancel();
  };

  const clearTick = () => {
    if (timers.current.tick) clearInterval(timers.current.tick);
    timers.current.tick = null;
  };

  const closePeer = () => {
    clearTick();
    stopRing();
    try { peerRef.current?.close(); } catch (_e) { /* noop */ }
    peerRef.current = null;
    try { localMediaRef.current?.getTracks().forEach((t) => t.stop()); } catch (_e) { /* noop */ }
    localMediaRef.current = null;
    setCallStreams({ local: null, remote: null });
  };

  const startTimer = () => {
    clearTick();
    timers.current.tick = setInterval(
      () => setCallState((c) => (c ? { ...c, seconds: (c.seconds || 0) + 1 } : c)),
      1000
    );
  };

  const buildPeer = useCallback(async (callId, video = false) => {
    // Appel vidéo sortant : la caméra est déjà ouverte (aperçu pendant la sonnerie)
    const stream = localMediaRef.current || await getLocalMedia({ video });
    localMediaRef.current = stream;
    setCallStreams((s) => ({ ...s, local: video ? stream : null }));
    peerRef.current = createCallPeer({
      iceServers: iceRef.current,
      localStream: stream,
      video,
      onCandidate: (candidate) => send({ type: 'call_signal', call_id: callId, signal: 'candidate', data: candidate }),
      onRemoteStream: (remote) => setCallStreams((s) => ({ ...s, remote })),
      onConnected: () => {
        setCallState((c) => (c ? { ...c, status: 'active', seconds: c.seconds || 0 } : c));
        stopRing();
        startTimer();
        // si ma caméra était déjà coupée avant la connexion, on le dit à l'autre
        if (video && callRef.current?.cameraOff) {
          send({ type: 'call_signal', call_id: callId, signal: 'media', data: { camera: false } });
        }
      },
      onFailed: () => send({ type: 'call_hangup', call_id: callId }),
    });
    return peerRef.current;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, setCallState]);

  // opts.video = true → appel vidéo
  const startCall = useCallback(async (conversationId, peerUser, opts = {}) => {
    const video = !!opts.video;
    if (callRef.current || groupRef.current.isGroupBusy()) return { ok: false, error: 'Vous êtes déjà en communication.' };   // ✏️ MODIFIÉ
    if (!isCallSupported()) {
      return {
        ok: false,
        error: Platform.OS === 'web'
          ? `Ce navigateur ne permet pas les appels ${video ? 'vidéo' : 'vocaux'}.`
          : `Les appels ${video ? 'vidéo' : 'vocaux'} nécessitent l'application complète (development build avec react-native-webrtc).`,
      };
    }
    let stream;
    try {
      stream = await getLocalMedia({ video });
    } catch (_e) {
      return { ok: false, error: video ? "L'accès à la caméra ou au microphone est refusé." : "L'accès au microphone est refusé." };
    }
    if (video) {
      // on garde la caméra ouverte : aperçu pendant la sonnerie, puis réutilisée pour l'appel
      localMediaRef.current = stream;
      setCallStreams({ local: stream, remote: null });
    } else {
      stream.getTracks().forEach((t) => t.stop()); // test de permission : le vrai flux est ouvert à l'acceptation
    }
    if (!send({ type: 'call_invite', conversation_id: conversationId, video })) {
      if (video) {
        stream.getTracks().forEach((t) => t.stop());
        localMediaRef.current = null;
        setCallStreams({ local: null, remote: null });
      }
      return { ok: false, error: 'Connexion en cours, réessayez dans un instant.' };
    }
    setCallState({
      id: null, conversationId, peer: peerUser, direction: 'outgoing', status: 'ringing', seconds: 0,
      muted: false, video, cameraOff: false, remoteCameraOff: false,
    });
    if (Platform.OS === 'web') startRingtone();
    return { ok: true };
  }, [send, setCallState]);

  const acceptCall = useCallback(async () => {
    const c = callRef.current;
    if (!c || c.direction !== 'incoming') return;
    stopRing();
    try {
      await buildPeer(c.id, !!c.video);
      setCallState((x) => (x ? { ...x, status: 'connecting' } : x));
      send({ type: 'call_accept', call_id: c.id });
    } catch (_e) {
      send({ type: 'call_decline', call_id: c.id });
      closePeer();
      setCallState({ ...c, status: 'ended', message: c.video ? 'Caméra ou microphone indisponible' : 'Microphone indisponible' });
      setTimeout(() => setCallState(null), 1800);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildPeer, send, setCallState]);

  const declineCall = useCallback(() => {
    const c = callRef.current;
    if (!c) return;
    if (c.id) send({ type: 'call_hangup', call_id: c.id });
    closePeer();
    setCallState(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, setCallState]);

  const toggleMute = useCallback(() => {
    setCallState((c) => {
      if (!c) return c;
      peerRef.current?.setMuted(!c.muted);
      return { ...c, muted: !c.muted };
    });
  }, [setCallState]);

  const toggleCamera = useCallback(() => {
    const c = callRef.current;
    if (!c || !c.video) return;
    const off = !c.cameraOff;
    localMediaRef.current?.getVideoTracks().forEach((t) => { t.enabled = !off; });
    if (c.id) send({ type: 'call_signal', call_id: c.id, signal: 'media', data: { camera: !off } });
    setCallState({ ...c, cameraOff: off });
  }, [send, setCallState]);

  const switchCamera = useCallback(() => { peerRef.current?.switchCamera?.(); }, []);

  const handleCallEvent = useCallback(async (msg) => {
    if (msg.type === 'call_incoming') {
      if (callRef.current || groupRef.current.isGroupBusy()) {   // ✏️ MODIFIÉ
        send({ type: 'call_decline', call_id: msg.call_id });
        return;
      }
      iceRef.current = msg.ice_servers || [];
      setCallState({
        id: msg.call_id, conversationId: msg.conversation_id, peer: msg.caller,
        direction: 'incoming', status: 'ringing', seconds: 0, muted: false,
        video: !!msg.video, cameraOff: false, remoteCameraOff: false,
      });
      if (Platform.OS === 'web') startRingtone();
      else Vibration.vibrate([0, 600, 900], true);
      return;
    }

    if (msg.type === 'call_state') {
      const c = callRef.current;
      if (msg.ice_servers) iceRef.current = msg.ice_servers;
      if (msg.status === 'ringing' && c && c.direction === 'outgoing' && !c.id) {
        setCallState({ ...c, id: msg.call_id });
        return;
      }
      if (msg.status === 'accepted' && c && c.direction === 'outgoing') {
        stopRing();
        setCallState({ ...c, id: msg.call_id, status: 'connecting' });
        try {
          const peer = await buildPeer(msg.call_id, !!c.video);
          const offer = await peer.createOffer();
          send({ type: 'call_signal', call_id: msg.call_id, signal: 'offer', data: offer });
        } catch (_e) {
          send({ type: 'call_hangup', call_id: msg.call_id });
        }
        return;
      }
      if (['declined', 'missed', 'cancelled', 'busy', 'ended', 'failed'].includes(msg.status)) {
        if (!c || (c.id && c.id !== msg.call_id)) return;
        closePeer();
        const labels = {
          declined: 'Appel refusé', missed: 'Pas de réponse', cancelled: 'Appel annulé',
          busy: 'Ligne occupée', ended: 'Appel terminé', failed: "L'appel a échoué",
        };
        setCallState({ ...c, status: 'ended', message: labels[msg.status] });
        setTimeout(() => setCallState((x) => (x && x.status === 'ended' ? null : x)), 1800);
      }
      return;
    }

    if (msg.type === 'call_signal') {
      const peer = peerRef.current;
      if (!peer) return;
      try {
        if (msg.signal === 'offer') {
          const answer = await peer.acceptOffer(msg.data);
          send({ type: 'call_signal', call_id: msg.call_id, signal: 'answer', data: answer });
        } else if (msg.signal === 'answer') {
          await peer.acceptAnswer(msg.data);
        } else if (msg.signal === 'candidate') {
          await peer.addCandidate(msg.data);
        } else if (msg.signal === 'media') {
          setCallState((x) => (x ? { ...x, remoteCameraOff: msg.data?.camera === false } : x));
        }
      } catch (_e) {
        send({ type: 'call_hangup', call_id: msg.call_id });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildPeer, send, setCallState]);


  /* ----------------------- notification « nouveau message » ---------------- */
  const loadMuted = useCallback(async () => {
    if (Date.now() - mutedRef.current.at < 20000) return mutedRef.current.ids;
    const res = await messengerService.conversations(false);
    if (res.success) {
      mutedRef.current = {
        ids: new Set((res.data || []).filter((c) => c.is_muted).map((c) => c.id)),
        at: Date.now(),
      };
    }
    return mutedRef.current.ids;
  }, []);

  const notifyNewMessage = useCallback(async (msg) => {
    try {
      const m = msg.message;
      if (!m || m.message_type === 'system' || m.deleted) return;
      if (m.sender?.id === userIdRef.current) return;              // mes propres messages
      if (Platform.OS === 'web') {
        // Web : on ne notifie PAS seulement si l'utilisateur regarde déjà CETTE
        // conversation (onglet visible + fenêtre active). Sinon la notification
        // Google Chrome s'affiche, même si l'onglet est ouvert sur une autre page.
        const watching =
          activeConvRef.current === msg.conversation_id &&
          typeof document !== 'undefined' && !document.hidden &&
          (typeof document.hasFocus !== 'function' || document.hasFocus());
        if (watching) return;
        if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      } else if (activeConvRef.current === msg.conversation_id && AppState.currentState === 'active') {
        return;
      }
      const muted = await loadMuted();
      if (muted.has(msg.conversation_id)) return;

      const labels = { image: '📷 Photo', audio: '🎤 Message vocal', file: '📎 Document', sticker: '🙂 Sticker', location: '📍 Position partagée', call: '📞 Appel' };
      const body = (m.message_type === 'text' ? m.content : labels[m.message_type]) || m.preview || m.content || 'Nouveau message';
      await notificationService.sendNotification(
        getDisplayName(m.sender) || 'Nouveau message',
        String(body).slice(0, 140),
        { kind: 'chat_message', type: 'messenger_message', conversation_id: msg.conversation_id, message_id: m.id }
      );
    } catch (_e) { /* une notification ratée ne doit jamais bloquer la messagerie */ }
  }, [loadMuted]);

  /* ------------------------------ WebSocket ------------------------------ */
  const handleMessage = useCallback((raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (_e) { return; }
    if (!msg || !msg.type || msg.type === 'pong') return;

    if (msg.type === 'ready') {
      setUnreadTotal(msg.unread?.total || 0);
    } else if (msg.type === 'presence') {
      setPresence((p) => ({ ...p, [msg.user_id]: { is_online: msg.is_online, last_seen_at: msg.last_seen_at } }));
    } else if (['message_new', 'message_deleted', 'receipt', 'conversation_updated', 'conversation_removed'].includes(msg.type)) {
      refreshUnread();
      if (msg.type === 'message_new') notifyNewMessage(msg);
    }
    if (msg.type.startsWith('call_')) handleCallEvent(msg);
    // ✏️ NOUVEAU : évènements d'appel de groupe (+ refus du serveur liés à un gcall_*)
    if (msg.type.startsWith('gcall_') || (msg.type === 'error' && String(msg.ref || '').startsWith('gcall_'))) groupRef.current.handleEvent(msg);

    listeners.current.forEach((fn) => {
      try { fn(msg); } catch (_e) { /* un écran en erreur ne bloque pas les autres */ }
    });
  }, [handleCallEvent, refreshUnread, notifyNewMessage]);

  // Dit au serveur si l'appli est au premier plan : en arrière-plan, il envoie un PUSH.
  const sendAppState = useCallback(() => {
    const active = Platform.OS === 'web'
      ? (typeof document === 'undefined' || !document.hidden)
      : AppState.currentState === 'active';
    send({ type: 'app_state', active });
  }, [send]);

  const connect = useCallback(() => {
    if (!aliveRef.current || !token) return;
    if (wsRef.current && wsRef.current.readyState <= 1) return;
    let ws;
    try {
      ws = new WebSocket(buildWsUrl('messenger', cleanToken(token)));
    } catch (_e) {
      return;
    }
    wsRef.current = ws;
    ws.onopen = () => {
      retryRef.current = 0;
      setConnected(true);
      sendAppState();
      clearInterval(timers.current.ping);
      timers.current.ping = setInterval(() => send({ type: 'ping' }), PING_MS);
    };
    ws.onmessage = (e) => handleMessage(e.data);
    ws.onclose = () => {
      setConnected(false);
      clearInterval(timers.current.ping);
      if (wsRef.current === ws) wsRef.current = null;
      if (!aliveRef.current) return;
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** retryRef.current);
      retryRef.current += 1;
      clearTimeout(timers.current.retry);
      timers.current.retry = setTimeout(connect, delay);
    };
    ws.onerror = () => { /* onclose suit */ };
  }, [token, handleMessage, send, sendAppState]);

  useEffect(() => {
    aliveRef.current = Boolean(token && user);
    if (aliveRef.current) {
      connect();
      refreshUnread();
    }
    return () => {
      aliveRef.current = false;
      clearTimeout(timers.current.retry);
      // eslint-disable-next-line react-hooks/exhaustive-deps
      clearInterval(timers.current.ping);
      try { wsRef.current?.close(); } catch (_e) { /* noop */ }
      wsRef.current = null;
      setConnected(false);
      closePeer();
      setCallState(null);
      groupRef.current.reset();   // ✏️ NOUVEAU
      if (!token) {
        setUnreadTotal(0);
        setPresence({});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      sendAppState();
      if (state === 'active' && aliveRef.current) {
        connect();
        refreshUnread();
      }
    });
    let onVisibility = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      onVisibility = () => sendAppState();
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      sub.remove();
      if (onVisibility) document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [connect, refreshUnread, sendAppState]);

  // Enregistre le jeton push de CET appareil pour le compte connecté (client, thérapeute ou admin).
  // Sans cet enregistrement, le serveur ne sait pas où envoyer les notifications.
  useEffect(() => {
    if (Platform.OS === 'web' || !token || !user?.id) return undefined;
    let cancelled = false;
    (async () => {
      try {
        if (!(await notificationService.checkPermission())) {
          if (!(await notificationService.requestPermission())) return;
        }
        await notificationService.ensureChannels();
        const pushToken = await notificationService.getPushToken();
        if (cancelled || !pushToken) return;
        await post('/notifications/register-token', { token: pushToken, platform: Platform.OS });
      } catch (_e) { /* réessayé à la prochaine connexion */ }
    })();
    return () => { cancelled = true; };
  }, [token, user?.id]);

  const value = useMemo(() => ({
    connected, unreadTotal, presence, call, send, subscribe, refreshUnread,
    startCall, acceptCall, declineCall, toggleMute, toggleCamera, switchCamera, callStreams,
    callSupported: isCallSupported(), setActiveConversation,
    // ✏️ NOUVEAU : appels de groupe
    groupCall: group.groupCall, groupRooms: group.rooms,
    startGroupCall: group.startGroupCall, joinGroupCall: group.joinGroupCall, leaveGroupCall: group.leaveGroupCall,
  }), [connected, unreadTotal, presence, call, send, subscribe, refreshUnread, startCall, acceptCall, declineCall, toggleMute, toggleCamera, switchCamera, callStreams, setActiveConversation, group.groupCall, group.rooms, group.startGroupCall, group.joinGroupCall, group.leaveGroupCall]);

  return (
    <MessengerContext.Provider value={value}>
      {children}
      <CallModal
        call={call}
        streams={callStreams}
        onAccept={acceptCall}
        onDecline={declineCall}
        onToggleMute={toggleMute}
        onToggleCamera={toggleCamera}
        onSwitchCamera={switchCamera}
      />
      {/* ✏️ NOUVEAU : appel vocal / vidéo de groupe */}
      <GroupCallModal
        call={group.groupCall}
        streams={group.groupStreams}
        me={user}
        width={winW}
        height={winH}
        onAccept={group.acceptIncoming}
        onDecline={group.leaveGroupCall}
        onToggleMute={group.toggleMute}
        onToggleCamera={group.toggleCamera}
        onSwitchCamera={group.switchCamera}
      />
    </MessengerContext.Provider>
  );
};

const NOOP = {
  connected: false, unreadTotal: 0, presence: {}, call: null, send: () => false,
  subscribe: () => () => {}, refreshUnread: () => {}, startCall: async () => ({ ok: false }),
  acceptCall: () => {}, declineCall: () => {}, toggleMute: () => {}, toggleCamera: () => {}, switchCamera: () => {},
  callStreams: { local: null, remote: null }, callSupported: false, setActiveConversation: () => {},
  groupCall: null, groupRooms: {}, startGroupCall: async () => ({ ok: false }), joinGroupCall: async () => ({ ok: false }), leaveGroupCall: () => {},
};

export const useMessenger = () => useContext(MessengerContext) || NOOP;
export default MessengerContext;

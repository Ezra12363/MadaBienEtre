// src/components/messenger/CallModal.js
// Écran d'appel plein écran (façon Facebook / Messenger) :
//  - appel VOCAL : avatar, sonnerie, minuteur, micro coupé, raccrocher
//  - appel VIDÉO : image de l'interlocuteur en plein écran, ma caméra en petite
//    fenêtre, boutons caméra / micro / retourner la caméra / raccrocher.
import { Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { Ionicons } from '@expo/vector-icons';

import { typography } from '../../theme';
import { resolvePhotoUrl } from '../../utils/chatUi';
import ChatAvatar from '../chat/ChatAvatar';
import { getDisplayName } from '../../utils/userName';
import CallVideoView from './CallVideoView';

const PALETTE = { avatarBg: '#1F3329', avatarText: '#6EE7A8' };

const fmt = (s = 0) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const canFlipCamera = () => (
  Platform.OS !== 'web' || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
);

const CallModal = ({
  call, streams, onAccept, onDecline, onToggleMute, onToggleCamera, onSwitchCamera,
}) => {
  if (!call) return null;
  const video = !!call.video;
  const incomingRinging = call.direction === 'incoming' && call.status === 'ringing';
  const live = call.status === 'active' || call.status === 'connecting';
  const name = getDisplayName(call.peer) || 'Appel';

  const statusText = {
    ringing: call.direction === 'incoming'
      ? (video ? 'Appel vidéo entrant…' : 'Appel vocal entrant…')
      : 'Appel en cours…',
    connecting: 'Connexion…',
    active: fmt(call.seconds),
    ended: call.message || 'Appel terminé',
  }[call.status];

  const avatar = (size) => (
    <ChatAvatar
      uri={resolvePhotoUrl(call.peer?.profile_image)}
      name={getDisplayName(call.peer)}
      size={size}
      palette={PALETTE}
    />
  );

  /* ------------------------------- appel vidéo ------------------------------ */
  // Image distante visible seulement quand l'appel est connecté et que l'autre a sa caméra allumée
  const showRemote = video && call.status === 'active' && streams?.remote && !call.remoteCameraOff;
  const showSelfFull = video && !showRemote && !incomingRinging && streams?.local && !call.cameraOff && call.status !== 'ended';
  const showSelfPip = video && showRemote && streams?.local && !call.cameraOff;

  const videoScreen = (
    <View style={styles.videoScreen}>
      {/* plein écran : l'autre personne, sinon ma propre caméra (pendant la sonnerie) */}
      <View style={StyleSheet.absoluteFill}>
        {showRemote
          ? <CallVideoView stream={streams.remote} cover />
          : showSelfFull
            ? <CallVideoView stream={streams.local} mirror muted cover />
            : null}
      </View>
      {!showRemote && <View style={[StyleSheet.absoluteFill, styles.dim]} />}

      {/* haut : identité */}
      {showRemote ? (
        <View style={styles.topBar}>
          <Text style={[{ fontFamily: typography.fontFamily.bold }, styles.vName]} numberOfLines={1}>{name}</Text>
          <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.vStatus]}>{statusText}</Text>
        </View>
      ) : (
        <View style={styles.centerId}>
          {avatar(incomingRinging ? 120 : 96)}
          <Text style={[{ fontFamily: typography.fontFamily.bold }, styles.name]} numberOfLines={1}>{name}</Text>
          <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.status]}>{statusText}</Text>
        </View>
      )}

      {/* ma caméra en petite fenêtre */}
      {showSelfPip && (
        <View style={styles.pip}>
          <CallVideoView stream={streams.local} mirror muted cover overlay />
        </View>
      )}

      {call.status !== 'ended' && (
        <View style={styles.videoActions}>
          {live && (
            <>
              <TouchableOpacity
                style={[styles.roundSm, styles.glassBtn, call.cameraOff && styles.toggleOn]}
                onPress={onToggleCamera}
                accessibilityLabel={call.cameraOff ? 'Activer la caméra' : 'Couper la caméra'}
              >
                <Ionicons name={call.cameraOff ? 'videocam-off' : 'videocam'} size={24} color="#fff" />
              </TouchableOpacity>
              {canFlipCamera() && (
                <TouchableOpacity style={[styles.roundSm, styles.glassBtn]} onPress={onSwitchCamera} accessibilityLabel="Retourner la caméra">
                  <Ionicons name="camera-reverse" size={24} color="#fff" />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.roundSm, styles.glassBtn, call.muted && styles.toggleOn]}
                onPress={onToggleMute}
                accessibilityLabel={call.muted ? 'Réactiver le micro' : 'Couper le micro'}
              >
                <Ionicons name={call.muted ? 'mic-off' : 'mic'} size={24} color="#fff" />
              </TouchableOpacity>
            </>
          )}

          {incomingRinging && (
            <TouchableOpacity style={[styles.round, styles.accept]} onPress={onAccept} accessibilityLabel="Répondre en vidéo">
              <Ionicons name="videocam" size={28} color="#fff" />
            </TouchableOpacity>
          )}

          <TouchableOpacity style={[styles.round, styles.hangup]} onPress={onDecline} accessibilityLabel="Raccrocher">
            <Ionicons name="call" size={28} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  /* ------------------------------- appel vocal ------------------------------ */
  const voiceScreen = (
    <View style={styles.screen}>
      <View style={styles.top}>
        {avatar(120)}
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.name]} numberOfLines={1}>{name}</Text>
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.status]}>{statusText}</Text>
      </View>

      {call.status !== 'ended' && (
        <View style={styles.actions}>
          {live ? (
            <TouchableOpacity
              style={[styles.round, styles.muteBtn, call.muted && styles.muteOn]}
              onPress={onToggleMute}
              accessibilityLabel={call.muted ? 'Réactiver le micro' : 'Couper le micro'}
            >
              <Ionicons name={call.muted ? 'mic-off' : 'mic'} size={26} color="#fff" />
            </TouchableOpacity>
          ) : null}

          {incomingRinging && (
            <TouchableOpacity style={[styles.round, styles.accept]} onPress={onAccept} accessibilityLabel="Répondre">
              <Ionicons name="call" size={28} color="#fff" />
            </TouchableOpacity>
          )}

          <TouchableOpacity style={[styles.round, styles.hangup]} onPress={onDecline} accessibilityLabel="Raccrocher">
            <Ionicons name="call" size={28} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  return (
    <Modal visible transparent={false} animationType="fade" statusBarTranslucent onRequestClose={onDecline}>
      {video ? videoScreen : voiceScreen}
    </Modal>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0F2A1D', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 80 },
  top: { alignItems: 'center', gap: 14, paddingHorizontal: 24 },
  name: { color: '#fff', fontSize: 26, fontFamily: typography.fontFamily.bold, fontWeight: '700', marginTop: 10 },
  status: { color: 'rgba(255,255,255,0.75)', fontSize: 16, fontFamily: typography.fontFamily.regular },
  actions: { flexDirection: 'row', gap: 36, alignItems: 'center' },
  round: { width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center' },
  accept: { backgroundColor: '#22C55E' },
  hangup: { backgroundColor: '#E53935' },
  muteBtn: { backgroundColor: 'rgba(255,255,255,0.18)' },
  muteOn: { backgroundColor: '#F59E0B' },

  // vidéo
  videoScreen: { flex: 1, backgroundColor: '#0F2A1D' },
  dim: { backgroundColor: 'rgba(15,42,29,0.72)' },
  centerId: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24, paddingBottom: 120 },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 48, paddingBottom: 18, paddingHorizontal: 20, backgroundColor: 'rgba(0,0,0,0.28)' },
  vName: { color: '#fff', fontSize: 18, fontWeight: '700' },
  vStatus: { color: 'rgba(255,255,255,0.85)', fontSize: 13, marginTop: 2 },
  pip: {
    position: 'absolute', top: 100, right: 14, width: 104, height: 150, borderRadius: 14, overflow: 'hidden',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', backgroundColor: '#000',
  },
  videoActions: { position: 'absolute', left: 0, right: 0, bottom: 44, flexDirection: 'row', gap: 20, alignItems: 'center', justifyContent: 'center' },
  roundSm: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  glassBtn: { backgroundColor: 'rgba(255,255,255,0.22)' },
  toggleOn: { backgroundColor: '#F59E0B' },
});

export default CallModal;

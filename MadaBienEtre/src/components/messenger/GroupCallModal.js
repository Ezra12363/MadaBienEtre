// src/components/messenger/GroupCallModal.js
// ✏️ NOUVEAU FICHIER — Écran d'appel de GROUPE plein écran (même style que CallModal).
//  - sonnerie : « X appelle dans <groupe> » + Répondre / Refuser
//  - appel vocal : grille d'avatars (nom, micro)
//  - appel vidéo : grille de vignettes vidéo (moi inclus), caméra / micro / retourner / raccrocher
import { Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { Ionicons } from '@expo/vector-icons';

import { typography } from '../../theme';
import { resolvePhotoUrl } from '../../utils/chatUi';
import { getDisplayName } from '../../utils/userName';
import ChatAvatar from '../chat/ChatAvatar';
import CallVideoView from './CallVideoView';

const PALETTE = { avatarBg: '#1F3329', avatarText: '#6EE7A8' };
const fmt = (s = 0) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const canFlipCamera = () => (
  Platform.OS !== 'web' || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
);

const Tile = ({ name, photo, stream, mirror, muted, cameraOff, video, me, size }) => {
  const showVideo = video && stream && !cameraOff;
  return (
    <View style={[styles.tile, { width: size.w, height: size.h }]}>
      {showVideo ? (
        <CallVideoView stream={stream} mirror={mirror} muted={muted} cover />
      ) : (
        <View style={styles.tileAvatar}>
          <ChatAvatar uri={photo} name={name} size={Math.min(size.w, size.h) * 0.45} palette={PALETTE} />
        </View>
      )}
      <View style={styles.tileLabel}>
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.tileName]} numberOfLines={1}>
          {me ? 'Vous' : name}
        </Text>
      </View>
    </View>
  );
};

// Nombre de colonnes selon le nombre de participants
const layoutFor = (count, width, height) => {
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const gap = 8;
  return {
    cols,
    w: Math.floor((width - gap * (cols + 1)) / cols),
    h: Math.floor(Math.min((height - gap * (rows + 1)) / rows, (width / cols) * 1.35)),
  };
};

const GroupCallModal = ({
  call, streams, onAccept, onDecline, onToggleMute, onToggleCamera, onSwitchCamera, me, width = 360, height = 640,
}) => {
  if (!call) return null;
  const video = !!call.video;
  const incomingRinging = call.incoming && call.status === 'ringing';
  const live = call.status === 'active' || call.status === 'joining';
  const others = call.participants || [];
  const starterName = getDisplayName(call.starter) || 'Quelqu\'un';

  const statusText = {
    ringing: `${starterName} appelle${video ? ' en vidéo' : ''}…`,
    joining: 'Connexion…',
    active: others.length === 0 ? 'En attente des participants…' : `${fmt(call.seconds)} · ${others.length + 1} participants`,
    ended: call.message || 'Appel terminé',
  }[call.status];

  const tiles = [{ key: 'me', me: true, user: me }, ...others.map((u) => ({ key: String(u.id), user: u }))];
  const lay = layoutFor(tiles.length, width, height - 260);

  const body = incomingRinging || call.status === 'ended' ? (
    <View style={styles.center}>
      <View style={styles.groupIcon}><Ionicons name="people" size={54} color="#6EE7A8" /></View>
      <Text style={[{ fontFamily: typography.fontFamily.bold }, styles.title]} numberOfLines={2}>{call.title}</Text>
      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.status]}>{statusText}</Text>
    </View>
  ) : (
    <View style={styles.gridWrap}>
      <View style={styles.header}>
        <Text style={[{ fontFamily: typography.fontFamily.bold }, styles.headTitle]} numberOfLines={1}>{call.title}</Text>
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.status]}>{statusText}</Text>
      </View>
      <View style={styles.grid}>
        {tiles.map((t) => (
          <Tile
            key={t.key}
            me={t.me}
            name={getDisplayName(t.user)}
            photo={resolvePhotoUrl(t.user?.profile_image)}
            stream={t.me ? streams?.local : streams?.remote?.[t.user.id]}
            mirror={t.me}
            muted={t.me}
            video={video}
            cameraOff={t.me ? call.cameraOff : !!call.remoteCameraOff?.[t.user.id]}
            size={{ w: lay.w, h: lay.h }}
          />
        ))}
      </View>
    </View>
  );

  return (
    <Modal visible transparent={false} animationType="fade" statusBarTranslucent onRequestClose={onDecline}>
      <View style={styles.screen}>
        {body}

        {call.status !== 'ended' && (
          <View style={styles.actions}>
            {live && (
              <>
                {video && (
                  <TouchableOpacity
                    style={[styles.roundSm, styles.glass, call.cameraOff && styles.on]}
                    onPress={onToggleCamera}
                    accessibilityLabel={call.cameraOff ? 'Activer la caméra' : 'Couper la caméra'}
                  >
                    <Ionicons name={call.cameraOff ? 'videocam-off' : 'videocam'} size={24} color="#fff" />
                  </TouchableOpacity>
                )}
                {video && canFlipCamera() && (
                  <TouchableOpacity style={[styles.roundSm, styles.glass]} onPress={onSwitchCamera} accessibilityLabel="Retourner la caméra">
                    <Ionicons name="camera-reverse" size={24} color="#fff" />
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.roundSm, styles.glass, call.muted && styles.on]}
                  onPress={onToggleMute}
                  accessibilityLabel={call.muted ? 'Réactiver le micro' : 'Couper le micro'}
                >
                  <Ionicons name={call.muted ? 'mic-off' : 'mic'} size={24} color="#fff" />
                </TouchableOpacity>
              </>
            )}

            {incomingRinging && (
              <TouchableOpacity style={[styles.round, styles.accept]} onPress={onAccept} accessibilityLabel="Rejoindre l'appel">
                <Ionicons name={video ? 'videocam' : 'call'} size={28} color="#fff" />
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={[styles.round, styles.hangup]}
              onPress={onDecline}
              accessibilityLabel={incomingRinging ? 'Refuser' : 'Raccrocher'}
            >
              <Ionicons name="call" size={28} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0F2A1D' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 24, paddingBottom: 120 },
  groupIcon: { width: 120, height: 120, borderRadius: 60, backgroundColor: '#1F3329', alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: 26, fontWeight: '700', textAlign: 'center' },
  status: { color: 'rgba(255,255,255,0.75)', fontSize: 15 },
  gridWrap: { flex: 1, paddingTop: 48 },
  header: { paddingHorizontal: 20, paddingBottom: 10 },
  headTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  grid: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignContent: 'flex-start', gap: 8, paddingHorizontal: 8, paddingBottom: 150 },
  tile: { borderRadius: 14, overflow: 'hidden', backgroundColor: '#16382A' },
  tileAvatar: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { position: 'absolute', left: 8, bottom: 6, right: 8 },
  tileName: { color: '#fff', fontSize: 12, backgroundColor: 'rgba(0,0,0,0.4)', alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  actions: { position: 'absolute', left: 0, right: 0, bottom: 44, flexDirection: 'row', gap: 20, alignItems: 'center', justifyContent: 'center' },
  round: { width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center' },
  roundSm: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  glass: { backgroundColor: 'rgba(255,255,255,0.22)' },
  on: { backgroundColor: '#F59E0B' },
  accept: { backgroundColor: '#22C55E' },
  hangup: { backgroundColor: '#E53935' },
});

export default GroupCallModal;

// src/components/messenger/CallVideoView.js
// Affiche un flux vidéo WebRTC : <video> sur le web, <RTCView> sur Android / iOS.
import { createElement, useEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { getRTCView, streamUrl } from '../../utils/webrtc';

const WebVideo = ({ stream, mirror, muted, cover }) => {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream || null;
    if (stream) el.play?.().catch(() => {});
  }, [stream]);
  return createElement('video', {
    ref,
    autoPlay: true,
    playsInline: true,
    muted: !!muted,
    style: {
      width: '100%',
      height: '100%',
      objectFit: cover ? 'cover' : 'contain',
      backgroundColor: '#000',
      transform: mirror ? 'scaleX(-1)' : 'none',
    },
  });
};

/**
 * stream : MediaStream | null
 * mirror : effet miroir (caméra locale)
 * muted  : couper le son du <video> (obligatoire pour l'aperçu local, sinon écho)
 * overlay: true = au-dessus des autres vues (petite fenêtre locale, Android)
 */
const CallVideoView = ({ stream, mirror = false, muted = false, cover = true, overlay = false, style }) => {
  if (!stream) return <View style={[styles.fill, style]} />;
  if (Platform.OS === 'web') {
    return (
      <View style={[styles.fill, style]}>
        <WebVideo stream={stream} mirror={mirror} muted={muted} cover={cover} />
      </View>
    );
  }
  const RTCView = getRTCView();
  if (!RTCView) return <View style={[styles.fill, style]} />;
  return (
    <RTCView
      streamURL={streamUrl(stream)}
      objectFit={cover ? 'cover' : 'contain'}
      mirror={mirror}
      zOrder={overlay ? 1 : 0}
      style={[styles.fill, style]}
    />
  );
};

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%', backgroundColor: '#000' },
});

export default CallVideoView;

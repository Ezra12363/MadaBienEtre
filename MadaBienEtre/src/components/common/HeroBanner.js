// src/components/common/HeroBanner.js
//
// Bannière d'accueil PARTAGÉE (espace client + espace thérapeute).
//
// - Grande photo de fond « massage à domicile » (plus de fond vert uni)
// - Voile dégradé sombre/vert pour garder le texte parfaitement lisible
// - Responsive réel (largeur de fenêtre, pas Platform.OS) :
//     mobile  (< 768)   : texte puis statistiques empilés, 3 cartes en ligne
//     tablette(768-1023): idem, plus grand
//     desktop (>= 1024) : texte à gauche, cartes de statistiques « verre » à droite
// - Identique sur Android, iOS et Web
// - Si la photo ne charge pas (hors-ligne…), le dégradé de repli reste très propre
//
// Pour changer la photo : modifier src/constants/heroImages.js

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  ImageBackground,
  TouchableOpacity,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';

import { typography } from '../../theme';
import { HERO_IMAGES } from '../../constants/heroImages';

const FONT = typography.fontFamily;

const BREAKPOINT_TABLET = 768;
const BREAKPOINT_DESKTOP = 1024;

/**
 * @param {Object}   props
 * @param {string}   props.greeting     « Bonjour »
 * @param {string}   props.name         Nom affiché
 * @param {string}   [props.badge]      Texte de la pastille (ex. « Espace client »)
 * @param {React.ReactNode} [props.badgeNode]  Remplace la pastille (ex. bouton En ligne)
 * @param {string}   [props.description]
 * @param {Array}    props.stats        [{ key, value, label, icon?, valueNode?, onPress? }]
 * @param {Object}   [props.cta]        { title, subtitle, icon, onPress }
 * @param {Array}    [props.images]     Sources de fond (défaut : HERO_IMAGES)
 */
const HeroBanner = ({
  greeting,
  name,
  badge,
  badgeNode,
  description,
  stats = [],
  cta,
  images = HERO_IMAGES,
  style,
}) => {
  const { width } = useWindowDimensions();

  const isDesktop = width >= BREAKPOINT_DESKTOP;
  const isTablet = width >= BREAKPOINT_TABLET && !isDesktop;
  const isMobile = !isDesktop && !isTablet;

  // Index de la photo courante : si elle échoue on tente la suivante,
  // puis on garde uniquement le dégradé de repli.
  const [imageIndex, setImageIndex] = useState(0);
  const source = images[imageIndex];

  const handleError = useCallback(() => {
    setImageIndex((i) => i + 1);
  }, []);

  const minHeight = isDesktop ? 300 : isTablet ? 300 : 340;
  const padding = isDesktop ? 36 : isTablet ? 28 : 20;
  const nameSize = isDesktop ? 40 : isTablet ? 34 : 28;
  const greetingSize = isDesktop ? 17 : 15;
  const descSize = isDesktop ? 16 : 14;

  const Content = (
    <>
      {/* Voile : sombre à gauche (texte), plus clair à droite (photo visible) */}
      <LinearGradient
        pointerEvents="none"
        colors={
          isDesktop
            ? ['rgba(4,38,26,0.90)', 'rgba(8,60,40,0.62)', 'rgba(8,60,40,0.18)']
            : ['rgba(4,38,26,0.55)', 'rgba(4,38,26,0.72)', 'rgba(4,38,26,0.92)']
        }
        locations={[0, 0.55, 1]}
        start={isDesktop ? { x: 0, y: 0.5 } : { x: 0.5, y: 0 }}
        end={isDesktop ? { x: 1, y: 0.5 } : { x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <View
        style={[
          styles.inner,
          { padding },
          isDesktop && styles.innerDesktop,
        ]}
      >
        {/* ───────── Texte ───────── */}
        <View style={[styles.textCol, isDesktop && styles.textColDesktop]}>
          <Text style={[styles.greeting, { fontSize: greetingSize }]}>
            {greeting},
          </Text>

          <View style={styles.nameRow}>
            <Text
              numberOfLines={isMobile ? 2 : 1}
              style={[styles.name, { fontSize: nameSize, lineHeight: nameSize + 6 }]}
            >
              {name}
            </Text>

            {badgeNode ||
              (badge ? (
                <View style={styles.pill}>
                  <View style={styles.pillDot} />
                  <Text style={styles.pillText}>{badge}</Text>
                </View>
              ) : null)}
          </View>

          {!!description && (
            <Text
              style={[
                styles.description,
                { fontSize: descSize, lineHeight: descSize + 7 },
              ]}
            >
              {description}
            </Text>
          )}

          {!!cta && (
            <TouchableOpacity
              activeOpacity={0.88}
              onPress={cta.onPress}
              style={[styles.cta, !isMobile && styles.ctaAuto]}
              accessibilityRole="button"
              accessibilityLabel={cta.title}
            >
              <View style={styles.ctaIcon}>
                <Ionicons name={cta.icon || 'search'} size={18} color="#2E8B57" />
              </View>
              <View style={styles.ctaTextWrap}>
                <Text style={styles.ctaTitle} numberOfLines={1}>
                  {cta.title}
                </Text>
                {!!cta.subtitle && (
                  <Text style={styles.ctaSubtitle} numberOfLines={1}>
                    {cta.subtitle}
                  </Text>
                )}
              </View>
              <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          )}
        </View>

        {/* ───────── Statistiques (cartes « verre ») ───────── */}
        {stats.length > 0 && (
          <View
            style={[
              styles.statsRow,
              isDesktop && styles.statsRowDesktop,
            ]}
          >
            {stats.map((s) => {
              const Wrapper = s.onPress ? TouchableOpacity : View;
              return (
                <Wrapper
                  key={s.key || s.label}
                  {...(s.onPress
                    ? { onPress: s.onPress, activeOpacity: 0.85 }
                    : {})}
                  style={[
                    styles.statCard,
                    isMobile && styles.statCardMobile,
                    isDesktop && styles.statCardDesktop,
                  ]}
                >
                  {!!s.icon && (
                    <Ionicons
                      name={s.icon}
                      size={isMobile ? 16 : 18}
                      color="rgba(255,255,255,0.85)"
                      style={styles.statIcon}
                    />
                  )}

                  {s.valueNode || (
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[
                        styles.statValue,
                        { fontSize: isDesktop ? 30 : isTablet ? 26 : 22 },
                      ]}
                    >
                      {s.value}
                    </Text>
                  )}

                  <Text
                    numberOfLines={2}
                    style={[styles.statLabel, isMobile && styles.statLabelMobile]}
                  >
                    {s.label}
                  </Text>
                </Wrapper>
              );
            })}
          </View>
        )}
      </View>
    </>
  );

  return (
    <View style={[styles.card, { minHeight, borderRadius: isMobile ? 20 : 24 }, style]}>
      {/* Repli : dégradé vert profond (visible tant que / si la photo manque) */}
      <LinearGradient
        colors={['#0B4D33', '#1F7A52', '#2E8B57']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {source ? (
        <ImageBackground
          key={imageIndex}
          source={source}
          resizeMode="cover"
          onError={handleError}
          style={styles.image}
          imageStyle={styles.imageInner}
        >
          {Content}
        </ImageBackground>
      ) : (
        <View style={styles.image}>{Content}</View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    width: '100%',
    overflow: 'hidden',
    backgroundColor: '#0B4D33',
    ...Platform.select({
      web: { boxShadow: '0 10px 30px rgba(11,77,51,0.22)' },
      default: {
        elevation: 6,
        shadowColor: '#0B4D33',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.25,
        shadowRadius: 14,
      },
    }),
  },

  image: { flex: 1, width: '100%' },
  imageInner: { width: '100%', height: '100%' },

  inner: {
    flex: 1,
    justifyContent: 'space-between',
  },
  innerDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 32,
  },

  textCol: { flexShrink: 1 },
  textColDesktop: { flex: 1, maxWidth: 560 },

  greeting: {
    color: 'rgba(255,255,255,0.88)',
    fontFamily: FONT.regular,
    letterSpacing: 0.3,
  },

  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 4,
  },
  name: {
    color: '#FFFFFF',
    fontFamily: FONT.bold,
    fontWeight: '800',
    flexShrink: 1,
    ...Platform.select({
      web: { textShadow: '0 2px 10px rgba(0,0,0,0.35)' },
      default: {
        textShadowColor: 'rgba(0,0,0,0.35)',
        textShadowOffset: { width: 0, height: 2 },
        textShadowRadius: 8,
      },
    }),
  },

  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pillDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22C55E',
    marginRight: 6,
  },
  pillText: {
    color: '#2E8B57',
    fontFamily: FONT.bold,
    fontWeight: '800',
    fontSize: 12,
  },

  description: {
    color: 'rgba(255,255,255,0.88)',
    fontFamily: FONT.regular,
    marginTop: 10,
    maxWidth: 460,
  },

  cta: {
    marginTop: 20,
    minHeight: 56,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    ...Platform.select({
      web: { backdropFilter: 'blur(10px)', cursor: 'pointer' },
      default: {},
    }),
  },
  ctaAuto: { alignSelf: 'flex-start', paddingRight: 18, minWidth: 320 },
  ctaIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  ctaTextWrap: { flex: 1 },
  ctaTitle: {
    color: '#FFFFFF',
    fontFamily: FONT.bold,
    fontWeight: '700',
    fontSize: 15,
  },
  ctaSubtitle: {
    color: 'rgba(255,255,255,0.78)',
    fontFamily: FONT.regular,
    fontSize: 12,
    marginTop: 2,
  },

  statsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 22,
  },
  statsRowDesktop: {
    marginTop: 0,
    width: 520,
    maxWidth: '48%',
    gap: 14,
  },
  statCard: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 8,
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.26)',
    ...Platform.select({
      web: { backdropFilter: 'blur(12px)' },
      default: {},
    }),
  },
  statCardMobile: { paddingVertical: 12, paddingHorizontal: 4, borderRadius: 16 },
  statCardDesktop: { paddingVertical: 22, borderRadius: 20 },
  statIcon: { marginBottom: 4 },
  statValue: {
    color: '#FFFFFF',
    fontFamily: FONT.bold,
    fontWeight: '800',
  },
  statLabel: {
    color: 'rgba(255,255,255,0.82)',
    fontFamily: FONT.regular,
    fontSize: 13,
    marginTop: 4,
    textAlign: 'center',
  },
  statLabelMobile: { fontSize: 11 },
});

export default HeroBanner;

// src/screens/shared/AccountSettingsScreen.js
//
// Écran « Paramètres » PARTAGÉ (espace client + espace thérapeute).
// Ouvert par navigation.navigate('Settings') depuis « Mon profil ».
//
// - Apparence      : Clair / Sombre / Système (persisté par ThemeContext)
// - Notifications  : interrupteurs réels (GET/PUT /notifications/preferences),
//                    mise à jour instantanée + retour arrière si erreur serveur
// - Sécurité       : changement du mot de passe (PUT /change-password)
// - Compte         : déconnexion (confirmation en ligne : Alert.alert ne
//                    fonctionne pas sur le web, donc aucune Alert ici)
//
// Responsive : contenu centré (max 720 px) sur web/tablette, pleine largeur
// sur Android/iOS. Fonctionne à l'identique sur Web et Android.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  Switch,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import Header from '../../components/common/Header';
import PasswordInput from '../../components/common/PasswordInput';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import authService from '../../services/authService';
import notificationService from '../../services/notificationService';
import { toastAdapters } from '../../utils/toast';
import { colors as baseColors, typography } from '../../theme';

const FONT = typography.fontFamily;
const PRIMARY = baseColors.primary || '#2E8B57';
const showToast = toastAdapters.typeTitleMsg;

const THEME_OPTIONS = [
  { id: 'light', label: 'Clair', icon: 'sunny-outline' },
  { id: 'dark', label: 'Sombre', icon: 'moon-outline' },
  { id: 'system', label: 'Système', icon: 'phone-portrait-outline' },
];

// key = clé renvoyée/acceptée par l'API
const NOTIFICATION_ITEMS = [
  { key: 'push_enabled', icon: 'notifications-outline', label: 'Notifications push', description: 'Alertes sur votre appareil' },
  { key: 'email_enabled', icon: 'mail-outline', label: 'E-mails', description: 'Résumés et confirmations par e-mail' },
  { key: 'booking_notifications', icon: 'calendar-outline', label: 'Réservations', description: 'Demandes, confirmations, rappels' },
  { key: 'chat_notifications', icon: 'chatbubble-ellipses-outline', label: 'Messages', description: 'Nouveaux messages reçus' },
  { key: 'payment_notifications', icon: 'card-outline', label: 'Paiements', description: 'Paiements et reçus' },
  { key: 'offer_notifications', icon: 'pricetag-outline', label: 'Offres', description: 'Négociations et propositions' },
  { key: 'review_notifications', icon: 'star-outline', label: 'Avis', description: 'Notes et commentaires' },
  { key: 'promotion_notifications', icon: 'gift-outline', label: 'Promotions', description: 'Nouveautés et bons plans' },
];

const AccountSettingsScreen = ({ navigation }) => {
  const { isDark, colors: theme, themeMode, setTheme } = useTheme();
  const { logout } = useAuth();
  const { width } = useWindowDimensions();

  const isWide = width >= 768;
  const isDesktop = width >= 1024;
  const sidePad = width >= 1280 ? 40 : width >= 1024 ? 32 : width >= 768 ? 20 : 12;
  const surface = theme.surface;
  const border = theme.border;
  const text = theme.text;
  const muted = theme.textSecondary;

  /* ---------------- Notifications ---------------- */
  const [prefs, setPrefs] = useState(null);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [prefsError, setPrefsError] = useState(false);

  const loadPrefs = useCallback(async () => {
    setPrefsLoading(true);
    setPrefsError(false);
    const res = await notificationService.getPreferences();
    if (res?.success && res.data) {
      setPrefs(res.data);
    } else {
      setPrefsError(true);
    }
    setPrefsLoading(false);
  }, []);

  useEffect(() => {
    loadPrefs();
  }, [loadPrefs]);

  const togglePref = useCallback(async (key, value) => {
    // mise à jour instantanée
    setPrefs((p) => ({ ...(p || {}), [key]: value }));

    const res = await notificationService.updatePreferences({ [key]: value });

    if (res?.success) {
      // synchronise avec la valeur confirmée par le serveur (si renvoyée)
      const saved = res.data?.[key];
      if (typeof saved === 'boolean') {
        setPrefs((p) => ({ ...(p || {}), [key]: saved }));
      }
    } else {
      // retour arrière de CE réglage uniquement (pas d'écrasement des autres)
      setPrefs((p) => ({ ...(p || {}), [key]: !value }));
      showToast('error', 'Erreur', res?.error || 'Impossible d’enregistrer ce réglage.');
    }
  }, []);

  /* ---------------- Mot de passe ---------------- */
  const [showPwd, setShowPwd] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState('');

  const resetPwdForm = () => {
    setOldPwd('');
    setNewPwd('');
    setConfirmPwd('');
    setPwdError('');
  };

  const submitPassword = async () => {
    if (pwdSaving) return;
    if (!oldPwd || !newPwd || !confirmPwd) {
      setPwdError('Veuillez remplir tous les champs.');
      return;
    }
    if (newPwd.length < 8) {
      setPwdError('Le nouveau mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError('La confirmation ne correspond pas au nouveau mot de passe.');
      return;
    }
    if (newPwd === oldPwd) {
      setPwdError('Le nouveau mot de passe doit être différent de l’ancien.');
      return;
    }

    setPwdError('');
    setPwdSaving(true);
    const res = await authService.changePassword(oldPwd, newPwd);
    setPwdSaving(false);

    if (res?.success) {
      showToast('success', 'Mot de passe modifié', 'Votre mot de passe a été mis à jour.');
      resetPwdForm();
      setShowPwd(false);
    } else {
      setPwdError(res?.error || 'Impossible de modifier le mot de passe.');
    }
  };

  /* ---------------- Déconnexion ---------------- */
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
    } catch (_e) {
      setLoggingOut(false);
      showToast('error', 'Erreur', 'Impossible de vous déconnecter.');
    }
  };

  /* ---------------- Retour ---------------- */
  const handleBack = useCallback(() => {
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
    } else {
      navigation?.navigate?.('ProfileScreen');
    }
  }, [navigation]);

  const s = useMemo(() => makeStyles({ isWide, sidePad, surface, border, text, muted, isDark }), [
    isWide, sidePad, surface, border, text, muted, isDark,
  ]);

  /* ======================= RENDU ======================= */
  return (
    <View style={[s.screen, { backgroundColor: theme.background }]}>
      <Header title="Paramètres" subtitle="Préférences de votre compte" showBack onBackPress={handleBack} />

      <ScrollView
        contentContainerStyle={s.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={s.column}>
          <View style={[s.columns, isDesktop && s.columnsDesktop]}>
            <View style={[s.col, isDesktop && s.colLeft]}>
          {/* ───────── Apparence ───────── */}
          <View style={s.card}>
            <SectionTitle s={s} icon="color-palette-outline" title="Apparence" subtitle="Choisissez le thème de l’application" />
            <View style={s.segment}>
              {THEME_OPTIONS.map((o) => {
                const active = themeMode === o.id;
                return (
                  <TouchableOpacity
                    key={o.id}
                    activeOpacity={0.85}
                    onPress={() => setTheme(o.id)}
                    style={[s.segmentItem, active && s.segmentItemActive]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`Thème ${o.label}`}
                  >
                    <Ionicons name={o.icon} size={18} color={active ? '#FFFFFF' : muted} />
                    <Text style={[s.segmentText, active && { color: '#FFFFFF' }]}>{o.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* ───────── Sécurité ───────── */}
          <View style={s.card}>
            <SectionTitle s={s} icon="lock-closed-outline" title="Sécurité" subtitle="Protégez l’accès à votre compte" />

            {!showPwd ? (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => setShowPwd(true)}
                style={s.row}
                accessibilityRole="button"
              >
                <View style={s.iconBox}>
                  <Ionicons name="key-outline" size={20} color={PRIMARY} />
                </View>
                <View style={s.rowText}>
                  <Text style={s.rowTitle}>Changer le mot de passe</Text>
                  <Text style={s.rowDesc}>Utilisez un mot de passe unique et robuste</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={muted} />
              </TouchableOpacity>
            ) : (
              <View style={{ gap: 10, paddingTop: 6 }}>
                <PasswordInput
                  value={oldPwd}
                  onChangeText={(v) => { setOldPwd(v); setPwdError(''); }}
                  placeholder="Mot de passe actuel"
                  themeColors={theme}
                  isDark={isDark}
                  returnKeyType="next"
                />
                <PasswordInput
                  value={newPwd}
                  onChangeText={(v) => { setNewPwd(v); setPwdError(''); }}
                  placeholder="Nouveau mot de passe (8 caractères min.)"
                  themeColors={theme}
                  isDark={isDark}
                  returnKeyType="next"
                />
                <PasswordInput
                  value={confirmPwd}
                  onChangeText={(v) => { setConfirmPwd(v); setPwdError(''); }}
                  placeholder="Confirmer le nouveau mot de passe"
                  themeColors={theme}
                  isDark={isDark}
                  returnKeyType="done"
                  onSubmitEditing={submitPassword}
                />

                {!!pwdError && (
                  <View style={s.errorBox}>
                    <Ionicons name="alert-circle-outline" size={16} color="#D32F2F" />
                    <Text style={s.errorText}>{pwdError}</Text>
                  </View>
                )}

                <View style={s.btnRow}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => { resetPwdForm(); setShowPwd(false); }}
                    disabled={pwdSaving}
                    style={[s.btn, s.btnGhost]}
                  >
                    <Text style={[s.btnText, { color: text }]}>Annuler</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={submitPassword}
                    disabled={pwdSaving}
                    style={[s.btn, s.btnPrimary, pwdSaving && { opacity: 0.7 }]}
                  >
                    {pwdSaving ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <Text style={[s.btnText, { color: '#FFFFFF' }]}>Enregistrer</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

          {/* ───────── Compte ───────── */}
          <View style={s.card}>
            <SectionTitle s={s} icon="person-circle-outline" title="Compte" subtitle="Session en cours" />

            {!confirmLogout ? (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => setConfirmLogout(true)}
                style={s.row}
                accessibilityRole="button"
              >
                <View style={[s.iconBox, { backgroundColor: 'rgba(211,47,47,0.12)' }]}>
                  <Ionicons name="log-out-outline" size={20} color="#D32F2F" />
                </View>
                <View style={s.rowText}>
                  <Text style={[s.rowTitle, { color: '#D32F2F' }]}>Se déconnecter</Text>
                  <Text style={s.rowDesc}>Fermer la session sur cet appareil</Text>
                </View>
              </TouchableOpacity>
            ) : (
              <View style={{ gap: 12, paddingTop: 6 }}>
                <Text style={s.rowTitle}>Voulez-vous vraiment vous déconnecter ?</Text>
                <View style={s.btnRow}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => setConfirmLogout(false)}
                    disabled={loggingOut}
                    style={[s.btn, s.btnGhost]}
                  >
                    <Text style={[s.btnText, { color: text }]}>Annuler</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={handleLogout}
                    disabled={loggingOut}
                    style={[s.btn, { backgroundColor: '#D32F2F' }, loggingOut && { opacity: 0.7 }]}
                  >
                    {loggingOut ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <Text style={[s.btnText, { color: '#FFFFFF' }]}>Se déconnecter</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

            </View>
            <View style={[s.col, isDesktop && s.colRight]}>
          {/* ───────── Notifications ───────── */}
          <View style={s.card}>
            <SectionTitle s={s} icon="notifications-outline" title="Notifications" subtitle="Choisissez ce que vous souhaitez recevoir" />

            {prefsLoading ? (
              <View style={s.centerBox}>
                <ActivityIndicator color={PRIMARY} />
              </View>
            ) : prefsError || !prefs ? (
              <View style={s.centerBox}>
                <Text style={s.mutedText}>Impossible de charger vos préférences.</Text>
                <TouchableOpacity onPress={loadPrefs} style={s.retryBtn} activeOpacity={0.85}>
                  <Ionicons name="refresh" size={16} color="#FFFFFF" />
                  <Text style={s.retryText}>Réessayer</Text>
                </TouchableOpacity>
              </View>
            ) : (
              NOTIFICATION_ITEMS.map((item, i) => (
                <View key={item.key} style={[s.row, i > 0 && s.rowBorder]}>
                  <View style={s.iconBox}>
                    <Ionicons name={item.icon} size={20} color={PRIMARY} />
                  </View>
                  <View style={s.rowText}>
                    <Text style={s.rowTitle}>{item.label}</Text>
                    <Text style={s.rowDesc} numberOfLines={2}>{item.description}</Text>
                  </View>
                  <Switch
                    value={!!prefs[item.key]}
                    onValueChange={(v) => togglePref(item.key, v)}
                    trackColor={{ false: isDark ? '#444' : '#D1D5DB', true: '#86D3A8' }}
                    thumbColor={prefs[item.key] ? PRIMARY : '#F4F4F5'}
                                    accessibilityLabel={item.label}
                  />
                </View>
              ))
            )}
          </View>

            </View>
          </View>

          <Text style={s.version}>Mada Bien-être • Version 1.0.0</Text>
        </View>
      </ScrollView>
    </View>
  );
};

const SectionTitle = ({ s, icon, title, subtitle }) => (
  <View style={s.sectionHead}>
    <Ionicons name={icon} size={20} color={PRIMARY} />
    <View style={{ flex: 1 }}>
      <Text style={s.sectionTitle}>{title}</Text>
      {!!subtitle && <Text style={s.sectionSub}>{subtitle}</Text>}
    </View>
  </View>
);

const makeStyles = ({ isWide, sidePad, surface, border, text, muted, isDark }) =>
  StyleSheet.create({
    screen: { flex: 1 },
    scroll: {
      paddingVertical: 16,
      paddingHorizontal: sidePad,
      paddingBottom: 48,
    },
    // Pleine largeur (plus de colonne centrée étroite)
    column: { width: '100%', gap: 16 },
    columns: { width: '100%', gap: 16 },
    columnsDesktop: { flexDirection: 'row', alignItems: 'flex-start' },
    col: { width: '100%', gap: 16 },
    colLeft: { flex: 1, minWidth: 0 },
    colRight: { flex: 1.35, minWidth: 0 },

    card: {
      backgroundColor: surface,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: border,
      padding: isWide ? 20 : 16,
    },

    sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
    sectionTitle: { color: text, fontFamily: FONT.bold, fontWeight: '700', fontSize: 18 },
    sectionSub: { color: muted, fontFamily: FONT.regular, fontSize: 13, marginTop: 2 },

    segment: {
      flexDirection: 'row',
      gap: 8,
      backgroundColor: isDark ? '#1A1A1A' : '#F1F5F3',
      borderRadius: 14,
      padding: 4,
    },
    segmentItem: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 11,
      borderRadius: 11,
      ...Platform.select({ web: { cursor: 'pointer' }, default: {} }),
    },
    segmentItemActive: { backgroundColor: PRIMARY },
    segmentText: { color: muted, fontFamily: FONT.bold, fontWeight: '700', fontSize: 14 },

    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      gap: 12,
      ...Platform.select({ web: { cursor: 'pointer' }, default: {} }),
    },
    rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: border },
    iconBox: {
      width: 40,
      height: 40,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(46,139,87,0.12)',
    },
    rowText: { flex: 1 },
    rowTitle: { color: text, fontFamily: FONT.bold, fontWeight: '700', fontSize: 15 },
    rowDesc: { color: muted, fontFamily: FONT.regular, fontSize: 13, marginTop: 2 },

    centerBox: { alignItems: 'center', paddingVertical: 20, gap: 12 },
    mutedText: { color: muted, fontFamily: FONT.regular, fontSize: 14 },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: PRIMARY,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 12,
    },
    retryText: { color: '#FFFFFF', fontFamily: FONT.bold, fontWeight: '700', fontSize: 14 },

    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: 'rgba(211,47,47,0.10)',
      borderRadius: 10,
      padding: 10,
    },
    errorText: { flex: 1, color: '#D32F2F', fontFamily: FONT.regular, fontSize: 13 },

    btnRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
    btn: {
      flex: 1,
      minHeight: 46,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
      ...Platform.select({ web: { cursor: 'pointer' }, default: {} }),
    },
    btnGhost: { borderWidth: 1, borderColor: border, backgroundColor: 'transparent' },
    btnPrimary: { backgroundColor: PRIMARY },
    btnText: { fontFamily: FONT.bold, fontWeight: '700', fontSize: 15 },

    version: { color: muted, fontFamily: FONT.regular, fontSize: 12, textAlign: 'center', marginTop: 4 },
  });

export default AccountSettingsScreen;

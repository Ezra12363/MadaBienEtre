// src/screens/shared/MessengerListScreen.js
// Liste des conversations : photo, nom, dernier message, heure, non lus,
// en ligne, épinglées, archives. Se met à jour en temps réel.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Platform, RefreshControl, StyleSheet, Text, TextInput,
  TouchableOpacity, View,
} from 'react-native';

import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import ChatActionSheet from '../../components/chat/ChatActionSheet';
import Header from '../../components/common/Header';
import ChatAvatar from '../../components/chat/ChatAvatar';
import { getChatPalette } from '../../components/chat/chatTheme';
import { useAuth } from '../../context/AuthContext';
import { useMessenger } from '../../context/MessengerContext';
import { useTheme } from '../../context/ThemeContext';
import aiService from '../../services/aiService';
import messengerService, { buildFileUrl } from '../../services/messengerService';
import { formatListTime, resolvePhotoUrl } from '../../utils/chatUi';
import { isAdminUser } from '../../utils/messengerUtils';
import { typography } from '../../theme';

// Couleurs des icônes de l'en-tête « Discussions »
const ICON_COLORS = {
  search: '#16A34A',
  call: '#2563EB',
  admin: '#7C3AED',
  archive: '#F59E0B',
};

const MessengerListScreen = ({ navigation }) => {
  const { colors: themeColors, isDark } = useTheme();
  const palette = useMemo(() => getChatPalette(themeColors, isDark), [themeColors, isDark]);
  const { token, user } = useAuth();
  const { subscribe, presence, connected } = useMessenger();
  const _insets = useSafeAreaInsets();

  const [items, setItems] = useState([]);
  const [archived, setArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState(null);

  const load = useCallback(async (pull = false) => {
    if (pull) setRefreshing(true);
    // Les discussions avec l'assistant IA (type « ai ») sont des conversations
    // de la messagerie : elles arrivent dans la même liste.
    const res = await messengerService.conversations(archived);
    if (res.success) {
      setItems(res.data);
      setError(null);
    } else setError(res.error);
    setLoading(false);
    setRefreshing(false);
  }, [archived]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  useEffect(() => navigation?.addListener?.('focus', () => load()), [navigation, load]);
  useEffect(() => { if (connected) load(); }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => subscribe((ev) => {
    if (['message_new', 'message_updated', 'message_deleted', 'conversation_updated', 'conversation_removed', 'receipt'].includes(ev.type)) load();
  }), [subscribe, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((c) => (c.title || '').toLowerCase().includes(q)) : items;
  }, [items, query]);

  // Retour : écran précédent, sinon premier onglet (ex. Accueil)
  const goBack = () => {
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
      return;
    }
    const tabs = navigation?.getParent?.();
    const first = tabs?.getState?.()?.routeNames?.[0];
    if (first) tabs.navigate(first);
  };

  const open = (c) => (c.type === 'ai'
    ? navigation.navigate('AIChat', { conversationId: c.id, title: c.title })
    : navigation.navigate('MessengerChat', { conversationId: c.id, title: c.title }));

  const setting = async (c, patch) => {
    await messengerService.settings(c.id, patch);
    load();
  };

  const removeAI = async (c) => {
    await aiService.deleteAIConversation(c.id);
    load();
  };

  const renderAIItem = (c) => {
    const last = c.last_message;
    return (
      <TouchableOpacity
        style={[styles.row, { backgroundColor: palette.surface, borderColor: palette.border }]}
        onPress={() => open(c)} onLongPress={() => setMenuFor(c)} activeOpacity={0.8}
      >
        <View style={[styles.aiAvatar, { backgroundColor: palette.primary }]}>
          <Ionicons name="sparkles" size={24} color="#fff" />
        </View>
        <View style={{ flex: 1 }}>
          <View style={styles.line}>
            <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.name, { color: palette.text }]} numberOfLines={1}>
              {c.title}
              <Text style={{ fontFamily: typography.fontFamily.regular, color: palette.primary, fontWeight: '600', fontSize: 12 }}>{'  ·  Assistant IA'}</Text>
            </Text>
            {c.is_pinned && <Ionicons name="pin" size={13} color={palette.textSecondary} />}
            <Text style={{ fontFamily: typography.fontFamily.regular, color: palette.textSecondary, fontSize: 12 }}>{formatListTime(c.last_message_at)}</Text>
          </View>
          <View style={styles.line}>
            <Text style={{ fontFamily: typography.fontFamily.regular, flex: 1, color: palette.textSecondary }} numberOfLines={1}>
              {last ? `${last.message_type === 'ai' ? 'IA : ' : 'Vous : '}${last.preview}` : 'Aucun message'}
            </Text>
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const renderItem = ({ item: c }) => {
    if (c.type === 'ai') return renderAIItem(c);
    const last = c.last_message;
    const online = c.peer ? (presence[c.peer.id]?.is_online ?? c.peer.is_online) : false;
    const pair = c.type === 'direct' || c.type === 'booking';
    const photo = pair ? resolvePhotoUrl(c.photo) : buildFileUrl(c.photo, token);
    const mine = last?.sender_id === user?.id;
    const prefix = !pair && last && last.message_type !== 'system'
      ? `${mine ? 'Vous' : (last.sender_name || '').split(' ')[0]} : ` : (mine ? 'Vous : ' : '');
    return (
      <TouchableOpacity
        style={[styles.row, { backgroundColor: palette.surface, borderColor: palette.border }]}
        onPress={() => open(c)} onLongPress={() => setMenuFor(c)} activeOpacity={0.8}
      >
        <View>
          <ChatAvatar uri={photo} name={c.title} size={52} palette={palette} />
          {online && <View style={[styles.dot, { backgroundColor: palette.online, borderColor: palette.surface }]} />}
          {!pair && (
            <View style={[styles.badgeType, { backgroundColor: palette.primary }]}>
              <Ionicons name={c.type === 'announcement' ? 'megaphone' : 'people'} size={10} color="#fff" />
            </View>
          )}
        </View>
        <View style={{ flex: 1 }}>
          <View style={styles.line}>
            <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.name, { color: palette.text }]} numberOfLines={1}>{c.title}{c.booking_id ? <Text style={{ fontFamily: typography.fontFamily.regular, color: palette.textSecondary, fontWeight: '400', fontSize: 12 }}>{`  ·  Réservation #${c.booking_id}`}</Text> : null}</Text>
            {c.is_muted && <Ionicons name="notifications-off" size={13} color={palette.textSecondary} />}
            {c.is_pinned && <Ionicons name="pin" size={13} color={palette.textSecondary} />}
            <Text style={{ fontFamily: typography.fontFamily.regular, color: c.unread_count ? palette.primary : palette.textSecondary, fontSize: 12 }}>{formatListTime(c.last_message_at)}</Text>
          </View>
          <View style={styles.line}>
            <Text
              style={{ fontFamily: typography.fontFamily.regular, flex: 1, color: c.unread_count ? palette.text : palette.textSecondary, fontWeight: c.unread_count ? '600' : '400', fontStyle: last?.deleted ? 'italic' : 'normal' }}
              numberOfLines={1}
            >
              {last ? `${prefix}${last.preview}` : 'Aucun message'}
            </Text>
            {c.unread_count > 0 && (
              <View style={[styles.unread, { backgroundColor: c.is_muted ? palette.textSecondary : palette.primary }]}>
                <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.unreadTxt]}>{c.unread_count > 99 ? '99+' : c.unread_count}</Text>
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: palette.screenBg }]}>
      <Header title={archived ? 'Archives' : 'Messages'} showBack onBackPress={goBack} />
      <View style={styles.top}>
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.h1, { color: palette.text }]} numberOfLines={1}>{archived ? 'Archives' : 'Discussions'}</Text>
        <View style={styles.actions}>
          <TouchableOpacity style={[styles.hBtn, { backgroundColor: `${ICON_COLORS.search}1A` }]} onPress={() => navigation.navigate('MessengerSearch')} accessibilityLabel="Rechercher">
            <Ionicons name="search" size={20} color={ICON_COLORS.search} />
          </TouchableOpacity>
          <TouchableOpacity style={[styles.hBtn, { backgroundColor: `${ICON_COLORS.call}1A` }]} onPress={() => navigation.navigate('CallHistory')} accessibilityLabel="Appels">
            <Ionicons name="call" size={20} color={ICON_COLORS.call} />
          </TouchableOpacity>
          {isAdminUser(user) && (
            <TouchableOpacity style={[styles.hBtn, { backgroundColor: `${ICON_COLORS.admin}1A` }]} onPress={() => navigation.navigate('MessengerAdmin')} accessibilityLabel="Modération">
              <Ionicons name="shield-checkmark" size={20} color={ICON_COLORS.admin} />
            </TouchableOpacity>
          )}
          <TouchableOpacity style={[styles.hBtn, { backgroundColor: `${ICON_COLORS.archive}1A` }]} onPress={() => setArchived((a) => !a)} accessibilityLabel="Archives">
            <Ionicons name={archived ? 'chatbubbles' : 'archive'} size={20} color={ICON_COLORS.archive} />
          </TouchableOpacity>
        </View>
      </View>

      <View style={[styles.search, { backgroundColor: palette.inputBg, borderColor: palette.inputBorder }]}>
        <Ionicons name="search" size={18} color={palette.textSecondary} />
        <TextInput
          value={query} onChangeText={setQuery} placeholder="Rechercher une conversation" placeholderTextColor={palette.placeholder}
          style={[{ fontFamily: typography.fontFamily.regular }, styles.searchInput, { color: palette.inputText }, Platform.OS === 'web' && { outlineStyle: 'none' }]}
        />
      </View>

      {!!user?.id && !connected && (
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.offline, { color: palette.warning }]}>Connexion en cours… les messages arriveront dès le retour du réseau.</Text>
      )}

      {loading ? <ActivityIndicator color={palette.primary} size="large" style={{ marginTop: 40 }} /> : (
        <FlatList
          data={filtered} keyExtractor={(c) => `${c.type === 'ai' ? 'ai' : 'c'}-${c.id}`} renderItem={renderItem}
          contentContainerStyle={{ padding: 12, gap: 8, paddingBottom: 100 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={palette.primary} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="chatbubbles-outline" size={56} color={palette.textSecondary} />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, { color: palette.textSecondary, textAlign: 'center', marginTop: 10 }]}>
                {error || (archived ? 'Aucune conversation archivée.' : 'Aucune conversation. Touchez ✎ pour écrire.')}
              </Text>
            </View>
          }
        />
      )}

      {!archived && (
        <TouchableOpacity
          style={[styles.fab, { backgroundColor: palette.primary }]} onPress={() => navigation.navigate('MessengerNew')}
          accessibilityLabel="Nouvelle conversation"
        >
          <Ionicons name="create" size={26} color="#fff" />
        </TouchableOpacity>
      )}

      <ChatActionSheet
        visible={!!menuFor} title={menuFor?.title} palette={palette} onClose={() => setMenuFor(null)}
        actions={menuFor ? [
          { key: 'pin', label: menuFor.is_pinned ? 'Désépingler' : 'Épingler', icon: 'pin', onPress: () => setting(menuFor, { is_pinned: !menuFor.is_pinned }) },
          ...(menuFor.type === 'ai' ? [] : [{ key: 'mute', label: menuFor.is_muted ? 'Réactiver les notifications' : 'Mettre en sourdine', icon: 'notifications-off', onPress: () => setting(menuFor, { is_muted: !menuFor.is_muted }) }]),
          { key: 'archive', label: menuFor.is_archived ? 'Désarchiver' : 'Archiver', icon: 'archive-outline', onPress: () => setting(menuFor, { is_archived: !menuFor.is_archived }) },
          ...(menuFor.type === 'ai' ? [{ key: 'delete', label: 'Supprimer la discussion', icon: 'trash-outline', onPress: () => removeAI(menuFor) }] : []),
        ] : []}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6, gap: 8 },
  h1: { flex: 1, fontSize: 20, fontWeight: '700', fontFamily: typography?.fontFamily?.bold },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  hBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginTop: 4, paddingHorizontal: 12, height: 42, borderRadius: 21, borderWidth: 1 },
  searchInput: { fontFamily: typography.fontFamily.regular, flex: 1, fontSize: 15 },
  offline: { fontFamily: typography.fontFamily.regular, textAlign: 'center', fontSize: 12, marginTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6, marginVertical: 1 },
  name: { fontFamily: typography.fontFamily.bold, flex: 1, fontSize: 16, fontWeight: '700' },
  aiAvatar: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', right: 0, bottom: 0, width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  badgeType: { position: 'absolute', right: -2, bottom: -2, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  unread: { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  unreadTxt: { fontFamily: typography.fontFamily.bold, color: '#fff', fontSize: 12, fontWeight: '700' },
  empty: { alignItems: 'center', marginTop: 80, paddingHorizontal: 30 },
  fab: { position: 'absolute', right: 20, bottom: 24, width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', elevation: 6, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 3 } },
});

export default MessengerListScreen;

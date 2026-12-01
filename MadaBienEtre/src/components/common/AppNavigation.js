// src/components/common/AppNavigation.js
//
// Fusionne le header et la barre d'onglets EN UNE SEULE barre de
// navigation en haut, mais UNIQUEMENT sur le web large (>= 900px).
//
//   - Web large   : TopNavBar (logo + "Mada Bien-être" + menu complet
//                   horizontal + profil) tout en haut. AppHeader et
//                   BottomTabBar ne s'affichent plus (ils publient
//                   leurs infos utiles via le "pont" ci-dessous puis
//                   se désactivent).
//   - Web étroit  : comportement identique au mobile (AppHeader en
//                   haut par écran + BottomTabBar en bas).
//   - Android/iOS : STRICTEMENT INCHANGÉ — AppHeader par écran en
//                   haut, BottomTabBar en bas.
//
// Architecture : le Tab.Navigator est la seule source qui connaît
// `state` / `descriptors` / `navigation` (via la prop `tabBar`).
// `TabBarConnector` (branché sur `tabBar`) publie ces informations
// dans un contexte ("pont"), que `TopNavBar` — rendu comme un frère
// normal au-dessus du Tab.Navigator, en flux CSS classique, sans
// aucun positionnement absolu — vient lire pour dessiner le menu.
// Ce choix évite tout risque de chevauchement (contrairement à un
// positionnement absolu + marge).
//
// Utilisation dans un navigator :
//
//   import {
//     NavBridgeProvider,
//     TabBarConnector,
//     TopNavBar,
//   } from '../components/common/AppNavigation';
//
//   <NavBridgeProvider>
//     <SafeAreaView style={styles.container}>
//       <StatusBar .../>
//       <TopNavBar brandLabel="Mada Bien-être" />
//       <Tab.Navigator
//         tabBar={(props) => (
//           <TabBarConnector
//             {...props}
//             visible={tabBarVisible}
//             getIcon={getTabIcon}
//             getLabel={getTabLabel}
//           />
//         )}
//       >
//         ...
//       </Tab.Navigator>
//     </SafeAreaView>
//   </NavBridgeProvider>

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { Ionicons } from '@expo/vector-icons';

import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import useChatUnread from '../../hooks/useChatUnread';
import { useMessenger } from '../../context/MessengerContext';
import { colors, typography, spacing } from '../../theme';

import BottomTabBar from './BottomTabBar';
import LiveShareChip from './LiveShareChip';
import CountBadge from './CountBadge';
import { getDisplayName } from '../../utils/userName';

// ============================================================
// SEUIL RESPONSIVE
// ============================================================

export const TOPNAV_BREAKPOINT = 900;

// IMPORTANT — pourquoi ce hook ne se contente pas de useWindowDimensions() :
// Sur certains environnements web (preview en iframe, certains navigateurs
// mobiles en mode "desktop site", etc.), useWindowDimensions() ne se met
// PAS toujours à jour de façon fiable lors d'un redimensionnement de la
// fenêtre : `width` reste bloqué sur la valeur mesurée au premier montage,
// donc `isMerged` ne change jamais après coup (le header garde son état
// initial même si on agrandit/rétrécit la fenêtre ensuite).
//
// On ajoute donc, UNIQUEMENT sur web, un `addEventListener('resize', ...)`
// manuel sur `window` qui force un recalcul via un state local. Sur
// natif (Android/iOS), ce code ne s'exécute jamais (`window` n'existe
// pas / Platform.OS !== 'web'), donc AUCUN changement de comportement
// pour le mobile.
const getWebWidth = () =>
  typeof window !== 'undefined' && typeof window.innerWidth === 'number'
    ? window.innerWidth
    : 0;

export const useTopNavLayout = () => {
  const { width: rnWidth } = useWindowDimensions();
  const [webWidth, setWebWidth] = useState(() => getWebWidth());

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return undefined;
    }

    // Recalage immédiat au montage (au cas où la valeur initiale de
    // useState aurait été prise avant que `window` soit pleinement prêt).
    setWebWidth(getWebWidth());

    const handleResize = () => {
      setWebWidth(getWebWidth());
    };

    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Sur web, `webWidth` (mis à jour en direct par le listener resize
  // ci-dessus) est la source de vérité : il reflète toujours la largeur
  // ACTUELLE de la fenêtre, qu'elle grandisse ou rétrécisse. `rnWidth`
  // ne sert que de repli tant que `webWidth` n'a pas encore été mesuré
  // (tout premier rendu, avant l'exécution du useEffect).
  const effectiveWidth =
    Platform.OS === 'web' ? webWidth || rnWidth : rnWidth;

  const isMerged = Platform.OS === 'web' && effectiveWidth >= TOPNAV_BREAKPOINT;
  return { isMerged };
};

// ============================================================
// CONTEXTE "PONT"
// ============================================================

const NavBridgeContext = createContext(null);

export const NavBridgeProvider = ({ children }) => {
  const [tabData, setTabDataState] = useState(null);
  const [pageContext, setPageContextState] = useState(null);

  // IMPORTANT — anti "Maximum update depth exceeded" :
  // Ces deux setters comparent l'ancienne et la nouvelle valeur avant
  // de déclencher un re-render. Sans ça, un objet littéral tout neuf
  // ({...}) est créé à chaque appel (même avec un contenu identique),
  // ce qui change la référence de `tabData`/`pageContext`, donc de
  // `value` (useMemo ci-dessous), donc de `bridge` reçu par les
  // consommateurs (TabBarConnector, AppHeader...) — qui rappellent
  // alors le setter dans leur useEffect, et ainsi de suite à l'infini.
  const setTabData = useCallback((data) => {
    setTabDataState((prev) => {
      if (
        prev &&
        prev.state === data.state &&
        prev.descriptors === data.descriptors &&
        prev.navigation === data.navigation &&
        prev.getIcon === data.getIcon &&
        prev.getLabel === data.getLabel
      ) {
        return prev;
      }
      return data;
    });
  }, []);

  const setPageContext = useCallback((data) => {
    setPageContextState((prev) => {
      // `null` = l'écran qui avait publié son titre/retour dans la
      // sous-barre n'est plus affiché : on vide la sous-barre.
      if (!data) {
        return prev === null ? prev : null;
      }

      if (
        prev &&
        prev.title === data.title &&
        prev.subtitle === data.subtitle &&
        prev.showBack === data.showBack &&
        prev.onBack === data.onBack
      ) {
        return prev;
      }
      return data;
    });
  }, []);

  const value = useMemo(
    () => ({ tabData, setTabData, pageContext, setPageContext }),
    [tabData, pageContext, setTabData, setPageContext]
  );

  return (
    <NavBridgeContext.Provider value={value}>
      {children}
    </NavBridgeContext.Provider>
  );
};

// Hook "sûr" : renvoie null hors d'un NavBridgeProvider (écrans
// Auth, écrans racine type Chat/Payment) au lieu de lever une erreur.
export const useNavBridge = () => useContext(NavBridgeContext);

// ============================================================
// TAB BAR CONNECTOR — passé en tant que `tabBar` du Tab.Navigator
// ============================================================

export const TabBarConnector = ({
  state,
  descriptors,
  navigation,
  visible = true,
  getIcon,
  getLabel,
}) => {
  const { isMerged } = useTopNavLayout();
  const bridge = useNavBridge();

  // On extrait le setter (référence stable, garantie par useCallback
  // dans NavBridgeProvider) plutôt que de dépendre de `bridge` lui-même,
  // qui change de référence à chaque mise à jour du "pont".
  const setTabData = bridge?.setTabData;

  useEffect(() => {
    if (isMerged && setTabData) {
      setTabData({ state, descriptors, navigation, getIcon, getLabel });
    }
  }, [isMerged, setTabData, state, descriptors, navigation, getIcon, getLabel]);

  if (isMerged) {
    // Le menu est affiché dans TopNavBar : pas de barre du bas.
    return null;
  }

  return (
    <BottomTabBar
      state={state}
      descriptors={descriptors}
      navigation={navigation}
      visible={visible}
      getIcon={getIcon}
      getLabel={getLabel}
    />
  );
};

// ============================================================
// LABEL DE RÔLE (affiché sous le nom, dans le profil)
// ============================================================

const roleLabel = (role) => {
  switch (role) {
    case 'THERAPIST':
      return 'Thérapeute';
    case 'ADMIN':
      return 'Administrateur';
    default:
      return 'Client';
  }
};

// ============================================================
// NOTIFICATIONS / MESSAGES — chaque rôle a son propre écran.
// Le bouton ne s'affiche que si une cible existe pour le rôle
// courant (ex : ADMIN n'a pas de messagerie dédiée pour l'instant).
//
// IMPORTANT — pourquoi un objet { tab, screen } et pas juste un
// nom de route :
// `TherapistNotifications` (et `Notifications` côté client) ne
// sont PAS des écrans du Tab.Navigator ni des écrans racine : ce
// sont des écrans imbriqués DANS le Stack propre à un onglet
// (ex: DashboardStack, monté sous l'onglet "Tableau de bord").
// Un simple `navigation.navigate('TherapistNotifications')`
// appelé depuis la navigation du Tab.Navigator ne descend PAS
// dans cette pile imbriquée (il ne fait que remonter vers les
// navigateurs parents) : le bouton semblait "ne rien faire".
// La syntaxe `navigate(nomOnglet, { screen: nomEcran })` est la
// façon correcte de cibler un écran niché dans un onglet précis,
// quel que soit l'onglet actuellement affiché.
const NOTIFICATIONS_TARGET_BY_ROLE = {
  THERAPIST: { tab: 'Tableau de bord', screen: 'TherapistNotifications' },
  // Côté client, "Notifications" est dupliqué dans la pile de
  // CHAQUE onglet : on peut donc viser l'onglet actuellement actif.
  CLIENT: { screen: 'Notifications' },
  ADMIN: { tab: 'Tableau de bord', screen: 'AdminNotifications' },
};

// `TherapistChat` (écran racine, hors des onglets) et `Messages`
// (onglet direct du Tab.Navigator) sont eux directement joignables
// par un simple nom de route : pas besoin de la syntaxe imbriquée.
// ✨ Assistant IA & Chatbot — un écran par rôle, dans la pile d'un onglet.
const AI_TARGET_BY_ROLE = {
  CLIENT: { tab: 'Accueil', screen: 'AIRecommendation' },
  THERAPIST: { tab: 'Tableau de bord', screen: 'AIAssistant' },
  ADMIN: { tab: 'Tableau de bord', screen: 'AIInsights' },
};

// `list` = écran liste DANS la pile de l'onglet Messages (le nom diffère
// selon le rôle). Naviguer vers { screen: list } ramène à la liste même si
// une conversation est déjà ouverte (sinon le bouton « ne fait rien »).
const MESSAGES_ROUTE_BY_ROLE = {
  THERAPIST: { tab: 'Messages', list: 'MessengerList' },
  CLIENT: { tab: 'Messages', list: 'ChatList' },
  ADMIN: { tab: 'Messages', list: 'MessengerList' },
};

// ============================================================
// TOP NAV BAR — logo + menu complet + profil (web large uniquement)
// ============================================================

export const TopNavBar = ({
  brandLabel = 'Mada Bien-être',
  // Permet à un écran/navigator de fournir son propre compteur de
  // messages non lus s'il en a un (aucun contexte "messages" commun
  // n'existe pour l'instant). Les notifications, elles, viennent
  // toujours de NotificationContext (source unique de vérité).
  messagesUnreadCount = 0,
}) => {
  const { isMerged } = useTopNavLayout();
  const bridge = useNavBridge();
  const { colors: themeColors, isDark } = useTheme();
  const { user, logout } = useAuth();
  const { unreadCount: notificationsUnreadCount } = useNotifications();
  // Badge « messages non lus » (GET /chat/unread + temps réel)
  const { unreadCount: chatUnreadCount } = useChatUnread();
  const { unreadTotal: messengerUnread } = useMessenger();
  const messagesBadge = Math.max(messagesUnreadCount || 0, chatUnreadCount || 0, messengerUnread || 0);
  const [profileOpen, setProfileOpen] = useState(false);

  // Nom / email / rôle à côté de la photo : seulement si la barre est
  // assez large (sinon le menu serait écrasé).
  const { width: screenWidth } = useWindowDimensions();
  const showProfileInfo = screenWidth >= 1150;

  if (!isMerged || !bridge || !bridge.tabData) {
    return null;
  }

  const { state, descriptors, navigation, getLabel } = bridge.tabData;
  const pageContext = bridge.pageContext;

  const hasProfileRoute = state.routes.some((r) => r.name === 'Profil');

  // Route de destination propre au rôle connecté : un thérapeute
  // ouvre SES notifications/messages, un client les SIENS, etc.
  const notificationsTarget = NOTIFICATIONS_TARGET_BY_ROLE[user?.role];
  const messagesRoute = MESSAGES_ROUTE_BY_ROLE[user?.role];

  const aiTarget = AI_TARGET_BY_ROLE[user?.role];

  const openAI = () => {
    if (!aiTarget) {
      return;
    }

    navigation.navigate(aiTarget.tab, { screen: aiTarget.screen });
  };

  const openNotifications = () => {
    if (!notificationsTarget) {
      return;
    }

    // `tab` fixe (thérapeute) ou onglet actuellement actif (client,
    // où l'écran est dupliqué dans chaque onglet).
    const targetTab = notificationsTarget.tab || state.routes[state.index]?.name;

    if (!targetTab) {
      return;
    }

    navigation.navigate(targetTab, { screen: notificationsTarget.screen });
  };

  const openMessages = () => {
    if (!messagesRoute) {
      return;
    }

    try {
      navigation.navigate(messagesRoute.tab, { screen: messagesRoute.list });
    } catch (_e) {
      try {
        navigation.navigate(messagesRoute.tab);
      } catch (_e2) { /* no-op */ }
    }
  };

  // `profile_image` = champ réel utilisé par ProfileScreen.js pour la
  // vraie photo de l'utilisateur. Les autres clés sont conservées en
  // repli, au cas où une autre partie de l'app les utiliserait encore.
  const avatarSource =
    user?.profile_image ||
    user?.avatarUrl ||
    user?.avatar ||
    user?.photo ||
    user?.photoUrl ||
    null;

  const initial = (getDisplayName(user) || 'U').charAt(0).toUpperCase();

  return (
    <View style={styles.wrap}>
      {/* -------------------------------------------------- */}
      {/* BARRE PRINCIPALE */}
      {/* -------------------------------------------------- */}

      <View
        style={[
          styles.mainBar,
          { backgroundColor: PRIMARY, borderBottomColor: PRIMARY_DARK },
        ]}
      >
        {/* ================================================== */}
        {/* GAUCHE — LOGO + NOM DE L'APPLICATION               */}
        {/* ================================================== */}
        <View style={styles.brandLeft}>
          <View style={styles.logoBox}>
            <Image
              source={require('../../../assets/logo.png')}
              style={styles.logo}
              resizeMode="contain"
            />
          </View>

          <View style={styles.brandTextWrap}>
            <Text numberOfLines={1} style={[{ fontFamily: typography.fontFamily.regular }, styles.brandText]}>
              {brandLabel}
            </Text>
            <Text numberOfLines={1} style={[{ fontFamily: typography.fontFamily.regular }, styles.brandSubtitle]}>
              Bien-être &amp; massages
            </Text>
          </View>
        </View>

        {/* ================================================== */}
        {/* CENTRE / DROITE — TOUS LES MENUS                   */}
        {/* ================================================== */}
        <View style={styles.menuArea}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.menuScroll}
            contentContainerStyle={styles.menuScrollContent}
          >
            {state.routes.map((route, index) => {
              const { options } = descriptors[route.key];
              const focused = state.index === index;

              const label = getLabel
                ? getLabel(route.name)
                : options.tabBarLabel ?? route.name;

              const onPress = () => {
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });

                if (!focused && !event.defaultPrevented) {
                  navigation.navigate(route.name);
                }
              };

              return (
                <Pressable
                  key={route.key}
                  onPress={onPress}
                  accessibilityRole="button"
                  accessibilityState={focused ? { selected: true } : {}}
                  style={({ hovered }) => [
                    styles.menuItem,
                    focused && styles.menuItemActive,
                    !focused && hovered && styles.menuItemHovered,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[{ fontFamily: typography.fontFamily.regular }, 
                      styles.menuItemLabel,
                      focused && styles.menuItemLabelActive,
                    ]}
                  >
                    {label}
                  </Text>

                  {focused && <View style={styles.menuItemUnderline} />}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* ================================================== */}
        {/* DROITE — MESSAGE + NOTIFICATION + PROFIL            */}
        {/* ================================================== */}
        <View style={styles.rightNav}>
          <View style={styles.headerActions}>
            {/* ✅ Signal « partage de position en direct » (client + thérapeute) */}
            <LiveShareChip
              navigation={navigation}
              variant="onDark"
              style={styles.liveChipTopNav}
            />

            {aiTarget && (
              <Pressable
                onPress={openAI}
                accessibilityRole="button"
                accessibilityLabel="Ouvrir l'assistant IA"
                style={({ hovered }) => [
                  styles.headerActionButton,
                  hovered && styles.headerActionButtonHovered,
                ]}
              >
                <Ionicons name="sparkles" size={21} color="#FFFFFF" />
              </Pressable>
            )}

            {messagesRoute && (
              <Pressable
                onPress={openMessages}
                accessibilityRole="button"
                accessibilityLabel="Ouvrir les messages"
                style={({ hovered }) => [
                  styles.headerActionButton,
                  hovered && styles.headerActionButtonHovered,
                ]}
              >
                {/* Badge ancré à l'ICÔNE (comme la cloche) : toujours collé à l'icône message */}
                <View style={styles.bellIconWrap}>
                  <Ionicons
                    name={
                      messagesBadge > 0
                        ? 'chatbubble-ellipses'
                        : 'chatbubble-ellipses-outline'
                    }
                    size={21}
                    color="#FFFFFF"
                  />

                  <CountBadge count={messagesBadge} borderColor={PRIMARY} />
                </View>
              </Pressable>
            )}

            {notificationsTarget && (
              <Pressable
                onPress={openNotifications}
                accessibilityRole="button"
                accessibilityLabel="Ouvrir les notifications"
                style={({ hovered }) => [
                  styles.headerActionButton,
                  hovered && styles.headerActionButtonHovered,
                ]}
              >
                {/* Le badge est ancré à l'ICÔNE (et non au bouton 42x42)
                    pour rester collé à la cloche sur Android. */}
                <View style={styles.bellIconWrap}>
                  <Ionicons
                    name={
                      notificationsUnreadCount > 0
                        ? 'notifications'
                        : 'notifications-outline'
                    }
                    size={21}
                    color="#FFFFFF"
                  />

                  <CountBadge count={notificationsUnreadCount} borderColor={PRIMARY} />
                </View>
              </Pressable>
            )}
          </View>

          {/* Menu utilisateur : photo de profil dans un cercle blanc */}
          <View style={styles.profileWrap}>
            <Pressable
              onPress={() => setProfileOpen((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel="Ouvrir le menu utilisateur"
              style={({ hovered }) => [
                styles.profileButton,
                hovered && styles.profileButtonHovered,
              ]}
            >
              <View style={styles.profileCircle}>
                {avatarSource ? (
                  <Image
                    source={{ uri: avatarSource }}
                    style={styles.profileCircleImage}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={styles.profileCircleFallback}>
                    <Ionicons
                      name="person"
                      size={25}
                      color={PRIMARY}
                    />
                  </View>
                )}

                <View style={styles.profileOnlineDot} />
              </View>

              {showProfileInfo && (
                <View style={styles.profileInfo}>
                  <Text
                    numberOfLines={1}
                    style={[{ fontFamily: typography.fontFamily.bold }, styles.profileInfoName]}
                  >
                    {getDisplayName(user) || 'Utilisateur'}
                  </Text>

                  {!!user?.email && (
                    <Text
                      numberOfLines={1}
                      style={[{ fontFamily: typography.fontFamily.regular }, styles.profileInfoEmail]}
                    >
                      {user.email}
                    </Text>
                  )}

                  <Text
                    numberOfLines={1}
                    style={[{ fontFamily: typography.fontFamily.medium }, styles.profileInfoRole]}
                  >
                    {roleLabel(user?.role)}
                  </Text>
                </View>
              )}
            </Pressable>

            {profileOpen && (
              <>
                <Pressable
                  style={styles.dropdownBackdrop}
                  onPress={() => setProfileOpen(false)}
                />

                <View
                  style={[
                    styles.dropdown,
                    {
                      backgroundColor: themeColors.surface,
                      borderColor:
                        themeColors.border ||
                        (isDark
                          ? 'rgba(255,255,255,0.1)'
                          : '#E7E9EF'),
                    },
                  ]}
                >
                  <View style={styles.profileDropdownHeader}>
                    <View style={styles.dropdownAvatar}>
                      {avatarSource ? (
                        <Image
                          source={{ uri: avatarSource }}
                          style={styles.avatarImage}
                          resizeMode="cover"
                        />
                      ) : (
                        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.avatarInitial]}>
                          {initial}
                        </Text>
                      )}
                    </View>

                    <View style={styles.profileDropdownTexts}>
                      <Text
                        numberOfLines={1}
                        style={[{ fontFamily: typography.fontFamily.regular }, 
                          styles.profileDropdownName,
                          { color: themeColors.text },
                        ]}
                      >
                        {getDisplayName(user) || 'Utilisateur'}
                      </Text>

                      {!!user?.email && (
                        <Text
                          numberOfLines={1}
                          style={[{ fontFamily: typography.fontFamily.regular }, 
                            styles.profileDropdownEmail,
                            {
                              color:
                                themeColors.textSecondary ||
                                (isDark ? '#AEB7C6' : '#6B7280'),
                            },
                          ]}
                        >
                          {user.email}
                        </Text>
                      )}

                      <Text
                        numberOfLines={1}
                        style={[{ fontFamily: typography.fontFamily.regular }, 
                          styles.profileDropdownRole,
                          {
                            color:
                              themeColors.textSecondary ||
                              (isDark ? '#AEB7C6' : '#6B7280'),
                          },
                        ]}
                      >
                        {roleLabel(user?.role)}
                      </Text>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.dropdownDivider,
                      {
                        backgroundColor:
                          themeColors.border ||
                          (isDark
                            ? 'rgba(255,255,255,0.1)'
                            : '#E7E9EF'),
                      },
                    ]}
                  />

                  {hasProfileRoute && (
                    <Pressable
                      style={({ hovered }) => [
                        styles.dropdownItem,
                        hovered && styles.dropdownItemHovered,
                      ]}
                      onPress={() => {
                        setProfileOpen(false);
                        navigation.navigate('Profil');
                      }}
                    >
                      <View style={styles.dropdownIconBox}>
                        <Ionicons
                          name="person-outline"
                          size={17}
                          color={PRIMARY}
                        />
                      </View>

                      <Text
                        style={[{ fontFamily: typography.fontFamily.regular }, 
                          styles.dropdownLabel,
                          { color: themeColors.text },
                        ]}
                      >
                        Mon profil
                      </Text>
                    </Pressable>
                  )}

                  <Pressable
                    style={({ hovered }) => [
                      styles.dropdownItem,
                      hovered && styles.dropdownItemHovered,
                    ]}
                    onPress={() => {
                      setProfileOpen(false);
                      logout?.();
                    }}
                  >
                    <View style={styles.dropdownIconBoxLogout}>
                      <Ionicons
                        name="log-out-outline"
                        size={17}
                        color="#E74C3C"
                      />
                    </View>

                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.dropdownLabel,
                        { color: '#E74C3C' },
                      ]}
                    >
                      Déconnexion
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </View>

      {/* -------------------------------------------------- */}
      {/* SOUS-BARRE CONTEXTUELLE (retour + titre d'écran) */}
      {/* -------------------------------------------------- */}

      {pageContext?.showBack && (
        <View
          style={[
            styles.subBar,
            {
              backgroundColor: themeColors.surface,
              borderBottomColor:
                themeColors.border ||
                (isDark ? 'rgba(255,255,255,0.08)' : '#E7E9EF'),
            },
          ]}
        >
          <Pressable
            onPress={pageContext.onBack}
            style={styles.subBarBack}
            accessibilityRole="button"
            accessibilityLabel="Retour"
          >
            <Ionicons name="arrow-back" size={18} color={themeColors.text} />
          </Pressable>

          {pageContext.title ? (
            <Text
              numberOfLines={1}
              style={[{ fontFamily: typography.fontFamily.regular }, styles.subBarTitle, { color: themeColors.text }]}
            >
              {pageContext.title}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
};

// ============================================================
// STYLES
// ============================================================

// TopNavBar ne s'affiche QUE sur le web large (voir useTopNavLayout :
// isMerged = Platform.OS === 'web' && width >= TOPNAV_BREAKPOINT).
// Couleurs de marque (thème vert) — mêmes que AppHeader.js (dupliquées
// ici pour éviter un import circulaire AppHeader <-> AppNavigation).
const PRIMARY = '#0B633C';
const PRIMARY_DARK = '#0B633C';
const PRIMARY_SOFT = '#EAF7F0';

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    zIndex: 50,
    ...Platform.select({
      web: { position: 'sticky', top: 0 },
      default: {},
    }),
  },

  // ---------- barre principale ----------
  mainBar: {
    width: '100%',
    minHeight: 74,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: PRIMARY,
    borderBottomWidth: 1,
    borderBottomColor: PRIMARY_DARK,
    paddingHorizontal: 22,
    gap: 10,
    ...Platform.select({
      web: {
        boxShadow: '0px 3px 18px rgba(0,0,0,0.14)',
      },
      default: {
        elevation: 8,
      },
    }),
  },

  // ---------- logo + marque à gauche ----------
  brandLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 0,
    minWidth: 215,
    maxWidth: 255,
  },

  logoBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    flexShrink: 0,
    ...Platform.select({
      web: {
        boxShadow: '0px 2px 7px rgba(0,0,0,0.14)',
      },
      default: {
        elevation: 3,
      },
    }),
  },

  logo: {
    width: 34,
    height: 34,
  },

  brandTextWrap: {
    minWidth: 0,
    maxWidth: 175,
    justifyContent: 'center',
  },

  brandText: {
    color: '#FFFFFF',
    fontSize: 17,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  brandSubtitle: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: 9.5,
    lineHeight: 13,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
    marginTop: 1,
  },

  // ---------- zone menus ----------
  menuArea: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    justifyContent: 'center',
  },

  menuScroll: {
    width: '100%',
    maxWidth: '100%',
    flexGrow: 1,
  },

  // Menu en "pilules" sur fond vert : texte blanc gras, item actif =
  // pilule blanche translucide + soulignement dégradé.
  menuScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    // Menu centré dans la barre ('safe center' = reste scrollable
    // quand il y a trop de boutons pour la largeur disponible)
    flexGrow: 1,
    justifyContent: Platform.OS === 'web' ? 'safe center' : 'center',
    paddingVertical: 8,
    paddingHorizontal: 8,
    gap: 6,
  },

  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 14,
    borderRadius: 14,
    minHeight: 48,
    position: 'relative',
    flexShrink: 0,
    ...Platform.select({
      web: {
        cursor: 'pointer',
      },
      default: {},
    }),
  },

  menuItemHovered: {
    backgroundColor: 'rgba(255,255,255,0.10)',
  },

  menuItemActive: {
    backgroundColor: 'rgba(255,255,255,0.20)',
  },

  menuItemLabel: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 15,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  menuItemLabelActive: {
    color: '#FFFFFF',
  },

  // Petit trait dégradé sous l'item actif
  menuItemUnderline: {
    position: 'absolute',
    left: 18,
    right: 18,
    bottom: 4,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
    ...Platform.select({
      web: {
        backgroundImage:
          'linear-gradient(90deg, #FFFFFF 0%, rgba(255,255,255,0.25) 100%)',
      },
      default: {},
    }),
  },

  // ---------- actions à droite ----------
  rightNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 5,
    flexShrink: 0,
  },

  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },

  liveChipTopNav: {
    marginRight: 8,
  },

  headerActionButton: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    ...Platform.select({
      web: {
        cursor: 'pointer',
      },
      default: {},
    }),
  },

  headerActionButtonHovered: {
    backgroundColor: 'transparent',
  },

  headerActionBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    paddingHorizontal: 3,
    backgroundColor: '#E53935',
    borderWidth: 1.5,
    borderColor: PRIMARY,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Conteneur de la cloche : même taille que l'icône (21px)
  bellIconWrap: {
    width: 21,
    height: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Badge rond rouge, IDENTIQUE pour la cloche et le message, ancré au coin
  // haut-droit de l'icône. Hauteur fixe (18) = cercle parfait pour 1 chiffre ;
  // le chiffre est centré horizontalement ET verticalement (lineHeight = hauteur
  // intérieure, sans padding de police Android).
  bellBadge: {
    position: 'absolute',
    top: -8,
    right: -9,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 3,
    backgroundColor: '#E53935',
    borderWidth: 2,
    borderColor: PRIMARY,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
    elevation: 5,
  },

  msgBadge: {
    position: 'absolute',
    top: -8,
    right: -9,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 3,
    backgroundColor: '#E53935',
    borderWidth: 2,
    borderColor: PRIMARY,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
    elevation: 5,
  },

  msgBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '800',
    fontFamily: typography.fontFamily.bold,
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
  },

  headerActionBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '800',
    fontFamily: typography.fontFamily.bold,
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
  },

  // ---------- profil rond ----------
  profileWrap: {
    flexShrink: 0,
    position: 'relative',
    zIndex: 80,
  },

  profileButton: {
    minWidth: 58,
    height: 58,
    borderRadius: 29,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
    ...Platform.select({
      web: {
        cursor: 'pointer',
      },
      default: {},
    }),
  },

  // Bloc texte (nom / email / rôle) à gauche de la photo
  profileInfo: {
    maxWidth: 190,
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingRight: 8,
  },

  profileInfoName: {
    color: '#FFFFFF',
    fontSize: 13.5,
    lineHeight: 17,
    fontWeight: '700',
    textAlign: 'left',
  },

  profileInfoEmail: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    lineHeight: 14,
    textAlign: 'left',
  },

  profileInfoRole: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '500',
    textAlign: 'left',
  },

  profileButtonHovered: {
    backgroundColor: 'rgba(255,255,255,0.12)',
  },

  profileCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
    position: 'relative',
    ...Platform.select({
      web: {
        boxShadow: '0px 3px 10px rgba(0,0,0,0.18)',
      },
      default: {
        elevation: 4,
      },
    }),
  },

  profileCircleImage: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: '#F2F4F7',
  },

  profileCircleFallback: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F2F4F7',
  },

  profileOnlineDot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#2EAD72',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },

  profileDropdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },

  dropdownAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: PRIMARY_SOFT,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    flexShrink: 0,
  },

  avatarImage: {
    width: '100%',
    height: '100%',
  },

  avatarInitial: {
    color: PRIMARY,
    fontSize: 17,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  profileDropdownTexts: {
    flex: 1,
    minWidth: 0,
  },

  profileDropdownName: {
    fontSize: 13.5,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  profileDropdownEmail: { fontFamily: typography.fontFamily.regular,
    fontSize: 11.5,
    marginTop: 2,
  },

  profileDropdownRole: { fontFamily: typography.fontFamily.regular,
    fontSize: 11,
    marginTop: 2,
  },

  dropdownBackdrop: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 60,
  },

  dropdown: {
    position: 'absolute',
    top: 58,
    right: 0,
    width: 260,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    zIndex: 70,
    ...Platform.select({
      web: {
        boxShadow: '0px 10px 30px rgba(0,0,0,0.18)',
      },
      default: {
        elevation: 10,
      },
    }),
  },

  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginHorizontal: 5,
  },

  dropdownItemHovered: {
    backgroundColor: PRIMARY_SOFT,
  },

  dropdownIconBox: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: PRIMARY_SOFT,
    alignItems: 'center',
    justifyContent: 'center',
  },

  dropdownIconBoxLogout: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: '#FDECEC',
    alignItems: 'center',
    justifyContent: 'center',
  },

  dropdownLabel: {
    fontSize: 13.5,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  dropdownDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
    marginHorizontal: 10,
  },

  // ---------- sous-barre contextuelle ----------
  subBar: {
    width: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing.lg || 24,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  subBarBack: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    ...Platform.select({ web: { cursor: 'pointer' }, default: {} }),
  },

  subBarTitle: {
    fontSize: 14,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },
});
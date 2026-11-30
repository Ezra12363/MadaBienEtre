// src/components/ai/AIChatPanel.js
// Chatbot réutilisable (Client / Thérapeute / Admin).
// Utilise POST /chatbot/message (utilisateur authentifié, historique par
// conversation_id) et GET /chatbot/suggestions.
//
// À placer dans un conteneur avec une hauteur (flex: 1) : il gère son
// propre défilement et son champ de saisie.

import { useState, useRef, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { colors, spacing, typography } from '../../theme';
import aiService from '../../services/aiService';
import AIChatBubble from './AIChatBubble';

const ROLE_CONFIG = {
  CLIENT: {
    welcome:
      "Bonjour ! Je suis votre assistant IA. Je peux vous aider à choisir un massage, estimer un prix, réserver ou répondre à vos questions. Que souhaitez-vous savoir ?",
    suggestions: [
      'Quel type de massage me convient le mieux ?',
      'Quels sont les prix pratiqués ?',
      'Comment annuler une réservation ?',
      'Comment payer avec MVola ?',
    ],
    useBackendSuggestions: true,
  },
  THERAPIST: {
    welcome:
      "Bonjour ! Je suis là pour vous aider à utiliser l'application : réservations, négociation des prix, disponibilités, gains et retraits.",
    suggestions: [
      'Comment accepter une réservation ?',
      'Comment fixer mon tarif ?',
      'Comment retirer mes gains ?',
      'Comment modifier mes disponibilités ?',
    ],
    useBackendSuggestions: false,
  },
  ADMIN: {
    welcome:
      "Bonjour ! Je peux répondre à vos questions sur le fonctionnement de la plateforme et vous aider à interpréter les indicateurs.",
    suggestions: [
      'Comment valider un thérapeute ?',
      'Que faire en cas d\'alerte SOS ?',
      'Comment lire les prévisions de revenus ?',
    ],
    useBackendSuggestions: false,
  },
};

let messageCounter = 0;
const nextId = () => `m-${Date.now()}-${messageCounter++}`;

const fromServer = (m) => ({
  id: `s-${m.id}`,
  isUser: !!m.is_user,
  text: m.content,
  suggestions: m.suggestions,
  timestamp: m.created_at,
});

// Chaque discussion est enregistrée (liste « Messages »).
//   conversationId : reprendre une discussion existante
//   onConversationChange(conv) : appelé à la création / au 1er message
const AIChatPanel = ({
  role = 'CLIENT',
  style,
  initialMessage = null,
  conversationId: initialConversationId = null,
  onConversationChange,
}) => {
  const { colors: themeColors, isDark } = useTheme();
  const config = ROLE_CONFIG[role] || ROLE_CONFIG.CLIENT;

  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      isUser: false,
      text: config.welcome,
      suggestions: config.suggestions,
      timestamp: Date.now(),
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [loadingHistory, setLoadingHistory] = useState(!!initialConversationId);
  const legacyConvId = useRef(null); // repli si l'enregistrement échoue
  const scrollRef = useRef(null);
  const sentInitial = useRef(false);

  const scrollToEnd = useCallback(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
  }, []);

  // Reprise d'une discussion existante : charge l'historique enregistré
  useEffect(() => {
    if (!initialConversationId) return undefined;
    let cancelled = false;
    (async () => {
      const res = await aiService.getAIConversation(initialConversationId);
      if (cancelled) return;
      if (res.success && Array.isArray(res.data?.messages)) {
        setMessages((prev) => [prev[0], ...res.data.messages.map(fromServer)]);
        onConversationChange?.(res.data);
      }
      setLoadingHistory(false);
      scrollToEnd();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialConversationId]);

  // Suggestions du backend (rôle client uniquement : questions réservation/massage)
  useEffect(() => {
    if (!config.useBackendSuggestions) return undefined;
    let cancelled = false;
    (async () => {
      const result = await aiService.getChatSuggestions();
      const list = result.success ? result.data?.suggestions : null;
      if (!cancelled && Array.isArray(list) && list.length > 0) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === 'welcome' ? { ...m, suggestions: list.slice(0, 4) } : m
          )
        );
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = useCallback(
    async (override) => {
      const text = (typeof override === 'string' ? override : input).trim();
      if (!text || sending) return;

      setInput('');
      setMessages((prev) => [
        ...prev,
        { id: nextId(), isUser: true, text, timestamp: Date.now() },
      ]);
      setSending(true);
      scrollToEnd();

      // 1) s'assurer qu'une discussion enregistrée existe
      let convId = conversationId;
      if (!convId && !legacyConvId.current) {
        const created = await aiService.createAIConversation();
        if (created.success && created.data?.id) {
          convId = created.data.id;
          setConversationId(convId);
        }
      }

      // 2) envoi
      let reply = null;
      let errorMsg = null;

      if (convId) {
        const res = await aiService.sendAIConversationMessage(convId, text);
        if (res.success && res.data?.assistant_message) {
          reply = fromServer(res.data.assistant_message);
          onConversationChange?.(res.data.conversation);
        } else {
          errorMsg = res.error;
        }
      } else {
        // repli : ancien endpoint non enregistré
        const res = await aiService.chatWithAI(text, legacyConvId.current);
        if (res.success) {
          const data = res.data || {};
          if (data.conversation_id) legacyConvId.current = data.conversation_id;
          reply = {
            id: nextId(),
            isUser: false,
            text: data.response || "Je n'ai pas de réponse pour le moment.",
            suggestions: data.suggestions,
            timestamp: Date.now(),
          };
        } else {
          errorMsg = res.error;
        }
      }

      setMessages((prev) => [
        ...prev,
        reply || {
          id: nextId(),
          isUser: false,
          text: errorMsg || 'Désolé, une erreur est survenue. Veuillez réessayer.',
          timestamp: Date.now(),
        },
      ]);
      setSending(false);
      scrollToEnd();
    },
    [input, sending, conversationId, scrollToEnd, onConversationChange]
  );

  // Question envoyée automatiquement (ex : depuis un bouton "Demander à l'IA")
  useEffect(() => {
    if (initialMessage && !sentInitial.current) {
      sentInitial.current = true;
      send(initialMessage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMessage]);

  const canSend = input.trim().length > 0 && !sending;

  return (
    <View style={[styles.container, style]}>
      <ScrollView
        ref={scrollRef}
        style={styles.messages}
        contentContainerStyle={styles.messagesContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        onContentSizeChange={scrollToEnd}
      >
        {loadingHistory && (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: spacing.md }} />
        )}

        {messages.map((m) => (
          <AIChatBubble
            key={m.id}
            message={m.text}
            isUser={m.isUser}
            timestamp={m.timestamp}
            suggestions={m.suggestions}
            onSuggestionPress={send}
          />
        ))}

        {sending && (
          <View style={styles.typingRow}>
            <View
              style={[
                styles.typingBubble,
                { backgroundColor: themeColors.surface, borderColor: themeColors.border },
              ]}
            >
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.typingText, { color: themeColors.textSecondary }]}>
                L'IA réfléchit...
              </Text>
            </View>
          </View>
        )}
      </ScrollView>

      <View
        style={[
          styles.inputBar,
          { backgroundColor: themeColors.surface, borderTopColor: themeColors.border },
        ]}
      >
        <TextInput
          style={[{ fontFamily: typography.fontFamily.regular }, 
            styles.input,
            {
              color: themeColors.text,
              backgroundColor: isDark ? '#2C2C2C' : '#F5F5F5',
            },
            Platform.OS === 'web' && styles.inputWeb,
          ]}
          placeholder="Posez votre question..."
          placeholderTextColor={themeColors.textSecondary}
          value={input}
          onChangeText={setInput}
          onSubmitEditing={() => send()}
          returnKeyType="send"
          blurOnSubmit={false}
          maxLength={1000}
        />
        <TouchableOpacity
          style={[styles.sendButton, !canSend && styles.sendDisabled]}
          onPress={() => send()}
          disabled={!canSend}
          accessibilityLabel="Envoyer"
        >
          <Ionicons name="send" size={18} color="#fff" />
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, minHeight: 320 },
  // minHeight: 0 : permet aux messages de défiler (haut <-> bas) sur le web.
  messages: { flex: 1, minHeight: 0 },
  messagesContent: { paddingVertical: spacing.sm, paddingBottom: spacing.md },
  typingRow: { paddingHorizontal: spacing.xs, marginTop: 4 },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: 16,
    borderBottomLeftRadius: 4,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  typingText: { fontSize: typography.fontSize.sm, fontFamily: typography.fontFamily.regular },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderTopWidth: 1,
    borderRadius: 14,
  },
  input: {
    flex: 1,
    borderRadius: 22,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: typography.fontSize.md,
    fontFamily: typography.fontFamily.regular,
    minHeight: 44,
  },
  inputWeb: { outlineStyle: 'none', outlineWidth: 0 },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { backgroundColor: '#9DB8A0' },
});

export default AIChatPanel;

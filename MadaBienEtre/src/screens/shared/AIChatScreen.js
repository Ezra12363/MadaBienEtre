// src/screens/shared/AIChatScreen.js
// Discussion avec l'assistant IA (chatbot), ouverte depuis la liste « Messages ».
// Partagé Client / Thérapeute / Admin.
//
// Params :
//   conversationId : discussion existante à reprendre (sinon une nouvelle
//                    discussion est créée à l'envoi du premier message)
//   title          : titre affiché dans l'en-tête
import { useCallback, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';

import Header from '../../components/common/Header';
import AIChatPanel from '../../components/ai/AIChatPanel';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import useScreenLayout from '../../hooks/useScreenLayout';
import { spacing } from '../../theme';

const AIChatScreen = ({ navigation, route }) => {
  const { colors: themeColors } = useTheme();
  const { user } = useAuth();
  const { sidePadding } = useScreenLayout();
  const params = route?.params || {};

  const [title, setTitle] = useState(params.title || 'Assistant IA');

  const onConversationChange = useCallback((conv) => {
    if (conv?.title) setTitle(conv.title);
  }, []);

  const goBack = () => {
    if (navigation?.canGoBack?.()) navigation.goBack();
    else navigation?.navigate?.('MessengerList');
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: themeColors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Header title={title} subtitle="Assistant IA" showBack onBackPress={goBack} />

      <View style={[styles.body, { paddingHorizontal: sidePadding }]}>
        <AIChatPanel
          role={user?.role || 'CLIENT'}
          conversationId={params.conversationId || null}
          onConversationChange={onConversationChange}
          initialMessage={params.initialMessage || null}
        />
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, minHeight: 0 },
  body: { flex: 1, minHeight: 0, width: '100%', paddingTop: spacing.md },
});

export default AIChatScreen;

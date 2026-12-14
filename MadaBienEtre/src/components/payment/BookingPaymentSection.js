// src/components/payment/BookingPaymentSection.js
//
// Bloc « Statut du paiement » à placer SOUS LE PRIX d'une réservation.
//   - ✏️ MODIFIÉ : la ligne (badge de statut + chevron) ouvre une FENÊTRE MODALE qui monte du bas
//     (BottomSheetModal) sur Web, Android et iOS — la carte ne grandit plus jamais ;
//   - client, en attente  -> bouton « Payer maintenant » ;
//   - client, payé        -> bouton « Voir le reçu » (reçu + téléchargement PDF) ;
//   - thérapeute          -> voit seulement Payé / En attente (+ montant net, mode,
//                           date et heure) et peut ouvrir le reçu ; espèces : bouton
//                           « Confirmer la réception ».
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, TouchableOpacity, UIManager, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import BottomSheetModal from '../common/BottomSheetModal'; // ✏️ NOUVEAU
import ReasonModal from '../common/ReasonModal';
import { useTheme } from '../../context/ThemeContext';
import paymentService from '../../services/paymentService';
import { confirmAsync } from '../../utils/chatImage';
import PaymentStatusBadge from './PaymentStatusBadge';
import { formatAr, formatDateTime, isPayableBooking, stateOf, useBookingPayment } from './paymentUtils';
import { typography } from '../../theme';

// Nouvelle architecture (Fabric) : LayoutAnimation est actif d'office et
// setLayoutAnimationEnabledExperimental est un no-op qui affiche un WARN.
// On ne l'active donc que sur l'ancienne architecture.
const IS_FABRIC = !!(typeof global !== 'undefined' && global.nativeFabricUIManager);
if (Platform.OS === 'android' && !IS_FABRIC && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const GREEN = '#2E8B57';

const bookingAmount = (b) => {
  for (const v of [b?.final_price, b?.finalPrice, b?.agreed_price, b?.therapist_initial_price, b?.client_price_proposed, b?.price]) {
    if (v !== null && v !== undefined && Number(v) > 0) return Number(v);
  }
  return 0;
};

function Line({ label, value, tc }) {
  if (!value) return null;
  return (
    <View style={styles.line}>
      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.lineLabel, { color: tc.textSecondary }]}>{label}</Text>
      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.lineValue, { color: tc.text }]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

/**
 * @param {{
 *  booking: object, role: 'client'|'therapist', navigation?: object,
 *  payment?: object|null,          // si déjà chargé par useBatchPayments
 *  onChanged?: () => void,         // appelé après un changement (ex. espèces confirmées)
 *  defaultOpen?: boolean, style?: object
 * }} props
 */
export default function BookingPaymentSection({ booking, role = 'client', navigation, payment: preloaded, onChanged, defaultOpen = false, flat = false, style, onOpenChange }) {  // ✏️ onOpenChange : prévient la carte parente (ouvert / fermé)
  const theme = useTheme?.() || {};
  const tc = { text: '#222', textSecondary: '#777', border: '#E5E5E5', card: '#FFFFFF', ...(theme.colors || {}) };

  const isTherapist = role === 'therapist';
  const payable = isPayableBooking(booking);
  const hasPreloaded = preloaded !== undefined;
  const { payment: fetched, reload } = useBookingPayment(booking?.id, payable && !hasPreloaded);
  const payment = hasPreloaded ? preloaded : fetched;

  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);

  // ✏️ NOUVEAU : informe la carte parente quand la boîte « Statut du paiement » s'ouvre / se ferme
  // (la grille web s'en sert pour passer la carte sur toute la ligne quand elle est ouverte).
  useEffect(() => {
    onOpenChange?.(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Ouvert automatiquement quand on arrive depuis une notification de paiement.
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  // Rafraîchir quand on revient de l'écran de paiement.
  useEffect(() => {
    if (!navigation?.addListener) return undefined;
    const unsub = navigation.addListener('focus', () => {
      if (!hasPreloaded) reload();
      onChanged?.();
    });
    return unsub;
  }, [navigation, reload, hasPreloaded, onChanged]);

  const state = stateOf(payment);
  const amount = payment?.amount || bookingAmount(booking);
  const view = isTherapist ? 'therapist' : 'client';

  // ✏️ MODIFIÉ : ouvre la fenêtre modale (avant : dépliait la carte sur place)
  const openSheet = () => setOpen(true);
  const closeSheet = () => setOpen(false);

  // ✏️ NOUVEAU : ferme la fenêtre avant de changer d'écran (reçu, paiement)
  const go = (screen, params) => {
    setOpen(false);
    navigation?.navigate?.(screen, params);
  };

  const confirmCash = () => {
    const run = async () => {
      setBusy(true);
      const res = await paymentService.confirmCash(payment.id);
      setBusy(false);
      if (!res.success) {
        Alert.alert('Paiement', res.error || 'Impossible de confirmer.');
        return;
      }
      if (!hasPreloaded) await reload();
      onChanged?.();
    };
    confirmAsync('Espèces reçues ?', 'Confirmez uniquement si le client vous a bien remis la somme.', 'Oui, reçu', {
      tone: 'info',
    }).then((ok) => {
      if (ok) run();
    });
  };

  const notifyTherapist = async () => {
    setBusy(true);
    const res = await paymentService.clientSent(payment.id);
    setBusy(false);
    if (!res.success) {
      Alert.alert('Paiement', res.error || 'Impossible de prévenir le thérapeute.');
      return;
    }
    if (!hasPreloaded) await reload();
    onChanged?.();
  };

  // Demande de remboursement (client, paiement confirmé) : l'admin reçoit « Demande de remboursement ».
  const sendRefundRequest = async (reason) => {
    setRefundOpen(false);
    setBusy(true);
    const res = await paymentService.requestRefund(payment.id, reason);
    setBusy(false);
    if (!res.success) {
      Alert.alert('Remboursement', res.error || 'Impossible d’envoyer la demande.');
      return;
    }
    if (!hasPreloaded) await reload();
    onChanged?.();
    Alert.alert('Demande envoyée', 'L’administrateur va examiner votre demande de remboursement.');
  };

  const refundStatus = payment?.refund_request?.status || null;

  const pending = state === 'pending';
  const cashWaiting = payment?.method === 'cash' && ['pending', 'processing'].includes(payment?.status);

  const summary = useMemo(() => {
    if (state === 'paid') return isTherapist ? 'Le client a payé' : 'Paiement effectué';
    if (state === 'refunded') return 'Paiement remboursé';
    if (payment?.awaiting_confirmation) return isTherapist ? 'Paiement reçu à confirmer' : 'En attente de confirmation du thérapeute';
    if (payment?.status === 'processing') return 'Paiement en cours de vérification';
    return isTherapist ? 'Le client n’a pas encore payé' : 'Paiement à effectuer';
  }, [state, payment, isTherapist]);

  if (!booking || !payable) return null;

  return (
    <View style={[styles.wrap, { borderColor: tc.border, backgroundColor: tc.card }, flat && styles.wrapFlat, style]}>
      <TouchableOpacity style={[styles.head, flat && styles.headFlat]} onPress={openSheet} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Voir le détail du paiement">
        <View style={styles.headLeft}>
          <Ionicons name="wallet-outline" size={15} color={GREEN} />
          {/* UNE seule ligne : le détail (summary) est affiché une fois ouvert */}
          <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.title, { color: tc.text }]} numberOfLines={1}>
            Statut du paiement
          </Text>
        </View>
        <View style={styles.headRight}>
          <PaymentStatusBadge state={state} small />
          <Ionicons name="chevron-forward" size={15} color={tc.textSecondary} />
        </View>
      </TouchableOpacity>

      <BottomSheetModal
        visible={open}
        onClose={closeSheet}
        title="Statut du paiement"
        right={<PaymentStatusBadge state={state} small />}
      >
        <View style={styles.sheetBody}>
          <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.summary, { color: tc.textSecondary }]}>{summary}</Text>
          {/* ✏️ NOUVEAU : numéro de réservation */}
          <Line tc={tc} label="N° de réservation" value={booking?.id ? `#${booking.id}` : null} />
          <Line tc={tc} label={pending ? 'Montant à payer' : isTherapist ? 'Montant payé par le client' : 'Montant payé'} value={formatAr(amount)} />
          {!pending ? <Line tc={tc} label="Mode de paiement" value={payment?.method_label} /> : null}
          {payment?.created_at ? <Line tc={tc} label="Paiement initié le" value={formatDateTime(payment.created_at)} /> : null}
          {payment?.client_sent_at && pending ? <Line tc={tc} label="Client : « argent remis » le" value={formatDateTime(payment.client_sent_at)} /> : null}
          {state === 'paid' ? <Line tc={tc} label="Payé le (heure de Madagascar)" value={formatDateTime(payment?.paid_at || payment?.completed_at)} /> : null}
          {isTherapist && state === 'paid' && payment?.net_amount ? (
            <>
              <Line tc={tc} label={`Commission (${payment.commission_rate ?? '—'} %)`} value={formatAr(payment.commission_amount)} />
              <Line tc={tc} label="Votre part nette" value={formatAr(payment.net_amount)} />
            </>
          ) : null}

          {/* ----- Actions ----- */}
          {state === 'paid' ? (
            <TouchableOpacity style={styles.primary} onPress={() => go('Receipt', { kind: 'payment', id: payment.id, view })} activeOpacity={0.85}>
              <Ionicons name="receipt-outline" size={15} color="#fff" />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.primaryText]}>{isTherapist ? 'Voir le reçu du client' : 'Voir le reçu'}</Text>
            </TouchableOpacity>
          ) : null}

          {state === 'paid' && !isTherapist && refundStatus === 'pending' ? (
            <View style={styles.notice}>
              <Ionicons name="time-outline" size={15} color="#B45309" />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.noticeText]}>Demande de remboursement envoyée : en attente de la décision de l’administrateur.</Text>
            </View>
          ) : null}
          {state === 'paid' && !isTherapist && refundStatus === 'rejected' ? (
            <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.hint, { color: '#B91C1C' }]}>
              Votre dernière demande de remboursement a été refusée
              {payment?.refund_request?.reject_reason ? ` : ${payment.refund_request.reject_reason}` : '.'}
            </Text>
          ) : null}
          {state === 'paid' && !isTherapist && refundStatus !== 'pending' ? (
            <TouchableOpacity style={[styles.primary, styles.secondary]} onPress={() => { setOpen(false); setTimeout(() => setRefundOpen(true), 350); }} disabled={busy} activeOpacity={0.85}>
              {busy ? <ActivityIndicator size="small" color={GREEN} /> : <Ionicons name="return-down-back-outline" size={15} color={GREEN} />}
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.primaryText, { color: GREEN }]}>Demander un remboursement</Text>
            </TouchableOpacity>
          ) : null}

          {pending && !isTherapist ? (
            <TouchableOpacity
              style={styles.primary}
              onPress={() => go('Payment', { bookingId: booking.id })}
              activeOpacity={0.85}
            >
              <Ionicons name="card-outline" size={15} color="#fff" />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.primaryText]}>{cashWaiting ? 'Modifier le mode de paiement' : 'Payer maintenant'}</Text>
            </TouchableOpacity>
          ) : null}

          {pending && !isTherapist && cashWaiting && !payment?.client_sent_at ? (
            <TouchableOpacity style={[styles.primary, styles.secondary]} onPress={notifyTherapist} disabled={busy} activeOpacity={0.85}>
              {busy ? <ActivityIndicator size="small" color={GREEN} /> : <Ionicons name="paper-plane-outline" size={15} color={GREEN} />}
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.primaryText, { color: GREEN }]}>J’ai remis les espèces — prévenir le thérapeute</Text>
            </TouchableOpacity>
          ) : null}

          {pending && !isTherapist && cashWaiting ? (
            <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.hint, { color: tc.textSecondary }]}>
              {payment?.client_sent_at
                ? 'Votre thérapeute a été prévenu. Le paiement sera validé dès qu’il aura confirmé la réception.'
                : 'Espèces choisies : après avoir remis l’argent, appuyez sur le bouton ci-dessus ; le thérapeute confirmera la réception.'}
            </Text>
          ) : null}

          {pending && isTherapist && payment?.awaiting_confirmation ? (
            <View style={styles.notice}>
              <Ionicons name="alert-circle-outline" size={15} color="#B45309" />
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.noticeText]}>
                Le client indique vous avoir remis {formatAr(amount)} le {formatDateTime(payment.client_sent_at)}. Vérifiez puis confirmez la réception.
              </Text>
            </View>
          ) : null}

          {pending && isTherapist && cashWaiting ? (
            <TouchableOpacity style={styles.primary} onPress={confirmCash} disabled={busy} activeOpacity={0.85}>
              {busy ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="cash-outline" size={15} color="#fff" />}
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.primaryText]}>Confirmer la réception des espèces</Text>
            </TouchableOpacity>
          ) : null}

          {pending && isTherapist && !cashWaiting ? (
            <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.hint, { color: tc.textSecondary }]}>
              Le reçu sera disponible dès que le client aura payé.
            </Text>
          ) : null}
        </View>
      </BottomSheetModal>

      <ReasonModal
        visible={refundOpen}
        title="Demander un remboursement"
        message={`Indiquez la raison de votre demande (réservation #${booking?.id}). L’administrateur sera prévenu.`}
        placeholder="Raison du remboursement"
        confirmLabel="Envoyer la demande"
        tone="primary"
        onCancel={() => setRefundOpen(false)}
        onConfirm={sendRefundRequest}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderWidth: 1, borderRadius: 12, marginTop: 10, overflow: 'hidden', alignSelf: 'stretch', minWidth: 0 },
  head: { flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 9, paddingHorizontal: 12, minHeight: 38, gap: 8 },
  // Variante « flat » : sans bordure ni fond, à intégrer dans une autre carte.
  wrapFlat: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent', marginTop: 0 },
  headFlat: { paddingHorizontal: 0, minHeight: 24, paddingVertical: 0 },
  bodyFlat: { borderTopWidth: 0, paddingHorizontal: 0 },
  headLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  headRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  title: { fontFamily: typography.fontFamily.regular, fontSize: 12, fontWeight: '400', flexShrink: 1, minWidth: 0 },
  summary: { fontFamily: typography.fontFamily.regular, fontSize: 11, paddingVertical: 6, fontWeight: '400' },
  body: { borderTopWidth: 1, paddingHorizontal: 12, paddingBottom: 12, paddingTop: 6 },
  sheetBody: { paddingBottom: 4 }, // ✏️ NOUVEAU : contenu de la fenêtre modale
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 6, gap: 12 },
  lineLabel: { fontFamily: typography.fontFamily.regular, fontSize: 11.5, fontWeight: '400', flexShrink: 0 },
  lineValue: { fontFamily: typography.fontFamily.regular, fontSize: 12, fontWeight: '400', flex: 1, textAlign: 'right' },
  primary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: GREEN,
    borderRadius: 12,
    paddingVertical: 9,
    marginTop: 8,
  },
  primaryText: { fontFamily: typography.fontFamily.regular, color: '#fff', fontSize: 12.5, fontWeight: '400' },
  secondary: { backgroundColor: '#E8F3EC', borderWidth: 1, borderColor: GREEN },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: '#FEF3C7', borderRadius: 10, padding: 10, marginTop: 10 },
  noticeText: { fontFamily: typography.fontFamily.regular, flex: 1, color: '#92400E', fontSize: 11.5, lineHeight: 16, fontWeight: '400' },
  hint: { fontFamily: typography.fontFamily.regular, fontSize: 11, marginTop: 8, lineHeight: 15, fontWeight: '400' },
});

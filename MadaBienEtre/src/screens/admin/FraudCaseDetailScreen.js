// src/screens/admin/FraudCaseDetailScreen.js
//
// Dossier de fraude : TOUTES les informations (personne, signaux + preuves, réservations et paiements
// liés, historique non modifiable) et la décision de l'admin :
//   Vérifier (relancer l'analyse) · En cours · Confirmer la fraude · Faux positif · Suspendre le compte.
// Ouvert depuis la liste « Fraude » ou depuis la notification (cloche / push).
import { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  SafeAreaView,
  TextInput,
  RefreshControl,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { colors, spacing, typography } from '../../theme';
import Header from '../../components/common/Header';
import fraudService, { LEVEL_META, STATUS_META, CATEGORY_ICONS } from '../../services/fraudService';
import { navigateToAdminDetail } from '../../components/admin/AdminDetailKit';
import { confirmAction } from '../../utils/confirm';
import { toast } from '../../utils/toast';
import { fmtDate } from './FraudCasesScreen';

const font = { fontFamily: typography.fontFamily.regular };
const fontBold = { fontFamily: typography.fontFamily.bold, fontWeight: '700' };

const EVIDENCE_LABELS = {
  count: 'Nombre',
  window: 'Période',
  booking_ids: 'Réservations',
  booking_id: 'Réservation',
  payment_ids: 'Paiements',
  review_ids: 'Avis',
  reviewer_ids: 'Comptes auteurs',
  therapist_ids: 'Thérapeutes',
  message_ids: 'Messages',
  withdrawal_ids: 'Retraits',
  user_ids: 'Comptes',
  accounts: 'Comptes liés',
  phone: 'Numéro (masqué)',
  types: 'Type',
  distance_km: 'Distance (km)',
  max_km: 'Seuil (km)',
  minutes: 'Durée réelle (min)',
  planned: 'Durée prévue (min)',
  price: 'Prix',
  average: 'Prix moyen',
  ratio: 'Rapport au prix moyen',
  platform_median: 'Médiane plateforme',
  robust_z: 'Écart statistique',
  total: 'Total',
  completed: 'Terminées',
  accepted: 'Acceptées',
  verification_status: 'Vérification',
};

const fmtVal = (v) => {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'number' ? `#${x}` : String(x))).join(', ');
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

const money = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR')} Ar`;

const EVENT_ICONS = {
  opened: 'flag-outline',
  updated: 'refresh-outline',
  escalated: 'trending-up-outline',
  notified: 'notifications-outline',
  rescored: 'analytics-outline',
  status_changed: 'git-compare-outline',
  note: 'create-outline',
  account_suspended: 'ban-outline',
};

const FraudCaseDetailScreen = ({ route }) => {
  const { colors: tc } = useTheme();
  const navigation = useNavigation();
  const caseId = route?.params?.caseId;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!caseId) return;
      if (!silent) setLoading(true);
      const res = await fraudService.getCase(caseId);
      if (!mounted.current) return;
      if (res.success) {
        setData(res.data);
        setError(null);
      } else {
        setError(res.error);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [caseId]
  );

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const run = async (key, fn, okMsg) => {
    setBusy(key);
    const res = await fn();
    if (!mounted.current) return;
    setBusy(null);
    if (res.success) {
      setData(res.data);
      if (okMsg) toast.success(okMsg);
    } else {
      toast.error(res.error);
    }
  };

  const decide = (status, title, message, okMsg, destructive = false) =>
    confirmAction({
      title,
      message,
      confirmText: 'Confirmer',
      destructive,
      onConfirm: () => {
        const n = note.trim();
        run(status, () => fraudService.setStatus(caseId, status, n), okMsg);
        setNote('');
      },
    });

  const openPerson = () => {
    const s = data?.subject;
    if (!s) return;
    if (s.role === 'THERAPIST') navigateToAdminDetail(navigation, 'TherapistDetail', { therapistId: s.id });
    else navigateToAdminDetail(navigation, 'UserDetail', { userId: s.id });
  };

  const Card = ({ title, icon, children }) => (
    <View style={[styles.card, { backgroundColor: tc.surface }]}>
      <View style={styles.cardHead}>
        <Ionicons name={icon} size={18} color={colors.primary} />
        <Text style={[fontBold, styles.cardTitle, { color: tc.text }]}>{title}</Text>
      </View>
      {children}
    </View>
  );

  const Btn = ({ k, label, icon, color, onPress, disabled }) => (
    <TouchableOpacity
      style={[styles.btn, { backgroundColor: color, opacity: disabled || busy ? 0.55 : 1 }]}
      onPress={onPress}
      disabled={disabled || !!busy}
    >
      {busy === k ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name={icon} size={16} color="#fff" />}
      <Text style={[font, styles.btnText]}>{label}</Text>
    </TouchableOpacity>
  );

  const body = () => {
    if (!data) return null;
    const lv = LEVEL_META[data.risk_level] || LEVEL_META.low;
    const st = STATUS_META[data.status] || STATUS_META.new;
    const decided = data.status === 'confirmed' || data.status === 'dismissed';
    const s = data.subject;

    return (
      <>
        {/* RÉSUMÉ */}
        <View style={[styles.hero, { borderColor: lv.color, backgroundColor: tc.surface }]}>
          <View style={styles.heroTop}>
            <View style={[styles.bigScore, { backgroundColor: lv.color }]}>
              <Text style={[fontBold, styles.bigScoreText]}>{data.risk_percent}%</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                {data.reference} · {data.category_label}
              </Text>
              <Text style={[fontBold, styles.heroTitle, { color: tc.text }]}>{data.title}</Text>
              <Text style={[font, styles.meta, { color: lv.color }]}>Risque {lv.label.toLowerCase()}</Text>
            </View>
          </View>
          <View style={[styles.pill, { backgroundColor: `${st.color}22`, alignSelf: 'flex-start' }]}>
            <Text style={[font, { color: st.color, fontSize: 13 }]}>{st.label}</Text>
          </View>
          <Text style={[font, styles.meta, { color: tc.textSecondary, marginTop: 6 }]}>
            Ouvert le {fmtDate(data.created_at)} · dernière activité {fmtDate(data.last_seen_at)} · {data.occurrences} détection(s)
          </Text>
          {decided ? (
            <Text style={[font, styles.meta, { color: tc.text, marginTop: 6 }]}>
              Décision de {data.decided_by_name || 'un administrateur'} le {fmtDate(data.decided_at)}
              {data.decision_note ? ` : « ${data.decision_note} »` : ''}
            </Text>
          ) : null}
        </View>

        {/* DÉCISION */}
        <Card title="Décision de l'administrateur" icon="shield-half-outline">
          <Text style={[font, styles.meta, { color: tc.textSecondary, marginBottom: 8 }]}>
            L'application ne punit jamais seule. Examinez les preuves ci-dessous, puis décidez.
          </Text>
          {!decided ? (
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Note de décision (facultatif)"
              placeholderTextColor={tc.textSecondary}
              style={[font, styles.input, { color: tc.text, borderColor: tc.border }]}
              multiline
              maxLength={500}
            />
          ) : null}
          <View style={styles.btnRow}>
            <Btn k="rescan" label="Vérifier" icon="search-outline" color="#2584D8" onPress={() => run('rescan', () => fraudService.rescan(caseId), 'Analyse relancée')} />
            {!decided && data.status === 'new' ? (
              <Btn k="investigating" label="Prendre en charge" icon="eye-outline" color="#F5A623" onPress={() => run('investigating', () => fraudService.setStatus(caseId, 'investigating', note.trim()))} />
            ) : null}
            {!decided ? (
              <>
                <Btn k="confirmed" label="Confirmer la fraude" icon="checkmark-circle-outline" color="#8E24AA"
                  onPress={() => decide('confirmed', 'Confirmer la fraude ?', 'Le dossier sera marqué « fraude confirmée ». Aucune sanction n\'est appliquée automatiquement.', 'Fraude confirmée')} />
                <Btn k="dismissed" label="Faux positif" icon="close-circle-outline" color="#2E8B57"
                  onPress={() => decide('dismissed', 'Classer comme faux positif ?', 'Le dossier sera clos. Il ne se rouvrira que si de nouveaux signaux apparaissent.', 'Dossier classé')} />
              </>
            ) : (
              <Btn k="new" label="Rouvrir" icon="refresh-outline" color="#78909C"
                onPress={() => run('new', () => fraudService.setStatus(caseId, 'new', 'Dossier rouvert'))} />
            )}
            {s && s.role !== 'ADMIN' && s.is_active ? (
              <Btn k="suspend" label="Suspendre le compte" icon="ban-outline" color="#D32F2F"
                onPress={() => confirmAction({
                  title: 'Suspendre ce compte ?',
                  message: `${s.name} ne pourra plus se connecter. Vous pourrez le réactiver depuis sa fiche.`,
                  confirmText: 'Suspendre',
                  destructive: true,
                  onConfirm: () => run('suspend', () => fraudService.suspend(caseId, note.trim()), 'Compte suspendu'),
                })} />
            ) : null}
          </View>
        </Card>

        {/* PERSONNE */}
        {s ? (
          <Card title="Personne concernée" icon="person-outline">
            <Text style={[fontBold, { color: tc.text, fontSize: 16 }]}>{s.name}</Text>
            <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
              {s.role === 'THERAPIST' ? 'Thérapeute' : 'Client'} · {s.is_active ? 'compte actif' : 'compte désactivé'}
              {s.verification_status && s.role === 'THERAPIST' ? ` · vérification : ${s.verification_status}` : ''}
            </Text>
            <Text style={[font, styles.meta, { color: tc.textSecondary }]}>{s.email} · {s.phone}</Text>
            <Text style={[font, styles.meta, { color: tc.textSecondary }]}>Inscrit le {fmtDate(s.created_at)}</Text>
            <TouchableOpacity onPress={openPerson} style={styles.link}>
              <Text style={[font, { color: colors.primary }]}>Ouvrir la fiche complète</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.primary} />
            </TouchableOpacity>
          </Card>
        ) : null}

        {/* SIGNAUX / PREUVES */}
        <Card title={`Signaux détectés (${(data.signals || []).length})`} icon="flash-outline">
          {(data.signals || []).map((sg) => (
            <View key={sg.code} style={[styles.signal, { borderColor: tc.border }]}>
              <View style={styles.signalHead}>
                <Ionicons name={CATEGORY_ICONS[sg.category] || 'warning-outline'} size={16} color={sg.kind === 'behavior' ? '#F4511E' : '#78909C'} />
                <Text style={[fontBold, { color: tc.text, flex: 1, fontSize: 14 }]}>{sg.label}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                  {sg.kind === 'behavior' ? 'comportement' : 'contexte'} · +{Math.round(sg.weight * 100)}
                </Text>
              </View>
              {sg.detail ? <Text style={[font, styles.meta, { color: tc.textSecondary }]}>{sg.detail}</Text> : null}
              {Object.entries(sg.evidence || {}).map(([k, v]) => (
                <Text key={k} style={[font, styles.evidence, { color: tc.text }]}>
                  • {EVIDENCE_LABELS[k] || k} : {fmtVal(v)}
                </Text>
              ))}
            </View>
          ))}
        </Card>

        {/* RÉSERVATIONS */}
        {(data.bookings || []).length > 0 ? (
          <Card title="Réservations liées" icon="calendar-outline">
            {data.bookings.map((b) => (
              <View key={b.id} style={[styles.row, { borderColor: tc.border }]}>
                <Text style={[fontBold, { color: tc.text }]}>Réservation #{b.id} · {b.status}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                  {b.client_name || `Client #${b.client_id}`} → {b.therapist_name || (b.therapist_id ? `Thérapeute #${b.therapist_id}` : 'sans thérapeute')} · {money(b.price)}
                </Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]} numberOfLines={2}>{b.address}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                  Prévue {fmtDate(b.scheduled_date)}
                  {b.actual_start_time ? ` · début ${fmtDate(b.actual_start_time)}` : ''}
                  {b.actual_end_time ? ` · fin ${fmtDate(b.actual_end_time)}` : ''}
                </Text>
                {b.cancellation_reason ? <Text style={[font, styles.meta, { color: tc.textSecondary }]}>Motif d'annulation : {b.cancellation_reason}</Text> : null}
              </View>
            ))}
          </Card>
        ) : null}

        {/* PAIEMENTS */}
        {(data.payments || []).length > 0 ? (
          <Card title="Paiements liés" icon="card-outline">
            {data.payments.map((p) => (
              <View key={p.id} style={[styles.row, { borderColor: tc.border }]}>
                <Text style={[fontBold, { color: tc.text }]}>Paiement #{p.id} · {money(p.amount)} · {p.status}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                  {p.method}{p.provider ? ` (${p.provider})` : ''} · réservation #{p.booking_id} · {fmtDate(p.created_at)}
                  {p.has_refund_request ? ' · remboursement demandé' : ''}
                </Text>
              </View>
            ))}
          </Card>
        ) : null}

        {/* AUTRES DOSSIERS */}
        {(data.related_cases || []).length > 0 ? (
          <Card title="Autres dossiers de la même personne" icon="albums-outline">
            {data.related_cases.map((r) => (
              <TouchableOpacity key={r.id} style={[styles.row, { borderColor: tc.border }]} onPress={() => navigation.push ? navigation.push('FraudCaseDetail', { caseId: r.id }) : navigation.navigate('FraudCaseDetail', { caseId: r.id })}>
                <Text style={[fontBold, { color: tc.text }]}>{r.reference} · {r.title}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
                  {(STATUS_META[r.status] || {}).label} · {r.risk_percent}% · {fmtDate(r.created_at)}
                </Text>
              </TouchableOpacity>
            ))}
          </Card>
        ) : null}

        {/* RECOMMANDATIONS */}
        {(data.recommendations || []).length > 0 ? (
          <Card title="Démarche recommandée" icon="list-outline">
            {data.recommendations.map((r, i) => (
              <Text key={i} style={[font, styles.evidence, { color: tc.text }]}>{i + 1}. {r}</Text>
            ))}
          </Card>
        ) : null}

        {/* HISTORIQUE */}
        <Card title="Historique (non modifiable)" icon="time-outline">
          <View style={styles.noteRow}>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Ajouter une note interne..."
              placeholderTextColor={tc.textSecondary}
              style={[font, styles.input, { color: tc.text, borderColor: tc.border, flex: 1 }]}
              maxLength={500}
            />
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: colors.primary, opacity: note.trim() ? 1 : 0.5 }]}
              disabled={!note.trim() || !!busy}
              onPress={() => {
                const n = note.trim();
                setNote('');
                run('note', () => fraudService.addNote(caseId, n));
              }}
            >
              <Ionicons name="add" size={20} color="#fff" />
            </TouchableOpacity>
          </View>
          {(data.events || []).map((e) => (
            <View key={e.id} style={styles.event}>
              <Ionicons name={EVENT_ICONS[e.action] || 'ellipse-outline'} size={16} color={colors.primary} />
              <View style={{ flex: 1 }}>
                <Text style={[font, { color: tc.text, fontSize: 13 }]}>{e.message}</Text>
                <Text style={[font, styles.meta, { color: tc.textSecondary }]}>{e.actor_name} · {fmtDate(e.created_at)}</Text>
              </View>
            </View>
          ))}
        </Card>
      </>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tc.background }]}>
      <Header title="Dossier de fraude" subtitle={data?.reference || ''} showBack />
      {loading ? (
        <View style={styles.center}><ActivityIndicator size="large" color={colors.primary} /></View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={[font, { color: '#D32F2F', textAlign: 'center' }]}>{error}</Text>
          <TouchableOpacity onPress={() => load()} style={{ marginTop: spacing.md }}>
            <Text style={[font, { color: colors.primary }]}>Réessayer</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load({ silent: true }); }} colors={[colors.primary]} />}
        >
          {body()}
        </ScrollView>
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  content: { padding: spacing.md, paddingBottom: 90, maxWidth: 900, width: '100%', alignSelf: 'center' },
  hero: { borderWidth: 1.5, borderRadius: 14, padding: spacing.md, marginBottom: spacing.md },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
  bigScore: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  bigScoreText: { color: '#fff', fontSize: 18 },
  heroTitle: { fontSize: 16 },
  meta: { fontSize: 12 },
  pill: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12 },
  card: { borderRadius: 12, padding: spacing.md, marginBottom: spacing.md },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: spacing.sm },
  cardTitle: { fontSize: 15 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10 },
  btnText: { color: '#fff', fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 8 },
  link: { flexDirection: 'row', alignItems: 'center', marginTop: 8, gap: 4 },
  signal: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 8, gap: 3 },
  signalHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  evidence: { fontSize: 13, marginLeft: 22 },
  row: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 8, gap: 2 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addBtn: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  event: { flexDirection: 'row', gap: 8, paddingVertical: 6 },
});

export default FraudCaseDetailScreen;

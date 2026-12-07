// src/screens/admin/FraudCasesScreen.js
//
// Menu admin « Fraude » : liste des dossiers de fraude suspectée.
// L'application calcule un score de risque et ouvre un dossier avec les preuves ;
// c'est l'ADMIN qui décide (fraude confirmée / faux positif). Données réelles, rafraîchies toutes les 20 s.
import { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  TextInput,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { colors, spacing, typography } from '../../theme';
import Header from '../../components/common/Header';
import fraudService, { LEVEL_META, STATUS_META, CATEGORY_ICONS } from '../../services/fraudService';
import { toast } from '../../utils/toast';

const POLL_MS = 20000;
const PAGE = 30;
const font = { fontFamily: typography.fontFamily.regular };
const fontBold = { fontFamily: typography.fontFamily.bold, fontWeight: '700' };

const STATUS_FILTERS = [
  ['open', 'À traiter'],
  ['new', 'Nouveaux'],
  ['investigating', 'En cours'],
  ['confirmed', 'Confirmés'],
  ['dismissed', 'Faux positifs'],
  ['all', 'Tous'],
];
const LEVEL_FILTERS = [
  ['all', 'Tous niveaux'],
  ['critical', 'Critique'],
  ['high', 'Élevé'],
  ['medium', 'Moyen'],
];
const ROLE_FILTERS = [
  ['all', 'Tous'],
  ['CLIENT', 'Clients'],
  ['THERAPIST', 'Thérapeutes'],
];

export const fmtDate = (d) => {
  if (!d) return '–';
  const base = String(d).replace(' ', 'T');
  const iso = /[zZ]$|[+-]\d\d:?\d\d$/.test(base) ? base : `${base}Z`;
  return new Date(iso).toLocaleString('fr-FR', { timeZone: 'Indian/Antananarivo' });
};

const FraudCasesScreen = () => {
  const { colors: tc } = useTheme();
  const navigation = useNavigation();

  const [overview, setOverview] = useState(null);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('open');
  const [level, setLevel] = useState('all');
  const [role, setRole] = useState('all');
  const [query, setQuery] = useState('');
  const [dq, setDq] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [error, setError] = useState(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDq(query.trim()), 400);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
      const [ov, list] = await Promise.all([
        fraudService.getOverview(),
        fraudService.getCases({ status, level, role, q: dq, limit: PAGE, offset: 0 }),
      ]);
      if (!mounted.current) return;
      if (ov.success) setOverview(ov.data);
      if (list.success) {
        setItems(list.data?.items || []);
        setTotal(list.data?.total || 0);
        setError(null);
      } else {
        setError(list.error);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [status, level, role, dq]
  );

  useFocusEffect(
    useCallback(() => {
      load();
      const id = setInterval(() => load({ silent: true }), POLL_MS);
      return () => clearInterval(id);
    }, [load])
  );

  const loadMore = async () => {
    if (loadingMore || items.length >= total) return;
    setLoadingMore(true);
    const res = await fraudService.getCases({ status, level, role, q: dq, limit: PAGE, offset: items.length });
    if (res.success && mounted.current) setItems((prev) => [...prev, ...(res.data?.items || [])]);
    if (mounted.current) setLoadingMore(false);
  };

  const runScan = async () => {
    setScanning(true);
    setScanResult(null);
    const res = await fraudService.scanNow(720);
    if (!mounted.current) return;
    setScanning(false);
    if (res.success) {
      const d = res.data || {};
      setScanResult({ ...d, at: new Date() });
      if (d.created > 0) toast.success(`${d.created} nouveau(x) dossier(s) ouvert(s)`);
      else if (d.errors > 0) toast.error("L'analyse a rencontré des erreurs");
      else toast.success('Analyse terminée : aucun comportement suspect');
      load({ silent: true });
    } else {
      setScanResult({ failed: true, error: res.error, at: new Date() });
      toast.error(res.error);
    }
  };

  const open = (item) => navigation.navigate('FraudCaseDetail', { caseId: item.id });

  const chips = (options, value, onChange) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
      {options.map(([key, label]) => {
        const active = value === key;
        return (
          <TouchableOpacity
            key={key}
            onPress={() => onChange(key)}
            style={[styles.chip, { backgroundColor: active ? colors.primary : tc.surface, borderColor: tc.border }]}
          >
            <Text style={[font, styles.chipText, { color: active ? '#fff' : tc.text }]}>{label}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );

  const renderScanResult = () => {
    if (!scanResult) return null;
    if (scanResult.failed) {
      return (
        <View style={[styles.scanCard, { borderColor: '#D32F2F', backgroundColor: tc.surface }]}>
          <Text style={[fontBold, { color: '#D32F2F' }]}>L'analyse a échoué</Text>
          <Text style={[font, styles.meta, { color: tc.textSecondary }]}>{scanResult.error}</Text>
        </View>
      );
    }
    const d = scanResult;
    const ok = !d.errors;
    return (
      <View style={[styles.scanCard, { borderColor: ok ? '#2E8B57' : '#F5A623', backgroundColor: tc.surface }]}>
        <Text style={[fontBold, { color: tc.text }]}>
          Analyse terminée ({d.hours >= 24 ? `${Math.round(d.hours / 24)} derniers jours` : `${d.hours} h`})
        </Text>
        <Text style={[font, styles.meta, { color: tc.text }]}>
          {d.analyzed} compte(s) analysé(s) sur {d.considered} actif(s) · {d.created} dossier(s) créé(s) · {d.updated} mis à jour
          {d.escalated ? ` · ${d.escalated} escaladé(s)` : ''}
        </Text>
        {d.created === 0 && d.updated === 0 && !d.errors ? (
          <Text style={[font, styles.meta, { color: '#2E8B57' }]}>
            Aucun comportement suspect détecté : les comptes analysés sont sous le seuil d'alerte.
          </Text>
        ) : null}
        {d.truncated ? (
          <Text style={[font, styles.meta, { color: '#F5A623' }]}>
            Analyse limitée aux premiers comptes : relancez ou réduisez la période.
          </Text>
        ) : null}
        {d.errors ? (
          <Text style={[font, styles.meta, { color: '#D32F2F' }]}>
            {d.errors} erreur(s){d.first_error ? ` : ${d.first_error}` : ''}
          </Text>
        ) : null}
        {(d.top || []).length > 0 ? (
          <View style={{ marginTop: 6 }}>
            <Text style={[font, styles.meta, { color: tc.textSecondary }]}>Comptes au score le plus élevé :</Text>
            {d.top.map((t) => (
              <Text key={`${t.user_id}`} style={[font, styles.meta, { color: tc.text }]}>
                • {t.name} ({t.role === 'THERAPIST' ? 'thérapeute' : 'client'}) : {t.percent}%
                {t.qualifies ? ' · dossier' : ' · sous le seuil'}
              </Text>
            ))}
          </View>
        ) : null}
        <Text style={[font, styles.meta, { color: tc.textSecondary }]}>Durée : {d.duration_s} s</Text>
      </View>
    );
  };

  const renderThreat = () => {
    if (!overview) return null;
    const th = overview.threat || {};
    const color = { critical: '#D32F2F', high: '#F4511E', elevated: '#F5A623', normal: '#2E8B57' }[th.level] || '#2E8B57';
    const ol = overview.open_by_level || {};
    return (
      <View style={[styles.threat, { borderColor: color, backgroundColor: tc.surface }]}>
        <View style={styles.threatHead}>
          <Ionicons name="shield-checkmark" size={22} color={color} />
          <Text style={[fontBold, styles.threatTitle, { color }]}>Niveau d'alerte : {th.label}</Text>
        </View>
        <Text style={[font, { color: tc.textSecondary }]}>{th.message}</Text>
        <View style={styles.statsRow}>
          {['critical', 'high', 'medium'].map((l) => (
            <View key={l} style={styles.stat}>
              <Text style={[fontBold, styles.statValue, { color: LEVEL_META[l].color }]}>{ol[l] || 0}</Text>
              <Text style={[font, styles.statLabel, { color: tc.textSecondary }]}>{LEVEL_META[l].label}</Text>
            </View>
          ))}
          <View style={styles.stat}>
            <Text style={[fontBold, styles.statValue, { color: tc.text }]}>{overview.last_24h || 0}</Text>
            <Text style={[font, styles.statLabel, { color: tc.textSecondary }]}>24 h</Text>
          </View>
        </View>
        <Text style={[font, styles.hint, { color: tc.textSecondary }]}>
          Un dossier est une alerte à examiner, pas une condamnation : vous décidez après avoir vu les preuves.
        </Text>
      </View>
    );
  };

  const renderItem = ({ item }) => {
    const lv = LEVEL_META[item.risk_level] || LEVEL_META.low;
    const st = STATUS_META[item.status] || STATUS_META.new;
    return (
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => open(item)}
        style={[styles.card, { backgroundColor: tc.surface, borderLeftColor: lv.color }]}
      >
        <View style={styles.cardTop}>
          <View style={[styles.iconBox, { backgroundColor: `${lv.color}22` }]}>
            <Ionicons name={CATEGORY_ICONS[item.category] || 'warning-outline'} size={20} color={lv.color} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[fontBold, styles.cardTitle, { color: tc.text }]} numberOfLines={2}>
              {item.title}
            </Text>
            <Text style={[font, styles.meta, { color: tc.textSecondary }]} numberOfLines={1}>
              {item.subject_role === 'CLIENT' ? 'Client' : 'Thérapeute'} · {item.subject_name}
            </Text>
          </View>
          <View style={[styles.score, { backgroundColor: lv.color }]}>
            <Text style={[fontBold, styles.scoreText]}>{item.risk_percent}%</Text>
          </View>
        </View>
        <View style={styles.cardBottom}>
          <View style={[styles.pill, { backgroundColor: `${st.color}22` }]}>
            <Text style={[font, styles.pillText, { color: st.color }]}>{st.label}</Text>
          </View>
          <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
            {item.reference} · {item.category_label}
            {item.booking_id ? ` · Réservation #${item.booking_id}` : ''}
          </Text>
        </View>
        <Text style={[font, styles.meta, { color: tc.textSecondary }]}>
          {item.signal_count} signal(aux) · dernière activité {fmtDate(item.last_seen_at)}
        </Text>
      </TouchableOpacity>
    );
  };

  const header = (
    <View>
      {renderThreat()}
      <TouchableOpacity
        style={[styles.scanBtn, { backgroundColor: colors.primary, opacity: scanning ? 0.7 : 1 }]}
        onPress={runScan}
        disabled={scanning}
      >
        {scanning ? <ActivityIndicator color="#fff" /> : <Ionicons name="scan-outline" size={18} color="#fff" />}
        <Text style={[fontBold, styles.scanText]}>Lancer une analyse maintenant</Text>
      </TouchableOpacity>
      {renderScanResult()}
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Rechercher (n° dossier, réservation, texte...)"
        placeholderTextColor={tc.textSecondary}
        style={[font, styles.search, { color: tc.text, backgroundColor: tc.surface }]}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {chips(STATUS_FILTERS, status, setStatus)}
      {chips(LEVEL_FILTERS, level, setLevel)}
      {chips(ROLE_FILTERS, role, setRole)}
      <Text style={[font, styles.count, { color: tc.textSecondary }]}>{total} dossier(s)</Text>
      {error ? <Text style={[font, { color: '#D32F2F', marginBottom: spacing.sm }]}>{error}</Text> : null}
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tc.background }]}>
      <Header title="Fraude" subtitle="Dossiers de fraude suspectée et décisions" showBack />
      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => String(i.id)}
          renderItem={renderItem}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="checkmark-circle-outline" size={44} color="#2E8B57" />
              <Text style={[font, { color: tc.textSecondary, marginTop: spacing.sm, textAlign: 'center' }]}>
                Aucun dossier pour ces filtres.
              </Text>
            </View>
          }
          ListFooterComponent={loadingMore ? <ActivityIndicator style={{ margin: spacing.md }} color={colors.primary} /> : null}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load({ silent: true });
              }}
              colors={[colors.primary]}
            />
          }
          contentContainerStyle={styles.list}
        />
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: spacing.md, paddingBottom: 80, maxWidth: 900, width: '100%', alignSelf: 'center' },
  threat: { borderWidth: 1.5, borderRadius: 14, padding: spacing.md, marginBottom: spacing.md },
  threatHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  threatTitle: { fontSize: 16 },
  statsRow: { flexDirection: 'row', justifyContent: 'space-around', marginVertical: spacing.sm },
  stat: { alignItems: 'center' },
  statValue: { fontSize: 22 },
  statLabel: { fontSize: 12 },
  hint: { fontSize: 12, marginTop: 4 },
  scanBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 12, borderRadius: 12, marginBottom: spacing.sm },
  scanCard: { borderWidth: 1.5, borderRadius: 12, padding: spacing.md, marginBottom: spacing.sm, gap: 3 },
  scanText: { color: '#fff', fontSize: 14 },
  search: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: spacing.sm },
  chipRow: { marginBottom: spacing.sm, flexGrow: 0 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 18, borderWidth: 1, marginRight: 8 },
  chipText: { fontSize: 13 },
  count: { fontSize: 12, marginBottom: spacing.sm },
  card: { borderRadius: 12, padding: spacing.md, marginBottom: spacing.sm, borderLeftWidth: 5, gap: 6 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBox: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 15 },
  meta: { fontSize: 12 },
  score: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
  scoreText: { color: '#fff', fontSize: 13 },
  cardBottom: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  pill: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 10 },
  pillText: { fontSize: 12 },
  empty: { alignItems: 'center', padding: spacing.xl },
});

export default FraudCasesScreen;

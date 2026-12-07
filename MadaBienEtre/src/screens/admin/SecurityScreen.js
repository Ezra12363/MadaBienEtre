// src/screens/admin/SecurityScreen.js
//
// Menu admin « Sécurité » : tableau de bord des incidents de sécurité.
//  - Onglet « Incidents » : journal filtrable (connexions suspectes, attaques web,
//    accès interdits, SSH / sudo / ports / fichiers modifiés sur le serveur Linux...)
//  - Onglet « Serveur »   : état de la machine + activité par catégorie + IP les plus actives
//  - Onglet « IP bloquées » : bloquer / débloquer une adresse IP
// Données RÉELLES uniquement, rafraîchies toutes les 20 s.
import { useState, useCallback, useRef, useEffect } from 'react';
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
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { colors, spacing, typography } from '../../theme';
import Header from '../../components/common/Header';
import securityService, {
  SEVERITY_META,
  CATEGORY_META,
  THREAT_META,
  STATUS_META,
} from '../../services/securityService';
import { confirmAction } from '../../utils/confirm';
import { toast } from '../../utils/toast';

const POLL_MS = 20000;
const PAGE = 40;

const SEVERITY_FILTERS = [
  ['all', 'Toutes'],
  ['critical', 'Critique'],
  ['high', 'Élevée'],
  ['medium', 'Moyenne'],
  ['low', 'Faible'],
];

const STATUS_FILTERS = [
  ['all', 'Tous'],
  ['new', 'Nouveaux'],
  ['acknowledged', 'Pris en compte'],
  ['resolved', 'Résolus'],
];

const font = { fontFamily: typography.fontFamily.regular };
const fontBold = { fontFamily: typography.fontFamily.bold, fontWeight: '700' };

const fmtDate = (d) => {
  if (!d) return 'N/A';
  const base = String(d).replace(' ', 'T');
  const iso = /[zZ]$|[+-]\d\d:?\d\d$/.test(base) ? base : `${base}Z`;
  return new Date(iso).toLocaleString('fr-FR');
};

const bytes = (n) => {
  if (n == null) return '–';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
};

// ------------------------------------------------------------------
// Petite jauge horizontale
// ------------------------------------------------------------------
const Gauge = ({ label, percent, detail, themeColors }) => {
  const p = percent == null ? 0 : Math.max(0, Math.min(100, percent));
  const color = p >= 90 ? '#D32F2F' : p >= 75 ? '#F5A623' : '#2E8B57';
  return (
    <View style={{ marginBottom: spacing.sm }}>
      <View style={styles.gaugeHead}>
        <Text style={[font, styles.gaugeLabel, { color: themeColors.text }]}>{label}</Text>
        <Text style={[font, styles.gaugeValue, { color: themeColors.textSecondary }]}>
          {percent == null ? 'indisponible' : `${percent} %`}
          {detail ? `  ·  ${detail}` : ''}
        </Text>
      </View>
      <View style={styles.gaugeTrack}>
        <View style={[styles.gaugeFill, { width: `${p}%`, backgroundColor: color }]} />
      </View>
    </View>
  );
};

// ------------------------------------------------------------------
// Écran
// ------------------------------------------------------------------
const SecurityScreen = () => {
  const { colors: themeColors } = useTheme();

  const [tab, setTab] = useState('events'); // events | server | blocked
  const [overview, setOverview] = useState(null);
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [blocked, setBlocked] = useState([]);
  const [severity, setSeverity] = useState('all');
  const [status, setStatus] = useState('new');
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [newIp, setNewIp] = useState('');
  const [newReason, setNewReason] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const mounted = useRef(true);
  const hasLoaded = useRef(false);

  useEffect(() => () => { mounted.current = false; }, []);

  // Recherche : on attend la fin de la frappe (évite une requête par lettre)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 400);
    return () => clearTimeout(t);
  }, [query]);

  const filters = { severity, status, category, q: debouncedQuery };

  const load = useCallback(
    async ({ silent = false } = {}) => {
      // Spinner plein écran seulement au 1er chargement (sinon le champ de recherche perd le focus)
      if (!silent && !hasLoaded.current) setLoading(true);
      const [ov, ev, bl] = await Promise.all([
        securityService.getOverview(24),
        securityService.getEvents({ ...filters, limit: PAGE, offset: 0 }),
        securityService.getBlockedIPs(),
      ]);
      if (!mounted.current) return;
      if (ov.success) setOverview(ov.data);
      if (ev.success) {
        setEvents(ev.data?.items || []);
        setTotal(ev.data?.total || 0);
        setError(null);
      } else {
        setError(ev.error);
      }
      if (bl.success) setBlocked(bl.data?.items || []);
      hasLoaded.current = true;
      setLoading(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [severity, status, category, debouncedQuery]
  );

  useFocusEffect(
    useCallback(() => {
      load();
      const timer = setInterval(() => load({ silent: true }), POLL_MS);
      return () => clearInterval(timer);
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load({ silent: true });
    setRefreshing(false);
  };

  const loadMore = async () => {
    if (loadingMore || events.length >= total) return;
    setLoadingMore(true);
    const res = await securityService.getEvents({ ...filters, limit: PAGE, offset: events.length });
    if (mounted.current && res.success) setEvents((prev) => [...prev, ...(res.data?.items || [])]);
    if (mounted.current) setLoadingMore(false);
  };

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------
  const changeStatus = async (item, next) => {
    const res = await securityService.setEventStatus(item.id, next);
    if (!res.success) return toast.error(res.error);
    toast.success(next === 'resolved' ? 'Incident résolu' : 'Incident pris en compte');
    load({ silent: true });
  };

  const ackAll = () =>
    confirmAction({
      title: 'Tout marquer comme pris en compte ?',
      message:
        'Tous les incidents nouveaux de gravité faible à élevée seront marqués « pris en compte ». ' +
        'Les incidents CRITIQUES restent à traiter un par un.',
      confirmText: 'Confirmer',
      onConfirm: async () => {
        const res = await securityService.acknowledgeAll('high');
        if (!res.success) return toast.error(res.error);
        toast.success(`${res.data?.updated ?? 0} incident(s) pris en compte`);
        load({ silent: true });
      },
    });

  const doBlock = (ip, reason, minutes) =>
    confirmAction({
      title: `Bloquer l'IP ${ip} ?`,
      message:
        "Cette adresse ne pourra plus utiliser l'application (toutes les requêtes seront refusées). " +
        'Attention : une IP partagée (Wi-Fi, opérateur mobile) peut bloquer des utilisateurs légitimes.',
      confirmText: 'Bloquer',
      destructive: true,
      onConfirm: async () => {
        const res = await securityService.blockIP(ip, reason, minutes);
        if (!res.success) return toast.error(res.error);
        toast.success(`IP ${ip} bloquée`);
        setNewIp('');
        setNewReason('');
        load({ silent: true });
      },
    });

  const doUnblock = (item) =>
    confirmAction({
      title: `Débloquer ${item.ip} ?`,
      message: 'Cette adresse pourra de nouveau accéder à l\'application.',
      confirmText: 'Débloquer',
      onConfirm: async () => {
        const res = await securityService.unblockIP(item.id);
        if (!res.success) return toast.error(res.error);
        toast.success(`IP ${item.ip} débloquée`);
        load({ silent: true });
      },
    });

  // ------------------------------------------------------------------
  // Blocs d'interface
  // ------------------------------------------------------------------
  const threat = overview?.threat;
  const threatColor = THREAT_META[threat?.level]?.color || '#2E8B57';
  const totals = overview?.totals || {};

  const renderThreat = () => (
    <View style={[styles.threat, { backgroundColor: `${threatColor}18`, borderColor: threatColor }]}>
      <Ionicons name={THREAT_META[threat?.level]?.icon || 'shield-checkmark'} size={34} color={threatColor} />
      <View style={{ flex: 1, marginLeft: spacing.md }}>
        <Text style={[fontBold, styles.threatTitle, { color: threatColor }]}>
          Niveau de menace : {threat?.label || '…'}
        </Text>
        <Text style={[font, styles.threatText, { color: themeColors.text }]}>
          {threat?.message || 'Analyse en cours…'}
        </Text>
      </View>
    </View>
  );

  const renderStats = () => (
    <View style={styles.statsRow}>
      {[
        ['Critiques', totals.critical, '#D32F2F'],
        ['Élevées', totals.high, '#F4511E'],
        ['Non traités', totals.unhandled, '#F5A623'],
        ['IP bloquées', totals.blocked_ips, '#607D8B'],
      ].map(([label, value, color]) => (
        <View key={label} style={[styles.statBox, { backgroundColor: `${color}15` }]}>
          <Text style={[fontBold, styles.statNumber, { color }]}>{value ?? '–'}</Text>
          <Text style={[font, styles.statLabel, { color: themeColors.textSecondary }]}>{label}</Text>
        </View>
      ))}
    </View>
  );

  const renderTabs = () => (
    <View style={styles.tabs}>
      {[
        ['events', 'Incidents'],
        ['server', 'Serveur'],
        ['blocked', `IP bloquées${blocked.length ? ` (${blocked.length})` : ''}`],
      ].map(([key, label]) => (
        <TouchableOpacity key={key} style={[styles.tab, tab === key && styles.tabActive]} onPress={() => setTab(key)}>
          <Text style={[font, styles.tabText, { color: tab === key ? '#fff' : themeColors.text }]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  const chipRow = (items, value, setValue) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing.sm }}>
      {items.map(([key, label]) => (
        <TouchableOpacity
          key={key}
          onPress={() => setValue(key)}
          style={[styles.chip, value === key && styles.chipActive]}
        >
          <Text style={[font, styles.chipText, { color: value === key ? '#fff' : themeColors.text }]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );

  // ----- Incidents -----
  const renderEvent = ({ item }) => {
    const sev = SEVERITY_META[item.severity] || SEVERITY_META.low;
    const cat = CATEGORY_META[item.category] || { label: item.category, icon: 'shield-outline' };
    const st = STATUS_META[item.status] || STATUS_META.new;
    const open = expanded === item.id;
    return (
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => setExpanded(open ? null : item.id)}
        style={[styles.card, { backgroundColor: themeColors.surface, borderLeftColor: sev.color }]}
      >
        <View style={styles.cardHead}>
          <View style={[styles.sevBadge, { backgroundColor: `${sev.color}20` }]}>
            <Ionicons name={sev.icon} size={14} color={sev.color} />
            <Text style={[font, styles.sevText, { color: sev.color }]}>{sev.label}</Text>
          </View>
          <View style={styles.catBadge}>
            <Ionicons name={cat.icon} size={12} color={themeColors.textSecondary} />
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>{cat.label}</Text>
          </View>
          <Text style={[font, styles.statusText, { color: st.color }]}>{st.label}</Text>
        </View>

        <Text style={[font, styles.message, { color: themeColors.text }]} numberOfLines={open ? undefined : 3}>
          {item.message}
        </Text>

        <View style={styles.metaRow}>
          <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>🕒 {fmtDate(item.last_seen_at)}</Text>
          {item.count > 1 ? (
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>×{item.count}</Text>
          ) : null}
          {item.ip ? (
            <Text style={[font, styles.metaText, { color: item.ip_blocked ? '#D32F2F' : themeColors.textSecondary }]}>
              🌐 {item.ip}{item.ip_blocked ? ' (bloquée)' : ''}
            </Text>
          ) : null}
          <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>
            {item.source === 'host' ? '🖥️ serveur' : item.source === 'external' ? '📡 agent' : '📱 application'}
          </Text>
        </View>

        {open ? (
          <View style={styles.detailBox}>
            {item.email ? <Text style={[font, styles.detailLine, { color: themeColors.text }]}>Compte : {item.email}</Text> : null}
            {item.path ? (
              <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
                Requête : {item.method || ''} {item.path}
              </Text>
            ) : null}
            {item.user_agent ? (
              <Text style={[font, styles.detailLine, { color: themeColors.text }]} numberOfLines={3}>
                Client : {item.user_agent}
              </Text>
            ) : null}
            <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
              Première détection : {fmtDate(item.created_at)}
            </Text>
            {item.details
              ? Object.entries(item.details).map(([k, v]) => (
                  <Text key={k} style={[font, styles.detailLine, { color: themeColors.text }]}>
                    {k} : {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                  </Text>
                ))
              : null}
          </View>
        ) : null}

        <View style={styles.actionsRow}>
          {item.status === 'new' ? (
            <TouchableOpacity style={[styles.btn, { backgroundColor: '#F5A623' }]} onPress={() => changeStatus(item, 'acknowledged')}>
              <Ionicons name="eye" size={14} color="#fff" />
              <Text style={[font, styles.btnText]}>Pris en compte</Text>
            </TouchableOpacity>
          ) : null}
          {item.status !== 'resolved' ? (
            <TouchableOpacity style={[styles.btn, { backgroundColor: '#2E8B57' }]} onPress={() => changeStatus(item, 'resolved')}>
              <Ionicons name="checkmark-circle" size={14} color="#fff" />
              <Text style={[font, styles.btnText]}>Résolu</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={[styles.btn, { backgroundColor: '#78909C' }]} onPress={() => changeStatus(item, 'new')}>
              <Ionicons name="refresh" size={14} color="#fff" />
              <Text style={[font, styles.btnText]}>Rouvrir</Text>
            </TouchableOpacity>
          )}
          {item.ip && !item.ip_blocked ? (
            <TouchableOpacity
              style={[styles.btn, { backgroundColor: '#D32F2F' }]}
              onPress={() => doBlock(item.ip, `Incident #${item.id} : ${item.event_type}`, null)}
            >
              <Ionicons name="ban" size={14} color="#fff" />
              <Text style={[font, styles.btnText]}>Bloquer l'IP</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  };

  const eventsHeader = (
    <View>
      {renderThreat()}
      {renderStats()}
      {renderTabs()}
      {tab === 'events' ? (
        <>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Rechercher (IP, email, message, chemin...)"
            placeholderTextColor={themeColors.textSecondary}
            style={[font, styles.search, { color: themeColors.text, backgroundColor: themeColors.surface }]}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {chipRow(SEVERITY_FILTERS, severity, setSeverity)}
          {chipRow(STATUS_FILTERS, status, setStatus)}
          {chipRow(
            [['all', 'Toutes catégories'], ...Object.entries(CATEGORY_META).map(([k, v]) => [k, v.label])],
            category,
            setCategory
          )}
          <View style={styles.countRow}>
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>{total} incident(s)</Text>
            {totals.unhandled > 0 ? (
              <TouchableOpacity onPress={ackAll}>
                <Text style={[font, styles.link]}>Tout marquer comme pris en compte</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </>
      ) : null}
      {!!error && <Text style={[font, styles.errorText]}>{error}</Text>}
    </View>
  );

  // ----- Serveur -----
  const renderServer = () => {
    const h = overview?.host;
    const maxTimeline = Math.max(1, ...(overview?.timeline || []).map((p) => p.count));
    return (
      <View>
        <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
          <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>
            🖥️ Machine : {h?.hostname || '…'}
          </Text>
          <Text style={[font, styles.metaText, { color: themeColors.textSecondary, marginBottom: spacing.sm }]}>
            {h?.os || ''}
            {h?.last_scan ? `  ·  dernière analyse ${fmtDate(h.last_scan)}` : ''}
          </Text>
          {!h?.monitoring_enabled ? (
            <Text style={[font, styles.warnText]}>
              La surveillance de la machine est désactivée (SECURITY_HOST_MONITOR=False).
            </Text>
          ) : null}
          <Gauge label="Processeur (charge)" percent={h?.load_percent} themeColors={themeColors} />
          <Gauge
            label="Mémoire"
            percent={h?.memory?.used_percent}
            detail={h?.memory ? `${bytes(h.memory.available)} libres` : null}
            themeColors={themeColors}
          />
          <Gauge
            label="Disque"
            percent={h?.disk?.used_percent}
            detail={h?.disk ? `${bytes(h.disk.free)} libres` : null}
            themeColors={themeColors}
          />
          <View style={styles.checkRow}>
            <Ionicons
              name={h?.auth_log_readable ? 'checkmark-circle' : 'close-circle'}
              size={18}
              color={h?.auth_log_readable ? '#2E8B57' : '#F5A623'}
            />
            <Text style={[font, styles.detailLine, { color: themeColors.text, marginLeft: 6, flex: 1 }]}>
              Journal SSH / sudo (auth.log) : {h?.auth_log_readable ? 'surveillé' : 'non lisible'}
            </Text>
          </View>
          <View style={styles.checkRow}>
            <Ionicons
              name={h?.unexpected_ports?.length ? 'close-circle' : 'checkmark-circle'}
              size={18}
              color={h?.unexpected_ports?.length ? '#D32F2F' : '#2E8B57'}
            />
            <Text style={[font, styles.detailLine, { color: themeColors.text, marginLeft: 6, flex: 1 }]}>
              {h?.unexpected_ports?.length
                ? `Ports ouverts non autorisés : ${h.unexpected_ports.join(', ')}`
                : 'Aucun port inattendu en écoute'}
            </Text>
          </View>
          {h?.last_error ? <Text style={[font, styles.warnText]}>{h.last_error}</Text> : null}
          {!h?.is_linux ? (
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary, marginTop: 6 }]}>
              Ce serveur n'est pas sous Linux : certains contrôles (SSH, ports, charge) sont indisponibles.
            </Text>
          ) : null}
        </View>

        <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
          <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>Incidents sur 24 h (par heure)</Text>
          <View style={styles.chart}>
            {(overview?.timeline || []).map((p) => (
              <View key={p.t} style={styles.chartCol}>
                <View
                  style={[
                    styles.chartBar,
                    { height: Math.max(2, (p.count / maxTimeline) * 70), backgroundColor: p.count ? '#F4511E' : '#8883' },
                  ]}
                />
              </View>
            ))}
          </View>
        </View>

        <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
          <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>Par catégorie (24 h)</Text>
          {Object.keys(overview?.by_category || {}).length === 0 ? (
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>Aucun événement.</Text>
          ) : (
            Object.entries(overview.by_category).map(([k, n]) => (
              <TouchableOpacity
                key={k}
                style={styles.listRow}
                onPress={() => { setCategory(k); setStatus('all'); setTab('events'); }}
              >
                <Ionicons name={CATEGORY_META[k]?.icon || 'shield-outline'} size={18} color={colors.primary} />
                <Text style={[font, styles.listMain, { color: themeColors.text }]}>{CATEGORY_META[k]?.label || k}</Text>
                <Text style={[fontBold, { color: themeColors.text }]}>{n}</Text>
              </TouchableOpacity>
            ))
          )}
        </View>

        <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
          <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>IP les plus actives (suspectes)</Text>
          {(overview?.top_ips || []).length === 0 ? (
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>Aucune IP suspecte.</Text>
          ) : (
            overview.top_ips.map((r) => (
              <View key={r.ip} style={styles.listRow}>
                <Text style={[font, styles.listMain, { color: themeColors.text }]}>
                  {r.ip}{r.private ? ' (réseau local)' : ''}
                </Text>
                <Text style={[fontBold, { color: themeColors.text, marginRight: spacing.sm }]}>{r.count}</Text>
                {r.blocked ? (
                  <Text style={[font, styles.metaText, { color: '#D32F2F' }]}>bloquée</Text>
                ) : (
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: '#D32F2F' }]}
                    onPress={() => doBlock(r.ip, 'Bloquée depuis le tableau de bord sécurité', null)}
                  >
                    <Text style={[font, styles.btnText]}>Bloquer</Text>
                  </TouchableOpacity>
                )}
              </View>
            ))
          )}
        </View>

        <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
          <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>Configuration de la détection</Text>
          <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
            • Force brute : alerte après {overview?.settings?.brute_force_threshold ?? '–'} échecs de connexion
          </Text>
          <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
            • Limite de débit : {overview?.settings?.rate_limit_per_minute ?? '–'} requêtes / minute / IP
          </Text>
          <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
            • Blocage automatique : {overview?.settings?.auto_block ? 'activé' : 'désactivé'}
          </Text>
          <Text style={[font, styles.detailLine, { color: themeColors.text }]}>
            • Agents externes (fail2ban, Wazuh) : {overview?.settings?.ingest_enabled ? 'activés' : 'clé non configurée'}
          </Text>
        </View>
      </View>
    );
  };

  // ----- IP bloquées -----
  const renderBlocked = () => (
    <View>
      <View style={[styles.panel, { backgroundColor: themeColors.surface }]}>
        <Text style={[fontBold, styles.panelTitle, { color: themeColors.text }]}>Bloquer une adresse IP</Text>
        <TextInput
          value={newIp}
          onChangeText={setNewIp}
          placeholder="Adresse IP (ex. 41.204.12.9)"
          placeholderTextColor={themeColors.textSecondary}
          style={[font, styles.input, { color: themeColors.text, borderColor: themeColors.border }]}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="numbers-and-punctuation"
        />
        <TextInput
          value={newReason}
          onChangeText={setNewReason}
          placeholder="Raison (facultatif)"
          placeholderTextColor={themeColors.textSecondary}
          style={[font, styles.input, { color: themeColors.text, borderColor: themeColors.border }]}
        />
        <TouchableOpacity
          disabled={!newIp.trim()}
          style={[styles.btnWide, { backgroundColor: newIp.trim() ? '#D32F2F' : '#BDBDBD' }]}
          onPress={() => doBlock(newIp.trim(), newReason.trim(), null)}
        >
          <Ionicons name="ban" size={16} color="#fff" />
          <Text style={[font, styles.btnText]}>Bloquer</Text>
        </TouchableOpacity>
      </View>

      {blocked.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="shield-checkmark" size={56} color="#2E8B57" />
          <Text style={[font, styles.emptyText, { color: themeColors.textSecondary }]}>Aucune IP bloquée.</Text>
        </View>
      ) : (
        blocked.map((b) => (
          <View key={b.id} style={[styles.card, { backgroundColor: themeColors.surface, borderLeftColor: '#D32F2F' }]}>
            <View style={styles.cardHead}>
              <Text style={[fontBold, { color: themeColors.text, flex: 1 }]}>{b.ip}</Text>
              <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>
                {b.automatic ? 'automatique' : 'manuel'}
              </Text>
            </View>
            {b.reason ? <Text style={[font, styles.message, { color: themeColors.text }]}>{b.reason}</Text> : null}
            <Text style={[font, styles.metaText, { color: themeColors.textSecondary }]}>
              Depuis {fmtDate(b.created_at)} · {b.expires_at ? `jusqu'au ${fmtDate(b.expires_at)}` : 'permanent'}
            </Text>
            <View style={styles.actionsRow}>
              <TouchableOpacity style={[styles.btn, { backgroundColor: '#2E8B57' }]} onPress={() => doUnblock(b)}>
                <Ionicons name="lock-open" size={14} color="#fff" />
                <Text style={[font, styles.btnText]}>Débloquer</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      )}
    </View>
  );

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: themeColors.background }]}>
      <View style={[styles.container, { backgroundColor: themeColors.background }]}>
        <Header title="Sécurité" subtitle="Incidents, serveur et accès suspects" showBack />
        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[font, { color: themeColors.textSecondary, marginTop: spacing.md }]}>Analyse en cours...</Text>
          </View>
        ) : (
          <FlatList
            data={tab === 'events' ? events : []}
            renderItem={renderEvent}
            keyExtractor={(item) => String(item.id)}
            ListHeaderComponent={eventsHeader}
            ListFooterComponent={
              tab === 'server' ? renderServer() : tab === 'blocked' ? renderBlocked() : loadingMore ? (
                <ActivityIndicator color={colors.primary} style={{ margin: spacing.md }} />
              ) : null
            }
            ListEmptyComponent={
              tab === 'events' ? (
                <View style={styles.empty}>
                  <Ionicons name="shield-checkmark" size={64} color="#2E8B57" />
                  <Text style={[fontBold, styles.emptyTitle, { color: themeColors.text }]}>Aucun incident</Text>
                  <Text style={[font, styles.emptyText, { color: themeColors.textSecondary }]}>
                    Aucun incident ne correspond à ces filtres.
                  </Text>
                </View>
              ) : null
            }
            onEndReached={tab === 'events' ? loadMore : undefined}
            onEndReachedThreshold={0.4}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} />}
            showsVerticalScrollIndicator={false}
          />
        )}
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: { flex: 1 },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  list: { padding: spacing.md, flexGrow: 1 },
  threat: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 16, padding: spacing.md, marginBottom: spacing.md },
  threatTitle: { fontSize: typography.fontSize.lg },
  threatText: { fontSize: typography.fontSize.sm, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  statBox: { flex: 1, borderRadius: 14, paddingVertical: spacing.sm, alignItems: 'center' },
  statNumber: { fontSize: 22 },
  statLabel: { fontSize: 11, marginTop: 2 },
  tabs: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  tab: { flex: 1, paddingVertical: spacing.sm, borderRadius: 12, alignItems: 'center', backgroundColor: '#8881' },
  tabActive: { backgroundColor: colors.primary },
  tabText: { fontSize: typography.fontSize.sm, fontWeight: '500' },
  search: { borderRadius: 12, paddingHorizontal: spacing.md, paddingVertical: 10, marginBottom: spacing.sm, fontSize: typography.fontSize.sm },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: 16, backgroundColor: '#8881', marginRight: spacing.xs },
  chipActive: { backgroundColor: colors.primary },
  chipText: { fontSize: typography.fontSize.sm, fontWeight: '500' },
  countRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  link: { color: colors.primary, fontSize: typography.fontSize.sm, fontWeight: '600' },
  errorText: { color: colors.error, marginBottom: spacing.sm, fontSize: typography.fontSize.sm },
  warnText: { color: '#E65100', fontSize: typography.fontSize.sm, marginTop: 6, lineHeight: 19 },
  card: { padding: spacing.md, borderRadius: 14, marginBottom: spacing.sm, borderLeftWidth: 4, elevation: 2, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 4 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  sevBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: 8 },
  sevText: { fontSize: 11, fontWeight: '600' },
  catBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  statusText: { marginLeft: 'auto', fontSize: 11, fontWeight: '600' },
  message: { fontSize: typography.fontSize.md, lineHeight: 21, marginTop: spacing.sm },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginTop: 6 },
  metaText: { fontSize: 11 },
  detailBox: { marginTop: spacing.sm, padding: spacing.sm, borderRadius: 10, backgroundColor: '#8881' },
  detailLine: { fontSize: typography.fontSize.sm, lineHeight: 19, marginTop: 2 },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6, paddingHorizontal: spacing.md, borderRadius: 8 },
  btnWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 10, marginTop: spacing.sm },
  btnText: { color: '#fff', fontSize: typography.fontSize.sm, fontWeight: '500' },
  panel: { borderRadius: 14, padding: spacing.md, marginBottom: spacing.md },
  panelTitle: { fontSize: typography.fontSize.md, marginBottom: spacing.sm },
  gaugeHead: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  gaugeLabel: { fontSize: typography.fontSize.sm },
  gaugeValue: { fontSize: 12 },
  gaugeTrack: { height: 8, borderRadius: 4, backgroundColor: '#8882', overflow: 'hidden' },
  gaugeFill: { height: 8, borderRadius: 4 },
  checkRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', height: 76, gap: 2 },
  chartCol: { flex: 1, justifyContent: 'flex-end' },
  chartBar: { width: '100%', borderRadius: 2 },
  listRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, gap: spacing.sm },
  listMain: { flex: 1, fontSize: typography.fontSize.sm },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: spacing.md, paddingVertical: 10, marginBottom: spacing.sm, fontSize: typography.fontSize.sm },
  empty: { alignItems: 'center', paddingTop: spacing.xl },
  emptyTitle: { fontSize: typography.fontSize.lg, marginTop: spacing.md },
  emptyText: { fontSize: typography.fontSize.md, textAlign: 'center', marginTop: spacing.xs },
});

export default SecurityScreen;

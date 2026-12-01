// src/screens/admin/ApprovalDetailScreen.js
//
// PAGE « Dossier de candidature » (remplace l'ancienne modale de
// ApprovalsScreen). Ouverte depuis la liste :
//   navigation.navigate('ApprovalDetail', { therapistId, therapist })
// Approuver / Rejeter (avec motif obligatoire) puis retour à la liste.

import { useState, useCallback, useRef, useEffect } from 'react';
import { Text, StyleSheet } from 'react-native';

import { useTheme } from '../../context/ThemeContext';
import { colors } from '../../theme';
import adminService from '../../services/adminService';
import AdminSpecialtiesManager from '../../components/admin/AdminSpecialtiesManager';
import { normalizeMediaUrl } from '../../utils/mediaUrl';
import {
  ActionButton,
  ActionRow,
  AdminConfirmDialog,
  AdminImageViewer,
  Badge,
  DetailAvatar,
  DetailCard,
  DetailColumns,
  DetailLoading,
  DetailNotFound,
  DetailScaffold,
  DocumentBlock,
  InfoGrid,
  InfoItem,
  ProfileHero,
  downloadAdminDocument,
  formatDate,
  formatMoney,
  useAdminToast,
} from '../../components/admin/AdminDetailKit';
import { typography } from '../../theme';

import { getDisplayName } from '../../utils/userName';
const ApprovalDetailScreen = ({ navigation, route }) => {
  const { colors: themeColors } = useTheme();

  const initialTherapist = route?.params?.therapist || null;
  // L'identifiant peut venir de la liste, d'une notification (therapistId) ou d'un userId
  const therapistId =
    route?.params?.therapistId ?? initialTherapist?.id ?? route?.params?.userId;

  const [therapist, setTherapist] = useState(initialTherapist);
  const [loading, setLoading] = useState(!initialTherapist);
  const [notFound, setNotFound] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [viewer, setViewer] = useState(null);
  const [confirm, setConfirm] = useState(null); // 'approve' | 'reject' | null
  const [processing, setProcessing] = useState(false);

  const { toast, showToast } = useAdminToast();

  const mounted = useRef(true);
  const therapistRef = useRef(initialTherapist);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    therapistRef.current = therapist;
  }, [therapist]);

  /* ----------------------------------------------------------
     CHARGEMENT — même source que la liste (getPendingTherapists)
  ---------------------------------------------------------- */

  const fetchTherapist = useCallback(async () => {
    try {
      const data = await adminService.getPendingTherapists();

      if (!mounted.current) return null;

      if (Array.isArray(data)) {
        const found = data.find((t) => String(t.id) === String(therapistId));

        if (found) {
          setTherapist(found);
          setNotFound(false);
          return found;
        }
      }

      // Plus dans la liste « en attente » (déjà traitée) : on charge le dossier
      // directement par son identifiant pour afficher son statut actuel.
      const application = await adminService.getTherapistApplication(therapistId);
      if (!mounted.current) return null;
      if (application) {
        setTherapist(application);
        setNotFound(false);
        return application;
      }

      if (!therapistRef.current) setNotFound(true);
    } catch (err) {
      console.error('Erreur chargement demande:', err);
      if (mounted.current && !therapistRef.current) setNotFound(true);
    }

    return null;
  }, [therapistId]);

  useEffect(() => {
    let active = true;

    fetchTherapist().finally(() => {
      if (active && mounted.current) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [fetchTherapist]);

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchTherapist();
    if (mounted.current) setRefreshing(false);
  };

  const goBack = useCallback(() => {
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
    } else {
      navigation.navigate('Approvals');
    }
  }, [navigation]);

  /* ----------------------------------------------------------
     APPROUVER / REJETER
  ---------------------------------------------------------- */

  const handleConfirm = async (reason) => {
    if (!therapist?.id || !confirm) return;

    setProcessing(true);

    try {
      if (confirm === 'approve') {
        await adminService.approveTherapist(therapist.id);
      } else {
        await adminService.rejectTherapist(therapist.id, reason);
      }

      // Retour à la liste (qui se recharge au focus)
      if (mounted.current) {
        setConfirm(null);
        setProcessing(false);
      }
      goBack();
    } catch (e) {
      console.error('Erreur action approbation:', e);
      if (mounted.current) {
        setProcessing(false);
        showToast(
          e?.message || 'Une erreur est survenue pendant cette opération.',
          'error'
        );
      }
    }
  };

  /* ----------------------------------------------------------
     DOCUMENTS
  ---------------------------------------------------------- */

  const openViewer = (uri, title, fileName) => {
    if (!uri) return;
    setViewer({ uri, title, fileName });
  };

  const download = (url, fileName) => downloadAdminDocument(url, fileName, showToast);

  /* ============================================================
     RENDER
  ============================================================ */

  if (loading) {
    return (
      <DetailScaffold title="Dossier de candidature" toast={toast}>
        <DetailLoading text="Chargement du dossier..." />
      </DetailScaffold>
    );
  }

  if (!therapist) {
    return (
      <DetailScaffold title="Dossier de candidature" toast={toast}>
        <DetailNotFound
          text={
            notFound
              ? 'Cette demande est introuvable ou a déjà été traitée'
              : 'Impossible de charger la demande'
          }
          onBack={goBack}
        />
      </DetailScaffold>
    );
  }

  const displayName = getDisplayName(therapist) || 'Nom non renseigné';

  // Statut du dossier : les actions disponibles dépendent de lui
  const status = String(therapist.verification_status || 'pending').toLowerCase();
  const statusBadge =
    status === 'approved'
      ? { label: 'Approuvé', color: '#16A34A' }
      : status === 'rejected'
      ? { label: 'Refusé', color: '#DC2626' }
      : { label: 'En attente', color: '#F59E0B' };
  const canApprove = status !== 'approved';
  const canReject = status !== 'rejected';
  const hasCin = !!therapist.identity_document_url;

  const hero = (
    <ProfileHero
      avatar={
        <DetailAvatar
          uri={normalizeMediaUrl(therapist.profile_image)}
          name={getDisplayName(therapist)}
          color={colors.primary}
          size={88}
        />
      }
      name={displayName}
      email={therapist.email || 'Email non renseigné'}
      badges={
        <>
          <Badge label={statusBadge.label} color={statusBadge.color} dot />
          <Badge
            label={therapist.is_active ? 'Compte actif' : 'Compte inactif'}
            color={therapist.is_active ? '#16A34A' : '#6B7280'}
          />
        </>
      }
    />
  );

  const side = (
    <DetailCard title="Décision" icon="checkmark-done-outline">
      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.hint, { color: themeColors.textSecondary }]}>
        {status === 'pending'
          ? "Vérifiez le dossier puis approuvez ou rejetez la candidature. Approuver active le compte ; un motif est obligatoire en cas de rejet."
          : status === 'approved'
          ? 'Ce thérapeute a déjà été approuvé. Vous pouvez encore révoquer la validation.'
          : 'Cette demande a été refusée. Vous pouvez encore l’approuver.'}
      </Text>

      <ActionRow>
        {canReject && (
          <ActionButton
            icon="close-circle-outline"
            label="Rejeter"
            color="#DC2626"
            disabled={processing}
            onPress={() => setConfirm('reject')}
          />
        )}
        {canApprove && (
          <ActionButton
            icon="checkmark-circle-outline"
            label="Approuver"
            color="#16A34A"
            disabled={processing}
            onPress={() => setConfirm('approve')}
          />
        )}
      </ActionRow>
    </DetailCard>
  );

  const main = (
    <>
      <DetailCard title="Informations du candidat" icon="person-outline">
        <InfoGrid>
          <InfoItem icon="mail-outline" label="Email" value={therapist.email} />
          <InfoItem icon="call-outline" label="Téléphone" value={therapist.phone || 'Non renseigné'} />
          <InfoItem icon="card-outline" label="N° CIN" value={therapist.cin_number || 'Non renseigné'} />
          <InfoItem icon="calendar-outline" label="Demande" value={formatDate(therapist.created_at)} />
          <InfoItem
            icon="briefcase-outline"
            label="Expérience"
            value={`${therapist.experience_years || 0} ans`}
          />
          <InfoItem icon="cash-outline" label="Prix de base" value={formatMoney(therapist.base_price)} />
          <InfoItem
            icon="document-text-outline"
            label="Document"
            value={hasCin ? 'CIN disponible' : 'CIN manquante'}
            valueColor={hasCin ? '#16A34A' : '#DC2626'}
          />
          <InfoItem
            icon="location-outline"
            label="Adresse"
            value={therapist.address || 'Non renseignée'}
            full
          />
        </InfoGrid>
      </DetailCard>

      <DetailCard title="Biographie" icon="reader-outline">
        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.bio, { color: themeColors.text }]} selectable>
          {therapist.bio || 'Aucune biographie renseignée.'}
        </Text>
      </DetailCard>

      <DetailCard title="Pièce d'identité" icon="card-outline">
        <DocumentBlock
          url={therapist.identity_document_url}
          viewerTitle="Pièce d'identité (CIN)"
          fileName={`CIN_${getDisplayName(therapist) || 'therapeute'}`}
          downloadLabel="Télécharger la CIN"
          missingText="Aucun document CIN n'a été téléchargé."
          onOpen={openViewer}
          onDownload={download}
        />
      </DetailCard>

      <DetailCard title="Spécialités" icon="leaf-outline">
        <AdminSpecialtiesManager
          therapistId={therapist.id}
          therapistName={getDisplayName(therapist)}
          variant="compact"
        />
      </DetailCard>

      <DetailCard title="Certificat professionnel" icon="ribbon-outline">
        <DocumentBlock
          url={therapist.certificate_professionnel}
          viewerTitle={`Certificat professionnel — ${getDisplayName(therapist) || 'Thérapeute'}`}
          fileName={`Certificat_${getDisplayName(therapist) || 'therapeute'}`}
          downloadLabel="Télécharger le certificat"
          missingText="Aucun certificat professionnel n'a été téléchargé."
          onOpen={openViewer}
          onDownload={download}
        />
      </DetailCard>
    </>
  );

  return (
    <DetailScaffold
      title="Dossier de candidature"
      toast={toast}
      refreshing={refreshing}
      onRefresh={onRefresh}
    >
      <DetailColumns top={hero} side={side} main={main} />

      <AdminImageViewer viewer={viewer} onClose={() => setViewer(null)} onDownload={download} />

      <AdminConfirmDialog
        visible={!!confirm}
        title={confirm === 'reject' ? 'Rejeter la demande' : 'Approuver le thérapeute'}
        message={
          confirm === 'reject'
            ? `Indiquez le motif du rejet de la demande de ${getDisplayName(therapist) || 'ce thérapeute'}.`
            : `Voulez-vous approuver ${getDisplayName(therapist) || 'ce thérapeute'} ?`
        }
        confirmText={confirm === 'reject' ? 'Rejeter' : 'Approuver'}
        destructive={confirm === 'reject'}
        withReason={confirm === 'reject'}
        reasonLabel="Motif du rejet"
        reasonPlaceholder="Saisissez le motif du rejet..."
        loading={processing}
        onConfirm={handleConfirm}
        onCancel={() => !processing && setConfirm(null)}
      />
    </DetailScaffold>
  );
};

const styles = StyleSheet.create({
  hint: { fontFamily: typography.fontFamily.regular, fontSize: 13, lineHeight: 20, marginBottom: 14 },
  bio: { fontFamily: typography.fontFamily.regular, fontSize: 14, lineHeight: 22 },
});

export default ApprovalDetailScreen;

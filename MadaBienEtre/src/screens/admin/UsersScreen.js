// src/screens/admin/UsersScreen.js
import { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Modal,
  ScrollView,
  SafeAreaView,
  Image,
  Platform,
  KeyboardAvoidingView,
  Dimensions,
  Linking,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { colors, typography } from '../../theme';
import Header from '../../components/common/Header';
import adminService from '../../services/adminService';
import AdminUserAddressModal from '../../components/admin/AdminUserAddressModal';
import { navigateToAdminDetail } from '../../components/admin/AdminDetailKit';
import useResponsive from '../../hooks/useResponsive';
import { API_URL } from '../../config/env';
import { exportToExcel } from '../../utils/exportExcel';
import PhoneInput from '../../components/common/PhoneInput';
import PasswordInput from '../../components/common/PasswordInput';
import { maskPersonName, maskEmail, isValidEmail } from '../../utils/inputMasks';
import { validatePhoneNumber } from '../../utils/phone';

import { normalizeMediaUrl } from '../../utils/mediaUrl';
import { toastAdapters } from "../../utils/toast";
import { getDisplayName } from '../../utils/userName';
const IS_WEB = Platform.OS === 'web';
const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

// Sur le web : le texte passe à la ligne au lieu d'être coupé ("...")
const WEB_WRAP = IS_WEB
  ? { wordBreak: 'break-word', overflowWrap: 'anywhere' }
  : null;

/* ============================================================
   MAIN COMPONENT
============================================================ */

const UsersScreen = () => {
  const { colors: themeColors, isDark } = useTheme();
  const { user: authUser } = useAuth();

  const { isDesktop, horizontalPadding } = useResponsive();
  const navigation = useNavigation();

  // Les détails s'ouvrent dans une PAGE dédiée (UserDetailScreen),
  // plus dans une modale : la barre de navigation reste affichée.
  const openUserDetails = (item, edit = false) => {
    navigateToAdminDetail(navigation, 'UserDetail', {
      userId: item.id,
      user: item,
      edit,
    });
  };

  /* ==========================================================
     STATE
  ========================================================== */

  const [users, setUsers] = useState([]);
  const [filteredUsers, setFilteredUsers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState('all');
  const [showDeleted, setShowDeleted] = useState(false);

  // Sélecteur de rôle (modifier / assigner le rôle d'un utilisateur)
  const [roleTarget, setRoleTarget] = useState(null);

  const [selectedUser, setSelectedUser] = useState(null);
  const [_showUserModal, setShowUserModal] = useState(false);
  const [_editMode, setEditMode] = useState(false);
  const [editData, _setEditData] = useState({
    last_name: '',
    first_name: '',
    email: '',
    phone: '',
    bio: '',
  });

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createData, setCreateData] = useState({
    last_name: '',
    first_name: '',
    email: '',
    phone: '',
    password: '',
    role: 'CLIENT',
  });

  // Erreur affichée DANS la fenêtre de création (le toast de l'écran est
  // masqué derrière la fenêtre modale) + état d'envoi.
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  const [selectedIds, setSelectedIds] = useState([]);

  const [showAddressModal, setShowAddressModal] = useState(false);
  const [selectedUserForAddress, setSelectedUserForAddress] = useState(null);

  const [exportingExcel, setExportingExcel] = useState(false);

  /* ==========================================================
     ✅ NOUVEAU : VISIONNEUSE PLEIN ÉCRAN — certificat professionnel
  ========================================================== */

  const [_showImageViewer, setShowImageViewer] = useState(false);
  const [_viewerImage, setViewerImage] = useState({
    uri: null,
    title: '',
    fileName: 'document.jpg',
  });

  const _openImageViewer = (uri, title, fileName) => {
    if (!uri) return;
    setViewerImage({ uri, title, fileName });
    setShowImageViewer(true);
  };

  const _closeImageViewer = () => {
    setShowImageViewer(false);
  };

  /* ==========================================================
     CONFIRMATION MODAL STATE
  ========================================================== */

  const [confirmModal, setConfirmModal] = useState({
    visible: false,
    title: '',
    message: '',
    confirmText: 'Confirmer',
    cancelText: 'Annuler',
    destructive: false,
    onConfirm: null,
    onCancel: null,
  });

  const showToast = toastAdapters.msgType;

  /* ==========================================================
     CONFIRMATION MODAL — CENTRÉ
  ========================================================== */

  const showConfirmModal = useCallback(({
    title,
    message,
    confirmText = 'Confirmer',
    cancelText = 'Annuler',
    destructive = false,
    onConfirm,
    onCancel,
  }) => {
    setConfirmModal({
      visible: true,
      title,
      message,
      confirmText,
      cancelText,
      destructive,
      onConfirm: onConfirm || null,
      onCancel: onCancel || null,
    });
  }, []);

  const hideConfirmModal = useCallback(() => {
    setConfirmModal((prev) => ({
      ...prev,
      visible: false,
    }));
  }, []);

  const handleConfirm = useCallback(() => {
    const { onConfirm } = confirmModal;
    hideConfirmModal();
    if (onConfirm && typeof onConfirm === 'function') {
      setTimeout(() => onConfirm(), 300);
    }
  }, [confirmModal, hideConfirmModal]);

  const handleCancel = useCallback(() => {
    const { onCancel } = confirmModal;
    hideConfirmModal();
    if (onCancel && typeof onCancel === 'function') {
      onCancel();
    }
  }, [confirmModal, hideConfirmModal]);

  /* ==========================================================
     CONFIRMATION MODAL COMPONENT
  ========================================================== */

  const ConfirmationModal = () => (
    <Modal
      visible={confirmModal.visible}
      transparent
      animationType="fade"
      onRequestClose={handleCancel}
      statusBarTranslucent={!IS_WEB}
    >
      <View style={styles.confirmOverlay}>
        <View
          style={[
            styles.confirmModalContainer,
            {
              backgroundColor: themeColors.surface,
            },
          ]}
        >
          {/* Icon */}
          <View
            style={[
              styles.confirmIconContainer,
              {
                backgroundColor: confirmModal.destructive
                  ? '#E74C3C14'
                  : '#27AE6014',
              },
            ]}
          >
            <Ionicons
              name={confirmModal.destructive ? 'alert-circle' : 'checkmark-circle'}
              size={40}
              color={confirmModal.destructive ? '#E74C3C' : '#27AE60'}
            />
          </View>

          {/* Title */}
          <Text
            style={[{ fontFamily: typography.fontFamily.regular }, 
              styles.confirmTitle,
              {
                color: themeColors.text,
              },
            ]}
          >
            {confirmModal.title}
          </Text>

          {/* Message */}
          <Text
            style={[{ fontFamily: typography.fontFamily.regular }, 
              styles.confirmMessage,
              {
                color: themeColors.textSecondary,
              },
            ]}
          >
            {confirmModal.message}
          </Text>

          {/* Buttons */}
          <View style={styles.confirmButtons}>
            <TouchableOpacity
              style={[
                styles.confirmButton,
                styles.confirmCancelButton,
                {
                  backgroundColor: isDark
                    ? 'rgba(255,255,255,0.08)'
                    : '#F1F3F6',
                },
              ]}
              onPress={handleCancel}
              activeOpacity={0.8}
            >
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.confirmButtonText,
                  {
                    color: themeColors.text,
                  },
                ]}
              >
                {confirmModal.cancelText}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.confirmButton,
                styles.confirmActionButton,
                {
                  backgroundColor: confirmModal.destructive
                    ? '#E74C3C'
                    : '#27AE60',
                },
              ]}
              onPress={handleConfirm}
              activeOpacity={0.8}
            >
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.confirmButtonText,
                  styles.confirmActionText,
                ]}
              >
                {confirmModal.confirmText}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );

  /* ==========================================================
     FILTERS
  ========================================================== */

  const filters = [
    { id: 'all', label: 'Tous', icon: 'people-outline' },
    { id: 'CLIENT', label: 'Clients', icon: 'person-outline' },
    { id: 'THERAPIST', label: 'Thérapeutes', icon: 'fitness-outline' },
    { id: 'ADMIN', label: 'Admins', icon: 'shield-checkmark-outline' },
  ];

  const roles = [
    { value: 'CLIENT', label: 'Client', icon: 'person-outline', color: '#2196F3' },
    { value: 'THERAPIST', label: 'Thérapeute', icon: 'fitness-outline', color: '#4CAF50' },
    { value: 'ADMIN', label: 'Admin', icon: 'shield-checkmark-outline', color: '#D32F2F' },
  ];

  /* ==========================================================
     LOAD
  ========================================================== */

  useFocusEffect(
    useCallback(() => {
      loadAllData();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showDeleted])
  );

  const loadAllData = async () => {
    setIsLoading(true);
    setError(null);
    try {
      // Les statistiques utilisateurs sont désormais affichées sur le tableau de bord (DashboardScreen).
      await loadUsers();
    } catch (err) {
      console.error('❌ Erreur chargement:', err);
      setError('Impossible de charger les données');
      showToast('Impossible de charger les données', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const loadUsers = async () => {
    try {
      const data = await adminService.getUsers({
        limit: 200,
        showDeleted: showDeleted,
      });

      if (Array.isArray(data)) {
        const safeFiltered = showDeleted
          ? data.filter((u) => !!u.deleted_at)
          : data.filter((u) => !u.deleted_at);

        if (safeFiltered.length > 0) {
          setUsers(safeFiltered);
          setFilteredUsers(safeFiltered);
          setError(null);
        } else {
          setUsers([]);
          setFilteredUsers([]);
          setError(showDeleted ? 'Aucun utilisateur supprimé' : 'Aucun utilisateur trouvé');
        }
      } else {
        setUsers([]);
        setFilteredUsers([]);
        setError('Réponse inattendue du serveur');
      }
    } catch (err) {
      console.error('❌ Error loading users:', err);
      setError(`Erreur: ${err.message || 'Impossible de charger les utilisateurs'}`);
      setUsers([]);
      setFilteredUsers([]);
      showToast('Impossible de charger les utilisateurs', 'error');
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadAllData();
    setRefreshing(false);
  };

  /* ==========================================================
     FILTER
  ========================================================== */

  const applyFilters = (query, filter, sourceData = users) => {
    let result = [...sourceData];

    if (query && query.trim()) {
      const q = query.toLowerCase().trim();
      result = result.filter(
        (u) =>
          (getDisplayName(u) && getDisplayName(u).toLowerCase().includes(q)) ||
          (`${u.first_name || ''} ${u.last_name || ''}`.toLowerCase().includes(q)) ||
          (u.email && u.email.toLowerCase().includes(q)) ||
          (u.phone && u.phone.includes(q))
      );
    }

    if (filter !== 'all') {
      result = result.filter((u) => u.role === filter);
    }

    setFilteredUsers(result);
  };

  const handleSearch = (text) => {
    setSearchQuery(text);
    applyFilters(text, selectedFilter);
  };

  const handleFilter = (filter) => {
    setSelectedFilter(filter);
    applyFilters(searchQuery, filter);
  };

  /* ==========================================================
     RE-FILTER WHEN DATA CHANGES
  ========================================================== */

  useEffect(() => {
    applyFilters(searchQuery, selectedFilter, users);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users]);

  /* ==========================================================
     GET FULL ADDRESS
  ========================================================== */

  const getFullAddress = (item) => {
    if (!item) return 'Adresse non renseignée';

    if (typeof item.address === 'string' && item.address.trim()) {
      return item.address.trim();
    }

    if (item.address && typeof item.address === 'object') {
      const addressObject = item.address;
      const parts = [
        addressObject.house_number,
        addressObject.number,
        addressObject.street_number,
        addressObject.street,
        addressObject.road,
        addressObject.route,
        addressObject.neighborhood,
        addressObject.quartier,
        addressObject.district,
        addressObject.commune,
        addressObject.city,
        addressObject.town,
        addressObject.village,
        addressObject.region,
        addressObject.province,
        addressObject.state,
        addressObject.postal_code,
        addressObject.country,
      ];

      const uniqueParts = [...new Set(
        parts
          .filter(Boolean)
          .map((value) => String(value).trim())
          .filter(Boolean)
      )];

      if (uniqueParts.length > 0) {
        return uniqueParts.join(', ');
      }
    }

    if (typeof item.formatted_address === 'string' && item.formatted_address.trim()) {
      return item.formatted_address.trim();
    }

    const parts = [
      item.house_number,
      item.street_number,
      item.street,
      item.road,
      item.route,
      item.address_line,
      item.address_line1,
      item.address_line2,
      item.neighborhood,
      item.quartier,
      item.fokontany,
      item.district,
      item.commune,
      item.city,
      item.town,
      item.village,
      item.region,
      item.province,
      item.state,
      item.postal_code,
      item.zip_code,
      item.country,
    ];

    const uniqueParts = [...new Set(
      parts
        .filter(Boolean)
        .map((value) => String(value).trim())
        .filter(Boolean)
    )];

    if (uniqueParts.length > 0) {
      return uniqueParts.join(', ');
    }

    return 'Adresse non renseignée';
  };

  /* ==========================================================
     ✅ NOUVEAU : TÉLÉCHARGEMENT DE DOCUMENT (certificat pro, CIN...)
  ========================================================== */

  // Récupère le token JWT stocké côté client, quelle que soit la clé
  // utilisée par le AuthContext.
  const getAuthToken = async () => {
    const possibleKeys = ['authToken', 'token', 'accessToken', 'access_token', 'jwt', 'userToken'];

    try {
      for (const key of possibleKeys) {
        const value = await AsyncStorage.getItem(key);
        if (value) {
          try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === 'object' && parsed.token) {
              return parsed.token;
            }
          } catch {
            // value n'est pas du JSON, c'est probablement le token brut
          }
          return value;
        }
      }
    } catch (err) {
      console.warn('Impossible de récupérer le token auth:', err);
    }

    return null;
  };

  const _handleDownload = async (url, suggestedFileName = 'document.pdf') => {
    if (!url) {
      showToast('Document indisponible', 'error');
      return;
    }

    try {
      const fullUrl = url.startsWith('http') ? url : `${API_URL}${url}`;

      if (IS_WEB) {
        // Sur le web, window.open() ne transmet aucun header
        // Authorization : on télécharge donc nous-mêmes le fichier en
        // blob avec le token JWT, puis on force le téléchargement.
        const token = await getAuthToken();

        const response = await fetch(fullUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });

        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new Error("Accès refusé : vous devez être connecté en tant qu'administrateur");
          }
          throw new Error(`Erreur ${response.status}`);
        }

        const blob = await response.blob();
        const blobUrl = window.URL.createObjectURL(blob);

        let fileName = suggestedFileName;
        const disposition = response.headers.get('content-disposition');
        if (disposition) {
          const match = disposition.match(/filename="?([^"]+)"?/);
          if (match && match[1]) {
            fileName = match[1];
          }
        }

        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.URL.revokeObjectURL(blobUrl);

        showToast('Téléchargement démarré', 'success');
      } else {
        const canOpen = await Linking.canOpenURL(fullUrl);
        if (canOpen) {
          await Linking.openURL(fullUrl);
        } else {
          showToast("Impossible d'ouvrir le document", 'error');
        }
      }
    } catch (err) {
      console.error('Download error:', err);
      showToast(err?.message || 'Échec du téléchargement', 'error');
    }
  };

  /* ==========================================================
     CRÉER UN UTILISATEUR
  ========================================================== */

  const resetCreateForm = () => {
    setCreateData({
      last_name: '',
      first_name: '',
      email: '',
      phone: '',
      password: '',
      role: 'CLIENT',
    });
    setCreateError('');
  };

  const closeCreateModal = () => {
    if (creating) return;
    setShowCreateModal(false);
    resetCreateForm();
  };

  // Message lisible renvoyé par le backend (detail texte ou liste 422)
  const getApiErrorMessage = (error) => {
    const detail = error?.response?.data?.detail;
    if (Array.isArray(detail)) {
      const joined = detail
        .map((d) => d?.msg || d?.message)
        .filter(Boolean)
        .join(' · ');
      if (joined) return joined;
    }
    if (typeof detail === 'string' && detail) return detail;
    if (!error?.response) {
      return 'Impossible de contacter le serveur. Vérifiez votre connexion.';
    }
    return error?.message || 'Une erreur est survenue';
  };

  const handleCreateUser = async () => {
    if (creating) return;

    const lastName = createData.last_name.trim();
    const firstName = createData.first_name.trim();
    const email = createData.email.trim().toLowerCase();
    const phone = createData.phone; // déjà au format international (+261341234567)
    const password = createData.password;

    if (!lastName || !firstName || !email || !phone || !password) {
      setCreateError('Veuillez remplir tous les champs.');
      return;
    }

    if (lastName.length < 2) {
      setCreateError('Le nom doit contenir au moins 2 caractères.');
      return;
    }

    if (firstName.length < 2) {
      setCreateError('Le prénom doit contenir au moins 2 caractères.');
      return;
    }

    if (!isValidEmail(email)) {
      setCreateError("L'adresse email n'est pas valide.");
      return;
    }

    const phoneError = validatePhoneNumber(phone);
    if (phoneError) {
      setCreateError(phoneError);
      return;
    }

    if (password.length < 8) {
      setCreateError('Le mot de passe doit contenir au moins 8 caractères.');
      return;
    }

    setCreateError('');
    setCreating(true);

    try {
      await adminService.createUser({
        last_name: lastName,
        first_name: firstName,
        email,
        phone,
        password,
        role: createData.role,
      });

      const createdRole = createData.role;

      setShowCreateModal(false);
      resetCreateForm();
      await loadUsers();

      showToast(
        createdRole === 'ADMIN'
          ? 'Compte administrateur créé avec succès'
          : 'Utilisateur créé avec succès',
        'success'
      );
    } catch (error) {
      setCreateError(getApiErrorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  /* ==========================================================
     METTRE À JOUR UN UTILISATEUR
  ========================================================== */

  const _handleUpdateUser = async () => {
    if (!selectedUser || !selectedUser.id) return;

    try {
      const updateData = {
        last_name: editData.last_name || selectedUser.last_name,
        first_name: editData.first_name || selectedUser.first_name,
        email: editData.email || selectedUser.email,
        phone: editData.phone || selectedUser.phone,
        bio: editData.bio || selectedUser.bio,
      };

      await adminService.updateUser(selectedUser.id, updateData);

      setShowUserModal(false);
      setEditMode(false);
      await loadUsers();

      showToast('Utilisateur mis à jour avec succès', 'success');
    } catch (error) {
      showToast(`Impossible de mettre à jour: ${error.message}`, 'error');
    }
  };

  /* ==========================================================
     DÉSACTIVER / ACTIVER — AVEC MODAL CENTRÉ
  ========================================================== */

  const toggleActiveStatus = async (targetUser) => {
    if (!targetUser?.id) {
      showToast('Utilisateur non trouvé', 'error');
      return;
    }

    const newStatus = !targetUser.is_active;
    const action = newStatus ? 'activer' : 'désactiver';
    const actionPast = newStatus ? 'activé' : 'désactivé';

    showConfirmModal({
      title: newStatus ? 'Activer le compte' : 'Désactiver le compte',
      message: `Voulez-vous ${action} le compte de ${getDisplayName(targetUser) || 'cet utilisateur'} ?`,
      confirmText: newStatus ? 'Activer' : 'Désactiver',
      cancelText: 'Annuler',
      destructive: !newStatus,
      onConfirm: async () => {
        try {
          showToast(newStatus ? 'Activation du compte...' : 'Désactivation du compte...', 'info');

          await adminService.toggleUserStatus(targetUser.id, newStatus, 'Action par admin');

          setSelectedUser((prev) =>
            prev && prev.id === targetUser.id ? { ...prev, is_active: newStatus } : prev
          );

          await loadUsers();

          showToast(`Compte ${actionPast} avec succès`, 'success');
        } catch (error) {
          console.error('❌ Error toggle status:', error);
          showToast(`Impossible de ${action} le compte: ${error?.message || 'Erreur serveur'}`, 'error');
        }
      },
    });
  };

  /* ==========================================================
     RÉINITIALISER LE MOT DE PASSE — AVEC MODAL CENTRÉ
  ========================================================== */

  const handleResetPassword = async (targetUser) => {
    if (!targetUser?.id) {
      showToast('Utilisateur non trouvé', 'error');
      return;
    }

    showConfirmModal({
      title: '🔑 Réinitialiser le mot de passe',
      message: `Voulez-vous réinitialiser le mot de passe de ${getDisplayName(targetUser) || 'cet utilisateur'} ?\n\nUn nouveau mot de passe sera généré.`,
      confirmText: 'Réinitialiser',
      cancelText: 'Annuler',
      destructive: false,
      onConfirm: async () => {
        try {
          showToast('Réinitialisation du mot de passe...', 'info');

          const result = await adminService.resetUserPassword(targetUser.id, true);

          setSelectedUser((prev) =>
            prev && prev.id === targetUser.id ? { ...prev, ...result } : prev
          );

          await loadUsers();

          const email = result?.email || targetUser.email || '';
          const newPassword = result?.new_password || 'Vérifiez vos emails';

          if (IS_WEB) {
            window.alert(
              `Mot de passe réinitialisé avec succès.\n\nEmail : ${email}\nNouveau mot de passe : ${newPassword}`
            );
          } else {
            Alert.alert(
              'Succès',
              `Mot de passe réinitialisé avec succès\n\n📧 Email: ${email}\n🔑 Nouveau mot de passe: ${newPassword}`,
              [{ text: 'OK' }]
            );
          }

          showToast('Mot de passe réinitialisé avec succès', 'success');
        } catch (error) {
          console.error('❌ Error reset password:', error);
          showToast(`Impossible de réinitialiser: ${error?.message || 'Erreur serveur'}`, 'error');
        }
      },
    });
  };

  /* ==========================================================
     SUPPRESSION DÉFINITIVE — AVEC MODAL CENTRÉ
  ========================================================== */

  const handleDeleteUser = async (targetUser) => {
    if (!targetUser?.id) {
      showToast('Utilisateur non trouvé', 'error');
      return;
    }

    showConfirmModal({
      title: '⚠️ Suppression définitive',
      message: `Voulez-vous supprimer définitivement ${getDisplayName(targetUser) || 'cet utilisateur'} ?\n\nCette action est irréversible !`,
      confirmText: 'Supprimer',
      cancelText: 'Annuler',
      destructive: true,
      onConfirm: async () => {
        try {
          showToast('Suppression de l’utilisateur...', 'info');

          await adminService.deleteUser(targetUser.id, true);

          setShowUserModal(false);
          setEditMode(false);
          setSelectedUser(null);

          setSelectedIds((prev) =>
            prev.filter((id) => String(id) !== String(targetUser.id))
          );

          await loadUsers();

          showToast('Utilisateur supprimé définitivement', 'success');
        } catch (error) {
          console.error('❌ Error delete user:', error);
          showToast(`Impossible de supprimer: ${error?.message || 'Erreur serveur'}`, 'error');
        }
      },
    });
  };

  /* ==========================================================
     MODIFIER / ASSIGNER LE RÔLE — SÉLECTEUR + CONFIRMATION
  ========================================================== */

  const openRoleModal = (targetUser) => {
    if (!targetUser?.id) {
      showToast('Utilisateur non trouvé', 'error');
      return;
    }
    if (authUser?.id && String(authUser.id) === String(targetUser.id)) {
      showToast('Vous ne pouvez pas modifier votre propre rôle', 'warning');
      return;
    }
    if (targetUser.deleted_at) {
      showToast('Réactivez ce compte avant de modifier son rôle', 'warning');
      return;
    }
    setRoleTarget(targetUser);
  };

  const handleChangeRole = (targetUser, newRole) => {
    setRoleTarget(null);
    if (!targetUser?.id || newRole === targetUser.role) return;

    const name = getDisplayName(targetUser) || 'cet utilisateur';
    const extra =
      newRole === 'ADMIN'
        ? "\n\n⚠️ Ce compte aura un accès complet à l'administration."
        : targetUser.role === 'ADMIN'
          ? "\n\n⚠️ Ce compte perdra ses accès d'administration."
          : '';

    showConfirmModal({
      title: 'Modifier le rôle',
      message: `Passer le rôle de ${name} de « ${getRoleLabel(targetUser.role)} » à « ${getRoleLabel(newRole)} » ?${extra}`,
      confirmText: 'Confirmer',
      cancelText: 'Annuler',
      destructive: newRole === 'ADMIN' || targetUser.role === 'ADMIN',
      onConfirm: async () => {
        try {
          showToast('Modification du rôle...', 'info');

          await adminService.changeUserRole(targetUser.id, newRole, 'Action par admin');

          setSelectedUser((prev) =>
            prev && prev.id === targetUser.id ? { ...prev, role: newRole } : prev
          );

          await loadUsers();

          showToast(`Rôle modifié : ${getRoleLabel(newRole)}`, 'success');
        } catch (error) {
          console.error('❌ Error change role:', error);
          showToast(`Impossible de modifier le rôle: ${error?.message || 'Erreur serveur'}`, 'error');
        }
      },
    });
  };

  /* ==========================================================
     ACTIONS EN MASSE — AVEC MODAL CENTRÉ
  ========================================================== */

  const handleBulkAction = async (action) => {
    if (selectedIds.length === 0) {
      showToast('Veuillez sélectionner au moins un utilisateur', 'warning');
      return;
    }

    const actionLabels = {
      activate: 'Activer',
      deactivate: 'Désactiver',
      delete: 'Supprimer définitivement',
    };

    const isDelete = action === 'delete';

    showConfirmModal({
      title: `Actions en masse: ${actionLabels[action]}`,
      message: `Voulez-vous ${actionLabels[action].toLowerCase()} ${selectedIds.length} utilisateur(s) ?`,
      confirmText: 'Confirmer',
      cancelText: 'Annuler',
      destructive: isDelete,
      onConfirm: async () => {
        try {
          showToast(`Traitement de ${selectedIds.length} utilisateur(s)...`, 'info');

          await adminService.bulkUserAction(action, selectedIds);
          setSelectedIds([]);
          await loadUsers();

          showToast(`${selectedIds.length} utilisateur(s) traités avec succès`, 'success');
        } catch (error) {
          showToast(`Impossible d'effectuer l'action: ${error.message}`, 'error');
        }
      },
    });
  };

  /* ==========================================================
     FUNCTIONS
  ========================================================== */

  const getRoleColor = (role) => {
    const map = { CLIENT: '#2196F3', THERAPIST: '#4CAF50', ADMIN: '#D32F2F' };
    return map[role] || '#757575';
  };

  const getRoleLabel = (role) => {
    const map = { CLIENT: 'Client', THERAPIST: 'Thérapeute', ADMIN: 'Admin' };
    return map[role] || role;
  };

  const getStatusColor = (isActive) => (isActive ? '#27AE60' : '#E74C3C');
  const getStatusLabel = (isActive) => (isActive ? 'Actif' : 'Inactif');

  const formatDate = (dateString) => {
    if (!dateString) return 'N/A';
    try {
      const date = new Date(dateString);
      const yyyy = date.getFullYear();
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    } catch {
      return dateString;
    }
  };

  /* ==========================================================
     EXPORT EXCEL — liste filtrée (web + android)
  ========================================================== */

  const handleExportExcel = async () => {
    if (!filteredUsers || filteredUsers.length === 0) {
      showToast('Aucun utilisateur à exporter', 'error');
      return;
    }

    setExportingExcel(true);

    try {
      const roleLabel = (role) => {
        const found = roles.find((r) => r.value === role);
        return found ? found.label : role || 'N/A';
      };

      await exportToExcel({
        data: filteredUsers,
        fileName: `utilisateurs_${new Date().toISOString().slice(0, 10)}`,
        sheetName: 'Utilisateurs',
        columns: [
          { header: 'ID', accessor: (u) => u.id },
          { header: 'Nom', accessor: (u) => u.last_name || '' },
          { header: 'Prénom', accessor: (u) => u.first_name || '' },
          { header: 'Email', accessor: (u) => u.email || '' },
          { header: 'Téléphone', accessor: (u) => u.phone || '' },
          { header: 'Rôle', accessor: (u) => roleLabel(u.role) },
          { header: 'Adresse', accessor: (u) => getFullAddress(u) },
          {
            header: 'Statut compte',
            accessor: (u) => (u.is_active ? 'Actif' : 'Inactif'),
          },
          {
            header: 'Date création',
            accessor: (u) => formatDate(u.created_at),
          },
        ],
      });

      showToast('Export Excel réussi', 'success');
    } catch (err) {
      console.error('Export Excel error:', err);
      showToast(err?.message || "Échec de l'export Excel", 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  /* ==========================================================
     STATUS BADGE
  ========================================================== */

  const StatusBadge = ({ label, color, dot = false }) => (
    <View
      style={[
        styles.statusBadge,
        {
          backgroundColor: color + '14',
        },
      ]}
    >
      {dot && (
        <View
          style={[
            styles.statusBadgeDot,
            {
              backgroundColor: color,
            },
          ]}
        />
      )}

      <Text
        style={[{ fontFamily: typography.fontFamily.regular }, 
          styles.statusBadgeText,
          WEB_WRAP,
          {
            color,
          },
        ]}
      >
        {label}
      </Text>
    </View>
  );

  /* ==========================================================
     AVATAR — CARRE DOMBO
  ========================================================== */

  const Avatar = ({ user: avatarUser, size = 44 }) => {
    const initials = getDisplayName(avatarUser)?.charAt(0)?.toUpperCase() || '?';
    const roleColor = getRoleColor(avatarUser?.role);

    return (
      <View
        style={[
          styles.avatarWrapper,
          {
            width: size,
            height: size,
            borderRadius: size * 0.28,
          },
        ]}
      >
        {avatarUser?.profile_image ? (
          <Image
            source={{ uri: normalizeMediaUrl(avatarUser.profile_image) }}
            style={{
              width: size,
              height: size,
              borderRadius: size * 0.28,
            }}
          />
        ) : (
          <View
            style={[
              styles.avatarFallback,
              {
                width: size,
                height: size,
                borderRadius: size * 0.28,
                backgroundColor: roleColor + '18',
              },
            ]}
          >
            <Text
              style={[{ fontFamily: typography.fontFamily.regular }, 
                styles.avatarText,
                { fontFamily: typography.fontFamily.regular,
                  color: roleColor,
                  fontSize: size * 0.4,
                },
              ]}
            >
              {initials}
            </Text>
          </View>
        )}

        <View
          style={[
            styles.avatarOnline,
            {
              backgroundColor: avatarUser?.is_online ? '#27AE60' : '#999999',
              width: Math.max(size * 0.28, 12),
              height: Math.max(size * 0.28, 12),
              borderRadius: Math.max(size * 0.28, 12) / 2,
              right: -Math.max(size * 0.28, 12) * 0.12,
              bottom: -Math.max(size * 0.28, 12) * 0.12,
            },
          ]}
        />
      </View>
    );
  };

  /* ==========================================================
     WEB TABLE ROW — AVEC ADRESSE, VIEW ET ACTIONS ICON
  ========================================================== */

  const WebTableRow = ({ item }) => {
    const [hovered, setHovered] = useState(false);
    const isActive = item.is_active && !item.deleted_at;
    const isTherapist = item.role === 'THERAPIST';
    const isOnline = isTherapist && item.is_online;
    const isDeleted = !!item.deleted_at;
    const isSelf = !!authUser?.id && String(authUser.id) === String(item.id);
    const hasCin = isTherapist && item.cin_number && item.cin_number.trim() !== '';
    const address = getFullAddress(item);

    const handleRowAction = async (action) => {
      if (action === 'edit') {
        openUserDetails(item, true);
      } else if (action === 'view') {
        openUserDetails(item, false);
      } else if (action === 'address') {
        setSelectedUserForAddress(item);
        setShowAddressModal(true);
      } else if (action === 'role') {
        openRoleModal(item);
      } else if (action === 'reset') {
        await handleResetPassword(item);
      } else if (action === 'toggle') {
        await toggleActiveStatus(item);
      } else if (action === 'delete') {
        await handleDeleteUser(item);
      }
    };

    return (
      <View
        {...(IS_WEB
          ? {
              onMouseEnter: () => setHovered(true),
              onMouseLeave: () => setHovered(false),
            }
          : {})}
        style={[
          styles.webTableRow,
          {
            backgroundColor: hovered ? themeColors.background : themeColors.surface,
            opacity: isDeleted ? 0.6 : 1,
          },
        ]}
      >
        {/* UTILISATEUR */}
        <View style={[styles.webCell, styles.webCellUser]}>
          <Avatar user={item} size={42} />
          <View style={styles.webUserInfo}>
            <Text
              style={[{ fontFamily: typography.fontFamily.regular }, 
                styles.webName,
                WEB_WRAP,
                {
                  color: themeColors.text,
                },
              ]}
            >
              {getDisplayName(item) || 'Utilisateur'}
            </Text>
            <Text
              style={[{ fontFamily: typography.fontFamily.regular }, 
                styles.webEmail,
                WEB_WRAP,
                {
                  color: themeColors.textSecondary,
                },
              ]}
            >
              {item.email || 'Email non renseigné'}
            </Text>
          </View>
        </View>

        {/* TELEPHONE */}
        <View style={[styles.webCell, styles.webCellPhone]}>
          <Text
            style={[{ fontFamily: typography.fontFamily.regular }, 
              styles.webCellText,
              WEB_WRAP,
              {
                color: themeColors.text,
              },
            ]}
          >
            {item.phone || 'N/A'}
          </Text>
        </View>

        {/* ADRESSE */}
        <View style={[styles.webCell, styles.webAddressCell]}>
          <Ionicons name="location-outline" size={14} color={colors.primary} />
          <Text
            style={[{ fontFamily: typography.fontFamily.regular }, 
              styles.webCellText,
              WEB_WRAP,
              {
                color: themeColors.textSecondary,
                flex: 1,
              },
            ]}
          >
            {address}
          </Text>
        </View>

        {/* RÔLE */}
        <View style={[styles.webCell, styles.webCellRole]}>
          <StatusBadge
            label={getRoleLabel(item.role)}
            color={getRoleColor(item.role)}
          />
        </View>

        {/* COMPTE */}
        <View style={[styles.webCell, styles.webCellAccount]}>
          <StatusBadge
            label={getStatusLabel(isActive)}
            color={getStatusColor(isActive)}
          />
        </View>

        {/* STATUT EN LIGNE */}
        <View style={[styles.webCell, styles.webCellStatus]}>
          {isTherapist ? (
            <StatusBadge
              label={isOnline ? 'En ligne' : 'Hors ligne'}
              color={isOnline ? '#27AE60' : '#999999'}
              dot
            />
          ) : (
            <StatusBadge
              label="N/A"
              color="#999999"
            />
          )}
        </View>

        {/* CIN */}
        <View style={[styles.webCell, styles.webCellCin]}>
          <StatusBadge
            label={isTherapist ? (hasCin ? item.cin_number : 'Non renseigné') : 'N/A'}
            color={isTherapist ? (hasCin ? colors.primary : '#E74C3C') : '#999999'}
          />
        </View>

        {/* ACTIONS — ICONS AVEC MODAL CENTRÉ */}
        <View style={[styles.webCell, styles.webActionCell]}>
          <View style={styles.webActionGroup}>
            {/* View */}
            <TouchableOpacity
              style={[styles.webActionButton, { backgroundColor: colors.primary + '20' }]}
              onPress={() => handleRowAction('view')}
              title="Voir"
            >
              <Ionicons name="eye-outline" size={16} color={colors.primary} />
            </TouchableOpacity>

            {/* Adresse */}
            <TouchableOpacity
              style={[styles.webActionButton, { backgroundColor: '#4CAF5020' }]}
              onPress={() => handleRowAction('address')}
              title="Adresse"
            >
              <Ionicons name="map-outline" size={16} color="#4CAF50" />
            </TouchableOpacity>

            {/* Edit */}
            <TouchableOpacity
              style={[styles.webActionButton, { backgroundColor: '#2196F320' }]}
              onPress={() => handleRowAction('edit')}
              title="Modifier"
            >
              <Ionicons name="create-outline" size={16} color="#2196F3" />
            </TouchableOpacity>

            {/* Rôle */}
            {!isDeleted && !isSelf && (
              <TouchableOpacity
                style={[styles.webActionButton, { backgroundColor: '#00968820' }]}
                onPress={() => handleRowAction('role')}
                title="Modifier le rôle"
              >
                <Ionicons name="shield-checkmark-outline" size={16} color="#009688" />
              </TouchableOpacity>
            )}

            {/* Reset */}
            {!isDeleted && (
              <TouchableOpacity
                style={[styles.webActionButton, { backgroundColor: '#9C27B020' }]}
                onPress={() => handleRowAction('reset')}
                title="Réinitialiser"
              >
                <Ionicons name="key-outline" size={16} color="#9C27B0" />
              </TouchableOpacity>
            )}

            {/* Toggle Active/Inactive */}
            {!isDeleted && (
              <TouchableOpacity
                style={[styles.webActionButton, { backgroundColor: isActive ? '#F5A62320' : '#27AE6020' }]}
                onPress={() => handleRowAction('toggle')}
                title={isActive ? 'Désactiver' : 'Activer'}
              >
                <Ionicons
                  name={isActive ? 'person-remove-outline' : 'person-add-outline'}
                  size={16}
                  color={isActive ? '#F5A623' : '#27AE60'}
                />
              </TouchableOpacity>
            )}

            {/* Delete */}
            <TouchableOpacity
              style={[styles.webActionButton, { backgroundColor: '#E74C3C20' }]}
              onPress={() => handleRowAction('delete')}
              title="Supprimer"
            >
              <Ionicons name="trash-outline" size={16} color="#E74C3C" />
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  };

  /* ==========================================================
     MOBILE CARD — SANS ACTIONS (ACTIONS DANS MODAL)
  ========================================================== */

  const MobileCard = ({ item }) => {
    const isActive = item.is_active && !item.deleted_at;
    const isTherapist = item.role === 'THERAPIST';
    const isOnline = isTherapist && item.is_online;
    const isDeleted = !!item.deleted_at;
    const hasCin = isTherapist && item.cin_number && item.cin_number.trim() !== '';
    const address = getFullAddress(item);

    return (
      <TouchableOpacity
        activeOpacity={0.92}
        onPress={() => openUserDetails(item, false)}
        style={[
          styles.mobileCard,
          {
            backgroundColor: themeColors.surface,
            borderColor: themeColors.border || '#E8E8E8',
            opacity: isDeleted ? 0.6 : 1,
          },
        ]}
      >
        <View style={styles.mobileCardHeader}>
          <Avatar user={item} size={60} />

          <View style={styles.mobileCardIdentity}>
            <View style={styles.mobileTopRow}>
              <Text
                numberOfLines={1}
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.mobileName,
                  {
                    color: themeColors.text,
                  },
                ]}
              >
                {getDisplayName(item) || 'Utilisateur'}
                {isDeleted && <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.deletedTag]}> (Supprimé)</Text>}
              </Text>

              <StatusBadge
                label={getRoleLabel(item.role)}
                color={getRoleColor(item.role)}
              />
            </View>

            <Text
              numberOfLines={1}
              style={[{ fontFamily: typography.fontFamily.regular }, 
                styles.mobileEmail,
                {
                  color: themeColors.textSecondary,
                },
              ]}
            >
              {item.email || 'Email non renseigné'}
            </Text>

            <View style={styles.mobileInfoGrid}>
              <MobileInfo
                icon="call-outline"
                label="Téléphone"
                value={item.phone || 'N/A'}
                themeColors={themeColors}
              />

              <MobileInfo
                icon="location-outline"
                label="Adresse"
                value={address}
                themeColors={themeColors}
                full
              />

              <MobileInfo
                icon="card-outline"
                label="CIN"
                showLabel
                value={isTherapist ? (hasCin ? item.cin_number : 'Non renseigné') : 'N/A'}
                themeColors={themeColors}
                valueColor={isTherapist ? (hasCin ? colors.primary : '#E74C3C') : '#999999'}
              />

              {isTherapist && item.bio && (
                <MobileInfo
                  icon="document-text-outline"
                  label="Biographie"
                  value={item.bio}
                  themeColors={themeColors}
                  lines={2}
                />
              )}
            </View>

            <View style={styles.mobileStatusLine}>
              <StatusBadge
                label={getStatusLabel(isActive)}
                color={getStatusColor(isActive)}
              />

              {isTherapist && (
                <StatusBadge
                  label={isOnline ? 'En ligne' : 'Hors ligne'}
                  color={isOnline ? '#27AE60' : '#999999'}
                  dot
                />
              )}
            </View>

            {!isDeleted && !(authUser?.id && String(authUser.id) === String(item.id)) && (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => openRoleModal(item)}
                style={styles.mobileRoleButton}
              >
                <Ionicons name="shield-checkmark-outline" size={15} color="#009688" />
                <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.mobileRoleButtonText]}>Modifier le rôle</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  /* ==========================================================
     INFO MOBILE
  ========================================================== */

  const MobileInfo = ({
    icon,
    label,
    value,
    themeColors,
    valueColor,
    full,
    showLabel,
    lines,
  }) => (
    <View style={styles.mobileInfoRow}>
      <Ionicons
        name={icon}
        size={15}
        color={themeColors.textSecondary}
      />

      <Text
        numberOfLines={lines || (full ? 2 : 1)}
        style={[{ fontFamily: typography.fontFamily.regular }, 
          styles.mobileValueText,
          {
            color: valueColor || themeColors.text,
          },
        ]}
      >
        {showLabel && label ? `${label} : ` : ''}
        {value}
      </Text>
    </View>
  );

  /* ==========================================================
     WEB TABLE
  ========================================================== */

  const renderWebTable = () => {
    const sidePadding = Math.max(horizontalPadding || 0, 16);
    const { height: windowHeight } = Dimensions.get('window');

    return (
      <View
        style={[
          styles.webTableWrapper,
          {
            backgroundColor: themeColors.surface,
            borderColor: themeColors.border || '#EAEAEA',
            marginHorizontal: sidePadding,
            ...(IS_WEB ? { maxHeight: Math.max(windowHeight - 300, 320) } : null),
          },
        ]}
      >
        {/* Seul le contenu du tableau défile (haut / bas).
            L'en-tête reste collé en haut (sticky) et parfaitement aligné. */}
        <ScrollView
          style={styles.webTableScroll}
          contentContainerStyle={styles.webTableScrollContent}
          showsVerticalScrollIndicator
          showsHorizontalScrollIndicator={false}
          nestedScrollEnabled
        >
          <View
            style={[
              styles.webTableHeader,
              {
                backgroundColor: themeColors.surface,
              },
            ]}
          >
            <View style={[styles.webHeaderCell, styles.webCellUser]}>
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.webHeaderText,
                  { color: themeColors.textSecondary },
                ]}
              >
                UTILISATEUR
              </Text>
            </View>

            <HeaderCell label="TÉLÉPHONE" themeColors={themeColors} style={styles.webCellPhone} />
            <HeaderCell label="ADRESSE" themeColors={themeColors} style={styles.webAddressCell} />
            <HeaderCell label="RÔLE" themeColors={themeColors} style={styles.webCellRole} />
            <HeaderCell label="COMPTE" themeColors={themeColors} style={styles.webCellAccount} />
            <HeaderCell label="STATUT" themeColors={themeColors} style={styles.webCellStatus} />
            <HeaderCell label="CIN" themeColors={themeColors} style={styles.webCellCin} />

            <View style={[styles.webHeaderCell, styles.webActionCell]}>
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.webHeaderText,
                  { color: themeColors.textSecondary },
                ]}
              >
                ACTIONS
              </Text>
            </View>
          </View>

          {filteredUsers.map((item) => (
            <WebTableRow key={String(item.id)} item={item} />
          ))}

          <View style={styles.webBottomSpace} />
        </ScrollView>
      </View>
    );
  };

  /* ==========================================================
     MOBILE LIST
  ========================================================== */

  const renderMobileList = () => {
    return (
      <FlatList
        data={filteredUsers}
        // MobileCard() appelé comme fonction (sans hooks) : la carte n'est plus
        // remontée à chaque rendu -> le tap n'est plus perdu sur Android.
        renderItem={({ item }) => MobileCard({ item })}
        keyExtractor={(item) => String(item.id)}
        contentContainerStyle={[
          styles.mobileListContent,
          {
            // ✅ même marge gauche/droite que la barre de recherche
            paddingHorizontal: IS_WEB ? horizontalPadding : 12,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[colors.primary]}
            tintColor={colors.primary}
          />
        }
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
      />
    );
  };

  /* ==========================================================
     HEADER CELL
  ========================================================== */

  const HeaderCell = ({ label, themeColors, style }) => (
    <View style={[styles.webHeaderCell, style]}>
      <Text
        style={[{ fontFamily: typography.fontFamily.regular }, 
          styles.webHeaderText,
          {
            color: themeColors.textSecondary,
          },
        ]}
      >
        {label}
      </Text>
    </View>
  );

  /* ==========================================================
     MODAL CLOSE
  ========================================================== */

  const _closeModal = () => {
    setShowUserModal(false);
    setSelectedUser(null);
    setEditMode(false);
  };

  /* ==========================================================
     RENDER
  ========================================================== */

  return (
    <SafeAreaView
      style={[
        styles.safeArea,
        {
          backgroundColor: themeColors.background,
        },
      ]}
    >
      <View
        style={[
          styles.container,
          {
            backgroundColor: themeColors.background,
          },
        ]}
      >
        <Header title="Utilisateurs" showBack />

        <View
          style={[
            styles.mainContent,
            {
              paddingHorizontal: IS_WEB ? 0 : 0,
            },
          ]}
        >
          {/* TOP BAR */}
          <View
            style={[
              styles.topBar,
              {
                paddingHorizontal: IS_WEB ? horizontalPadding : 12,
              },
            ]}
          >
            <View style={styles.titleBlock}>
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.pageTitle,
                  {
                    color: themeColors.text,
                  },
                ]}
              >
                Gestion des utilisateurs
              </Text>

              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.pageSubtitle,
                  {
                    color: themeColors.textSecondary,
                  },
                ]}
              >
                {filteredUsers.length} utilisateur
                {filteredUsers.length > 1 ? 's' : ''} affiché
                {filteredUsers.length > 1 ? 's' : ''}
                {showDeleted && ' (corbeille)'}
              </Text>
            </View>

            <View style={styles.topBarActions}>
              <TouchableOpacity
                style={[
                  styles.actionButton,
                  {
                    backgroundColor: colors.primary,
                    marginRight: 8,
                  },
                ]}
                onPress={() => {
                  resetCreateForm();
                  setShowCreateModal(true);
                }}
              >
                <Ionicons name="add" size={18} color="#fff" />
                {IS_WEB && <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.actionButtonText, { color: '#fff' }]}>Ajouter</Text>}
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.actionButton,
                  {
                    backgroundColor: '#2E8B57',
                    marginRight: 8,
                    opacity: exportingExcel ? 0.6 : 1,
                  },
                ]}
                onPress={handleExportExcel}
                disabled={exportingExcel}
              >
                {exportingExcel ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Ionicons name="download-outline" size={18} color="#fff" />
                )}
                {IS_WEB && (
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.actionButtonText, { color: '#fff' }]}>
                    {exportingExcel ? 'Export...' : 'Excel'}
                  </Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.actionButton,
                  {
                    backgroundColor: showDeleted ? '#E74C3C' : '#666',
                    marginRight: 8,
                  },
                ]}
                onPress={() => setShowDeleted(!showDeleted)}
              >
                <Ionicons name={showDeleted ? 'trash' : 'trash-outline'} size={18} color="#fff" />
                {IS_WEB && (
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.actionButtonText, { color: '#fff' }]}>
                    {showDeleted ? 'Actifs' : 'Corbeille'}
                  </Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                onPress={onRefresh}
                style={[
                  styles.refreshButton,
                  {
                    backgroundColor: themeColors.surface,
                  },
                ]}
              >
                <Ionicons name="refresh-outline" size={19} color={colors.primary} />
                {IS_WEB && (
                  <Text
                    style={[{ fontFamily: typography.fontFamily.regular }, 
                      styles.refreshText,
                      {
                        color: colors.primary,
                      },
                    ]}
                  >
                    Actualiser
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* BULK ACTIONS */}
          {selectedIds.length > 0 && (
            <View
              style={[
                styles.bulkActionsContainer,
                {
                  paddingHorizontal: IS_WEB ? horizontalPadding : 12,
                  backgroundColor: colors.primary + '10',
                },
              ]}
            >
              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.bulkSelectedText,
                  {
                    color: themeColors.text,
                  },
                ]}
              >
                {selectedIds.length} sélectionné{selectedIds.length > 1 ? 's' : ''}
              </Text>

              <View style={styles.bulkActions}>
                <TouchableOpacity
                  style={[styles.bulkButton, { backgroundColor: '#27AE60' }]}
                  onPress={() => handleBulkAction('activate')}
                >
                  <Ionicons name="checkmark-circle" size={16} color="#fff" />
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.bulkButtonText]}>Activer</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.bulkButton, { backgroundColor: '#F5A623' }]}
                  onPress={() => handleBulkAction('deactivate')}
                >
                  <Ionicons name="close-circle" size={16} color="#fff" />
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.bulkButtonText]}>Désactiver</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.bulkButton, { backgroundColor: '#E74C3C' }]}
                  onPress={() => handleBulkAction('delete')}
                >
                  <Ionicons name="trash" size={16} color="#fff" />
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.bulkButtonText]}>Supprimer</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.bulkButton, { backgroundColor: '#999' }]}
                  onPress={() => setSelectedIds([])}
                >
                  <Ionicons name="close" size={16} color="#fff" />
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.bulkButtonText]}>Annuler</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* SEARCH */}
          <View
            style={[
              styles.searchContainer,
              {
                paddingHorizontal: IS_WEB ? horizontalPadding : 12,
              },
            ]}
          >
            <View
              style={[
                styles.searchBar,
                {
                  backgroundColor: themeColors.surface,
                },
              ]}
            >
              <Ionicons name="search-outline" size={20} color={themeColors.textSecondary} />

              <TextInput
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.searchInput,
                  {
                    color: themeColors.text,
                  },
                ]}
                placeholder="Rechercher par nom, email, téléphone..."
                placeholderTextColor={themeColors.textSecondary}
                value={searchQuery}
                onChangeText={handleSearch}
              />

              {searchQuery.length > 0 && (
                <TouchableOpacity onPress={() => handleSearch('')}>
                  <Ionicons name="close-circle" size={20} color={themeColors.textSecondary} />
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* FILTERS */}
          <View
            style={[
              styles.filtersContainer,
              {
                paddingHorizontal: IS_WEB ? horizontalPadding : 12,
              },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterScrollContent}
            >
              {filters.map((filter) => {
                const active = selectedFilter === filter.id;

                return (
                  <TouchableOpacity
                    key={filter.id}
                    onPress={() => handleFilter(filter.id)}
                    style={[
                      styles.filterButton,
                      {
                        backgroundColor: active ? colors.primary : themeColors.surface,
                      },
                    ]}
                  >
                    <Ionicons
                      name={filter.icon}
                      size={15}
                      color={active ? '#fff' : themeColors.text}
                    />

                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.filterText,
                        {
                          color: active ? '#fff' : themeColors.text,
                        },
                      ]}
                    >
                      {filter.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* ERROR */}
          {error && (
            <View
              style={[
                styles.errorBanner,
                {
                  marginHorizontal: IS_WEB ? horizontalPadding : 12,
                  backgroundColor: '#E74C3C10',
                  borderColor: '#E74C3C40',
                },
              ]}
            >
              <Ionicons name="alert-circle-outline" size={19} color="#E74C3C" />

              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.errorText]}>{error}</Text>

              <TouchableOpacity
                onPress={() => {
                  setError(null);
                  loadAllData();
                }}
              >
                <Ionicons name="refresh-outline" size={18} color="#E74C3C" />
              </TouchableOpacity>
            </View>
          )}

          {/* CONTENT */}
          {isLoading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color={colors.primary} />

              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.loadingText,
                  {
                    color: themeColors.textSecondary,
                  },
                ]}
              >
                Chargement des utilisateurs...
              </Text>
            </View>
          ) : filteredUsers.length === 0 ? (
            <View style={styles.emptyState}>
              <View
                style={[
                  styles.emptyIcon,
                  {
                    backgroundColor: colors.primary + '12',
                  },
                ]}
              >
                <Ionicons name="people-outline" size={48} color={colors.primary} />
              </View>

              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.emptyStateTitle,
                  {
                    color: themeColors.text,
                  },
                ]}
              >
                {showDeleted ? 'Corbeille vide' : 'Aucun utilisateur'}
              </Text>

              <Text
                style={[{ fontFamily: typography.fontFamily.regular }, 
                  styles.emptyStateText,
                  {
                    color: themeColors.textSecondary,
                  },
                ]}
              >
                {searchQuery
                  ? 'Aucun résultat pour cette recherche.'
                  : showDeleted
                  ? 'Aucun utilisateur supprimé pour le moment.'
                  : 'Aucun utilisateur trouvé.'}
              </Text>
            </View>
          ) : isDesktop ? (
            renderWebTable()
          ) : (
            renderMobileList()
          )}
        </View>

        {/* ======================================================
            CREATE MODAL - FIXED FOR ANDROID
        ====================================================== */}

        <Modal
          visible={showCreateModal}
          transparent
          animationType={IS_WEB ? 'fade' : 'slide'}
          onRequestClose={closeCreateModal}
          statusBarTranslucent={!IS_WEB}
        >
          <KeyboardAvoidingView
            style={[
              styles.modalOverlay,
              IS_WEB && styles.modalOverlayWeb,
            ]}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            keyboardVerticalOffset={Platform.OS === 'ios' ? 40 : 0}
          >
            <View
              style={[
                styles.modalContainer,
                {
                  backgroundColor: themeColors.surface,
                  maxWidth: IS_WEB ? 600 : '100%',
                  maxHeight: IS_WEB ? '94%' : '100%',
                },
                IS_WEB && styles.modalWebContainer,
                !IS_WEB && styles.modalContainerMobile,
              ]}
            >
              {/* MODAL HEADER */}
              <View style={styles.modalHeader}>
                <View>
                  <Text
                    style={[{ fontFamily: typography.fontFamily.regular }, 
                      styles.modalTitle,
                      {
                        color: themeColors.text,
                      },
                    ]}
                  >
                    ➕ Créer un utilisateur
                  </Text>

                  <Text
                    style={[{ fontFamily: typography.fontFamily.regular }, 
                      styles.modalSubtitle,
                      {
                        color: themeColors.textSecondary,
                      },
                    ]}
                  >
                    Remplir les informations
                  </Text>
                </View>

                <TouchableOpacity
                  onPress={closeCreateModal}
                  style={[
                    styles.modalCloseButton,
                    {
                      backgroundColor: themeColors.background,
                    },
                  ]}
                >
                  <Ionicons name="close" size={21} color={themeColors.text} />
                </TouchableOpacity>
              </View>

              <ScrollView
                showsVerticalScrollIndicator
                contentContainerStyle={[
                  styles.modalScrollContent,
                  !IS_WEB && { paddingBottom: 40 },
                ]}
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
              >
                <View style={styles.createForm}>
                  {createError ? (
                    <View style={styles.createErrorBox}>
                      <Ionicons name="alert-circle" size={18} color="#C62828" />
                      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.createErrorText]}>{createError}</Text>
                    </View>
                  ) : null}

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Nom *
                    </Text>
                    <TextInput
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editInput,
                        {
                          color: themeColors.text,
                          borderColor: themeColors.border || '#E0E0E0',
                        },
                      ]}
                      value={createData.last_name}
                      onChangeText={(text) =>
                        setCreateData({ ...createData, last_name: maskPersonName(text) })
                      }
                      placeholder="Nom"
                      placeholderTextColor={themeColors.textSecondary}
                      autoCapitalize="words"
                      maxLength={100}
                    />
                  </View>

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Prénom *
                    </Text>
                    <TextInput
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editInput,
                        {
                          color: themeColors.text,
                          borderColor: themeColors.border || '#E0E0E0',
                        },
                      ]}
                      value={createData.first_name}
                      onChangeText={(text) =>
                        setCreateData({ ...createData, first_name: maskPersonName(text) })
                      }
                      placeholder="Prénom"
                      placeholderTextColor={themeColors.textSecondary}
                      autoCapitalize="words"
                      maxLength={100}
                    />
                  </View>

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Email *
                    </Text>
                    <TextInput
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editInput,
                        {
                          color: themeColors.text,
                          borderColor: themeColors.border || '#E0E0E0',
                        },
                      ]}
                      value={createData.email}
                      onChangeText={(text) =>
                        setCreateData({ ...createData, email: maskEmail(text) })
                      }
                      placeholder="exemple@email.com"
                      placeholderTextColor={themeColors.textSecondary}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="off"
                    />
                  </View>

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Téléphone *
                    </Text>
                    <PhoneInput
                      variant="admin"
                      isDark={isDark}
                      themeColors={themeColors}
                      value={createData.phone}
                      onChange={(phone) => setCreateData((prev) => ({ ...prev, phone }))}
                    />
                  </View>

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Mot de passe *
                    </Text>
                    <PasswordInput
                      isDark={isDark}
                      themeColors={themeColors}
                      value={createData.password}
                      onChangeText={(text) => setCreateData((prev) => ({ ...prev, password: text }))}
                      placeholder="Minimum 8 caractères"
                    />
                  </View>

                  <View style={styles.editField}>
                    <Text
                      style={[{ fontFamily: typography.fontFamily.regular }, 
                        styles.editLabel,
                        {
                          color: themeColors.textSecondary,
                        },
                      ]}
                    >
                      Rôle
                    </Text>
                    <View style={styles.roleSelector}>
                      {roles.map((role) => (
                        <TouchableOpacity
                          key={role.value}
                          style={[
                            styles.roleOption,
                            createData.role === role.value && styles.roleOptionActive,
                            {
                              borderColor:
                                createData.role === role.value ? role.color : 'transparent',
                            },
                          ]}
                          onPress={() => setCreateData({ ...createData, role: role.value })}
                        >
                          <Ionicons
                            name={role.icon}
                            size={16}
                            color={
                              createData.role === role.value
                                ? role.color
                                : themeColors.textSecondary
                            }
                          />
                          <Text
                            style={[{ fontFamily: typography.fontFamily.regular }, 
                              styles.roleOptionText,
                              {
                                color:
                                  createData.role === role.value
                                    ? role.color
                                    : themeColors.textSecondary,
                              },
                            ]}
                          >
                            {role.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    {createData.role === 'ADMIN' ? (
                      <View style={styles.createAdminNotice}>
                        <Ionicons name="shield-checkmark-outline" size={16} color="#D32F2F" />
                        <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.createAdminNoticeText]}>
                          Ce compte aura un accès administrateur complet. Il sera actif
                          immédiatement et l'email de connexion lui sera envoyé.
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.editActions}>
                    <TouchableOpacity
                      style={[styles.editButton, styles.editButtonCancel]}
                      onPress={closeCreateModal}
                      disabled={creating}
                    >
                      <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.editButtonText, { color: '#333' }]}>Annuler</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.editButton,
                        styles.editButtonSave,
                        creating && { opacity: 0.7 },
                      ]}
                      onPress={handleCreateUser}
                      disabled={creating}
                    >
                      {creating ? (
                        <ActivityIndicator size="small" color="#fff" />
                      ) : (
                        <>
                          <Ionicons name="person-add-outline" size={18} color="#fff" />
                          <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.editButtonText, { color: '#fff' }]}>Créer</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>

        {/* ======================================================
            ADDRESS MODAL — INDÉPENDANT
        ====================================================== */}

        <AdminUserAddressModal
          visible={showAddressModal}
          userId={selectedUserForAddress?.id}
          userName={getDisplayName(selectedUserForAddress)}
          onClose={() => {
            setShowAddressModal(false);
            setSelectedUserForAddress(null);
          }}
          onSaved={() => {
            // ✅ FIXÉ: Tsy mandray data, tsy misy fifandraisana amin'ny searchQuery
            // Recharger simplement la liste des utilisateurs
            loadAllData();
          }}
        />

        {/* ======================================================
            CONFIRMATION MODAL CENTRÉ
        ====================================================== */}

        <ConfirmationModal />

        {/* ======================================================
            SÉLECTEUR DE RÔLE (modifier / assigner)
        ====================================================== */}

        <Modal
          visible={!!roleTarget}
          transparent
          animationType="fade"
          onRequestClose={() => setRoleTarget(null)}
          statusBarTranslucent={!IS_WEB}
        >
          <View style={styles.confirmOverlay}>
            <View style={[styles.confirmModalContainer, { backgroundColor: themeColors.surface }]}>
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.confirmTitle, { color: themeColors.text }]}>
                Modifier le rôle
              </Text>
              <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.confirmMessage, { color: themeColors.textSecondary }]}>
                {getDisplayName(roleTarget) || 'Utilisateur'} — rôle actuel : {getRoleLabel(roleTarget?.role)}
              </Text>

              <View style={styles.rolePickerList}>
                {roles.map((r) => {
                  const active = roleTarget?.role === r.value;
                  return (
                    <TouchableOpacity
                      key={r.value}
                      activeOpacity={0.85}
                      disabled={active}
                      onPress={() => handleChangeRole(roleTarget, r.value)}
                      style={[
                        styles.rolePickerOption,
                        {
                          borderColor: active ? r.color : themeColors.border || '#E0E0E0',
                          backgroundColor: active ? r.color + '18' : 'transparent',
                        },
                      ]}
                    >
                      <Ionicons name={r.icon} size={20} color={active ? r.color : themeColors.textSecondary} />
                      <Text
                        style={[{ fontFamily: typography.fontFamily.regular }, 
                          styles.rolePickerText,
                          { color: active ? r.color : themeColors.text },
                        ]}
                      >
                        {r.label}
                      </Text>
                      {active ? <Ionicons name="checkmark-circle" size={18} color={r.color} /> : null}
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={styles.confirmButtons}>
                <TouchableOpacity
                  style={[
                    styles.confirmButton,
                    styles.confirmCancelButton,
                    { backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : '#F1F3F6' },
                  ]}
                  onPress={() => setRoleTarget(null)}
                  activeOpacity={0.8}
                >
                  <Text style={[{ fontFamily: typography.fontFamily.regular }, styles.confirmButtonText, { color: themeColors.text }]}>Fermer</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* ======================================================
            TOAST
        ====================================================== */}


      </View>
    </SafeAreaView>
  );
};

/* ================================================================
   STYLES
================================================================ */

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },

  container: {
    flex: 1,
    minHeight: 0,
  },

  mainContent: {
    flex: 1,
    minHeight: 0,
  },

  /* ============================================================
     TOP BAR
  ============================================================ */

  topBar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 14,
    paddingBottom: 10,
  },

  titleBlock: {
    flex: 1,
  },

  pageTitle: {
    fontSize: 20,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  pageSubtitle: {
    fontSize: 12,
    marginTop: 3,
    fontFamily: typography.fontFamily.regular,
  },

  topBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },

  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    minHeight: 40,
  },

  actionButtonText: {
    fontSize: 12,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  refreshButton: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },

  refreshText: {
    fontSize: 12,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     BULK ACTIONS
  ============================================================ */

  bulkActionsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    marginBottom: 8,
    flexWrap: 'wrap',
    gap: 8,
  },

  bulkSelectedText: {
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  bulkActions: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },

  bulkButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    minHeight: 32,
  },

  bulkButtonText: {
    color: '#fff',
    fontSize: 11,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  /* ============================================================
     SEARCH
  ============================================================ */

  searchContainer: {
    width: '100%',
    paddingBottom: 8,
  },

  searchBar: {
    minHeight: 46,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    gap: 9,

    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },

  searchInput: {
    flex: 1,
    minHeight: 42,
    fontSize: 13,
    fontFamily: typography.fontFamily.regular,
  },

  /* ============================================================
     FILTERS
  ============================================================ */

  filtersContainer: {
    paddingBottom: 10,
  },

  filterScrollContent: {
    paddingVertical: 2,
    gap: 7,
  },

  filterButton: {
    minHeight: 36,
    paddingHorizontal: 13,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  filterText: {
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  /* ============================================================
     ERROR
  ============================================================ */

  errorBanner: {
    minHeight: 42,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },

  errorText: {
    flex: 1,
    color: '#E74C3C',
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  /* ============================================================
     LOADING
  ============================================================ */

  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 300,
  },

  loadingText: {
    marginTop: 10,
    fontSize: 13,
    fontFamily: typography.fontFamily.regular,
  },

  /* ============================================================
     EMPTY
  ============================================================ */

  emptyState: {
    flex: 1,
    minHeight: 300,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
  },

  emptyIcon: {
    width: 86,
    height: 86,
    borderRadius: 43,
    alignItems: 'center',
    justifyContent: 'center',
  },

  emptyStateTitle: {
    marginTop: 14,
    fontSize: 17,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  emptyStateText: { fontFamily: typography.fontFamily.regular,
    marginTop: 5,
    fontSize: 13,
    textAlign: 'center',
  },

  /* ============================================================
     STATUS BADGE
  ============================================================ */

  statusBadge: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: 26,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    justifyContent: 'center',
  },

  statusBadgeText: {
    flexShrink: 1,
    fontSize: 10,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  statusBadgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },

  /* ============================================================
     AVATAR
  ============================================================ */

  avatarWrapper: {
    position: 'relative',
  },

  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },

  avatarText: {
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  avatarOnline: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    zIndex: 5,
    elevation: 5,
  },

  /* ============================================================
     WEB TABLE
  ============================================================ */

  webTableWrapper: {
    flex: 1,
    minHeight: 0,
    alignSelf: 'stretch',      // pas de width:100% -> les marges gauche/droite sont respectées
    marginBottom: 16,
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',

    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.03,
    shadowRadius: 4,
  },

  webTableHeader: {
    ...(IS_WEB ? { position: 'sticky', top: 0 } : null),
    minHeight: 48,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#00000010',
    zIndex: 5,
  },

  webHeaderCell: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },

  webHeaderText: {
    fontSize: 10,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
    letterSpacing: 0.5,
  },

  webTableScroll: {
    flex: 1,
    minHeight: 0,
    width: '100%',
  },

  webTableScrollContent: {
    width: '100%',
  },

  webTableRow: {
    width: '100%',
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#00000006',
  },

  // minWidth: 0 => les colonnes se partagent la largeur disponible
  // (aucun scroll horizontal) ; le texte passe à la ligne.
  webCell: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },

  webCellUser: {
    flex: 2.2,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },

  webCellPhone: { flex: 1.2 },
  webCellRole: { flex: 1 },
  webCellAccount: { flex: 0.8 },
  webCellStatus: { flex: 1 },
  webCellCin: { flex: 1.3 },

  webUserInfo: {
    flex: 1,
    minWidth: 0,
  },

  webName: {
    fontSize: 13,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  webEmail: { fontFamily: typography.fontFamily.regular,
    marginTop: 3,
    fontSize: 10,
  },

  webCellText: { fontFamily: typography.fontFamily.regular,
    fontSize: 11,
    lineHeight: 16,
  },

  webAddressCell: {
    flex: 2,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },

  // Largeur FIXE : 7 boutons x 32px + 6 espaces x 4px = 248px (+ 16px de padding).
  // Les boutons restent donc toujours sur UNE seule ligne.
  webActionCell: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 268,
    width: 268,
    minWidth: 268,
    alignItems: 'center',
  },

  webActionGroup: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    gap: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },

  webActionButton: {
    width: 32,
    height: 32,
    flexShrink: 0,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },

  rolePickerList: { alignSelf: 'stretch', gap: 8, marginBottom: 16 },

  rolePickerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 48,
  },

  rolePickerText: { fontFamily: typography.fontFamily.bold, flex: 1, fontSize: 14, fontWeight: '700' },

  mobileRoleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: '#00968818',
  },

  mobileRoleButtonText: { fontFamily: typography.fontFamily.bold, color: '#009688', fontSize: 12, fontWeight: '700' },

  webBottomSpace: {
    height: 24,
  },

  /* ============================================================
     MOBILE CARD
  ============================================================ */

  mobileListContent: {
    paddingTop: 3,
    paddingBottom: 120,
  },

  mobileCard: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,

    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: 1,
    },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },

  mobileCardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },

  mobileCardIdentity: {
    flex: 1,
    marginLeft: 12,
    minWidth: 0,
  },

  mobileTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },

  mobileName: {
    flex: 1,
    fontSize: 15,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  deletedTag: {
    fontSize: 12,
    color: '#E74C3C',
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  mobileEmail: { fontFamily: typography.fontFamily.regular,
    fontSize: 12,
    marginTop: 2,
  },

  mobileStatusLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },

  mobileInfoGrid: {
    marginTop: 8,
    gap: 5,
  },

  mobileInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },

  mobileValueText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  mobileCardFooter: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },

  mobileFooterButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },

  mobileFooterButtonText: {
    fontSize: 12.5,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     MODAL - FIXED FOR ANDROID
  ============================================================ */

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },

  modalOverlayWeb: {
    justifyContent: 'center',
    padding: 24,
  },

  modalContainer: {
    width: '100%',
    maxHeight: '92%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderRadius: 0,
    overflow: 'hidden',
  },

  modalContainerMobile: {
    maxHeight: '100%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    width: '100%',
  },

  modalWebContainer: {
    maxHeight: '94%',
    borderRadius: 22,
  },

  modalHeader: {
    minHeight: 70,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,0,0,0.05)',
  },

  modalTitle: {
    fontSize: 18,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  modalSubtitle: { fontFamily: typography.fontFamily.regular,
    fontSize: 11,
    marginTop: 3,
  },

  modalCloseButton: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },

  modalScrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 30,
  },

  /* ============================================================
     PROFILE
  ============================================================ */

  profileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    marginBottom: 10,
  },

  profileHeaderInfo: {
    flex: 1,
    marginLeft: 14,
  },

  modalName: {
    fontSize: 18,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  modalEmail: { fontFamily: typography.fontFamily.regular,
    fontSize: 12,
    marginTop: 3,
  },

  profileBadges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 7,
  },

  /* ============================================================
     SECTION
  ============================================================ */

  sectionTitle: {
    fontSize: 14,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
    marginTop: 13,
    marginBottom: 8,
  },

  infoGrid: {
    width: '100%',
  },

  modalInfoRow: {
    minHeight: 42,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },

  modalInfoLabel: {
    flex: 1,
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  modalInfoValue: {
    flex: 1.4,
    textAlign: 'right',
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  /* ============================================================
     SWITCH
  ============================================================ */

  switchBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  switchTitle: {
    fontSize: 12,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  switchSubtitle: { fontFamily: typography.fontFamily.regular,
    fontSize: 10,
    marginTop: 2,
  },

  switchRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },

  switchStatus: {
    fontSize: 10,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     ADDRESS
  ============================================================ */

  addressBox: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
  },

  addressBoxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },

  addressIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },

  addressBoxTitleContainer: {
    flex: 1,
    marginLeft: 10,
  },

  addressBoxTitle: {
    fontSize: 13,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
  },

  addressBoxSubtitle: { fontFamily: typography.fontFamily.regular,
    fontSize: 10,
    marginTop: 2,
  },

  modalAddressButton: {
    marginTop: 12,
    minHeight: 42,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },

  modalAddressButtonText: {
    color: '#fff',
    fontSize: 11,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     CIN
  ============================================================ */

  cinContainer: {
    marginBottom: 8,
    paddingVertical: 8,
  },

  cinLabel: {
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
    marginBottom: 4,
  },

  cinImage: {
    width: '100%',
    height: 180,
    borderRadius: 10,
    backgroundColor: '#F5F5F5',
  },

  /* ============================================================
     ✅ NOUVEAU : CERTIFICAT PROFESSIONNEL
  ============================================================ */

  certProPreview: {
    position: 'relative',
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 10,
  },

  certProPdfBox: {
    width: '100%',
    height: 140,
    borderRadius: 10,
    backgroundColor: '#F5F5F5',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },

  certProPdfText: {
    fontSize: 12,
    textAlign: 'center',
    fontFamily: typography.fontFamily.regular,
  },

  certProZoomBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    backgroundColor: 'rgba(0,0,0,0.55)',
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },

  downloadButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    paddingVertical: 11,
    borderRadius: 10,
  },

  downloadButtonText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
    fontFamily: typography.fontFamily.bold,
  },

  noDocumentBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    padding: 12,
  },

  noDocumentText: {
    flex: 1,
    fontSize: 12,
    color: '#E74C3C',
    fontFamily: typography.fontFamily.regular,
  },

  /* ============================================================
     ✅ NOUVEAU : VISIONNEUSE PLEIN ÉCRAN
  ============================================================ */

  viewerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
  },

  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 54 : 20,
    paddingBottom: 12,
  },

  viewerTitle: {
    flex: 1,
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
    fontFamily: typography.fontFamily.semiBold || typography.fontFamily.medium,
    marginRight: 12,
  },

  viewerCloseButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  viewerImageWrap: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },

  viewerImage: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT * 0.65,
  },

  viewerPdfBox: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 32,
  },

  viewerPdfText: {
    color: '#fff',
    fontSize: 13,
    textAlign: 'center',
    fontFamily: typography.fontFamily.regular,
  },

  viewerDownloadButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    marginHorizontal: 16,
    marginBottom: Platform.OS === 'ios' ? 34 : 18,
    paddingVertical: 13,
    borderRadius: 12,
  },

  /* ============================================================
     MODAL ACTIONS
  ============================================================ */

  modalActions: {
    marginTop: 8,
    paddingTop: 4,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },

  modalAction: {
    flex: 1,
    minWidth: '45%',
    minHeight: 44,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },

  modalActionText: {
    color: '#fff',
    fontSize: 12,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     EDIT FORM
  ============================================================ */

  editForm: {
    marginTop: 4,
  },

  createForm: {
    marginTop: 4,
  },

  createErrorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    marginBottom: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#F5B5B5',
    backgroundColor: '#FDECEC',
  },

  createErrorText: { fontFamily: typography.fontFamily.regular,
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: '#B71C1C',
  },

  createAdminNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#FDECEC',
  },

  createAdminNoticeText: { fontFamily: typography.fontFamily.regular,
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: '#B71C1C',
  },

  editField: {
    marginBottom: 14,
  },

  editLabel: {
    fontSize: 13,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
    marginBottom: 6,
  },

  editInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: typography.fontFamily.regular,
    minHeight: 44,
  },

  editTextArea: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: typography.fontFamily.regular,
    minHeight: 80,
    textAlignVertical: 'top',
  },

  editActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },

  editButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 44,
  },

  editButtonCancel: {
    backgroundColor: '#F5F5F5',
    borderWidth: 1,
    borderColor: '#E0E0E0',
  },

  editButtonSave: {
    backgroundColor: colors.primary,
  },

  editButtonText: {
    fontSize: 14,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  /* ============================================================
     ROLE SELECTOR
  ============================================================ */

  roleSelector: {
    flexDirection: 'row',
    gap: 8,
  },

  roleOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderWidth: 1.5,
    borderRadius: 10,
    minHeight: 44,
  },

  roleOptionActive: {
    backgroundColor: 'rgba(0,0,0,0.03)',
  },

  roleOptionText: {
    fontSize: 12,
    fontFamily: typography.fontFamily.medium, fontWeight: '500',
  },

  /* ============================================================
     CONFIRMATION MODAL CENTRÉ
  ============================================================ */

  confirmOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },

  confirmModalContainer: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 24,
    padding: 28,
    alignItems: 'center',

    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.25,
    shadowRadius: 30,
    elevation: 20,
  },

  confirmIconContainer: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },

  confirmTitle: {
    fontSize: 18,
    fontFamily: typography.fontFamily.bold, fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },

  confirmMessage: {
    fontSize: 13,
    fontFamily: typography.fontFamily.regular,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
    paddingHorizontal: 4,
  },

  confirmButtons: {
    flexDirection: 'row',
    width: '100%',
    gap: 10,
  },

  confirmButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },

  confirmCancelButton: {
    borderWidth: 1,
    borderColor: 'transparent',
  },

  confirmActionButton: {},

  confirmButtonText: {
    fontSize: 13,
    fontFamily: typography.fontFamily.semiBold, fontWeight: '600',
  },

  confirmActionText: {
    color: '#FFFFFF',
  }
});

export default UsersScreen;
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import {
  BarChart3,
  Bell,
  BellRing,
  Building2,
  CalendarPlus,
  FileText,
  Home,
  Lock,
  LogOut,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
  User,
  Users,
  WifiOff,
} from 'lucide-react';
import { auth, googleProvider, testConnection } from './lib/firebase';
import type {
  ApprovalStatus,
  CloudAuthUser,
  CoopAssetItem,
  CoopMemberSummary,
  DecryptedTransaction,
  ExpenseCategory,
  FarmerRegistrationInput,
  HarvestBlock,
  HarvestBlockPayload,
  OfflineSyncStats,
  PlantationTransactionPayload,
  SecurityLockConfig,
  TransactionType,
} from './types/plantation';
import {
  analyzeHarvestProfitability,
  buildYearlyCashflowSeries,
  filterTransactionsByBlock,
  filterTransactionsByRole,
  formatIdr,
  formatMonthLabel,
  formatNumber,
  generateMonthlyReport,
  getAvailableYears,
  paginateItems,
  summarizeBlockProfitability,
} from './utils/calculations';
import {
  collectCalendarEventsFromSummaries,
  computeBlockSchedules,
  downloadScheduleCalendarIcs,
  extractActionableScheduleAlerts,
  getLocalTodayIso,
  type BlockScheduleUpdateInput,
  type CalendarScheduleEventInput,
} from './utils/schedules';
import {
  dispatchDeviceNotification,
  filterUnsentDailyNotifications,
  formatAlertNotificationCopy,
  getDeviceNotificationPermissionStatus,
  readDeviceNotificationEnabled,
  readSentNotificationsRecord,
  writeDeviceNotificationEnabled,
  writeSentNotificationsRecord,
  type DeviceNotificationSupportStatus,
} from './utils/deviceNotifications';
import { isSecurityLockEnabled } from './utils/crypto';
import { formatFriendlyErrorMessage } from './utils/authValidation';
import {
  loadSecurityLockConfig,
  saveSecurityLockConfig,
} from './utils/offlineDb';
import { DEFAULT_COOP_NAME, DEMO_MEMBERS } from './utils/seedData';
import {
  canAccessCoopAssets,
  resolveCommitteeRole,
  resolveCommitteeSignatories,
  type CoopAssetFormInput,
  type MemberDuesUpdateInput,
} from './utils/coopAssets';
import {
  approveCoopMember,
  cancelPendingCloudRegistration,
  countPendingBlocks,
  countPendingDeletes,
  createEncryptedBlock,
  createEncryptedTransaction,
  deleteCoopAsset,
  deleteCoopMember,
  deleteEncryptedBlockRecord,
  ensureCloudUserProfile,
  fetchCloudUserProfileFresh,
  loadCoopAssets,
  loadLocalDemoProfiles,
  loadVaultData,
  registerCloudFarmerAccount,
  rejectCoopMember,
  removeEncryptedTransaction,
  saveCoopAsset,
  saveLocalFarmerProfile,
  subscribeAdminPendingMembers,
  subscribeCloudUserApproval,
  syncPendingTransactions,
  updateBlockSchedule,
  updateEncryptedTransaction,
  updateFarmerIdentityOnly,
  updateFarmerProfileAndBlock,
  updateMemberCommitteeAndDues,
} from './utils/vaultService';

const ACTIVE_LOCAL_DEMO_KEY = 'sawitkas_active_demo_uid';

function formatEditTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
import { AuthPortal } from './components/AuthPortal';
import { CashflowChart } from './components/CashflowChart';
import { CoopAssetsView } from './components/CoopAssetsView';
import { CoopOversightView } from './components/CoopOversightView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HarvestProfitabilityView } from './components/HarvestProfitabilityView';
import { LockScreen } from './components/LockScreen';
import { MonthlyReportView } from './components/MonthlyReportView';
import { ProfileEditModal } from './components/ProfileEditModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SecurityAndRoadmapView } from './components/SecurityAndRoadmapView';
import { TransactionModal } from './components/TransactionModal';

type NavTab = 'ringkasan' | 'laporan' | 'profitabilitas' | 'pengurus' | 'aset' | 'keamanan';

function SawitKasWorkspace() {
  const [authReady, setAuthReady] = useState(false);
  const [isCloudUser, setIsCloudUser] = useState(false);
  const [cloudAuthUser, setCloudAuthUser] = useState<CloudAuthUser | null>(null);
  const [cloudOnboardingNeeded, setCloudOnboardingNeeded] = useState(false);
  const [pendingCloudMember, setPendingCloudMember] = useState<CoopMemberSummary | null>(null);
  const [activeUser, setActiveUser] = useState<CoopMemberSummary | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(false);
  const [isCheckingPendingCloud, setIsCheckingPendingCloud] = useState(false);

  // Connectivity & Offline auto-sync state
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const isOnline = browserOnline && !simulatedOffline;

  const [syncStats, setSyncStats] = useState<OfflineSyncStats>({
    pendingCount: 0,
    lastSyncedIso: null,
    isSyncing: false,
    lastError: null,
  });

  // Security lock state (PIN + Biometric)
  const [securityConfig, setSecurityConfig] = useState<SecurityLockConfig>({
    pinEnabled: false,
    biometricEnabled: false,
    autoLockMinutes: 5,
  });
  const [isLocked, setIsLocked] = useState(false);
  const [lockResolvedUid, setLockResolvedUid] = useState<string | null>(null);

  // Domain Data State
  const [transactions, setTransactions] = useState<DecryptedTransaction[]>([]);
  const [blocks, setBlocks] = useState<HarvestBlock[]>([]);
  const [members, setMembers] = useState<CoopMemberSummary[]>([]);
  const [coopAssets, setCoopAssets] = useState<CoopAssetItem[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(false);

  // Navigation & Filters
  const [activeTab, setActiveTab] = useState<NavTab>('ringkasan');
  const [selectedMonthKey, setSelectedMonthKey] = useState('2026-12');
  const [selectedChartYear, setSelectedChartYear] = useState('2026');
  const [txTypeFilter, setTxTypeFilter] = useState<'all' | TransactionType>('all');
  const [ledgerYearFilter, setLedgerYearFilter] = useState('all');
  const [ledgerPage, setLedgerPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMemberFilter, setSelectedMemberFilter] = useState('all');
  const [selectedBlockFilter, setSelectedBlockFilter] = useState('all');
  const [isTxModalOpen, setIsTxModalOpen] = useState(false);
  const [txModalPreset, setTxModalPreset] = useState<{
    txType: TransactionType;
    blockId?: string;
    expenseCategory?: ExpenseCategory;
  } | null>(null);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [profileInitialMode, setProfileInitialMode] = useState<'edit' | 'add_block'>('edit');
  const [returnToTxAfterAddBlock, setReturnToTxAfterAddBlock] =
    useState<TransactionType | null>(null);
  const [editingTransaction, setEditingTransaction] = useState<DecryptedTransaction | null>(null);
  const [confirmDeleteTxId, setConfirmDeleteTxId] = useState<string | null>(null);
  const [largeTextMode, setLargeTextMode] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('sawitkas_large_text') === '1';
    } catch {
      return false;
    }
  });
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [deviceNotifPermission, setDeviceNotifPermission] =
    useState<DeviceNotificationSupportStatus>(() => getDeviceNotificationPermissionStatus());
  const [deviceNotifEnabled, setDeviceNotifEnabled] = useState(false);

  // Sync senior large text mode class on root HTML element
  useEffect(() => {
    document.documentElement.classList.toggle('senior-large-text', largeTextMode);
    try {
      localStorage.setItem('sawitkas_large_text', largeTextMode ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
  }, [largeTextMode]);

  const skipNextAutoRestoreRef = useRef(false);
  const manualSignInRef = useRef(false);

  // Startup connection test & user-scoped security lock config sync
  useEffect(() => {
    testConnection();
  }, []);

  useEffect(() => {
    if (!activeUser?.uid) {
      setIsLocked(false);
      setLockResolvedUid(null);
      setSecurityConfig({
        pinEnabled: false,
        biometricEnabled: false,
        autoLockMinutes: 5,
      });
      return;
    }
    const uid = activeUser.uid;
    let cancelled = false;
    const isInitialSessionRestore = !manualSignInRef.current;
    manualSignInRef.current = false;

    loadSecurityLockConfig(uid)
      .then((cfg) => {
        if (cancelled) return;
        setSecurityConfig(cfg);
        if (isInitialSessionRestore && isSecurityLockEnabled(cfg)) {
          setIsLocked(true);
        }
        setLockResolvedUid(uid);
      })
      .catch(() => {
        if (!cancelled) {
          setLockResolvedUid(uid);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeUser?.uid]);

  // Browser online/offline event listeners
  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const hasSecurityLock = isSecurityLockEnabled(securityConfig);

  // Inactivity auto-lock timer when PIN or Biometric lock is enabled (survives mobile background/sleep via timestamp check)
  useEffect(() => {
    const lockMinutes = securityConfig.autoLockMinutes ?? 5;
    if (!activeUser || !hasSecurityLock || isLocked || lockMinutes <= 0) {
      return;
    }
    const timeoutMs = lockMinutes * 60 * 1000;
    let lastActiveAt = Date.now();
    let timerId = window.setTimeout(() => setIsLocked(true), timeoutMs);

    const resetTimer = () => {
      lastActiveAt = Date.now();
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => setIsLocked(true), timeoutMs);
    };

    const checkElapsedOnResume = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastActiveAt >= timeoutMs) {
        setIsLocked(true);
      } else {
        window.clearTimeout(timerId);
        timerId = window.setTimeout(
          () => setIsLocked(true),
          Math.max(1000, timeoutMs - (Date.now() - lastActiveAt))
        );
      }
    };

    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }
    document.addEventListener('visibilitychange', checkElapsedOnResume);
    window.addEventListener('focus', checkElapsedOnResume);
    return () => {
      window.clearTimeout(timerId);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
      document.removeEventListener('visibilitychange', checkElapsedOnResume);
      window.removeEventListener('focus', checkElapsedOnResume);
    };
  }, [activeUser, hasSecurityLock, securityConfig.autoLockMinutes, isLocked]);

  const exitRejectedOrDeletedCloudSession = useCallback(
    async (reasonMessage: string) => {
      skipNextAutoRestoreRef.current = true;
      manualSignInRef.current = false;
      try {
        localStorage.removeItem(ACTIVE_LOCAL_DEMO_KEY);
      } catch {
        // Ignore storage errors
      }
      await signOut(auth).catch(() => {});
      setCloudAuthUser(null);
      setCloudOnboardingNeeded(false);
      setPendingCloudMember(null);
      setActiveUser(null);
      setIsCloudUser(false);
      setTransactions([]);
      setBlocks([]);
      setMembers([]);
      setCoopAssets([]);
      setSyncStats({
        pendingCount: 0,
        lastSyncedIso: null,
        isSyncing: false,
        lastError: null,
      });
      setIsLocked(false);
      setIsTxModalOpen(false);
      setTxModalPreset(null);
      setIsProfileModalOpen(false);
      setEditingTransaction(null);
      setAuthError(reasonMessage);
    },
    []
  );

  // Firebase Auth state, Firestore profile lookup, local demo restore & ?autostart=1 support
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isAutostart = params.get('autostart') === '1';
    let mounted = true;

    const restoreLocalDemoSession = async () => {
      if (skipNextAutoRestoreRef.current) {
        skipNextAutoRestoreRef.current = false;
        return;
      }
      try {
        const savedUid = localStorage.getItem(ACTIVE_LOCAL_DEMO_KEY);
        if (savedUid) {
          const profiles = await loadLocalDemoProfiles();
          const hit = profiles.find((m) => m.uid === savedUid);
          if (hit && mounted) {
            setActiveUser(hit);
            setIsCloudUser(false);
            return;
          }
          localStorage.removeItem(ACTIVE_LOCAL_DEMO_KEY);
        }
      } catch {
        // Ignore storage errors
      }

      if (isAutostart && mounted) {
        setActiveUser(DEMO_MEMBERS[0]);
        setIsCloudUser(false);
      }
    };

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        skipNextAutoRestoreRef.current = false;
        try {
          localStorage.removeItem(ACTIVE_LOCAL_DEMO_KEY);
        } catch {
          // Ignore storage errors
        }
        setIsLoadingAuth(true);
        setAuthError(null);
        const userInfo: CloudAuthUser = {
          uid: fbUser.uid,
          displayName: fbUser.displayName || 'Anggota Sawit',
          email: fbUser.email,
        };
        if (mounted) {
          setCloudAuthUser(userInfo);
          setIsCloudUser(true);
        }
        try {
          const profile = await ensureCloudUserProfile(
            fbUser.uid,
            userInfo.displayName,
            fbUser.email
          );
          if (!mounted) return;
          if (!profile) {
            setActiveUser(null);
            setPendingCloudMember(null);
            setCloudOnboardingNeeded(true);
          } else if (profile.approvalStatus === 'rejected') {
            const msg = profile.rejectionReason
              ? `Pendaftaran akun Anda tidak disetujui: ${profile.rejectionReason} Silakan masuk kembali dengan akun Google.`
              : 'Pendaftaran akun Anda tidak disetujui oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.';
            await exitRejectedOrDeletedCloudSession(msg);
          } else if (profile.approvalStatus === 'pending') {
            setActiveUser(null);
            setCloudOnboardingNeeded(false);
            setPendingCloudMember(profile);
          } else {
            setCloudOnboardingNeeded(false);
            setPendingCloudMember(null);
            setActiveUser(profile);
          }
        } catch (err) {
          if (mounted) {
            setAuthError(
              formatFriendlyErrorMessage(
                err,
                'Gagal memuat profil cloud karena izin akses atau koneksi Firebase.'
              )
            );
          }
        } finally {
          if (mounted) {
            setIsLoadingAuth(false);
            setAuthReady(true);
          }
        }
      } else {
        if (mounted) {
          setCloudAuthUser(null);
          setCloudOnboardingNeeded(false);
          setPendingCloudMember(null);
          setIsCloudUser(false);
        }
        await restoreLocalDemoSession();
        if (mounted) {
          setAuthReady(true);
        }
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [exitRejectedOrDeletedCloudSession]);

  const vaultReqSeqRef = useRef(0);

  const refreshVault = useCallback(async () => {
    if (!activeUser) return;
    const reqId = ++vaultReqSeqRef.current;
    setIsLoadingData(true);
    try {
      const includeCoopAssets = canAccessCoopAssets(activeUser);
      const [result, pendingDeleteCount, pendingBlockCount, loadedAssets] =
        await Promise.all([
          loadVaultData(activeUser, isCloudUser, isOnline),
          countPendingDeletes(),
          countPendingBlocks(),
          includeCoopAssets
            ? loadCoopAssets(isCloudUser, isOnline)
            : Promise.resolve<CoopAssetItem[]>([]),
        ]);
      if (vaultReqSeqRef.current !== reqId) return;
      setTransactions(result.transactions);
      setBlocks(result.blocks);
      setMembers(result.members);
      setCoopAssets(loadedAssets);
      const pending =
        result.transactions.filter((t) => t.syncState !== 'synced').length +
        pendingDeleteCount +
        pendingBlockCount;
      setSyncStats((prev) => ({ ...prev, pendingCount: pending }));
    } catch {
      if (vaultReqSeqRef.current === reqId) {
        setBannerNotice('Sebagian data belum dapat dimuat dari Firebase. Menampilkan data lokal HP.');
      }
    } finally {
      if (vaultReqSeqRef.current === reqId) {
        setIsLoadingData(false);
      }
    }
  }, [activeUser, isCloudUser, isOnline]);

  const refreshVaultRef = useRef(refreshVault);
  refreshVaultRef.current = refreshVault;
  const activeUserRef = useRef(activeUser);
  activeUserRef.current = activeUser;

  useEffect(() => {
    if (activeUser) {
      refreshVault();
    } else {
      vaultReqSeqRef.current += 1;
    }
  }, [activeUser, refreshVault]);

  const pendingMemberUid = pendingCloudMember?.uid ?? null;
  const cloudUid = cloudAuthUser?.uid ?? null;
  const activeUid = activeUser?.uid ?? null;
  const activeRole = activeUser?.role ?? null;

  const promotePendingMemberToActive = useCallback((finalProfile: CoopMemberSummary) => {
    manualSignInRef.current = true;
    setPendingCloudMember(null);
    setCloudOnboardingNeeded(false);
    setSelectedMemberFilter('all');
    setTxTypeFilter('all');
    setLedgerYearFilter('all');
    setSearchQuery('');
    setActiveTab('ringkasan');
    setActiveUser(finalProfile);
    setBannerNotice(
      `Akun Anda telah disetujui Admin! Selamat datang, ${finalProfile.displayName} (${finalProfile.memberCode}).`
    );
  }, []);

  // Real-time auto-sync approval listener for waiting farmers (no manual page refresh needed)
  useEffect(() => {
    if (!isOnline || activeUid || !cloudUid || !pendingMemberUid || cloudOnboardingNeeded) {
      return undefined;
    }

    let settled = false;
    let unsubFarmer: (() => void) | null = null;
    let retryTimer: number | null = null;
    let inFlightCheck = false;

    const processApprovalStatus = async (updated: CoopMemberSummary | null) => {
      if (settled) return;
      if (!updated) {
        settled = true;
        await exitRejectedOrDeletedCloudSession(
          'Permintaan akun Anda tidak disetujui atau telah dihapus oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.'
        );
        return;
      }
      if (updated.approvalStatus === 'rejected') {
        settled = true;
        const msg = updated.rejectionReason
          ? `Pendaftaran akun Anda tidak disetujui: ${updated.rejectionReason} Silakan masuk kembali dengan akun Google.`
          : 'Pendaftaran akun Anda tidak disetujui oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.';
        await exitRejectedOrDeletedCloudSession(msg);
        return;
      }
      if (updated.approvalStatus === 'approved') {
        settled = true;
        const enriched = await fetchCloudUserProfileFresh(cloudUid).catch(() => updated);
        const finalProfile = enriched ?? updated;
        promotePendingMemberToActive(finalProfile);
        return;
      }
      setPendingCloudMember(updated);
    };

    const syncFromServerNow = () => {
      if (settled || inFlightCheck || document.visibilityState === 'hidden') return;
      inFlightCheck = true;
      void fetchCloudUserProfileFresh(cloudUid)
        .then((fresh) => processApprovalStatus(fresh))
        .catch(() => {})
        .finally(() => {
          inFlightCheck = false;
        });
    };

    const attachListener = () => {
      if (settled) return;
      if (unsubFarmer) {
        unsubFarmer();
        unsubFarmer = null;
      }
      unsubFarmer = subscribeCloudUserApproval(
        cloudUid,
        (updated) => {
          void processApprovalStatus(updated);
        },
        () => {
          if (settled) return;
          if (retryTimer !== null) {
            window.clearTimeout(retryTimer);
          }
          retryTimer = window.setTimeout(() => {
            syncFromServerNow();
            attachListener();
          }, 2500);
        }
      );
    };

    attachListener();
    // Immediate server check on mount so already-approved transitions happen instantly
    syncFromServerNow();

    // Foreground safety verification in case browser/iframe WebChannel stream stalls
    const pollInterval = window.setInterval(syncFromServerNow, 3500);

    window.addEventListener('focus', syncFromServerNow);
    window.addEventListener('online', syncFromServerNow);
    document.addEventListener('visibilitychange', syncFromServerNow);

    return () => {
      settled = true;
      if (unsubFarmer) unsubFarmer();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.clearInterval(pollInterval);
      window.removeEventListener('focus', syncFromServerNow);
      window.removeEventListener('online', syncFromServerNow);
      document.removeEventListener('visibilitychange', syncFromServerNow);
    };
  }, [
    isOnline,
    activeUid,
    cloudUid,
    pendingMemberUid,
    cloudOnboardingNeeded,
    exitRejectedOrDeletedCloudSession,
    promotePendingMemberToActive,
  ]);

  // Real-time listener for Admin pending member queue & active member status changes
  useEffect(() => {
    if (!isOnline || !activeUid || !isCloudUser) return undefined;

    if (activeRole === 'pengurus') {
      let lastPendingCount: number | null = null;
      let lastPendingKey: string | null = null;
      const unsubAdmin = subscribeAdminPendingMembers((pendingCount, signatureKey) => {
        if (lastPendingKey === null) {
          lastPendingCount = pendingCount;
          lastPendingKey = signatureKey;
          if (pendingCount > 0) {
            void refreshVaultRef.current();
          }
          return;
        }
        if (signatureKey !== lastPendingKey || pendingCount !== lastPendingCount) {
          if (lastPendingCount !== null && pendingCount > lastPendingCount) {
            setBannerNotice(
              `Ada ${pendingCount} permintaan pendaftaran akun petani menunggu persetujuan di tab Pengurus.`
            );
          }
          lastPendingCount = pendingCount;
          lastPendingKey = signatureKey;
          void refreshVaultRef.current();
        }
      });
      return () => unsubAdmin();
    }

    if (activeRole === 'anggota') {
      let activeEffectDisposed = false;
      let unsubActiveMember: (() => void) | null = null;
      let retryTimer: number | null = null;
      let inFlightMemberCheck = false;

      const handleMemberUpdate = (updated: CoopMemberSummary | null) => {
        if (activeEffectDisposed) return;
        if (!updated) {
          void exitRejectedOrDeletedCloudSession(
            'Akun Anda telah dihapus oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.'
          );
          return;
        }
        if (updated.approvalStatus === 'rejected') {
          const msg = updated.rejectionReason
            ? `Pendaftaran akun Anda tidak disetujui: ${updated.rejectionReason} Silakan masuk kembali dengan akun Google.`
            : 'Akun Anda tidak disetujui oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.';
          void exitRejectedOrDeletedCloudSession(msg);
          return;
        }
        if (updated.approvalStatus === 'pending') {
          setActiveUser(null);
          setCloudOnboardingNeeded(false);
          setPendingCloudMember(updated);
          return;
        }
        const prev = activeUserRef.current;
        if (!prev || prev.uid !== updated.uid) return;
        const changed =
          prev.accessFrozen !== updated.accessFrozen ||
          prev.committeeRole !== updated.committeeRole ||
          prev.monthlyDuesAmount !== updated.monthlyDuesAmount ||
          prev.unpaidDuesMonths !== updated.unpaidDuesMonths ||
          prev.lastDuesPaidMonth !== updated.lastDuesPaidMonth ||
          prev.frozenReason !== updated.frozenReason ||
          prev.frozenAtIso !== updated.frozenAtIso ||
          prev.displayName !== updated.displayName ||
          prev.village !== updated.village ||
          prev.totalHectares !== updated.totalHectares ||
          prev.phone !== updated.phone;
        if (!changed) return;

        if (prev.accessFrozen && !updated.accessFrozen) {
          setBannerNotice(
            'Akses akun Anda telah dibuka kembali! Seluruh riwayat data kebun Anda tetap utuh dan siap digunakan.'
          );
        } else if (prev.committeeRole !== updated.committeeRole) {
          if (updated.committeeRole === 'Bendahara') {
            setBannerNotice(
              'Anda ditunjuk sebagai Bendahara Koperasi. Tab Aset Koperasi & Iuran kini tersedia.'
            );
          } else if (prev.committeeRole === 'Bendahara') {
            setActiveTab((tab) => (tab === 'aset' ? 'ringkasan' : tab));
          }
        }
        setActiveUser(updated);
      };

      const syncActiveMemberFromServer = () => {
        if (activeEffectDisposed || inFlightMemberCheck || document.visibilityState === 'hidden') return;
        inFlightMemberCheck = true;
        void fetchCloudUserProfileFresh(activeUid)
          .then(handleMemberUpdate)
          .catch(() => {})
          .finally(() => {
            inFlightMemberCheck = false;
          });
      };

      const attachActiveMemberListener = () => {
        if (activeEffectDisposed) return;
        if (unsubActiveMember) {
          unsubActiveMember();
          unsubActiveMember = null;
        }
        unsubActiveMember = subscribeCloudUserApproval(
          activeUid,
          handleMemberUpdate,
          () => {
            if (activeEffectDisposed) return;
            if (retryTimer !== null) {
              window.clearTimeout(retryTimer);
            }
            retryTimer = window.setTimeout(() => {
              syncActiveMemberFromServer();
              attachActiveMemberListener();
            }, 2500);
          }
        );
      };

      attachActiveMemberListener();
      window.addEventListener('focus', syncActiveMemberFromServer);
      window.addEventListener('online', syncActiveMemberFromServer);
      document.addEventListener('visibilitychange', syncActiveMemberFromServer);

      return () => {
        activeEffectDisposed = true;
        if (unsubActiveMember) unsubActiveMember();
        if (retryTimer !== null) window.clearTimeout(retryTimer);
        window.removeEventListener('focus', syncActiveMemberFromServer);
        window.removeEventListener('online', syncActiveMemberFromServer);
        document.removeEventListener('visibilitychange', syncActiveMemberFromServer);
      };
    }

    return undefined;
  }, [isOnline, activeUid, activeRole, isCloudUser, exitRejectedOrDeletedCloudSession]);

  // Enforce strict RBAC boundary on activeTab across role/Bendahara transitions
  useEffect(() => {
    if (!activeUser) return;
    if (activeTab === 'pengurus' && activeUser.role !== 'pengurus') {
      setActiveTab('ringkasan');
    } else if (activeTab === 'aset' && !canAccessCoopAssets(activeUser)) {
      setActiveTab('ringkasan');
    }
  }, [activeUser, activeTab]);

  const inFlightSyncRef = useRef(false);
  const autoSyncAttemptedRef = useRef(false);

  useEffect(() => {
    autoSyncAttemptedRef.current = false;
  }, [activeUser?.uid]);

  // Automatic synchronization whenever device returns online and pending items exist
  const handleSyncNow = useCallback(async () => {
    if (!isOnline || !activeUser || inFlightSyncRef.current) return;
    inFlightSyncRef.current = true;
    setSyncStats((prev) => ({ ...prev, isSyncing: true, lastError: null }));
    try {
      const { syncedCount, failedCount } = await syncPendingTransactions(
        isCloudUser,
        activeUser
      );
      await refreshVault();
      setSyncStats((prev) => ({
        ...prev,
        isSyncing: false,
        lastSyncedIso: new Date().toISOString(),
        lastError:
          failedCount > 0
            ? `${failedCount} catatan belum berhasil disinkronkan ke cloud koperasi.`
            : null,
      }));
      if (syncedCount > 0 && failedCount === 0) {
        setBannerNotice(
          `${syncedCount} perubahan offline berhasil disinkronkan secara terenkripsi ke cloud koperasi.`
        );
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const cleanErr = rawMsg.trim().startsWith('{')
        ? 'Sebagian catatan tertunda karena izin akses atau koneksi cloud.'
        : rawMsg || 'Sinkronisasi tertunda.';
      setSyncStats((prev) => ({
        ...prev,
        isSyncing: false,
        lastError: cleanErr,
      }));
    } finally {
      inFlightSyncRef.current = false;
    }
  }, [isOnline, activeUser, isCloudUser, refreshVault]);

  useEffect(() => {
    if (!isOnline || syncStats.pendingCount === 0) {
      autoSyncAttemptedRef.current = false;
      return;
    }
    if (!syncStats.isSyncing && !autoSyncAttemptedRef.current) {
      autoSyncAttemptedRef.current = true;
      handleSyncNow();
    }
  }, [isOnline, syncStats.pendingCount, syncStats.isSyncing, handleSyncNow]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    manualSignInRef.current = true;
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      manualSignInRef.current = false;
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw new Error('Jendela masuk Google ditutup sebelum selesai.');
      }
      if (code === 'auth/popup-blocked') {
        throw new Error('Browser memblokir jendela masuk Google. Izinkan pop-up untuk melanjutkan.');
      }
      if (code === 'auth/unauthorized-domain') {
        throw new Error(
          'Domain situs ini belum terdaftar di Firebase Authentication (Authorized Domains).'
        );
      }
      throw new Error(
        formatFriendlyErrorMessage(err, 'Gagal masuk dengan akun Google.')
      );
    }
  };

  const handleCloudFarmerRegister = async (input: FarmerRegistrationInput) => {
    if (!cloudAuthUser) {
      throw new Error('Silakan masuk dengan Google terlebih dahulu.');
    }
    setAuthError(null);
    const registered = await registerCloudFarmerAccount({
      uid: cloudAuthUser.uid,
      email: cloudAuthUser.email,
      input,
    });
    setCloudOnboardingNeeded(false);
    if (registered.approvalStatus === 'approved') {
      manualSignInRef.current = true;
      setPendingCloudMember(null);
      setActiveUser(registered);
    } else {
      setActiveUser(null);
      setPendingCloudMember(registered);
    }
  };

  const handleCheckPendingCloud = async (): Promise<ApprovalStatus | 'deleted'> => {
    if (!cloudAuthUser) return 'pending';
    setIsCheckingPendingCloud(true);
    try {
      const fresh = await fetchCloudUserProfileFresh(cloudAuthUser.uid);
      if (!fresh) {
        await exitRejectedOrDeletedCloudSession(
          'Permintaan akun Anda tidak disetujui atau telah dihapus oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.'
        );
        return 'deleted';
      }
      if (fresh.approvalStatus === 'rejected') {
        const msg = fresh.rejectionReason
          ? `Pendaftaran akun Anda tidak disetujui: ${fresh.rejectionReason} Silakan masuk kembali dengan akun Google.`
          : 'Pendaftaran akun Anda tidak disetujui oleh Admin / Owner Koperasi. Silakan masuk kembali dengan akun Google.';
        await exitRejectedOrDeletedCloudSession(msg);
        return 'rejected';
      }
      if (fresh.approvalStatus === 'approved') {
        promotePendingMemberToActive(fresh);
        return 'approved';
      }
      setPendingCloudMember(fresh);
      return 'pending';
    } finally {
      setIsCheckingPendingCloud(false);
    }
  };

  const handleCancelPendingCloud = async () => {
    if (!cloudAuthUser) return;
    await cancelPendingCloudRegistration(cloudAuthUser.uid);
    setPendingCloudMember(null);
    setCloudOnboardingNeeded(true);
  };

  const handleResubmitRejectedCloud = () => {
    setCloudOnboardingNeeded(true);
  };

  const handleSelectDemoMember = async (member: CoopMemberSummary) => {
    setAuthError(null);
    manualSignInRef.current = true;
    try {
      localStorage.setItem(ACTIVE_LOCAL_DEMO_KEY, member.uid);
    } catch {
      // Ignore storage failures
    }
    setIsCloudUser(false);
    setActiveUser(member);
    setSelectedMemberFilter('all');
    setSelectedBlockFilter('all');
    setTxTypeFilter('all');
    setLedgerYearFilter('all');
    setSearchQuery('');
    setConfirmDeleteTxId(null);
    setBannerNotice(null);
    if (member.role === 'anggota' && activeTab === 'pengurus') {
      setActiveTab('ringkasan');
    }
    if (!canAccessCoopAssets(member) && activeTab === 'aset') {
      setActiveTab('ringkasan');
    }
  };

  const handleCreateLocalDemoFarmer = async (input: FarmerRegistrationInput) => {
    const member = await saveLocalFarmerProfile(input);
    await handleSelectDemoMember(member);
  };

  const handleLogout = async () => {
    skipNextAutoRestoreRef.current = true;
    manualSignInRef.current = false;
    try {
      localStorage.removeItem(ACTIVE_LOCAL_DEMO_KEY);
    } catch {
      // Ignore storage failures
    }
    if (cloudAuthUser || isCloudUser) {
      await signOut(auth).catch(() => {});
    }
    setCloudAuthUser(null);
    setCloudOnboardingNeeded(false);
    setPendingCloudMember(null);
    setActiveUser(null);
    setIsCloudUser(false);
    setTransactions([]);
    setBlocks([]);
    setMembers([]);
    setCoopAssets([]);
    setSyncStats({
      pendingCount: 0,
      lastSyncedIso: null,
      isSyncing: false,
      lastError: null,
    });
    setIsLocked(false);
    setActiveTab('ringkasan');
    setSelectedMemberFilter('all');
    setSelectedBlockFilter('all');
    setTxTypeFilter('all');
    setLedgerYearFilter('all');
    setSearchQuery('');
    setIsTxModalOpen(false);
    setTxModalPreset(null);
    setIsProfileModalOpen(false);
    setProfileInitialMode('edit');
    setReturnToTxAfterAddBlock(null);
    setEditingTransaction(null);
    setConfirmDeleteTxId(null);
    setBannerNotice(null);
  };

  const handleResetForgotLock = async () => {
    const cleared: SecurityLockConfig = {
      pinEnabled: false,
      biometricEnabled: false,
      autoLockMinutes: securityConfig.autoLockMinutes ?? 5,
    };
    await saveSecurityLockConfig(cleared, activeUser?.uid).catch(() => {});
    setSecurityConfig(cleared);
    await handleLogout();
  };

  const handleSaveTransaction = async (
    txType: TransactionType,
    payload: PlantationTransactionPayload,
    editingTx?: DecryptedTransaction | null
  ) => {
    if (!activeUser) return;
    if (editingTx) {
      const updated = await updateEncryptedTransaction({
        existingTx: editingTx,
        activeUser,
        txType,
        payload,
        isOnline,
        isCloudUser,
      });
      setSelectedMonthKey(updated.monthKey);
      setEditingTransaction(null);
      await refreshVault();
      if (
        selectedBlockFilter !== 'all' &&
        payload.blockId &&
        payload.blockId !== selectedBlockFilter
      ) {
        setSelectedBlockFilter(payload.blockId === 'blk-default' ? 'all' : payload.blockId);
      }
      return;
    }

    const created = await createEncryptedTransaction({
      activeUser,
      txType,
      payload,
      isOnline,
      isCloudUser,
    });
    if (activeUser.role === 'pengurus' && selectedMemberFilter !== 'all') {
      setSelectedMemberFilter('all');
    }
    setSelectedMonthKey(created.monthKey);
    await refreshVault();
    if (
      selectedBlockFilter !== 'all' &&
      payload.blockId &&
      payload.blockId !== selectedBlockFilter
    ) {
      setSelectedBlockFilter(payload.blockId === 'blk-default' ? 'all' : payload.blockId);
    }
  };

  const handleDeleteTransaction = async (txId: string) => {
    try {
      const targetTx = transactions.find((t) => t.txId === txId);
      const owner = members.find((m) => m.uid === targetTx?.memberId) ?? activeUser;
      const { synced } = await removeEncryptedTransaction(
        txId,
        isOnline,
        isCloudUser,
        owner
      );
      setConfirmDeleteTxId(null);
      await refreshVault();
      setBannerNotice(
        synced
          ? 'Catatan berhasil dihapus.'
          : 'Catatan dihapus dari HP dan akan disinkronkan saat sinyal internet tersedia.'
      );
    } catch {
      setConfirmDeleteTxId(null);
      await refreshVault();
      setBannerNotice('Catatan dihapus dari HP dan akan disinkronkan ulang ke cloud.');
    }
  };

  const handleCreateBlock = async (
    payload: HarvestBlockPayload,
    identityUpdates?: { displayName: string; village: string; phone?: string }
  ): Promise<HarvestBlock | undefined> => {
    if (!activeUser) return undefined;
    let targetUser = activeUser;
    if (identityUpdates) {
      targetUser = await updateFarmerIdentityOnly({
        activeUser,
        cloudEmail: cloudAuthUser?.email ?? null,
        isCloudUser,
        isOnline,
        displayName: identityUpdates.displayName,
        village: identityUpdates.village,
        phone: identityUpdates.phone,
      });
    }
    const createdBlock = await createEncryptedBlock({
      activeUser: targetUser,
      payload,
      isOnline,
      isCloudUser,
    });
    const nextTotalHectares =
      Math.round(
        (blocks
          .filter((b) => b.memberId === activeUser.uid)
          .reduce((sum, b) => sum + b.payload.hectares, 0) +
          payload.hectares) *
          100
      ) / 100;
    setActiveUser({
      ...targetUser,
      totalHectares: nextTotalHectares,
    });
    await refreshVault();
    setBannerNotice(
      `Blok kebun "${payload.name}" (${payload.hectares} Ha) berhasil ditambahkan dan dienkripsi.`
    );

    if (returnToTxAfterAddBlock) {
      const nextTxType = returnToTxAfterAddBlock;
      setReturnToTxAfterAddBlock(null);
      setProfileInitialMode('edit');
      setIsProfileModalOpen(false);
      setEditingTransaction(null);
      setTxModalPreset({
        txType: nextTxType,
        blockId: createdBlock.blockId,
      });
      setIsTxModalOpen(true);
    }

    return createdBlock;
  };

  const handleDeleteBlock = async (blockId: string) => {
    if (!activeUser) return;
    const targetBlock = blocks.find((b) => b.blockId === blockId);
    const updatedMember = await deleteEncryptedBlockRecord({
      activeUser,
      blockId,
      existingBlocks: blocks,
      isCloudUser,
      isOnline,
    });
    setActiveUser(updatedMember);
    if (selectedBlockFilter === blockId) {
      setSelectedBlockFilter('all');
    }
    await refreshVault();
    setBannerNotice(
      `Blok kebun "${targetBlock?.payload.name || 'terpilih'}" berhasil dihapus.`
    );
  };

  const handleUpdateSecurityConfig = async (next: SecurityLockConfig) => {
    await saveSecurityLockConfig(next, activeUser?.uid);
    setSecurityConfig(next);
  };

  const handleSaveProfile = async (
    targetBlockId: string | null,
    input: FarmerRegistrationInput
  ) => {
    if (!activeUser) return;
    const updatedMember = await updateFarmerProfileAndBlock({
      activeUser,
      cloudEmail: cloudAuthUser?.email ?? null,
      isCloudUser,
      isOnline,
      existingBlocks: blocks,
      targetBlockId,
      input,
    });
    setActiveUser(updatedMember);
    await refreshVault();
    setBannerNotice(
      `Profil ${updatedMember.displayName} dan data kebun berhasil diperbarui.`
    );
  };

  const handleUpdateBlockSchedule = async (
    block: HarvestBlock,
    schedule: BlockScheduleUpdateInput
  ) => {
    if (!activeUser) return;
    const updatedBlock = await updateBlockSchedule({
      activeUser,
      block,
      schedule,
      isOnline,
      isCloudUser,
    });
    setBlocks((prev) =>
      prev.map((b) => (b.blockId === updatedBlock.blockId ? updatedBlock : b))
    );
    await refreshVault();
    const harvestLabel =
      schedule.harvestScheduleMode === 'custom'
        ? `${schedule.harvestIntervalDays} hari (mandiri)`
        : 'rekomendasi';
    const fertLabel =
      schedule.fertilizerScheduleMode === 'custom'
        ? `${schedule.fertilizerIntervalDays} hari (mandiri)`
        : 'rekomendasi';
    setBannerNotice(
      `Jadwal ${updatedBlock.payload.name} disimpan: rotasi panen ${harvestLabel}, pemupukan ${fertLabel}.`
    );
  };

  const handleQuickRecordActivity = (kind: 'harvest' | 'fertilizer', blockId: string) => {
    setEditingTransaction(null);
    setTxModalPreset({
      txType: kind === 'harvest' ? 'income' : 'expense',
      blockId,
      ...(kind === 'fertilizer' ? { expenseCategory: 'Pupuk & Nutrisi' } : {}),
    });
    setIsTxModalOpen(true);
  };

  const handleExportCalendarEvent = (event: CalendarScheduleEventInput) => {
    const activitySlug = event.kind === 'harvest' ? 'panen' : 'pupuk';
    const ok = downloadScheduleCalendarIcs(
      [event],
      `sawitkas-${activitySlug}-${event.dueDateIso}.ics`
    );
    if (!ok) {
      setBannerNotice('Jadwal kalender belum dapat dibuat karena tanggal target belum tersedia.');
      return;
    }
    const activityLabel = event.kind === 'harvest' ? 'Panen TBS' : 'Pemupukan';
    setBannerNotice(
      `Pengingat kalender "${activityLabel} · ${event.blockName}" (${event.dueDateIso}) siap! Buka file .ics yang terunduh untuk menyimpannya ke Kalender HP agar berbunyi otomatis tanpa internet.`
    );
  };

  const handleExportAllCalendarEvents = () => {
    const events = collectCalendarEventsFromSummaries(blockScheduleSummaries);
    if (events.length === 0) {
      setBannerNotice(
        'Belum ada tanggal target jadwal. Catat minimal satu transaksi panen atau pemupukan terlebih dahulu.'
      );
      return;
    }
    downloadScheduleCalendarIcs(events, 'sawitkas-semua-jadwal-kebun.ics');
    setBannerNotice(
      `${events.length} pengingat jadwal panen & pemupukan diunduh. Buka file .ics tersebut untuk menyimpan semuanya ke Kalender HP Anda.`
    );
  };

  const handleApproveMember = async (uid: string) => {
    if (!isCloudUser) {
      throw new Error('Persetujuan akun hanya tersedia pada sesi Admin Cloud (Google).');
    }
    const approved = await approveCoopMember(uid);
    await refreshVault();
    setBannerNotice(
      `Akun ${approved.displayName} (${approved.memberCode}) disetujui dan langsung tersinkron ke perangkat petani.`
    );
  };

  const handleRejectMember = async (uid: string, reason?: string) => {
    if (!isCloudUser) {
      throw new Error('Penolakan akun hanya tersedia pada sesi Admin Cloud (Google).');
    }
    const rejected = await rejectCoopMember(uid, reason);
    await refreshVault();
    setBannerNotice(`Pendaftaran ${rejected.displayName} (${rejected.memberCode}) ditolak.`);
  };

  const handleDeleteMember = async (member: CoopMemberSummary) => {
    if (!activeUser || activeUser.role !== 'pengurus') {
      throw new Error('Hanya Pengurus / Admin Koperasi yang dapat menghapus akun anggota.');
    }
    if (isCloudUser && !isOnline) {
      throw new Error('Sambungkan internet terlebih dahulu untuk menghapus akun anggota dari cloud koperasi.');
    }
    await deleteCoopMember({
      uid: member.uid,
      actorUid: activeUser.uid,
      isCloudUser,
    });
    if (selectedMemberFilter === member.uid) {
      setSelectedMemberFilter('all');
    }
    await refreshVault();
    setBannerNotice(
      `Akun ${member.displayName} (${member.memberCode}) beserta seluruh data kebunnya berhasil dihapus permanen.`
    );
  };

  const handleSaveCoopAsset = async (
    input: CoopAssetFormInput,
    existingAssetId?: string | null
  ) => {
    if (!activeUser) return;
    const saved = await saveCoopAsset({
      existingAssetId,
      input,
      actor: activeUser,
      isCloudUser,
      isOnline,
    });
    const updatedList = await loadCoopAssets(isCloudUser, isOnline);
    setCoopAssets(updatedList);
    setBannerNotice(
      existingAssetId
        ? `Aset "${saved.name}" berhasil diperbarui.`
        : `Aset baru "${saved.name}" (${saved.category}) berhasil dicatat.`
    );
  };

  const handleDeleteCoopAsset = async (asset: CoopAssetItem) => {
    if (!activeUser) return;
    await deleteCoopAsset({
      assetId: asset.assetId,
      actor: activeUser,
      isCloudUser,
      isOnline,
    });
    const updatedList = await loadCoopAssets(isCloudUser, isOnline);
    setCoopAssets(updatedList);
    setBannerNotice(`Aset "${asset.name}" telah dihapus dari daftar aset koperasi.`);
  };

  const handleUpdateMemberDues = async (
    targetMember: CoopMemberSummary,
    updates: MemberDuesUpdateInput
  ) => {
    if (!activeUser) return;
    const updatedMember = await updateMemberCommitteeAndDues({
      actor: activeUser,
      targetMember,
      updates,
      isCloudUser,
      isOnline,
    });
    setMembers((prev) =>
      prev.map((m) => (m.uid === updatedMember.uid ? updatedMember : m))
    );
    if (updatedMember.uid === activeUser.uid) {
      setActiveUser(updatedMember);
    }
    await refreshVault();

    if (updates.accessFrozen === true) {
      setBannerNotice(
        `Akses ${updatedMember.displayName} dibekukan sementara sesuai AD/ART. Seluruh riwayat data kebunnya tetap aman dan tidak terhapus.`
      );
    } else if (
      targetMember.accessFrozen &&
      updates.accessFrozen === false
    ) {
      setBannerNotice(
        `Akses ${updatedMember.displayName} berhasil dibuka kembali! Seluruh riwayat data terakhirnya siap ditampilkan.`
      );
    } else if (updates.committeeRole !== undefined) {
      setBannerNotice(
        `Jabatan ${updatedMember.displayName} diperbarui menjadi ${updatedMember.committeeRole}.`
      );
    } else {
      setBannerNotice(
        `Catatan iuran ${updatedMember.displayName} berhasil diperbarui.`
      );
    }
  };

  // Role-filtered transactions (strictly own records for Anggota, all or filtered for Pengurus)
  const roleScopedTransactions = useMemo(() => {
    if (!activeUser) return [];
    return filterTransactionsByRole(
      transactions,
      activeUser.uid,
      activeUser.role,
      activeUser.role === 'pengurus' ? selectedMemberFilter : undefined
    );
  }, [transactions, activeUser, selectedMemberFilter]);

  // Own farm transactions (for personal financial report even if logged in as Pengurus)
  const ownTransactions = useMemo(() => {
    if (!activeUser) return [];
    return transactions.filter((t) => t.memberId === activeUser.uid);
  }, [transactions, activeUser]);

  const ownBlocks = useMemo(() => {
    if (!activeUser) return [];
    return blocks.filter((b) => b.memberId === activeUser.uid);
  }, [blocks, activeUser]);

  const ownBlockIds = useMemo(
    () => new Set(ownBlocks.map((b) => b.blockId)),
    [ownBlocks]
  );

  const scopedScheduleBlocks = useMemo(() => {
    if (!activeUser) return [];
    if (activeUser.role === 'pengurus') {
      return selectedMemberFilter === 'all'
        ? blocks
        : blocks.filter((b) => b.memberId === selectedMemberFilter);
    }
    return ownBlocks;
  }, [activeUser, selectedMemberFilter, blocks, ownBlocks]);

  const selectedFilterBlock = useMemo(() => {
    if (selectedBlockFilter === 'all') return null;
    return scopedScheduleBlocks.find((b) => b.blockId === selectedBlockFilter) ?? null;
  }, [selectedBlockFilter, scopedScheduleBlocks]);

  useEffect(() => {
    setSelectedBlockFilter('all');
  }, [activeUser?.uid, selectedMemberFilter]);

  useEffect(() => {
    if (
      selectedBlockFilter !== 'all' &&
      !scopedScheduleBlocks.some((b) => b.blockId === selectedBlockFilter)
    ) {
      setSelectedBlockFilter('all');
    }
  }, [selectedBlockFilter, scopedScheduleBlocks]);

  const activeReportTransactions = useMemo(
    () => filterTransactionsByBlock(roleScopedTransactions, selectedBlockFilter, scopedScheduleBlocks),
    [roleScopedTransactions, selectedBlockFilter, scopedScheduleBlocks]
  );

  const availableYears = useMemo(
    () => getAvailableYears(activeReportTransactions, '2026'),
    [activeReportTransactions]
  );

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    activeReportTransactions.forEach((t) => set.add(t.monthKey));
    if (set.size === 0) {
      set.add(selectedMonthKey || '2026-12');
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [activeReportTransactions, selectedMonthKey]);

  // Keep selected year and month synced to existing data only when scope/account changes,
  // preserving explicit user selection of 0-transaction months on the chart.
  const scopeKey = `${activeUser?.uid ?? ''}::${selectedMemberFilter}::${selectedBlockFilter}::${activeReportTransactions.length > 0 ? 'nonempty' : 'empty'}`;
  const lastAutoScopeRef = useRef<string>('');

  useEffect(() => {
    if (!availableYears.includes(selectedChartYear)) {
      setSelectedChartYear(availableYears[0]);
    }
  }, [availableYears, selectedChartYear]);

  useEffect(() => {
    if (activeReportTransactions.length === 0) {
      lastAutoScopeRef.current = scopeKey;
      return;
    }
    if (lastAutoScopeRef.current !== scopeKey) {
      lastAutoScopeRef.current = scopeKey;
      const hasTxInSelected = activeReportTransactions.some((t) => t.monthKey === selectedMonthKey);
      if (!hasTxInSelected) {
        const latestMonth = [...activeReportTransactions]
          .map((t) => t.monthKey)
          .sort((a, b) => b.localeCompare(a))[0];
        if (latestMonth) {
          setSelectedMonthKey(latestMonth);
          setSelectedChartYear(latestMonth.slice(0, 4));
        }
      }
    }
  }, [scopeKey, activeReportTransactions, selectedMonthKey]);

  const activeHectares = useMemo(() => {
    if (!activeUser) return 1;
    if (selectedFilterBlock) {
      return selectedFilterBlock.payload.hectares || 1;
    }
    if (activeUser.role === 'pengurus' && selectedMemberFilter === 'all') {
      return (
        members
          .filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
          .reduce((acc, m) => acc + m.totalHectares, 0) || activeUser.totalHectares
      );
    }
    if (activeUser.role === 'pengurus' && selectedMemberFilter !== 'all') {
      return (
        members.find((m) => m.uid === selectedMemberFilter)?.totalHectares ||
        activeUser.totalHectares
      );
    }
    return ownBlocks.reduce((acc, b) => acc + b.payload.hectares, 0) || activeUser.totalHectares;
  }, [activeUser, selectedFilterBlock, selectedMemberFilter, members, ownBlocks]);

  const monthlyReport = useMemo(
    () => generateMonthlyReport(activeReportTransactions, selectedMonthKey, activeHectares),
    [activeReportTransactions, selectedMonthKey, activeHectares]
  );

  const chartData = useMemo(
    () => buildYearlyCashflowSeries(activeReportTransactions, selectedChartYear, activeHectares),
    [activeReportTransactions, selectedChartYear, activeHectares]
  );

  const harvestProfitability = useMemo(
    () => analyzeHarvestProfitability(activeReportTransactions),
    [activeReportTransactions]
  );

  const blockProfitability = useMemo(() => {
    return summarizeBlockProfitability(roleScopedTransactions, scopedScheduleBlocks);
  }, [roleScopedTransactions, scopedScheduleBlocks]);

  const allBlockScheduleSummaries = useMemo(() => {
    return computeBlockSchedules(
      scopedScheduleBlocks,
      roleScopedTransactions,
      getLocalTodayIso()
    );
  }, [scopedScheduleBlocks, roleScopedTransactions]);

  const blockScheduleSummaries = useMemo(() => {
    if (!selectedFilterBlock) return allBlockScheduleSummaries;
    return allBlockScheduleSummaries.filter((s) => s.blockId === selectedFilterBlock.blockId);
  }, [allBlockScheduleSummaries, selectedFilterBlock]);

  const actionableScheduleAlerts = useMemo(
    () => extractActionableScheduleAlerts(blockScheduleSummaries),
    [blockScheduleSummaries]
  );

  // Keep per-device notification preference synced when user switches or permission changes
  useEffect(() => {
    const syncPermission = () => setDeviceNotifPermission(getDeviceNotificationPermissionStatus());
    syncPermission();
    if (!activeUser?.uid) {
      setDeviceNotifEnabled(false);
    } else {
      setDeviceNotifEnabled(readDeviceNotificationEnabled(activeUser.uid));
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncPermission();
    };
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeUser?.uid]);

  // Option 1: Trigger local device screen notification once per day/due-date when app is opened or synced
  useEffect(() => {
    if (
      !activeUser?.uid ||
      isLocked ||
      !deviceNotifEnabled ||
      deviceNotifPermission !== 'granted' ||
      actionableScheduleAlerts.length === 0
    ) {
      return;
    }

    const todayIso = getLocalTodayIso();
    const prevRecord = readSentNotificationsRecord(activeUser.uid);
    const { toNotify, nextRecord } = filterUnsentDailyNotifications(
      actionableScheduleAlerts,
      todayIso,
      prevRecord
    );

    if (toNotify.length === 0) return;

    const copy = formatAlertNotificationCopy(toNotify);
    if (!copy) return;

    let cancelled = false;
    void dispatchDeviceNotification(copy).then((sent) => {
      if (!cancelled && sent) {
        writeSentNotificationsRecord(activeUser.uid, nextRecord);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeUser?.uid,
    isLocked,
    deviceNotifEnabled,
    deviceNotifPermission,
    actionableScheduleAlerts,
  ]);

  const handleToggleDeviceNotifications = async () => {
    if (!activeUser?.uid) return;
    const currentStatus = getDeviceNotificationPermissionStatus();
    setDeviceNotifPermission(currentStatus);

    if (currentStatus === 'unsupported') {
      setBannerNotice(
        'Browser atau mode tampilan ini belum mendukung notifikasi layar perangkat. Gunakan tombol Simpan ke Kalender HP agar tetap mendapat pengingat otomatis.'
      );
      return;
    }

    if (deviceNotifEnabled && currentStatus === 'granted') {
      writeDeviceNotificationEnabled(activeUser.uid, false);
      setDeviceNotifEnabled(false);
      setBannerNotice('Notifikasi layar perangkat dimatikan untuk perangkat ini.');
      return;
    }

    let nextPerm: NotificationPermission = currentStatus === 'granted' ? 'granted' : 'default';
    if (nextPerm !== 'granted' && currentStatus !== 'denied') {
      try {
        nextPerm = await Notification.requestPermission();
      } catch {
        nextPerm = getDeviceNotificationPermissionStatus() === 'denied' ? 'denied' : 'default';
      }
    }

    const mappedStatus = getDeviceNotificationPermissionStatus();
    setDeviceNotifPermission(mappedStatus);
    const effectivePerm =
      mappedStatus === 'granted' || mappedStatus === 'denied' ? mappedStatus : nextPerm;

    if (effectivePerm === 'granted') {
      writeDeviceNotificationEnabled(activeUser.uid, true);
      setDeviceNotifEnabled(true);

      const todayIso = getLocalTodayIso();
      if (actionableScheduleAlerts.length > 0) {
        const copy = formatAlertNotificationCopy(actionableScheduleAlerts);
        if (copy) {
          const sent = await dispatchDeviceNotification(copy);
          if (sent) {
            const { nextRecord } = filterUnsentDailyNotifications(
              actionableScheduleAlerts,
              todayIso,
              readSentNotificationsRecord(activeUser.uid)
            );
            writeSentNotificationsRecord(activeUser.uid, nextRecord);
          }
        }
      } else {
        await dispatchDeviceNotification({
          title: 'SawitKas · Notifikasi Jadwal Aktif',
          body: 'Semua blok masih sesuai jadwal. Notifikasi layar akan muncul saat ada jadwal panen atau pemupukan yang jatuh tempo.',
          tag: 'sawitkas-notif-enabled',
        });
      }

      setBannerNotice(
        'Notifikasi layar perangkat aktif! Pengingat akan muncul saat aplikasi dibuka jika ada jadwal panen atau pemupukan yang jatuh tempo.'
      );
    } else if (effectivePerm === 'denied') {
      writeDeviceNotificationEnabled(activeUser.uid, false);
      setDeviceNotifEnabled(false);
      setBannerNotice(
        'Izin notifikasi ditolak browser. Buka pengaturan izin situs di browser Anda atau gunakan tombol Simpan ke Kalender HP.'
      );
    } else {
      setBannerNotice(
        'Izin notifikasi belum disetujui. Pilih Izinkan saat browser meminta izin, atau gunakan tombol Simpan ke Kalender HP.'
      );
    }
  };

  const filteredListTransactions = useMemo(() => {
    return activeReportTransactions.filter((t) => {
      if (txTypeFilter !== 'all' && t.txType !== txTypeFilter) return false;
      if (ledgerYearFilter !== 'all' && !t.monthKey.startsWith(`${ledgerYearFilter}-`)) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const lineNames = (t.payload.lineItems || []).map((i) => i.productName).join(' ');
        const hay = `${t.payload.category} ${t.payload.productName || ''} ${t.payload.itemQuantity || ''} ${lineNames} ${t.payload.blockName} ${t.payload.counterparty} ${t.payload.notes} ${t.memberName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeReportTransactions, txTypeFilter, ledgerYearFilter, searchQuery]);

  useEffect(() => {
    setLedgerPage(1);
  }, [txTypeFilter, ledgerYearFilter, searchQuery, selectedMemberFilter, selectedBlockFilter, activeUser?.uid]);

  useEffect(() => {
    setConfirmDeleteTxId(null);
  }, [activeTab, ledgerPage, selectedMemberFilter, selectedBlockFilter]);

  const paginatedLedger = useMemo(
    () => paginateItems(filteredListTransactions, ledgerPage, 10),
    [filteredListTransactions, ledgerPage]
  );

  if (!authReady || isLoadingAuth) {
    return (
      <div className="min-h-screen bg-[#F7F8F5] flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Memuat brankas terenkripsi SawitKas...</p>
      </div>
    );
  }

  if (!activeUser) {
    return (
      <AuthPortal
        isOnline={isOnline}
        authError={authError}
        cloudAuthUser={cloudAuthUser}
        cloudOnboardingNeeded={cloudOnboardingNeeded}
        pendingCloudMember={pendingCloudMember}
        isCheckingPendingCloud={isCheckingPendingCloud}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleLogout}
        onCloudFarmerRegister={handleCloudFarmerRegister}
        onCheckPendingCloud={handleCheckPendingCloud}
        onCancelPendingCloud={handleCancelPendingCloud}
        onResubmitRejectedCloud={handleResubmitRejectedCloud}
        onSelectDemoMember={handleSelectDemoMember}
        onCreateLocalDemoFarmer={handleCreateLocalDemoFarmer}
      />
    );
  }

  if (lockResolvedUid !== activeUser.uid) {
    return (
      <div className="min-h-screen bg-[#F7F8F5] flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Memeriksa kunci keamanan SawitKas...</p>
      </div>
    );
  }

  if (isLocked && hasSecurityLock) {
    return (
      <LockScreen
        config={securityConfig}
        userName={activeUser.displayName}
        onUnlock={() => setIsLocked(false)}
        onResetDemoLock={handleResetForgotLock}
      />
    );
  }

  const signatories = resolveCommitteeSignatories(members, activeUser);
  const hasCoopAssetAccess = canAccessCoopAssets(activeUser);

  if (activeUser.accessFrozen && activeUser.role !== 'pengurus') {
    const monthlyDues = activeUser.monthlyDuesAmount ?? 50000;
    const unpaidMonths = activeUser.unpaidDuesMonths ?? 0;
    return (
      <div className="min-h-screen bg-[#F7F8F5] flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="w-12 h-12 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6 text-red-700" />
          </div>
          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-red-700">
              Pemberitahuan AD/ART Koperasi
            </p>
            <h1 className="text-2xl font-bold text-[#11221B]">
              Akses Akun Dibekukan Sementara
            </h1>
            <p className="text-sm text-slate-700 leading-relaxed">
              Halo <span className="font-bold text-[#11221B]">{activeUser.displayName}</span>{' '}
              (<span className="font-mono">{activeUser.memberCode}</span>), akses ke aplikasi
              SawitKas dibekukan sementara karena tunggakan iuran bulanan koperasi.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#E2E6DF] space-y-1.5 text-sm">
            <p className="flex items-center justify-between gap-2">
              <span className="text-slate-700">Tunggakan Iuran</span>
              <span className="font-mono font-bold text-red-700">
                {unpaidMonths} bulan ({formatIdr(monthlyDues * unpaidMonths)})
              </span>
            </p>
            <p className="flex items-center justify-between gap-2">
              <span className="text-slate-700">Iuran Bulanan</span>
              <span className="font-mono font-semibold text-[#11221B]">
                {formatIdr(monthlyDues)}/bulan
              </span>
            </p>
            {activeUser.frozenReason && (
              <p className="pt-1.5 border-t border-[#E2E6DF] text-xs text-slate-700">
                Keterangan: {activeUser.frozenReason}
              </p>
            )}
          </div>

          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-[#14532D] leading-relaxed">
            <p className="font-bold mb-1">Data Kebun Anda 100% Aman &amp; Tersimpan</p>
            <p>
              Seluruh riwayat panen TBS, pengeluaran pupuk, dan blok kebun Anda tidak dihapus.
              Setelah melunasi iuran kas kepada{' '}
              <span className="font-semibold">
                {signatories.bendaharaName === 'Bendahara Koperasi'
                  ? 'Bendahara Koperasi'
                  : `Bendahara (${signatories.bendaharaName})`}
              </span>{' '}
              atau{' '}
              <span className="font-semibold">
                {signatories.ketuaName === 'Ketua Koperasi'
                  ? 'Ketua / Admin Koperasi'
                  : `Ketua/Admin (${signatories.ketuaName})`}
              </span>
              , akses akun Anda akan dibuka kembali dan semua data terakhir Anda akan tampil lengkap.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            {isCloudUser && isOnline && (
              <button
                type="button"
                onClick={() => {
                  void fetchCloudUserProfileFresh(activeUser.uid)
                    .then((fresh) => {
                      if (fresh) {
                        setActiveUser(fresh);
                        if (!fresh.accessFrozen) {
                          setBannerNotice(
                            'Akses akun Anda telah dibuka kembali! Seluruh riwayat data kebun tampil kembali.'
                          );
                        }
                      }
                    })
                    .catch(() => {});
                }}
                className="h-11 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4 text-[#15803D]" />
                Periksa Status Akses
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="h-11 px-5 rounded-xl bg-[#11221B] hover:bg-[#1D352B] text-white text-sm font-semibold inline-flex items-center gap-1.5 ml-auto"
            >
              <LogOut className="w-4 h-4" />
              Ganti Akun
            </button>
          </div>
        </div>
      </div>
    );
  }

  const pendingMemberCount =
    activeUser.role === 'pengurus'
      ? members.filter((m) => m.role === 'anggota' && m.approvalStatus === 'pending').length
      : 0;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'ringkasan', label: 'Arus Kas', icon: <Home className="w-4 h-4" /> },
    { id: 'laporan', label: 'Laporan', icon: <FileText className="w-4 h-4" /> },
    { id: 'profitabilitas', label: 'Panen', icon: <BarChart3 className="w-4 h-4" /> },
    ...(activeUser.role === 'pengurus'
      ? [
          {
            id: 'pengurus' as const,
            label: pendingMemberCount > 0 ? `Pengurus (${pendingMemberCount})` : 'Pengurus',
            icon: <Users className="w-4 h-4" />,
          },
        ]
      : []),
    ...(hasCoopAssetAccess
      ? [
          {
            id: 'aset' as const,
            label: 'Aset',
            icon: <Building2 className="w-4 h-4" />,
          },
        ]
      : []),
    { id: 'keamanan', label: 'Keamanan', icon: <Shield className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#F7F8F5] text-[#11221B] pb-24 md:pb-12">
      {/* Top Bar Contract: 3 zones (Wordmark — Nav Links — Primary Action) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E2E6DF] print:hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src="/icon.svg"
              alt="Logo SawitKas"
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-cover border border-[#E2E6DF]"
            />
            <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
              SawitKas
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-6" aria-label="Navigasi Utama">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 ${
                  activeTab === item.id
                    ? 'border-[#15803D] text-[#11221B]'
                    : 'border-transparent text-slate-600 hover:text-[#11221B]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setReturnToTxAfterAddBlock(null);
                setProfileInitialMode('edit');
                setIsProfileModalOpen(true);
              }}
              className="h-11 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-[#F7F8F5] text-[#11221B] text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
            >
              <User className="w-4 h-4 text-[#15803D]" />
              Profil
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 sm:pt-5 space-y-5">
        {/* Contextual Member & Sync Subheader */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pb-4 border-b border-[#E2E6DF] print:hidden">
          <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-700">
            <span className="font-bold text-base text-[#11221B]">
              {activeUser.displayName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono whitespace-nowrap">{activeUser.memberCode}</span>
            <span aria-hidden="true" className="hidden md:inline">·</span>
            <span className="hidden md:inline">
              {activeUser.role === 'pengurus'
                ? `Admin / Owner Koperasi · ${resolveCommitteeRole(activeUser)}`
                : resolveCommitteeRole(activeUser) === 'Bendahara'
                  ? 'Bendahara Koperasi (Akses Aset & Iuran)'
                  : `${resolveCommitteeRole(activeUser)} (Catatan Pribadi)`}
            </span>
            <span aria-hidden="true" className="hidden lg:inline">·</span>
            <span className="hidden lg:inline">
              {isCloudUser ? `${DEFAULT_COOP_NAME} (Cloud)` : 'Mode Offline Lokal'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setEditingTransaction(null);
                setTxModalPreset(
                  selectedBlockFilter !== 'all' && ownBlockIds.has(selectedBlockFilter)
                    ? { txType: 'income', blockId: selectedBlockFilter }
                    : null
                );
                setIsTxModalOpen(true);
              }}
              className="h-10 px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
            >
              <Plus className="w-4 h-4" />
              Catat Transaksi
            </button>
            <PWAInstallButton />
            {hasSecurityLock && (
              <button
                type="button"
                onClick={() => setIsLocked(true)}
                className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Lock className="w-4 h-4 text-[#15803D]" />
                Kunci
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              Ganti Akun
            </button>
          </div>
        </div>

        {/* Real Connectivity / Pending Sync Alert */}
        {(!isOnline || syncStats.pendingCount > 0 || Boolean(syncStats.lastError)) && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-sm print:hidden">
            <div className="flex items-center gap-2.5">
              <WifiOff className="w-5 h-5 text-[#C2410C] shrink-0" />
              <span>
                {!isOnline
                  ? `HP sedang tanpa sinyal — Catatan tetap aman di HP. ${syncStats.pendingCount} catatan menunggu sinyal untuk terkirim otomatis.`
                  : syncStats.lastError
                    ? syncStats.lastError
                    : `${syncStats.pendingCount} catatan dari HP siap dikirim ke koperasi.`}
              </span>
            </div>
            {isOnline && (syncStats.pendingCount > 0 || Boolean(syncStats.lastError)) && (
              <button
                type="button"
                onClick={handleSyncNow}
                className="h-10 px-4 rounded-xl bg-[#11221B] text-white text-sm font-semibold inline-flex items-center gap-1.5 self-start sm:self-auto"
              >
                <RefreshCw className={`w-4 h-4 ${syncStats.isSyncing ? 'animate-spin' : ''}`} />
                Kirim Sekarang
              </button>
            )}
          </div>
        )}

        {bannerNotice && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[#14532D] text-sm font-medium print:hidden">
            <span>{bannerNotice}</span>
            <button
              type="button"
              onClick={() => setBannerNotice(null)}
              className="font-bold hover:underline shrink-0"
            >
              Tutup
            </button>
          </div>
        )}

        {/* Active View Content */}
        {activeTab === 'ringkasan' && (
          <div className="space-y-5">
            {/* Compact Single-Row Per-Location / Block Selector */}
            {scopedScheduleBlocks.length > 0 && (
              <section
                id="block-scope-filter"
                aria-label="Filter Keuangan per Lokasi Blok"
                className="bg-white border border-[#E2E6DF] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <label
                    htmlFor="block-scope-select"
                    className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 whitespace-nowrap shrink-0"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#15803D]" />
                    <span className="hidden sm:inline">Lokasi Kebun</span>
                  </label>
                  <select
                    id="block-scope-select"
                    aria-label="Pilih Lokasi Blok Kebun"
                    value={selectedBlockFilter}
                    onChange={(e) => setSelectedBlockFilter(e.target.value)}
                    className="h-9 min-w-0 flex-1 sm:flex-initial sm:min-w-[260px] px-3 rounded-lg border border-[#E2E6DF] bg-[#FAFBF8] text-xs sm:text-sm font-semibold text-[#11221B] focus:outline-none focus:border-[#15803D]"
                  >
                    <option value="all">
                      Semua Blok ({formatNumber(Math.round(scopedScheduleBlocks.reduce((s, b) => s + b.payload.hectares, 0) * 100) / 100)} Ha)
                    </option>
                    {scopedScheduleBlocks.map((blk) => (
                      <option key={blk.blockId} value={blk.blockId}>
                        {blk.payload.name} ({blk.payload.hectares} Ha)
                      </option>
                    ))}
                  </select>
                  {selectedBlockFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setSelectedBlockFilter('all')}
                      className="hidden sm:inline-flex h-9 px-2.5 rounded-lg border border-[#E2E6DF] bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 items-center whitespace-nowrap shrink-0"
                    >
                      Semua Blok
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReturnToTxAfterAddBlock(null);
                    setProfileInitialMode('add_block');
                    setIsProfileModalOpen(true);
                  }}
                  className="h-9 px-3 rounded-lg border border-[#E2E6DF] bg-white hover:bg-[#EAF3EC] hover:border-[#15803D] text-xs font-semibold text-[#15803D] inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Tambah Blok
                </button>
              </section>
            )}

            {/* KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
                <p className="text-sm font-medium text-slate-700">
                  Uang Masuk Panen · {formatMonthLabel(selectedMonthKey)}
                </p>
                <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#15803D]">
                  {formatIdr(monthlyReport.totalIncome)}
                </p>
                <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
                  {formatNumber(monthlyReport.totalTbsKg)} kg TBS · {monthlyReport.harvestCount} kiriman
                </p>
              </div>

              <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
                <p className="text-sm font-medium text-slate-700">
                  Total Biaya Kebun · {formatMonthLabel(selectedMonthKey)}
                </p>
                <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#C2410C]">
                  {formatIdr(monthlyReport.totalExpense)}
                </p>
                <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
                  {monthlyReport.expenseCount} catatan · {formatIdr(monthlyReport.costPerKgTbs)}/kg
                </p>
              </div>

              <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
                <p className="text-sm font-medium text-slate-700">Sisa Untung Bersih</p>
                <p
                  className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${
                    monthlyReport.netProfit >= 0 ? 'text-[#11221B]' : 'text-red-700'
                  }`}
                >
                  {formatIdr(monthlyReport.netProfit)}
                </p>
                <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
                  Sisa untung {monthlyReport.profitMarginPct}% · {formatIdr(monthlyReport.profitPerHa)}/Ha
                </p>
              </div>

              <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
                <p className="text-sm font-medium text-slate-700">Status Pengiriman Catatan</p>
                <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
                  {syncStats.pendingCount} Menunggu Sinyal
                </p>
                <p className="mt-1 text-sm text-slate-700">
                  Data terkunci aman · {isOnline ? 'Ada sinyal (siap kirim)' : 'Tanpa sinyal (aman di HP)'}
                </p>
              </div>
            </div>

            {/* Actionable Per-Block Harvest & Fertilization Reminder Strip */}
            {actionableScheduleAlerts.length > 0 && (
              <section className="bg-white border border-[#E2E6DF] rounded-2xl p-4 sm:p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[#C2410C] shrink-0" />
                    <h2 className="text-base font-bold text-[#11221B]">
                      Jadwal Panen &amp; Pemupukan Jatuh Tempo ({actionableScheduleAlerts.length})
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('profitabilitas')}
                    className="text-sm font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                  >
                    Kelola di Tab Panen →
                  </button>
                </div>

                <div className="divide-y divide-[#E2E6DF] border-t border-[#E2E6DF]">
                  {actionableScheduleAlerts.slice(0, 4).map((alert) => (
                    <div
                      key={alert.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                    >
                      <div>
                        <p className="text-sm font-bold text-[#11221B]">
                          {alert.blockName}{' '}
                          <span aria-hidden="true">·</span>{' '}
                          <span
                            className={
                              alert.urgency === 'overdue' ? 'text-red-800' : 'text-[#C2410C]'
                            }
                          >
                            {alert.statusLabel}
                          </span>
                        </p>
                        <p className="text-xs text-slate-700 mt-0.5">
                          {alert.kind === 'harvest' ? 'Rotasi Panen' : 'Pemupukan'} (
                          {alert.mode === 'custom'
                            ? `Mandiri ${alert.intervalDays} hari`
                            : `Rekomendasi ${alert.intervalDays} hari`}
                          ) · Terakhir <span className="font-mono">{alert.lastDateIso}</span> · Target{' '}
                          <span className="font-mono font-semibold">{alert.nextDueDateIso}</span>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            handleExportCalendarEvent({
                              blockId: alert.blockId,
                              blockName: alert.blockName,
                              kind: alert.kind,
                              dueDateIso: alert.nextDueDateIso,
                              lastDateIso: alert.lastDateIso,
                              intervalDays: alert.intervalDays,
                              mode: alert.mode,
                            })
                          }
                          className="h-9 px-3 rounded-lg border border-[#E2E6DF] bg-white hover:bg-slate-50 text-xs font-semibold text-[#11221B] inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <CalendarPlus className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                          + Kalender HP
                        </button>
                        {ownBlockIds.has(alert.blockId) && (
                          <button
                            type="button"
                            onClick={() => handleQuickRecordActivity(alert.kind, alert.blockId)}
                            className="h-9 px-3.5 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white text-xs sm:text-sm font-semibold whitespace-nowrap"
                          >
                            {alert.kind === 'harvest' ? '+ Catat Panen' : '+ Catat Pupuk'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Monthly Cashflow Visual */}
            <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
                <div>
                  <h1 className="text-lg font-bold text-[#11221B]">
                    Ringkasan Uang Masuk & Keluar Kebun
                  </h1>
                  <p className="text-sm text-slate-700 mt-0.5">
                    Grafik perbandingan uang hasil jual TBS dan biaya kebun per bulan
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label htmlFor="cashflow-year-select" className="sr-only">
                    Pilih Tahun Grafik
                  </label>
                  <select
                    id="cashflow-year-select"
                    value={selectedChartYear}
                    onChange={(e) => {
                      const yr = e.target.value;
                      setSelectedChartYear(yr);
                      const matchMonth = availableMonths.find((m) => m.startsWith(`${yr}-`));
                      if (matchMonth) setSelectedMonthKey(matchMonth);
                    }}
                    className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
                  >
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        Tahun {yr}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setActiveTab('laporan')}
                    className="text-sm font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                  >
                    Buka Laporan Lengkap →
                  </button>
                </div>
              </div>

              <CashflowChart
                data={chartData}
                selectedMonthKey={selectedMonthKey}
                onSelectMonth={setSelectedMonthKey}
              />
            </section>

            {/* Transactions Ledger */}
            <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-base font-bold text-[#11221B]">
                    Catatan Keluar Masuk Kebun
                  </h2>
                  <p className="text-sm text-slate-700 mt-0.5">
                    {activeUser.role === 'pengurus'
                      ? 'Menampilkan catatan anggota sesuai pilihan pengurus'
                      : 'Hanya menampilkan catatan kebun milik akun Anda'}
                    {filteredListTransactions.length > 0
                      ? ` · ${paginatedLedger.startIndex}–${paginatedLedger.endIndex} dari ${paginatedLedger.totalItems} catatan`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#F2F4EF] rounded-xl">
                    {(['all', 'income', 'expense'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTxTypeFilter(t)}
                        className={`px-3.5 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition ${
                          txTypeFilter === t
                            ? 'bg-white text-[#11221B] shadow-xs'
                            : 'text-slate-700 hover:text-[#11221B]'
                        }`}
                      >
                        {t === 'all' ? 'Semua' : t === 'income' ? 'Panen TBS' : 'Biaya Kebun'}
                      </button>
                    ))}
                  </div>

                  <label htmlFor="ledger-year-filter" className="sr-only">
                    Filter Tahun Catatan
                  </label>
                  <select
                    id="ledger-year-filter"
                    value={ledgerYearFilter}
                    onChange={(e) => setLedgerYearFilter(e.target.value)}
                    className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
                  >
                    <option value="all">Semua Tahun</option>
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        Tahun {yr}
                      </option>
                    ))}
                  </select>

                  <label htmlFor="tx-search" className="sr-only">
                    Cari catatan
                  </label>
                  <input
                    id="tx-search"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari blok, pupuk, pabrik..."
                    className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
                  />
                </div>
              </div>

              {isLoadingData ? (
                <div className="py-10 text-center text-sm text-slate-700">
                  Membuka catatan kebun...
                </div>
              ) : filteredListTransactions.length === 0 ? (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm text-slate-700">
                    Belum ada catatan yang sesuai pencarian ini.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTransaction(null);
                      setTxModalPreset(
                        selectedBlockFilter !== 'all' && ownBlockIds.has(selectedBlockFilter)
                          ? { txType: 'income', blockId: selectedBlockFilter }
                          : null
                      );
                      setIsTxModalOpen(true);
                    }}
                    className="h-11 px-5 rounded-xl bg-[#15803D] text-white text-sm font-semibold"
                  >
                    Catat Transaksi Pertama
                  </button>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[#E2E6DF]">
                    {paginatedLedger.items.map((tx) => (
                    <div
                      key={tx.txId}
                      className="py-4 space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-bold text-[#11221B]">
                              {tx.payload.category}
                            </span>
                            {tx.payload.productName && (
                              <>
                                <span aria-hidden="true" className="text-slate-400">·</span>
                                <span className="text-sm font-semibold text-[#11221B]">
                                  {tx.payload.productName}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span className="text-sm font-medium text-slate-700">{tx.payload.blockName}</span>
                            {activeUser.role === 'pengurus' && (
                              <>
                                <span aria-hidden="true" className="text-slate-400">·</span>
                                <span className="text-sm font-semibold text-[#15803D]">
                                  {tx.memberName}
                                </span>
                              </>
                            )}
                          </div>
                          <p className="text-sm text-slate-700">
                            <span className="font-mono tabular-nums">{tx.payload.dateIso}</span>
                            <span aria-hidden="true"> · </span>
                            <span>{tx.payload.counterparty}</span>
                            {tx.payload.tbsWeightKg ? (
                              <>
                                <span aria-hidden="true"> · </span>
                                <span className="font-mono tabular-nums">
                                  {formatNumber(tx.payload.tbsWeightKg)} kg @ {formatIdr(tx.payload.pricePerKg || 0)}
                                </span>
                              </>
                            ) : null}
                            {tx.payload.itemQuantity ? (
                              <>
                                <span aria-hidden="true"> · </span>
                                <span>{tx.payload.itemQuantity}</span>
                              </>
                            ) : null}
                          </p>
                          {tx.payload.notes && (
                            <p className="text-sm text-slate-700 italic">{tx.payload.notes}</p>
                          )}
                          {tx.updatedAtIso && (
                            <p className="text-xs text-slate-600">
                              Diubah {formatEditTimestamp(tx.updatedAtIso)}
                              {tx.editCount && tx.editCount > 1 ? ` (${tx.editCount}×)` : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3">
                          <div className="text-left sm:text-right">
                            <p
                              className={`text-base font-bold font-mono tabular-nums ${
                                tx.txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                              }`}
                            >
                              {tx.txType === 'income' ? '+' : '-'}
                              {formatIdr(tx.payload.netAmount)}
                            </p>
                            <p className="text-xs font-medium text-slate-700">
                              {tx.syncState === 'synced'
                                ? 'Tersimpan Aman di Koperasi'
                                : 'Tersimpan di HP (Menunggu Sinyal)'}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteTxId(null);
                                setEditingTransaction(tx);
                                setIsTxModalOpen(true);
                              }}
                              aria-label={`Ubah transaksi ${tx.payload.category} tanggal ${tx.payload.dateIso}`}
                              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5 transition"
                            >
                              <Pencil className="w-4 h-4" />
                              Ubah
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDeleteTxId((prev) => (prev === tx.txId ? null : tx.txId))
                              }
                              aria-label={`Hapus transaksi ${tx.payload.category} tanggal ${tx.payload.dateIso}`}
                              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white hover:bg-red-50 hover:text-red-800 hover:border-red-200 text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5 transition"
                            >
                              <Trash2 className="w-4 h-4" />
                              Hapus
                            </button>
                          </div>
                        </div>
                      </div>

                      {confirmDeleteTxId === tx.txId && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                          <span className="text-sm font-semibold text-red-900">
                            Yakin ingin menghapus catatan &ldquo;{tx.payload.category}&rdquo; ({formatIdr(tx.payload.netAmount)})?
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTxId(null)}
                              className="h-10 px-4 rounded-xl bg-white border border-[#E2E6DF] text-sm font-semibold text-[#11221B]"
                            >
                              Batal
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteTransaction(tx.txId)}
                              className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 text-white text-sm font-bold"
                            >
                              Ya, Hapus
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    ))}
                  </div>

                  {paginatedLedger.totalPages > 1 && (
                    <div className="mt-4 pt-4 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
                      <span className="text-sm text-slate-700 font-mono tabular-nums">
                        Halaman {paginatedLedger.currentPage} dari {paginatedLedger.totalPages}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={paginatedLedger.currentPage <= 1}
                          onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                          className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                        >
                          Sebelumnya
                        </button>
                        <button
                          type="button"
                          disabled={paginatedLedger.currentPage >= paginatedLedger.totalPages}
                          onClick={() => setLedgerPage((p) => Math.min(paginatedLedger.totalPages, p + 1))}
                          className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                        >
                          Berikutnya
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}

        {activeTab === 'laporan' && (
          <div className="space-y-4">
            {selectedFilterBlock && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-sm text-[#14532D] print:hidden">
                <span>
                  Laporan menampilkan keuangan khusus lokasi{' '}
                  <strong>
                    {selectedFilterBlock.payload.name} ({selectedFilterBlock.payload.hectares} Ha)
                  </strong>
                  .
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedBlockFilter('all')}
                  className="font-bold text-[#15803D] hover:underline self-start sm:self-auto whitespace-nowrap"
                >
                  Tampilkan Semua Blok
                </button>
              </div>
            )}
            <MonthlyReportView
              report={monthlyReport}
              availableMonths={availableMonths}
              selectedMonthKey={selectedMonthKey}
              onSelectMonth={setSelectedMonthKey}
              transactions={activeReportTransactions}
              viewerDisplayName={activeUser.displayName}
              signatories={signatories}
            />
          </div>
        )}

        {activeTab === 'profitabilitas' && (
          <HarvestProfitabilityView
            harvestItems={harvestProfitability}
            blockSummaries={blockProfitability}
            scheduleBlocks={scopedScheduleBlocks}
            scheduleSummaries={allBlockScheduleSummaries}
            ownBlockIds={ownBlockIds}
            onCreateBlock={activeUser.role === 'anggota' || selectedMemberFilter === 'all' ? handleCreateBlock : undefined}
            onUpdateBlockSchedule={handleUpdateBlockSchedule}
            onQuickRecordActivity={handleQuickRecordActivity}
            deviceNotifEnabled={deviceNotifEnabled}
            deviceNotifPermission={deviceNotifPermission}
            onToggleDeviceNotifications={handleToggleDeviceNotifications}
            onExportCalendarEvent={handleExportCalendarEvent}
            onExportAllCalendarEvents={handleExportAllCalendarEvents}
          />
        )}

        {activeTab === 'pengurus' && (
          <CoopOversightView
            viewerRole={activeUser.role}
            viewerUid={activeUser.uid}
            isOnline={isOnline}
            isCloudUser={isCloudUser}
            members={members}
            transactions={transactions}
            selectedMemberFilter={selectedMemberFilter}
            onSelectMemberFilter={setSelectedMemberFilter}
            onApproveMember={handleApproveMember}
            onRejectMember={handleRejectMember}
            onDeleteMember={handleDeleteMember}
            signatories={signatories}
          />
        )}

        {activeTab === 'aset' && (
          <CoopAssetsView
            activeUser={activeUser}
            members={members}
            assets={coopAssets}
            isOnline={isOnline}
            isCloudUser={isCloudUser}
            onSaveAsset={handleSaveCoopAsset}
            onDeleteAsset={handleDeleteCoopAsset}
            onUpdateMemberDues={handleUpdateMemberDues}
          />
        )}

        {activeTab === 'keamanan' && (
          <SecurityAndRoadmapView
            securityConfig={securityConfig}
            userLabel={`${activeUser.displayName} (${activeUser.memberCode})`}
            isOnline={isOnline}
            simulatedOffline={simulatedOffline}
            largeTextMode={largeTextMode}
            syncStats={syncStats}
            onToggleLargeTextMode={() => setLargeTextMode((prev) => !prev)}
            onToggleSimulatedOffline={() => setSimulatedOffline((prev) => !prev)}
            onSyncNow={handleSyncNow}
            onUpdateSecurityConfig={handleUpdateSecurityConfig}
            onLockNow={() => setIsLocked(true)}
          />
        )}
      </main>

      {/* Mobile Bottom Thumb Navigation (<= 15% mobile height, 44px+ touch targets) */}
      <nav
        aria-label="Navigasi Mobile"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E2E6DF] print:hidden"
      >
        <div
          className={`grid ${
            navItems.length >= 6
              ? 'grid-cols-6'
              : navItems.length === 5
                ? 'grid-cols-5'
                : 'grid-cols-4'
          } h-16 items-center`}
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`min-h-[44px] px-0.5 flex flex-col items-center justify-center gap-0.5 text-[11px] sm:text-xs font-semibold transition ${
                activeTab === item.id ? 'text-[#15803D]' : 'text-slate-600'
              }`}
            >
              {item.icon}
              <span className="truncate max-w-full">{item.label}</span>
            </button>
          ))}
        </div>
      </nav>

      <TransactionModal
        isOpen={isTxModalOpen}
        isOnline={isOnline}
        blocks={
          editingTransaction
            ? (() => {
                const ownerBlocks = blocks.filter((b) => b.memberId === editingTransaction.memberId);
                return ownerBlocks.length > 0 ? ownerBlocks : blocks;
              })()
            : ownBlocks.length > 0
              ? ownBlocks
              : blocks
        }
        recentTransactions={ownTransactions}
        editingTransaction={editingTransaction}
        initialPreset={txModalPreset}
        onClose={() => {
          setIsTxModalOpen(false);
          setEditingTransaction(null);
          setTxModalPreset(null);
          setReturnToTxAfterAddBlock(null);
        }}
        onRequestAddBlock={(draftType) => {
          setIsTxModalOpen(false);
          setReturnToTxAfterAddBlock(draftType);
          setProfileInitialMode('add_block');
          setIsProfileModalOpen(true);
        }}
        onSubmit={handleSaveTransaction}
      />

      <ProfileEditModal
        isOpen={isProfileModalOpen}
        isOnline={isOnline}
        isCloudUser={isCloudUser}
        cloudEmail={cloudAuthUser?.email ?? null}
        activeUser={activeUser}
        ownBlocks={ownBlocks}
        blockSummaries={blockProfitability}
        initialMode={profileInitialMode}
        onClose={() => {
          setIsProfileModalOpen(false);
          setReturnToTxAfterAddBlock(null);
          setProfileInitialMode('edit');
        }}
        onSave={handleSaveProfile}
        onCreateBlock={handleCreateBlock}
        onDeleteBlock={handleDeleteBlock}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SawitKasWorkspace />
    </ErrorBoundary>
  );
}

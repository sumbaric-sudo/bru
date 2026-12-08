import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import {
  BarChart3,
  FileText,
  Home,
  Lock,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Users,
  WifiOff,
} from 'lucide-react';
import { auth, googleProvider, testConnection } from './lib/firebase';
import type {
  CloudAuthUser,
  CoopMemberSummary,
  DecryptedTransaction,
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
  loadSecurityLockConfig,
  saveSecurityLockConfig,
} from './utils/offlineDb';
import { DEFAULT_COOP_NAME, DEMO_MEMBERS } from './utils/seedData';
import {
  approveCoopMember,
  cancelPendingCloudRegistration,
  countPendingBlocks,
  countPendingDeletes,
  createEncryptedBlock,
  createEncryptedTransaction,
  ensureCloudUserProfile,
  loadLocalDemoProfiles,
  loadVaultData,
  registerCloudFarmerAccount,
  rejectCoopMember,
  removeEncryptedTransaction,
  saveLocalFarmerProfile,
  subscribeAdminPendingMembers,
  subscribeCloudUserApproval,
  syncPendingTransactions,
  updateEncryptedTransaction,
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
import { CoopOversightView } from './components/CoopOversightView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HarvestProfitabilityView } from './components/HarvestProfitabilityView';
import { LockScreen } from './components/LockScreen';
import { MonthlyReportView } from './components/MonthlyReportView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SecurityAndRoadmapView } from './components/SecurityAndRoadmapView';
import { TransactionModal } from './components/TransactionModal';

type NavTab = 'ringkasan' | 'laporan' | 'profitabilitas' | 'pengurus' | 'keamanan';

function SawitKasWorkspace() {
  const [authReady, setAuthReady] = useState(false);
  const [isCloudUser, setIsCloudUser] = useState(false);
  const [cloudAuthUser, setCloudAuthUser] = useState<CloudAuthUser | null>(null);
  const [cloudOnboardingNeeded, setCloudOnboardingNeeded] = useState(false);
  const [pendingCloudMember, setPendingCloudMember] = useState<CoopMemberSummary | null>(null);
  const [activeUser, setActiveUser] = useState<CoopMemberSummary | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(false);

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

  // Domain Data State
  const [transactions, setTransactions] = useState<DecryptedTransaction[]>([]);
  const [blocks, setBlocks] = useState<HarvestBlock[]>([]);
  const [members, setMembers] = useState<CoopMemberSummary[]>([]);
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
  const [isTxModalOpen, setIsTxModalOpen] = useState(false);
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

  // Sync senior large text mode class on root HTML element
  useEffect(() => {
    document.documentElement.classList.toggle('senior-large-text', largeTextMode);
    try {
      localStorage.setItem('sawitkas_large_text', largeTextMode ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
  }, [largeTextMode]);

  // Startup connection test & security config load
  useEffect(() => {
    testConnection();
    loadSecurityLockConfig().then((cfg) => {
      setSecurityConfig(cfg);
      if (cfg.pinEnabled) {
        setIsLocked(true);
      }
    });
  }, []);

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

  // Inactivity auto-lock timer when PIN is enabled
  useEffect(() => {
    const lockMinutes = securityConfig.autoLockMinutes ?? 5;
    if (!activeUser || !securityConfig.pinEnabled || isLocked || lockMinutes <= 0) {
      return;
    }
    const timeoutMs = lockMinutes * 60 * 1000;
    let timerId = window.setTimeout(() => setIsLocked(true), timeoutMs);
    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => setIsLocked(true), timeoutMs);
    };
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }
    return () => {
      window.clearTimeout(timerId);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
    };
  }, [activeUser, securityConfig.pinEnabled, securityConfig.autoLockMinutes, isLocked]);

  // Firebase Auth state, Firestore profile lookup, local demo restore & ?autostart=1 support
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isAutostart = params.get('autostart') === '1';
    let mounted = true;

    const restoreLocalDemoSession = async () => {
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
          } else if (profile.approvalStatus === 'pending' || profile.approvalStatus === 'rejected') {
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
            const rawMsg = err instanceof Error ? err.message : '';
            const cleanErr = rawMsg.trim().startsWith('{')
              ? 'Gagal memuat profil cloud karena izin akses atau koneksi Firebase.'
              : rawMsg || 'Gagal memuat profil cloud.';
            setAuthError(cleanErr);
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
  }, []);

  const vaultReqSeqRef = useRef(0);

  const refreshVault = useCallback(async () => {
    if (!activeUser) return;
    const reqId = ++vaultReqSeqRef.current;
    setIsLoadingData(true);
    try {
      const [result, pendingDeleteCount, pendingBlockCount] = await Promise.all([
        loadVaultData(activeUser, isCloudUser, isOnline),
        countPendingDeletes(),
        countPendingBlocks(),
      ]);
      if (vaultReqSeqRef.current !== reqId) return;
      setTransactions(result.transactions);
      setBlocks(result.blocks);
      setMembers(result.members);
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

  useEffect(() => {
    if (activeUser) {
      refreshVault();
    } else {
      vaultReqSeqRef.current += 1;
    }
  }, [activeUser, refreshVault]);

  // Real-time Firestore listener for waiting farmers & Admin pending member queue
  useEffect(() => {
    if (!isOnline) return undefined;

    if (!activeUser && cloudAuthUser && pendingCloudMember && !cloudOnboardingNeeded) {
      const unsubFarmer = subscribeCloudUserApproval(cloudAuthUser.uid, (updated) => {
        if (!updated) {
          setPendingCloudMember(null);
          setCloudOnboardingNeeded(true);
          return;
        }
        if (updated.approvalStatus === 'approved') {
          setPendingCloudMember(null);
          setCloudOnboardingNeeded(false);
          setSelectedMemberFilter('all');
          setActiveTab('ringkasan');
          setActiveUser(updated);
          setBannerNotice(
            `Akun Anda telah disetujui Admin! Selamat datang, ${updated.displayName} (${updated.memberCode}).`
          );
          return;
        }
        setPendingCloudMember(updated);
      });
      return () => unsubFarmer();
    }

    if (activeUser?.role === 'pengurus' && isCloudUser) {
      let lastPendingCount: number | null = null;
      const unsubAdmin = subscribeAdminPendingMembers((pendingCount) => {
        if (lastPendingCount === null) {
          lastPendingCount = pendingCount;
          if (pendingCount > 0) {
            refreshVault();
          }
          return;
        }
        if (pendingCount !== lastPendingCount) {
          if (pendingCount > lastPendingCount) {
            setBannerNotice(
              `Ada ${pendingCount} permintaan pendaftaran akun petani menunggu persetujuan di tab Pengurus.`
            );
          }
          lastPendingCount = pendingCount;
          refreshVault();
        }
      });
      return () => unsubAdmin();
    }

    return undefined;
  }, [
    isOnline,
    activeUser,
    cloudAuthUser,
    pendingCloudMember,
    cloudOnboardingNeeded,
    isCloudUser,
    refreshVault,
  ]);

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
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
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
        err instanceof Error ? err.message : 'Gagal masuk dengan akun Google.'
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
      setPendingCloudMember(null);
      setActiveUser(registered);
    } else {
      setActiveUser(null);
      setPendingCloudMember(registered);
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
    try {
      localStorage.setItem(ACTIVE_LOCAL_DEMO_KEY, member.uid);
    } catch {
      // Ignore storage failures
    }
    setIsCloudUser(false);
    setActiveUser(member);
    setSelectedMemberFilter('all');
    if (member.role === 'anggota' && activeTab === 'pengurus') {
      setActiveTab('ringkasan');
    }
  };

  const handleCreateLocalDemoFarmer = async (input: FarmerRegistrationInput) => {
    const member = await saveLocalFarmerProfile(input);
    await handleSelectDemoMember(member);
  };

  const handleLogout = async () => {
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
    setIsLocked(false);
    setActiveTab('ringkasan');
    setSelectedMemberFilter('all');
    setTxTypeFilter('all');
    setLedgerYearFilter('all');
    setSearchQuery('');
    setIsTxModalOpen(false);
    setEditingTransaction(null);
    setConfirmDeleteTxId(null);
    setBannerNotice(null);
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

  const handleCreateBlock = async (payload: HarvestBlockPayload) => {
    if (!activeUser) return;
    await createEncryptedBlock({
      activeUser,
      payload,
      isOnline,
      isCloudUser,
    });
    await refreshVault();
    setBannerNotice(`Blok kebun "${payload.name}" berhasil ditambahkan dan dienkripsi.`);
  };

  const handleUpdateSecurityConfig = async (next: SecurityLockConfig) => {
    await saveSecurityLockConfig(next);
    setSecurityConfig(next);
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

  const activeReportTransactions = roleScopedTransactions;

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
  const scopeKey = `${activeUser?.uid ?? ''}::${selectedMemberFilter}::${activeReportTransactions.length > 0 ? 'nonempty' : 'empty'}`;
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
  }, [activeUser, selectedMemberFilter, members, ownBlocks]);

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
    const scopedBlocks =
      activeUser?.role === 'pengurus'
        ? selectedMemberFilter === 'all'
          ? blocks
          : blocks.filter((b) => b.memberId === selectedMemberFilter)
        : ownBlocks;
    return summarizeBlockProfitability(activeReportTransactions, scopedBlocks);
  }, [activeUser, selectedMemberFilter, blocks, ownBlocks, activeReportTransactions]);

  const filteredListTransactions = useMemo(() => {
    return roleScopedTransactions.filter((t) => {
      if (txTypeFilter !== 'all' && t.txType !== txTypeFilter) return false;
      if (ledgerYearFilter !== 'all' && !t.monthKey.startsWith(`${ledgerYearFilter}-`)) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${t.payload.category} ${t.payload.blockName} ${t.payload.counterparty} ${t.payload.notes} ${t.memberName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [roleScopedTransactions, txTypeFilter, ledgerYearFilter, searchQuery]);

  useEffect(() => {
    setLedgerPage(1);
  }, [txTypeFilter, ledgerYearFilter, searchQuery, selectedMemberFilter, activeUser?.uid]);

  useEffect(() => {
    setConfirmDeleteTxId(null);
  }, [activeTab, ledgerPage, selectedMemberFilter]);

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
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleLogout}
        onCloudFarmerRegister={handleCloudFarmerRegister}
        onCancelPendingCloud={handleCancelPendingCloud}
        onResubmitRejectedCloud={handleResubmitRejectedCloud}
        onSelectDemoMember={handleSelectDemoMember}
        onCreateLocalDemoFarmer={handleCreateLocalDemoFarmer}
      />
    );
  }

  if (isLocked && securityConfig.pinEnabled) {
    return (
      <LockScreen
        config={securityConfig}
        userName={activeUser.displayName}
        onUnlock={() => setIsLocked(false)}
        onResetDemoLock={handleLogout}
      />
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
                setEditingTransaction(null);
                setIsTxModalOpen(true);
              }}
              className="h-11 px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
            >
              <Plus className="w-4 h-4" />
              Catat Transaksi
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {/* Contextual Member & Sync Subheader */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-[#E2E6DF] rounded-2xl px-4 sm:px-5 py-3.5 print:hidden">
          <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm text-slate-700">
            <span className="font-bold text-base text-[#11221B]">
              {activeUser.displayName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono whitespace-nowrap">{activeUser.memberCode}</span>
            <span aria-hidden="true" className="hidden md:inline">·</span>
            <span className="hidden md:inline">
              {activeUser.role === 'pengurus'
                ? 'Admin / Owner Koperasi (Pantau Semua Anggota)'
                : 'Petani / Anggota (Catatan Pribadi)'}
            </span>
            <span aria-hidden="true" className="hidden lg:inline">·</span>
            <span className="hidden lg:inline">
              {isCloudUser ? `${DEFAULT_COOP_NAME} (Cloud)` : 'Mode Offline Lokal'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            {securityConfig.pinEnabled && (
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
          <div className="space-y-6">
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
          <MonthlyReportView
            report={monthlyReport}
            availableMonths={availableMonths}
            selectedMonthKey={selectedMonthKey}
            onSelectMonth={setSelectedMonthKey}
            transactions={activeReportTransactions}
            viewerDisplayName={activeUser.displayName}
          />
        )}

        {activeTab === 'profitabilitas' && (
          <HarvestProfitabilityView
            harvestItems={harvestProfitability}
            blockSummaries={blockProfitability}
            onCreateBlock={activeUser.role === 'anggota' || selectedMemberFilter === 'all' ? handleCreateBlock : undefined}
          />
        )}

        {activeTab === 'pengurus' && (
          <CoopOversightView
            viewerRole={activeUser.role}
            isOnline={isOnline}
            members={members}
            transactions={transactions}
            selectedMemberFilter={selectedMemberFilter}
            onSelectMemberFilter={setSelectedMemberFilter}
            onApproveMember={handleApproveMember}
            onRejectMember={handleRejectMember}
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
            activeUser.role === 'pengurus' ? 'grid-cols-5' : 'grid-cols-4'
          } h-16 items-center`}
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-xs font-semibold transition ${
                activeTab === item.id ? 'text-[#15803D]' : 'text-slate-600'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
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
        editingTransaction={editingTransaction}
        onClose={() => {
          setIsTxModalOpen(false);
          setEditingTransaction(null);
        }}
        onSubmit={handleSaveTransaction}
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

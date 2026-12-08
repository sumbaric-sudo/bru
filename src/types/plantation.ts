export type UserRole = 'anggota' | 'pengurus';

export type TransactionType = 'income' | 'expense';

export type IncomeCategory = 'Penjualan TBS PKS' | 'Penjualan TBS Pengepul' | 'Brondolan' | 'Koperasi MHS';

export type ExpenseCategory =
  | 'Pupuk & Nutrisi'
  | 'Upah Panen & Muat'
  | 'Herbisida & Perawatan'
  | 'Transport & Solar'
  | 'Peralatan & Lainnya';

export type TransactionCategory = IncomeCategory | ExpenseCategory;

export type SyncState = 'synced' | 'pending_sync' | 'sync_error';

export interface EncryptedPayload {
  alg: 'AES-256-GCM';
  iv: string;
  ciphertext: string;
  keyVersion: number;
}

export interface HarvestBlockPayload {
  name: string;
  hectares: number;
  plantingYear: number;
  palmCount: number;
  soilType: 'Mineral' | 'Gambut' | 'Bukit';
  variety: string;
}

export interface HarvestBlock {
  blockId: string;
  memberId: string;
  cooperativeId: string;
  payload: HarvestBlockPayload;
  encryptedPayload?: EncryptedPayload;
  updatedAtIso: string;
}

export interface PlantationTransactionPayload {
  dateIso: string; // YYYY-MM-DD
  category: TransactionCategory;
  blockId: string;
  blockName: string;
  // Palm oil harvest specific fields (for income)
  tbsWeightKg?: number;
  bunchCount?: number; // janjang
  pricePerKg?: number;
  deductionPct?: number; // potongan sortasi/air %
  transportDeduction?: number;
  grossAmount?: number;
  // Expense specific fields
  itemQuantity?: string; // e.g., "12 Sak NPK 15-15-15" or "4 HOK"
  workerCount?: number;
  // Common fields
  netAmount: number;
  counterparty: string; // PKS / Pengepul / Toko Tani / Mandor
  notes: string;
}

export interface DecryptedTransaction {
  txId: string;
  memberId: string;
  memberName: string;
  memberCode: string;
  cooperativeId: string;
  txType: TransactionType;
  monthKey: string; // YYYY-MM
  clientCreatedIso: string;
  updatedAtIso?: string;
  editCount?: number;
  syncSource: 'online' | 'offline_queue';
  syncState: SyncState;
  payload: PlantationTransactionPayload;
  encryptedPayload: EncryptedPayload;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface CoopMemberSummary {
  uid: string;
  displayName: string;
  memberCode: string;
  cooperativeId: string;
  role: UserRole;
  totalHectares: number;
  village?: string;
  phone?: string;
  approvalStatus?: ApprovalStatus;
  requestedAtIso?: string;
  approvedAtIso?: string;
  rejectionReason?: string;
}

export interface PendingApprovalSession {
  uid: string;
  displayName: string;
  memberCode: string;
  cooperativeId: string;
  requestedAtIso: string;
}

export interface CloudAuthUser {
  uid: string;
  displayName: string;
  email: string | null;
}

export interface FarmerRegistrationInput {
  displayName: string;
  village: string;
  phone?: string;
  pin?: string;
  blockName: string;
  hectares: number;
  plantingYear: number;
  palmCount: number;
  soilType: 'Mineral' | 'Gambut' | 'Bukit';
  variety: string;
}

export interface MonthlyCategoryBreakdown {
  category: ExpenseCategory;
  amount: number;
  percentage: number;
}

export interface MonthlyFinancialReport {
  monthKey: string;
  monthLabel: string;
  totalIncome: number;
  totalExpense: number;
  netProfit: number;
  profitMarginPct: number;
  totalTbsKg: number;
  totalBunches: number;
  avgPricePerKg: number;
  costPerKgTbs: number;
  yieldKgPerHa: number;
  profitPerHa: number;
  harvestCount: number;
  expenseCount: number;
  expenseBreakdown: MonthlyCategoryBreakdown[];
}

export interface HarvestProfitabilityItem {
  txId: string;
  dateIso: string;
  blockName: string;
  tbsWeightKg: number;
  pricePerKg: number;
  netRevenue: number;
  allocatedCost: number;
  estimatedProfit: number;
  marginPct: number;
  costPerKg: number;
}

export interface BlockProfitabilitySummary {
  blockId: string;
  blockName: string;
  hectares: number;
  totalTbsKg: number;
  totalRevenue: number;
  totalDirectCost: number;
  netProfit: number;
  yieldTonPerHa: number;
  roiPct: number;
}

export interface SecurityLockConfig {
  pinEnabled: boolean;
  pinLength?: number;
  pinHashBase64?: string;
  pinSaltBase64?: string;
  biometricEnabled: boolean;
  biometricCredentialId?: string;
  autoLockMinutes: number;
}

export interface OfflineSyncStats {
  pendingCount: number;
  lastSyncedIso: string | null;
  isSyncing: boolean;
  lastError: string | null;
}

import Dexie, { type Table } from 'dexie';

export interface LocalItem {
  id: string;
  sessionId: string;
  sku: string;
  barcode: string | null;
  description: string;
  systemStock: number;
  packQuantity: number;
  costBasis: string;
  rawCost: number;
  unitCostCalculated: number;
  location: string | null;
  requiresRecount: boolean;
}

export interface LocalCount {
  id?: number;
  clientUuid: string;
  sessionId: string;
  itemId: string;
  inputQuantity: number;
  inputUnit: 'unit' | 'pack';
  countedPacks: number;
  countedLoose: number;
  countedQuantity: number;
  locationScanned: string | null;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
  countedBy: string;
  inputMethod: 'scanner' | 'manual';
  isRecount: boolean;
  countedAt: string;
  synced: boolean;
}

export interface LocalNovelty {
  id?: number;
  clientUuid: string;
  sessionId: string;
  itemId: string;
  noveltyType: string;
  quantity: number;
  batchNumber: string | null;
  expirationDate: string | null;
  imageUrl?: string | null;
  notes: string | null;
  reportedBy: string;
  createdAt: string;
  synced: boolean;
}

export interface SessionMeta {
  sessionId: string;
  title: string;
  status: string;
  lastSyncedAt: string;
}

export type OfflineMutationType =
  | 'quick_audit'
  | 'shortage_add_item'
  | 'shortage_revise_item'
  | 'shortage_consolidate_item'
  | 'shortage_add_novelty';

export interface PendingMutation {
  id?: number;
  clientUuid: string;
  type: OfflineMutationType;
  label: string;
  payload: unknown;
  createdAt: string;
  synced: boolean;
  attempts: number;
  lastError?: string | null;
}

export interface LocalDraft {
  key: string;
  data: unknown;
  updatedAt: string;
}

export class OfflineInventoryDB extends Dexie {
  items!: Table<LocalItem, string>;
  pendingCounts!: Table<LocalCount, number>;
  pendingNovelties!: Table<LocalNovelty, number>;
  sessionMeta!: Table<SessionMeta, string>;
  pendingMutations!: Table<PendingMutation, number>;
  drafts!: Table<LocalDraft, string>;

  constructor() {
    super('StockSyncOfflineDB');
    this.version(1).stores({
      items: 'id, sessionId, sku, barcode, location',
      pendingCounts: '++id, clientUuid, sessionId, itemId, synced',
      pendingNovelties: '++id, clientUuid, sessionId, itemId, synced',
      sessionMeta: 'sessionId',
    });
    this.version(2).stores({
      items: 'id, sessionId, sku, barcode, location',
      pendingCounts: '++id, clientUuid, sessionId, itemId, synced',
      pendingNovelties: '++id, clientUuid, sessionId, itemId, synced',
      sessionMeta: 'sessionId',
      pendingMutations: '++id, clientUuid, type, synced, createdAt',
      drafts: 'key, updatedAt',
    });
  }
}

// Single instance for client side execution
export const offlineDb =
  typeof window !== 'undefined'
    ? new OfflineInventoryDB()
    : (null as unknown as OfflineInventoryDB);

'use client';

import {
  offlineDb,
  type LocalCount,
  type LocalNovelty,
  type OfflineMutationType,
  type PendingMutation,
} from '@/lib/offline-database';
import {
  syncOfflineBatch,
  type SyncCountPayload,
  type SyncNoveltyPayload,
} from '@/app/actions/sync';
import {
  submitQuickInventoryAudit,
  type QuickInventoryPayload,
} from '@/app/actions/quick-inventory';
import {
  addShortageSurplusItemAction,
  reviseShortageSurplusItemAction,
  consolidateShortageSurplusItemAction,
  addShortageSurplusNoveltyAction,
} from '@/app/actions/shortage-surplus';
import { isLikelyNetworkError } from '@/lib/offline-utils';

export { isLikelyNetworkError };

export const OFFLINE_QUEUE_EVENT = 'stocksync:offline-queue-changed';
export const OFFLINE_SYNC_COMPLETED_EVENT = 'stocksync:sync-completed';
export const OPEN_SYNC_MODAL_EVENT = 'stocksync:open-sync-modal';

export interface PendingQueueEntry {
  kind: 'count' | 'novelty' | 'mutation';
  id: number;
  label: string;
  createdAt: string;
  lastError?: string | null;
  type?: OfflineMutationType;
}

export interface OfflinePendingSummary {
  total: number;
  counts: number;
  novelties: number;
  mutations: number;
  entries: PendingQueueEntry[];
}

export interface GlobalSyncResult {
  success: boolean;
  syncedTotal: number;
  failedTotal: number;
  skippedOffline?: boolean;
  alreadyRunning?: boolean;
  errors: string[];
  timestamp: string;
}

export function notifyOfflineQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
  }
}

export function openGlobalSyncModal(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_SYNC_MODAL_EVENT));
  }
}

async function requestBackgroundSync(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const syncManager = (
      registration as ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
      }
    ).sync;
    if (syncManager) {
      await syncManager.register('stocksync-offline-queue');
    }
  } catch {
    // Background Sync no disponible en algunos navegadores (ej. iOS Safari)
  }
}

export async function enqueueOfflineMutation(
  type: OfflineMutationType,
  label: string,
  payload: unknown
): Promise<string> {
  const clientUuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  if (!offlineDb) return clientUuid;

  await offlineDb.pendingMutations.add({
    clientUuid,
    type,
    label,
    payload,
    createdAt: new Date().toISOString(),
    synced: false,
    attempts: 0,
    lastError: null,
  });

  notifyOfflineQueueChanged();
  void requestBackgroundSync();
  return clientUuid;
}

export async function getTotalPendingSummary(): Promise<OfflinePendingSummary> {
  if (!offlineDb) {
    return { total: 0, counts: 0, novelties: 0, mutations: 0, entries: [] };
  }

  try {
    const [counts, novelties, mutations] = await Promise.all([
      offlineDb.pendingCounts.filter((c) => !c.synced).toArray(),
      offlineDb.pendingNovelties.filter((n) => !n.synced).toArray(),
      offlineDb.pendingMutations.filter((m) => !m.synced).toArray(),
    ]);

    const entries: PendingQueueEntry[] = [
      ...mutations
        .filter((m): m is PendingMutation & { id: number } => typeof m.id === 'number')
        .map((m) => ({
          kind: 'mutation' as const,
          id: m.id,
          label: m.label,
          createdAt: m.createdAt,
          lastError: m.lastError,
          type: m.type,
        })),
      ...counts
        .filter((c): c is LocalCount & { id: number } => typeof c.id === 'number')
        .map((c) => ({
          kind: 'count' as const,
          id: c.id,
          label: `Conteo formal (+${c.countedQuantity} fracc.)`,
          createdAt: c.countedAt,
        })),
      ...novelties
        .filter((n): n is LocalNovelty & { id: number } => typeof n.id === 'number')
        .map((n) => ({
          kind: 'novelty' as const,
          id: n.id,
          label: `Novedad (${n.noveltyType}) × ${n.quantity}`,
          createdAt: n.createdAt,
        })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return {
      total: counts.length + novelties.length + mutations.length,
      counts: counts.length,
      novelties: novelties.length,
      mutations: mutations.length,
      entries,
    };
  } catch (err) {
    console.warn('[offline-sync] Error leyendo cola local:', err);
    return { total: 0, counts: 0, novelties: 0, mutations: 0, entries: [] };
  }
}

export async function deletePendingEntry(
  kind: 'count' | 'novelty' | 'mutation',
  id: number
): Promise<void> {
  if (!offlineDb) return;
  if (kind === 'count') {
    await offlineDb.pendingCounts.delete(id);
  } else if (kind === 'novelty') {
    await offlineDb.pendingNovelties.delete(id);
  } else {
    await offlineDb.pendingMutations.delete(id);
  }
  notifyOfflineQueueChanged();
}

export async function saveLocalDraft(key: string, data: unknown): Promise<void> {
  if (!offlineDb) return;
  try {
    await offlineDb.drafts.put({
      key,
      data,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('[offline-draft] No se pudo guardar borrador local:', err);
  }
}

export async function loadLocalDraft<T>(key: string): Promise<{ data: T; updatedAt: string } | null> {
  if (!offlineDb) return null;
  try {
    const row = await offlineDb.drafts.get(key);
    if (!row) return null;
    return { data: row.data as T, updatedAt: row.updatedAt };
  } catch {
    return null;
  }
}

export async function deleteLocalDraft(key: string): Promise<void> {
  if (!offlineDb) return;
  try {
    await offlineDb.drafts.delete(key);
  } catch {}
}

let inFlightSync: Promise<GlobalSyncResult> | null = null;

/**
 * Sincroniza de forma atómica e idempotente toda la cola local de IndexedDB hacia el servidor:
 * 1) Conteos y novedades de sesiones formales (agrupados por sessionId vía syncOfflineBatch).
 * 2) Mutaciones pendientes de Inventario Rápido y Faltantes/Sobrantes en orden FIFO.
 */
export function syncAllOfflineData(): Promise<GlobalSyncResult> {
  if (inFlightSync) {
    return inFlightSync;
  }
  inFlightSync = runGlobalSync().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

async function runGlobalSync(): Promise<GlobalSyncResult> {
  const timestamp = new Date().toISOString();

  if (!offlineDb) {
    return { success: true, syncedTotal: 0, failedTotal: 0, errors: [], timestamp };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      success: false,
      syncedTotal: 0,
      failedTotal: 0,
      skippedOffline: true,
      errors: ['Sin conexión a internet.'],
      timestamp,
    };
  }

  let syncedTotal = 0;
  let failedTotal = 0;
  const errors: string[] = [];

  try {
    // 1. Agrupar pendingCounts y pendingNovelties por sessionId
    const [unSyncedCounts, unSyncedNovelties] = await Promise.all([
      offlineDb.pendingCounts.filter((c) => !c.synced).toArray(),
      offlineDb.pendingNovelties.filter((n) => !n.synced).toArray(),
    ]);

    const sessionIds = new Set<string>();
    unSyncedCounts.forEach((c) => sessionIds.add(c.sessionId));
    unSyncedNovelties.forEach((n) => sessionIds.add(n.sessionId));

    for (const sessionId of sessionIds) {
      const sessionCounts = unSyncedCounts.filter((c) => c.sessionId === sessionId);
      const sessionNovelties = unSyncedNovelties.filter((n) => n.sessionId === sessionId);

      const countPayload: SyncCountPayload[] = sessionCounts.map((c) => ({
        clientUuid: c.clientUuid,
        sessionId: c.sessionId,
        itemId: c.itemId,
        inputQuantity: c.inputQuantity,
        inputUnit: c.inputUnit,
        countedPacks: c.countedPacks,
        countedLoose: c.countedLoose,
        countedQuantity: c.countedQuantity,
        locationScanned: c.locationScanned,
        batchNumber: c.batchNumber ?? null,
        expirationDate: c.expirationDate ?? null,
        imageUrl: c.imageUrl ?? null,
        countedBy: c.countedBy,
        inputMethod: c.inputMethod,
        isRecount: c.isRecount,
        countedAt: c.countedAt,
      }));

      const noveltyPayload: SyncNoveltyPayload[] = sessionNovelties.map((n) => ({
        clientUuid: n.clientUuid,
        sessionId: n.sessionId,
        itemId: n.itemId,
        noveltyType: n.noveltyType,
        quantity: n.quantity,
        batchNumber: n.batchNumber,
        expirationDate: n.expirationDate,
        imageUrl: n.imageUrl ?? null,
        notes: n.notes,
        reportedBy: n.reportedBy,
        createdAt: n.createdAt,
      }));

      try {
        const res = await syncOfflineBatch({
          sessionId,
          counts: countPayload,
          novelties: noveltyPayload,
        });

        if (res.success) {
          for (const c of sessionCounts) {
            if (typeof c.id === 'number') {
              await offlineDb.pendingCounts.update(c.id, { synced: true });
            }
          }
          for (const n of sessionNovelties) {
            if (typeof n.id === 'number') {
              await offlineDb.pendingNovelties.update(n.id, { synced: true });
            }
          }
          syncedTotal += sessionCounts.length + sessionNovelties.length;
        } else {
          failedTotal += sessionCounts.length + sessionNovelties.length;
          errors.push(res.error || `Error sincronizando sesión ${sessionId.slice(0, 8)}`);
        }
      } catch (err) {
        failedTotal += sessionCounts.length + sessionNovelties.length;
        errors.push(err instanceof Error ? err.message : 'Error de red al sincronizar sesión');
      }
    }

    // 2. Procesar mutaciones pendientes (Inventario Rápido y Faltantes/Sobrantes) en orden FIFO
    const unSyncedMutations = await offlineDb.pendingMutations
      .filter((m) => !m.synced)
      .sortBy('createdAt');

    for (const mut of unSyncedMutations) {
      if (typeof mut.id !== 'number') continue;
      try {
        let ok = false;
        let errMsg = 'Error al sincronizar';

        if (mut.type === 'quick_audit') {
          const res = await submitQuickInventoryAudit(mut.payload as QuickInventoryPayload);
          ok = Boolean(res.success);
          if (!ok && res.error) errMsg = res.error;
        } else if (mut.type === 'shortage_add_item') {
          const res = await addShortageSurplusItemAction(
            mut.payload as Parameters<typeof addShortageSurplusItemAction>[0]
          );
          ok = Boolean(res.success);
          if (!ok && res.error) errMsg = res.error;
        } else if (mut.type === 'shortage_revise_item') {
          const res = await reviseShortageSurplusItemAction(
            mut.payload as Parameters<typeof reviseShortageSurplusItemAction>[0]
          );
          ok = Boolean(res.success);
          if (!ok && res.error) errMsg = res.error;
        } else if (mut.type === 'shortage_consolidate_item') {
          const res = await consolidateShortageSurplusItemAction(
            mut.payload as Parameters<typeof consolidateShortageSurplusItemAction>[0]
          );
          ok = Boolean(res.success);
          if (!ok && res.error) errMsg = res.error;
        } else if (mut.type === 'shortage_add_novelty') {
          const res = await addShortageSurplusNoveltyAction(
            mut.payload as Parameters<typeof addShortageSurplusNoveltyAction>[0]
          );
          ok = Boolean(res.success);
          if (!ok && res.error) errMsg = res.error;
        }

        if (ok) {
          await offlineDb.pendingMutations.update(mut.id, {
            synced: true,
            lastError: null,
            attempts: (mut.attempts || 0) + 1,
          });
          syncedTotal += 1;
        } else {
          await offlineDb.pendingMutations.update(mut.id, {
            attempts: (mut.attempts || 0) + 1,
            lastError: errMsg,
          });
          failedTotal += 1;
          errors.push(`${mut.label}: ${errMsg}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error de conexión';
        await offlineDb.pendingMutations.update(mut.id, {
          attempts: (mut.attempts || 0) + 1,
          lastError: msg,
        });
        failedTotal += 1;
        errors.push(`${mut.label}: ${msg}`);
      }
    }
  } finally {
    notifyOfflineQueueChanged();
    if (typeof window !== 'undefined' && syncedTotal > 0) {
      window.dispatchEvent(
        new CustomEvent(OFFLINE_SYNC_COMPLETED_EVENT, {
          detail: { syncedTotal, failedTotal, timestamp },
        })
      );
    }
  }

  return {
    success: failedTotal === 0,
    syncedTotal,
    failedTotal,
    errors,
    timestamp,
  };
}

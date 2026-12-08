'use server';

import { db } from '@/db';
import {
  inventoryDiscrepancies,
  inventoryItems,
  inventorySessions,
} from '@/db/schema';
import { eq, desc, and } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireServerAuth } from '@/lib/auth';
import { loadSessionDetailsInternal } from '@/lib/session-data';
import { logLegalModification } from '@/lib/audit';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';

export interface DiscrepancyRow {
  id: string;
  sessionId: string;
  sessionTitle: string;
  itemId: string;
  sku: string;
  description: string;
  packQuantity: number;
  unitCost: number;
  systemQuantity: number;
  physicalCount: number;
  discrepancy: number;
  costImpact: number;
  status: 'pending' | 'approved' | 'rejected';
  reportedBy: string;
  reportedAt: string;
  resolvedAt: string | null;
  auditorNotes: string | null;
}

export interface SessionOption {
  id: string;
  title: string;
  status: string;
  createdAt: string;
}

export async function listDiscrepanciesAction(
  statusFilter: 'all' | 'pending' | 'approved' | 'rejected' = 'all'
): Promise<{
  success: boolean;
  error?: string;
  discrepancies: DiscrepancyRow[];
  sessions: SessionOption[];
}> {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return { success: false, error: auth.error, discrepancies: [], sessions: [] };
    }
    await ensureSchemaUpToDate();

    const baseQuery = db
      .select({
        id: inventoryDiscrepancies.id,
        sessionId: inventoryDiscrepancies.sessionId,
        sessionTitle: inventorySessions.title,
        itemId: inventoryDiscrepancies.itemId,
        sku: inventoryItems.sku,
        description: inventoryItems.description,
        packQuantity: inventoryItems.packQuantity,
        unitCostCalculated: inventoryItems.unitCostCalculated,
        systemQuantity: inventoryDiscrepancies.systemQuantity,
        physicalCount: inventoryDiscrepancies.physicalCount,
        discrepancy: inventoryDiscrepancies.discrepancy,
        status: inventoryDiscrepancies.status,
        reportedBy: inventoryDiscrepancies.reportedBy,
        reportedAt: inventoryDiscrepancies.reportedAt,
        resolvedAt: inventoryDiscrepancies.resolvedAt,
        auditorNotes: inventoryDiscrepancies.auditorNotes,
      })
      .from(inventoryDiscrepancies)
      .innerJoin(inventoryItems, eq(inventoryDiscrepancies.itemId, inventoryItems.id))
      .innerJoin(inventorySessions, eq(inventoryDiscrepancies.sessionId, inventorySessions.id));

    const rows =
      statusFilter === 'all'
        ? await baseQuery.orderBy(desc(inventoryDiscrepancies.reportedAt)).limit(300)
        : await baseQuery
            .where(eq(inventoryDiscrepancies.status, statusFilter))
            .orderBy(desc(inventoryDiscrepancies.reportedAt))
            .limit(300);

    const sessionsRows = await db
      .select({
        id: inventorySessions.id,
        title: inventorySessions.title,
        status: inventorySessions.status,
        createdAt: inventorySessions.createdAt,
      })
      .from(inventorySessions)
      .orderBy(desc(inventorySessions.createdAt))
      .limit(50);

    const discrepancies: DiscrepancyRow[] = rows.map((r) => {
      const unitCost = Number(r.unitCostCalculated) || 0;
      const diff = Number(r.discrepancy) || 0;
      const normalizedStatus =
        r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending';
      return {
        id: r.id,
        sessionId: r.sessionId,
        sessionTitle: r.sessionTitle,
        itemId: r.itemId,
        sku: r.sku,
        description: r.description,
        packQuantity: r.packQuantity,
        unitCost,
        systemQuantity: Number(r.systemQuantity) || 0,
        physicalCount: Number(r.physicalCount) || 0,
        discrepancy: diff,
        costImpact: Number((diff * unitCost).toFixed(2)),
        status: normalizedStatus,
        reportedBy: r.reportedBy,
        reportedAt: r.reportedAt.toISOString(),
        resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
        auditorNotes: r.auditorNotes,
      };
    });

    const sessions: SessionOption[] = sessionsRows.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
      createdAt: s.createdAt.toISOString(),
    }));

    return { success: true, discrepancies, sessions };
  } catch (err: unknown) {
    console.error('Error al listar discrepancias:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al cargar discrepancias',
      discrepancies: [],
      sessions: [],
    };
  }
}

/**
 * Detecta ítems con faltante o sobrante en una sesión y registra las discrepancias
 * pendientes que aún no existen en `inventory_discrepancies`.
 */
export async function syncSessionDiscrepanciesAction(sessionId: string): Promise<{
  success: boolean;
  createdCount?: number;
  skippedCount?: number;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const details = await loadSessionDetailsInternal(sessionId);
    if (!details.success) {
      return { success: false, error: details.error };
    }

    const discrepantItems = details.data.consolidated.filter(
      (item) => item.status === 'shortage' || item.status === 'surplus'
    );

    if (discrepantItems.length === 0) {
      return { success: true, createdCount: 0, skippedCount: 0 };
    }

    const { createdCount, skippedCount } = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ itemId: inventoryDiscrepancies.itemId })
        .from(inventoryDiscrepancies)
        .where(eq(inventoryDiscrepancies.sessionId, sessionId));

      const existingItemIds = new Set(existing.map((e) => e.itemId));
      const toInsert = discrepantItems
        .filter((item) => !existingItemIds.has(item.id))
        .map((item) => ({
          sessionId,
          itemId: item.id,
          systemQuantity: item.systemStock.toString(),
          physicalCount: item.totalCounted.toString(),
          discrepancy: item.difference.toString(),
          status: 'pending' as const,
          reportedBy: auth.user.fullName || auth.user.username,
          reportedAt: new Date(),
        }));

      const chunkSize = 100;
      for (let i = 0; i < toInsert.length; i += chunkSize) {
        await tx.insert(inventoryDiscrepancies).values(toInsert.slice(i, i + chunkSize));
      }

      return {
        createdCount: toInsert.length,
        skippedCount: discrepantItems.length - toInsert.length,
      };
    });

    revalidatePath('/discrepancias');

    return { success: true, createdCount, skippedCount };
  } catch (err: unknown) {
    console.error('Error al sincronizar discrepancias de sesión:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al detectar discrepancias',
    };
  }
}

export async function resolveDiscrepancyAction(payload: {
  discrepancyId: string;
  decision: 'approved' | 'rejected';
  auditorNotes: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const notes = payload.auditorNotes?.trim() || '';
    if (notes.length < 5) {
      return {
        success: false,
        error: 'Debes ingresar una nota de auditoría (mínimo 5 caracteres) para aprobar o rechazar.',
      };
    }

    const [current] = await db
      .select({
        id: inventoryDiscrepancies.id,
        sessionId: inventoryDiscrepancies.sessionId,
        itemId: inventoryDiscrepancies.itemId,
        status: inventoryDiscrepancies.status,
        discrepancy: inventoryDiscrepancies.discrepancy,
        sku: inventoryItems.sku,
        description: inventoryItems.description,
      })
      .from(inventoryDiscrepancies)
      .innerJoin(inventoryItems, eq(inventoryDiscrepancies.itemId, inventoryItems.id))
      .where(eq(inventoryDiscrepancies.id, payload.discrepancyId))
      .limit(1);

    if (!current) {
      return { success: false, error: 'Discrepancia no encontrada.' };
    }

    const resolvedAt = new Date();
    const auditorSignature = `${auth.user.fullName} (@${auth.user.username})`;

    await db.transaction(async (tx) => {
      await tx
        .update(inventoryDiscrepancies)
        .set({
          status: payload.decision,
          resolvedAt,
          auditorNotes: `${notes} — [${auditorSignature}]`,
        })
        .where(and(eq(inventoryDiscrepancies.id, payload.discrepancyId)));

      // Si se rechaza, marcar el ítem para reconteo; si se aprueba, liberar bandera de reconteo
      await tx
        .update(inventoryItems)
        .set({ requiresRecount: payload.decision === 'rejected' })
        .where(eq(inventoryItems.id, current.itemId));
    });

    await logLegalModification({
      sessionId: current.sessionId,
      userId: auth.user.username,
      userRole: auth.user.role,
      actionType: payload.decision === 'approved' ? 'discrepancy_approved' : 'discrepancy_rejected',
      entityType: 'inventory_discrepancies',
      entityId: current.id,
      itemSku: current.sku,
      itemDescription: current.description,
      previousValue: { status: current.status, discrepancy: current.discrepancy },
      newValue: {
        status: payload.decision,
        resolvedAt: resolvedAt.toISOString(),
        auditorNotes: notes,
        resolvedBy: auditorSignature,
      },
      reason: notes,
    });

    revalidatePath('/discrepancias');
    return { success: true };
  } catch (err: unknown) {
    console.error('Error al resolver discrepancia:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al actualizar discrepancia',
    };
  }
}

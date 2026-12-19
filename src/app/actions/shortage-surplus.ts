'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
  masterProducts,
} from '@/db/schema';
import { eq, desc, ilike, or, and, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireServerAuth } from '@/lib/auth';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import { loadSessionDetailsInternal } from '@/lib/session-data';
import { logLegalModification } from '@/lib/audit';
import { formatStockBreakdown, type ConsolidatedItem, type InventorySummary } from '@/lib/inventory-consolidator';
import {
  computeShortageConsolidation,
  parseEntryDate,
} from '@/lib/shortage-surplus-utils';

const SHORTAGE_SESSION_PREFIX = '[Faltantes/Sobrantes]';

export interface RevisionEntry {
  timestamp: string;
  revisedBy: string;
  previousSystem: number;
  previousPhysical: number;
  previousDiff: number;
  newSystem: number;
  newPhysical: number;
  newDiff: number;
  notes: string;
}

export interface ShortageSurplusItem extends ConsolidatedItem {
  notes: string | null;
  revisions: RevisionEntry[];
  registeredAt: string;
  lastRevisedAt: string | null;
}

export interface ShortageSurplusSessionSummary {
  id: string;
  title: string;
  status: string;
  createdBy: string;
  createdAt: string;
  closedAt: string | null;
  itemsCount: number;
  isShortageTracking: boolean;
}

export interface CatalogSuggestion {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  packQuantity: number;
  boxCost: number;
  unitCostCalculated: number;
  location: string | null;
}

export async function listShortageSurplusSessionsAction(): Promise<{
  success: boolean;
  sessions: ShortageSurplusSessionSummary[];
  error?: string;
}> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, sessions: [], error: auth.error };
    }
    await ensureSchemaUpToDate();

    const rows = await db
      .select({
        id: inventorySessions.id,
        title: inventorySessions.title,
        status: inventorySessions.status,
        createdBy: inventorySessions.createdBy,
        createdAt: inventorySessions.createdAt,
        closedAt: inventorySessions.closedAt,
        itemsCount: sql<number>`count(${inventoryItems.id})::int`,
      })
      .from(inventorySessions)
      .leftJoin(inventoryItems, eq(inventoryItems.sessionId, inventorySessions.id))
      .groupBy(inventorySessions.id)
      .orderBy(desc(inventorySessions.createdAt))
      .limit(50);

    const sessions: ShortageSurplusSessionSummary[] = rows
      .map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        createdBy: r.createdBy,
        createdAt: r.createdAt.toISOString(),
        closedAt: r.closedAt ? r.closedAt.toISOString() : null,
        itemsCount: Number(r.itemsCount) || 0,
        isShortageTracking: r.title.startsWith(SHORTAGE_SESSION_PREFIX),
      }))
      // Priorizar las sesiones persistentes de Faltantes/Sobrantes arriba
      .sort((a, b) => {
        if (a.isShortageTracking !== b.isShortageTracking) {
          return a.isShortageTracking ? -1 : 1;
        }
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

    return { success: true, sessions };
  } catch (err: unknown) {
    console.error('Error al listar sesiones de faltantes/sobrantes:', err);
    return {
      success: false,
      sessions: [],
      error: err instanceof Error ? err.message : 'Error al cargar sesiones',
    };
  }
}

export async function createShortageSurplusSessionAction(payload: {
  title: string;
}): Promise<{
  success: boolean;
  sessionId?: string;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const rawTitle = payload.title?.trim();
    if (!rawTitle) {
      return { success: false, error: 'Ingresa un título para la sesión persistente.' };
    }

    const fullTitle = rawTitle.startsWith(SHORTAGE_SESSION_PREFIX)
      ? rawTitle
      : `${SHORTAGE_SESSION_PREFIX} ${rawTitle}`;

    const effectiveUser = auth.user.fullName || auth.user.username;

    const [created] = await db
      .insert(inventorySessions)
      .values({
        title: fullTitle.slice(0, 150),
        status: 'in_progress',
        createdBy: effectiveUser,
      })
      .returning();

    await logLegalModification({
      sessionId: created.id,
      userId: effectiveUser,
      userRole: auth.user.role,
      actionType: 'shortage_session_created',
      entityType: 'inventory_sessions',
      entityId: created.id,
      previousValue: null,
      newValue: { title: created.title, status: created.status },
      reason: 'Creación de sesión persistente de seguimiento de faltantes y sobrantes',
    });

    revalidatePath('/faltantes-sobrantes');
    revalidatePath('/');

    return { success: true, sessionId: created.id };
  } catch (err: unknown) {
    console.error('Error al crear sesión de faltantes/sobrantes:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al crear sesión',
    };
  }
}

export async function loadShortageSurplusSessionAction(sessionId: string): Promise<{
  success: boolean;
  session?: {
    id: string;
    title: string;
    status: string;
    createdBy: string;
    createdAt: string;
    closedAt: string | null;
    closedHash: string | null;
  };
  items?: ShortageSurplusItem[];
  summary?: InventorySummary;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const details = await loadSessionDetailsInternal(sessionId);
    if (!details.success) {
      return { success: false, error: details.error };
    }

    const rawItemMap = new Map(details.data.items.map((i) => [i.id, i]));

    const items: ShortageSurplusItem[] = details.data.consolidated.map((c) => {
      const raw = rawItemMap.get(c.id);
      const meta = (raw?.rawMetadata && typeof raw.rawMetadata === 'object'
        ? raw.rawMetadata
        : {}) as Record<string, unknown>;
      const revisions = Array.isArray(meta.revisions)
        ? (meta.revisions as RevisionEntry[])
        : [];
      const notes = typeof meta.notes === 'string' ? meta.notes : null;
      const lastRevisedAt = typeof meta.lastRevisedAt === 'string' ? meta.lastRevisedAt : null;
      const registeredAt =
        typeof meta.registeredAt === 'string'
          ? meta.registeredAt
          : raw?.createdAt
          ? raw.createdAt.toISOString()
          : details.data.session.createdAt.toISOString();

      return {
        ...c,
        notes,
        revisions,
        registeredAt,
        lastRevisedAt,
      };
    });

    return {
      success: true,
      session: {
        id: details.data.session.id,
        title: details.data.session.title,
        status: details.data.session.status,
        createdBy: details.data.session.createdBy,
        createdAt: details.data.session.createdAt.toISOString(),
        closedAt: details.data.session.closedAt
          ? details.data.session.closedAt.toISOString()
          : null,
        closedHash: details.data.session.closedHash || null,
      },
      items,
      summary: details.data.summary,
    };
  } catch (err: unknown) {
    console.error('Error al cargar sesión de faltantes/sobrantes:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al cargar sesión',
    };
  }
}

export async function searchCatalogForShortageAction(
  query: string
): Promise<{ success: boolean; results: CatalogSuggestion[] }> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, results: [] };
    }
    const q = query?.trim();
    if (!q || q.length < 2) {
      return { success: true, results: [] };
    }
    await ensureSchemaUpToDate();

    const pattern = `%${q}%`;
    const rows = await db
      .select({
        id: masterProducts.id,
        sku: masterProducts.sku,
        barcode: masterProducts.barcode,
        description: masterProducts.description,
        packQuantity: masterProducts.packQuantity,
        boxCost: masterProducts.boxCost,
        unitCostCalculated: masterProducts.unitCostCalculated,
        location: masterProducts.location,
      })
      .from(masterProducts)
      .where(
        and(
          eq(masterProducts.isActive, true),
          or(
            ilike(masterProducts.description, pattern),
            ilike(masterProducts.sku, pattern),
            ilike(masterProducts.barcode, pattern)
          )
        )
      )
      .limit(10);

    return {
      success: true,
      results: rows.map((r) => ({
        id: r.id,
        sku: r.sku,
        barcode: r.barcode,
        description: r.description,
        packQuantity: Math.max(1, r.packQuantity || 1),
        boxCost: Number(r.boxCost) || 0,
        unitCostCalculated: Number(r.unitCostCalculated) || 0,
        location: r.location,
      })),
    };
  } catch (err) {
    console.error('Error buscando en catálogo maestro:', err);
    return { success: false, results: [] };
  }
}

export async function addShortageSurplusItemAction(payload: {
  sessionId: string;
  sku: string;
  barcode?: string | null;
  description: string;
  packQuantity: number;
  boxCost?: number;
  systemPacks: number;
  systemLoose: number;
  physicalPacks: number;
  physicalLoose: number;
  location?: string | null;
  notes?: string | null;
  registeredAt?: string | null;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'Esta sesión está cerrada y sellada. Crea una nueva sesión o usa otra sesión abierta.' };
    }

    const description = payload.description?.trim();
    if (!description) {
      return { success: false, error: 'Debes ingresar el nombre o descripción del ítem.' };
    }

    const sku = payload.sku?.trim() || `FS-${Date.now().toString().slice(-6)}`;
    const factor = Math.max(1, Math.floor(Number(payload.packQuantity) || 1));
    const sysPacks = Math.max(0, Number(payload.systemPacks) || 0);
    const sysLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.systemLoose) || 0);
    const phyPacks = Math.max(0, Number(payload.physicalPacks) || 0);
    const phyLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.physicalLoose) || 0);

    const systemTotal = Number((sysPacks * factor + sysLoose).toFixed(2));
    const physicalTotal = Number((phyPacks * factor + phyLoose).toFixed(2));
    const diff = Number((physicalTotal - systemTotal).toFixed(2));

    const safeBoxCost = Math.max(0, Number(payload.boxCost) || 0);
    const unitCost = factor > 0 ? safeBoxCost / factor : 0;
    const effectiveUser = auth.user.fullName || auth.user.username;
    const normalizedPhys = formatStockBreakdown(physicalTotal, factor);

    const entryDate = parseEntryDate(payload.registeredAt);
    const entryIso = entryDate.toISOString();

    const insertedItem = await db.transaction(async (tx) => {
      const [item] = await tx
        .insert(inventoryItems)
        .values({
          sessionId: payload.sessionId,
          sku,
          barcode: payload.barcode?.trim() || null,
          description,
          systemStock: systemTotal.toString(),
          packQuantity: factor,
          costBasis: 'pack',
          rawCost: safeBoxCost.toFixed(4),
          unitCostCalculated: unitCost.toFixed(4),
          location: payload.location?.trim() || null,
          requiresRecount: Math.abs(diff) > 0.0001,
          createdAt: entryDate,
          rawMetadata: {
            source: 'shortage_surplus',
            notes: payload.notes?.trim() || null,
            registeredAt: entryIso,
            lastRevisedAt: entryIso,
            revisions: [],
          },
        })
        .returning();

      await tx.insert(inventoryCounts).values({
        sessionId: payload.sessionId,
        itemId: item.id,
        inputQuantity: physicalTotal.toString(),
        inputUnit: 'unit',
        countedPacks: normalizedPhys.packs,
        countedLoose: normalizedPhys.loose.toString(),
        countedQuantity: physicalTotal.toString(),
        locationScanned: payload.location?.trim() || null,
        countedBy: effectiveUser,
        inputMethod: 'manual',
        isRecount: false,
        countedAt: entryDate,
      });

      return item;
    });

    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: auth.user.role,
      actionType: 'shortage_item_added',
      entityType: 'inventory_items',
      entityId: insertedItem.id,
      itemSku: sku,
      itemDescription: description,
      previousValue: null,
      newValue: {
        systemTotal,
        physicalTotal,
        diff,
        notes: payload.notes?.trim() || null,
      },
      reason: payload.notes?.trim() || 'Registro inicial de faltante/sobrante',
    });

    revalidatePath('/faltantes-sobrantes');
    revalidatePath(`/sesion/${payload.sessionId}/reporte`);

    return { success: true };
  } catch (err: unknown) {
    console.error('Error al registrar ítem de faltante/sobrante:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al guardar ítem',
    };
  }
}

export async function reviseShortageSurplusItemAction(payload: {
  sessionId: string;
  itemId: string;
  systemPacks: number;
  systemLoose: number;
  physicalPacks: number;
  physicalLoose: number;
  location?: string | null;
  revisionNotes: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'La sesión está cerrada y sellada. No se permiten modificaciones.' };
    }

    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, payload.itemId), eq(inventoryItems.sessionId, payload.sessionId)))
      .limit(1);

    if (!item) {
      return { success: false, error: 'Ítem no encontrado en esta sesión.' };
    }

    const details = await loadSessionDetailsInternal(payload.sessionId);
    const prevConsolidated = details.success
      ? details.data.consolidated.find((c) => c.id === payload.itemId)
      : undefined;

    const factor = Math.max(1, item.packQuantity || 1);
    const sysPacks = Math.max(0, Number(payload.systemPacks) || 0);
    const sysLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.systemLoose) || 0);
    const phyPacks = Math.max(0, Number(payload.physicalPacks) || 0);
    const phyLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.physicalLoose) || 0);

    const newSystem = Number((sysPacks * factor + sysLoose).toFixed(2));
    const newPhysical = Number((phyPacks * factor + phyLoose).toFixed(2));
    const newDiff = Number((newPhysical - newSystem).toFixed(2));

    const prevSystem = Number(item.systemStock) || 0;
    const prevPhysical = prevConsolidated ? prevConsolidated.totalCounted : 0;
    const prevDiff = Number((prevPhysical - prevSystem).toFixed(2));

    const effectiveUser = auth.user.fullName || auth.user.username;
    const nowIso = new Date().toISOString();
    const noteText =
      payload.revisionNotes?.trim() ||
      (Math.abs(newDiff) < 0.0001
        ? 'Diferencia corregida y conciliada en revisión'
        : 'Revisión de seguimiento actualizada');

    const prevMeta = (item.rawMetadata && typeof item.rawMetadata === 'object'
      ? item.rawMetadata
      : {}) as Record<string, unknown>;
    const prevRevisions = Array.isArray(prevMeta.revisions)
      ? (prevMeta.revisions as RevisionEntry[])
      : [];

    const newRevision: RevisionEntry = {
      timestamp: nowIso,
      revisedBy: effectiveUser,
      previousSystem: prevSystem,
      previousPhysical: prevPhysical,
      previousDiff: prevDiff,
      newSystem,
      newPhysical,
      newDiff,
      notes: noteText,
    };

    const normalizedPhys = formatStockBreakdown(newPhysical, factor);

    await db.transaction(async (tx) => {
      await tx
        .update(inventoryItems)
        .set({
          systemStock: newSystem.toString(),
          location: payload.location !== undefined ? payload.location?.trim() || null : item.location,
          requiresRecount: Math.abs(newDiff) > 0.0001,
          rawMetadata: {
            ...prevMeta,
            source: 'shortage_surplus',
            notes: noteText,
            lastRevisedAt: nowIso,
            revisions: [newRevision, ...prevRevisions].slice(0, 30),
          },
        })
        .where(eq(inventoryItems.id, item.id));

      // Registrar nuevo conteo autorizado (isRecount: true) para reemplazar el valor previo
      // preservando el historial completo de conteos en inventory_counts
      await tx.insert(inventoryCounts).values({
        sessionId: payload.sessionId,
        itemId: item.id,
        inputQuantity: newPhysical.toString(),
        inputUnit: 'unit',
        countedPacks: normalizedPhys.packs,
        countedLoose: normalizedPhys.loose.toString(),
        countedQuantity: newPhysical.toString(),
        locationScanned: payload.location?.trim() || item.location || null,
        countedBy: effectiveUser,
        inputMethod: 'manual',
        isRecount: true,
        recountAuthorizedBy: effectiveUser,
      });
    });

    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: auth.user.role,
      actionType: 'recount_adjustment',
      entityType: 'inventory_items',
      entityId: item.id,
      itemSku: item.sku,
      itemDescription: item.description,
      previousValue: {
        systemStock: prevSystem,
        physicalCount: prevPhysical,
        diff: prevDiff,
      },
      newValue: {
        systemStock: newSystem,
        physicalCount: newPhysical,
        diff: newDiff,
        status: Math.abs(newDiff) < 0.0001 ? 'corrected' : newDiff < 0 ? 'shortage' : 'surplus',
      },
      reason: noteText,
    });

    revalidatePath('/faltantes-sobrantes');
    revalidatePath(`/sesion/${payload.sessionId}/reporte`);

    return { success: true };
  } catch (err: unknown) {
    console.error('Error al revisar/corregir ítem:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al actualizar revisión',
    };
  }
}

export async function deleteShortageSurplusItemAction(payload: {
  sessionId: string;
  itemId: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session || session.status === 'closed') {
      return { success: false, error: 'No se puede eliminar ítems de una sesión cerrada.' };
    }

    await db
      .delete(inventoryItems)
      .where(and(eq(inventoryItems.id, payload.itemId), eq(inventoryItems.sessionId, payload.sessionId)));

    revalidatePath('/faltantes-sobrantes');
    revalidatePath(`/sesion/${payload.sessionId}/reporte`);

    return { success: true };
  } catch (err: unknown) {
    console.error('Error al eliminar ítem:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al eliminar ítem',
    };
  }
}

/**
 * Consolida un ítem duplicado sumando/restando algebraicamente las cantidades ingresadas
 * sobre el registro ya existente en la sesión persistente de Faltantes y Sobrantes.
 */
export async function consolidateShortageSurplusItemAction(payload: {
  sessionId: string;
  itemId: string;
  addSystemPacks: number;
  addSystemLoose: number;
  addPhysicalPacks: number;
  addPhysicalLoose: number;
  location?: string | null;
  notes?: string | null;
  registeredAt?: string | null;
}): Promise<{
  success: boolean;
  combinedDiff?: number;
  resultStatus?: 'shortage' | 'surplus' | 'matched';
  error?: string;
}> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'La sesión está cerrada y sellada. No se permiten modificaciones.' };
    }

    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, payload.itemId), eq(inventoryItems.sessionId, payload.sessionId)))
      .limit(1);

    if (!item) {
      return { success: false, error: 'Ítem no encontrado en esta sesión.' };
    }

    const details = await loadSessionDetailsInternal(payload.sessionId);
    const prevConsolidated = details.success
      ? details.data.consolidated.find((c) => c.id === payload.itemId)
      : undefined;

    const factor = Math.max(1, item.packQuantity || 1);
    const addSysPacks = Math.max(0, Number(payload.addSystemPacks) || 0);
    const addSysLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.addSystemLoose) || 0);
    const addPhyPacks = Math.max(0, Number(payload.addPhysicalPacks) || 0);
    const addPhyLoose = factor <= 1 ? 0 : Math.max(0, Number(payload.addPhysicalLoose) || 0);

    const incomingSystem = Number((addSysPacks * factor + addSysLoose).toFixed(2));
    const incomingPhysical = Number((addPhyPacks * factor + addPhyLoose).toFixed(2));

    const prevSystem = Number(item.systemStock) || 0;
    const prevPhysical = prevConsolidated ? prevConsolidated.totalCounted : 0;

    const calc = computeShortageConsolidation(
      { systemStock: prevSystem, physicalCount: prevPhysical },
      { systemTotal: incomingSystem, physicalTotal: incomingPhysical }
    );

    const effectiveUser = auth.user.fullName || auth.user.username;
    const entryDate = parseEntryDate(payload.registeredAt);
    const entryIso = entryDate.toISOString();

    const effectLabel =
      calc.effect === 'reconciled'
        ? 'Consolidación duplicado: diferencia compensada a 0'
        : calc.effect === 'reduced'
        ? 'Consolidación duplicado: resta/compensa diferencia previa'
        : calc.effect === 'increased'
        ? 'Consolidación duplicado: suma a la diferencia previa'
        : calc.effect === 'flipped'
        ? 'Consolidación duplicado: invierte signo de diferencia'
        : 'Consolidación duplicado registrada';

    const noteText = payload.notes?.trim()
      ? `${effectLabel} — ${payload.notes.trim()}`
      : effectLabel;

    const prevMeta = (item.rawMetadata && typeof item.rawMetadata === 'object'
      ? item.rawMetadata
      : {}) as Record<string, unknown>;
    const prevRevisions = Array.isArray(prevMeta.revisions)
      ? (prevMeta.revisions as RevisionEntry[])
      : [];

    const newRevision: RevisionEntry = {
      timestamp: entryIso,
      revisedBy: effectiveUser,
      previousSystem: calc.previousSystem,
      previousPhysical: calc.previousPhysical,
      previousDiff: calc.previousDiff,
      newSystem: calc.combinedSystem,
      newPhysical: calc.combinedPhysical,
      newDiff: calc.combinedDiff,
      notes: noteText,
    };

    const normalizedPhys = formatStockBreakdown(calc.combinedPhysical, factor);
    const resolvedLocation = payload.location?.trim() || item.location || null;

    await db.transaction(async (tx) => {
      await tx
        .update(inventoryItems)
        .set({
          systemStock: calc.combinedSystem.toString(),
          location: resolvedLocation,
          requiresRecount: Math.abs(calc.combinedDiff) > 0.0001,
          rawMetadata: {
            ...prevMeta,
            source: 'shortage_surplus',
            registeredAt:
              typeof prevMeta.registeredAt === 'string'
                ? prevMeta.registeredAt
                : item.createdAt.toISOString(),
            notes: noteText,
            lastRevisedAt: entryIso,
            revisions: [newRevision, ...prevRevisions].slice(0, 30),
          },
        })
        .where(and(eq(inventoryItems.id, item.id), eq(inventoryItems.sessionId, payload.sessionId)));

      await tx.insert(inventoryCounts).values({
        sessionId: payload.sessionId,
        itemId: item.id,
        inputQuantity: calc.combinedPhysical.toString(),
        inputUnit: 'unit',
        countedPacks: normalizedPhys.packs,
        countedLoose: normalizedPhys.loose.toString(),
        countedQuantity: calc.combinedPhysical.toString(),
        locationScanned: resolvedLocation,
        countedBy: effectiveUser,
        inputMethod: 'manual',
        isRecount: true,
        recountAuthorizedBy: effectiveUser,
        countedAt: entryDate,
      });
    });

    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: auth.user.role,
      actionType: 'recount_adjustment',
      entityType: 'inventory_items',
      entityId: item.id,
      itemSku: item.sku,
      itemDescription: item.description,
      previousValue: {
        systemStock: calc.previousSystem,
        physicalCount: calc.previousPhysical,
        diff: calc.previousDiff,
      },
      newValue: {
        systemStock: calc.combinedSystem,
        physicalCount: calc.combinedPhysical,
        diff: calc.combinedDiff,
        incomingSystem,
        incomingPhysical,
        incomingDiff: calc.incomingDiff,
        effect: calc.effect,
      },
      reason: noteText,
    });

    revalidatePath('/faltantes-sobrantes');
    revalidatePath(`/sesion/${payload.sessionId}/reporte`);

    return {
      success: true,
      combinedDiff: calc.combinedDiff,
      resultStatus: calc.resultStatus,
    };
  } catch (err: unknown) {
    console.error('Error al consolidar ítem duplicado:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al consolidar ítem duplicado',
    };
  }
}

/**
 * Registra una novedad vinculada a un ítem ya existente dentro de la sesión
 * (opción "Añadir como novedad" del diálogo de duplicados).
 */
export async function addShortageSurplusNoveltyAction(payload: {
  sessionId: string;
  itemId: string;
  noveltyType: string;
  quantity: number;
  batchNumber?: string | null;
  expirationDate?: string | null;
  notes?: string | null;
  registeredAt?: string | null;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'La sesión está cerrada y sellada. No se permiten novedades nuevas.' };
    }

    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, payload.itemId), eq(inventoryItems.sessionId, payload.sessionId)))
      .limit(1);

    if (!item) {
      return { success: false, error: 'Ítem no encontrado en esta sesión.' };
    }

    const safeQty = Math.max(0.01, Number(payload.quantity) || 1);
    const effectiveUser = auth.user.fullName || auth.user.username;
    const entryDate = parseEntryDate(payload.registeredAt);
    const cleanType = payload.noveltyType?.trim() || 'novedad_fisica';
    const cleanNotes = payload.notes?.trim() || 'Novedad añadida desde Faltantes/Sobrantes';

    const [inserted] = await db
      .insert(inventoryNovelties)
      .values({
        sessionId: payload.sessionId,
        itemId: item.id,
        noveltyType: cleanType,
        quantity: safeQty.toString(),
        batchNumber: payload.batchNumber?.trim() || null,
        expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : null,
        notes: cleanNotes,
        reportedBy: effectiveUser,
        createdAt: entryDate,
      })
      .returning();

    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: auth.user.role,
      actionType: 'novelty_reported',
      entityType: 'inventory_novelties',
      entityId: inserted.id,
      itemSku: item.sku,
      itemDescription: item.description,
      previousValue: null,
      newValue: {
        noveltyType: cleanType,
        quantity: safeQty,
        notes: cleanNotes,
        registeredAt: entryDate.toISOString(),
      },
      reason: `Novedad sobre ítem existente (${cleanType}): ${cleanNotes}`,
    });

    revalidatePath('/faltantes-sobrantes');
    revalidatePath(`/sesion/${payload.sessionId}/reporte`);

    return { success: true };
  } catch (err: unknown) {
    console.error('Error al registrar novedad sobre ítem duplicado:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al registrar novedad',
    };
  }
}

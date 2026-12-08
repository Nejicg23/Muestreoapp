'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
} from '@/db/schema';
import { eq, desc } from 'drizzle-orm';
import { getCurrentUser } from '@/lib/auth';
import { logLegalModification } from '@/lib/audit';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';

export interface DuplicateSessionResult {
  success: boolean;
  newSessionId?: string;
  error?: string;
  itemsDuplicated?: number;
  countsDuplicated?: number;
  noveltiesDuplicated?: number;
}

/**
 * Duplica una sesión de inventario completa:
 * - Crea una nueva sesión basada en la original (estado: in_progress)
 * - Copia todos los ítems (con nuevos IDs, mapeados)
 * - Copia todos los conteos físicos asociados a esos ítems (referenciando nuevos IDs)
 * - Copia todas las novedades de la sesión
 * - Registra el evento en la bitácora legal de modificaciones
 *
 * Esta operación es útil para:
 * - Crear un nuevo ciclo de conteo basado en una sesión anterior (inventario cíclico)
 * - Probar ajustes sin modificar la sesión original sellada
 * - Reutilizar un catálogo de productos ya cargado
 */
export async function duplicateSession(
  sourceSessionId: string,
  newTitle?: string
): Promise<DuplicateSessionResult> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return {
        success: false,
        error: 'Usuario no autenticado. Debes iniciar sesión para duplicar una sesión.',
      };
    }
    await ensureSchemaUpToDate();

    // 1. Obtener sesión original
    const [sourceSession] = await db
      .select()
      .from(inventorySessions)
      .where(eq(inventorySessions.id, sourceSessionId));

    if (!sourceSession) {
      return { success: false, error: 'La sesión original no existe.' };
    }

    // 2. Obtener ítems de la sesión original
    const sourceItems = await db
      .select()
      .from(inventoryItems)
      .where(eq(inventoryItems.sessionId, sourceSessionId))
      .orderBy(inventoryItems.sku);

    if (sourceItems.length === 0) {
      return {
        success: false,
        error: 'La sesión original no tiene ítems para duplicar.',
      };
    }

    // 3. Obtener conteos y novedades de la sesión original
    const sourceCounts = await db
      .select()
      .from(inventoryCounts)
      .where(eq(inventoryCounts.sessionId, sourceSessionId))
      .orderBy(desc(inventoryCounts.countedAt));

    const sourceNovelties = await db
      .select()
      .from(inventoryNovelties)
      .where(eq(inventoryNovelties.sessionId, sourceSessionId))
      .orderBy(desc(inventoryNovelties.createdAt));

    // 4-7. Crear nueva sesión y copiar ítems, conteos y novedades por lotes dentro de una transacción atómica
    const title =
      newTitle?.trim() ||
      `Copia de ${sourceSession.title} - ${new Date().toLocaleDateString('es-ES')}`;

    const { newSession, itemsInserted, countsInserted, noveltiesInserted } = await db.transaction(async (tx) => {
      const [createdSession] = await tx
        .insert(inventorySessions)
        .values({
          title,
          status: 'in_progress',
          createdBy: user.fullName || user.username,
          createdAt: new Date(),
        })
        .returning();

      const itemIdMap = new Map<string, string>();
      const chunkSize = 100;
      let totalItems = 0;

      for (let i = 0; i < sourceItems.length; i += chunkSize) {
        const chunk = sourceItems.slice(i, i + chunkSize);
        const itemsToInsert = chunk.map((item) => ({
          sessionId: createdSession.id,
          sku: item.sku,
          barcode: item.barcode,
          description: item.description,
          systemStock: item.systemStock,
          packQuantity: item.packQuantity,
          costBasis: item.costBasis,
          rawCost: item.rawCost,
          unitCostCalculated: item.unitCostCalculated,
          location: item.location,
          batchNumber: item.batchNumber,
          expirationDate: item.expirationDate,
          imageUrl: item.imageUrl,
          rawMetadata: item.rawMetadata,
          requiresRecount: false,
          createdAt: new Date(),
        }));

        const inserted = await tx
          .insert(inventoryItems)
          .values(itemsToInsert)
          .returning({ id: inventoryItems.id });

        for (const [index, insertedItem] of inserted.entries()) {
          itemIdMap.set(chunk[index].id, insertedItem.id);
          totalItems++;
        }
      }

      // Copiar conteos físicos en lotes preservando metadatos y autoría originales
      const countRows = sourceCounts
        .map((c) => {
          const newItemId = itemIdMap.get(c.itemId);
          if (!newItemId) return null;
          return {
            sessionId: createdSession.id,
            itemId: newItemId,
            inputQuantity: c.inputQuantity,
            inputUnit: c.inputUnit,
            countedPacks: c.countedPacks,
            countedLoose: c.countedLoose,
            countedQuantity: c.countedQuantity,
            locationScanned: c.locationScanned,
            batchNumber: c.batchNumber,
            expirationDate: c.expirationDate,
            imageUrl: c.imageUrl,
            countedBy: c.countedBy,
            inputMethod: c.inputMethod,
            isRecount: c.isRecount,
            recountAuthorizedBy: c.recountAuthorizedBy,
            clientUuid: null,
            countedAt: c.countedAt,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      for (let i = 0; i < countRows.length; i += chunkSize) {
        await tx.insert(inventoryCounts).values(countRows.slice(i, i + chunkSize));
      }

      // Copiar novedades en lotes preservando autoría y fechas originales
      const noveltyRows = sourceNovelties
        .map((n) => {
          const newItemId = n.itemId ? itemIdMap.get(n.itemId) ?? null : null;
          if (n.itemId && !newItemId) return null;
          return {
            sessionId: createdSession.id,
            itemId: newItemId,
            noveltyType: n.noveltyType,
            quantity: n.quantity,
            batchNumber: n.batchNumber,
            expirationDate: n.expirationDate,
            imageUrl: n.imageUrl,
            notes: n.notes,
            reportedBy: n.reportedBy,
            clientUuid: null,
            createdAt: n.createdAt,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      for (let i = 0; i < noveltyRows.length; i += chunkSize) {
        await tx.insert(inventoryNovelties).values(noveltyRows.slice(i, i + chunkSize));
      }

      return {
        newSession: createdSession,
        itemsInserted: totalItems,
        countsInserted: countRows.length,
        noveltiesInserted: noveltyRows.length,
      };
    });

    // 8. Registrar en bitácora legal
    await logLegalModification({
      sessionId: newSession.id,
      userId: user.username,
      userRole: user.role,
      actionType: 'session_duplicated',
      entityType: 'inventory_sessions',
      entityId: newSession.id,
      previousValue: {
        sourceSessionId,
        sourceTitle: sourceSession.title,
        sourceCreatedAt: sourceSession.createdAt,
      },
      newValue: {
        duplicatedFrom: sourceSessionId,
        duplicatedAt: new Date().toISOString(),
        itemsCount: itemsInserted,
        countsCount: countsInserted,
        noveltiesCount: noveltiesInserted,
      },
      reason: `Sesión duplicada desde "${sourceSession.title}" (${sourceSessionId})`,
    });

    return {
      success: true,
      newSessionId: newSession.id,
      itemsDuplicated: itemsInserted,
      countsDuplicated: countsInserted,
      noveltiesDuplicated: noveltiesInserted,
    };
  } catch (error: unknown) {
    console.error('Error al duplicar sesión de inventario:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error inesperado al duplicar la sesión.',
    };
  }
}

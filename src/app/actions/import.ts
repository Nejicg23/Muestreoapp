'use server';

import { db } from '@/db';
import { inventorySessions, inventoryItems } from '@/db/schema';
import { getCurrentUser } from '@/lib/auth';
import { eq } from 'drizzle-orm';

export interface ImportItemInput {
  sku: string;
  internalCode?: string;
  barcode?: string;
  description: string;
  systemStock: number;
  packQuantity: number;
  boxCost?: number;
  unitCostCalculated?: number;
  location?: string;
  rawMetadata?: Record<string, unknown>;
}

export async function importInventoryItems(payload: {
  sessionId?: string;
  createNewSession?: boolean;
  newSessionTitle?: string;
  createdBy?: string;
  sessionType?: 'formal' | 'quick';
  items: ImportItemInput[];
}) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser) {
      return { success: false, error: 'Acceso denegado. Debes iniciar sesión para importar datos.' };
    }

    if (!payload.items || payload.items.length === 0) {
      return { success: false, error: 'No hay artículos para importar.' };
    }

    // Ejecutar creación de sesión e inserción de artículos dentro de una transacción atómica
    const { targetSessionId, insertedCount } = await db.transaction(async (tx) => {
      let resolvedSessionId = payload.sessionId;

      if (payload.createNewSession || !resolvedSessionId) {
        const title = (payload.newSessionTitle || 'Inventario Importado').trim();
        const creator = currentUser.fullName || currentUser.username;

        const [newSession] = await tx
          .insert(inventorySessions)
          .values({
            title,
            createdBy: creator,
            status: 'in_progress',
          })
          .returning();

        resolvedSessionId = newSession.id;
      }

      if (!resolvedSessionId) {
        throw new Error('No se especificó la sesión de inventario.');
      }

      if (!payload.createNewSession && payload.sessionId) {
        const [existingSession] = await tx
          .select({ id: inventorySessions.id, status: inventorySessions.status })
          .from(inventorySessions)
          .where(eq(inventorySessions.id, resolvedSessionId))
          .limit(1);

        if (!existingSession) {
          throw new Error('La sesión de inventario destino no existe.');
        }
        if (existingSession.status === 'closed') {
          throw new Error('No se pueden importar artículos a una sesión cerrada y sellada.');
        }
      }

      const itemsToInsert = payload.items.map((item) => {
        const safeFactor = Math.max(1, item.packQuantity || 1);
        const boxCostNum = Math.max(0, Number(item.boxCost) || 0);
        const fractionCost =
          item.unitCostCalculated !== undefined && item.unitCostCalculated > 0
            ? item.unitCostCalculated
            : boxCostNum > 0
            ? boxCostNum / safeFactor
            : 0;

        const internalCode = item.internalCode?.trim() || item.sku.trim();
        const barcodeVal = item.barcode?.trim() || internalCode;

        return {
          sessionId: resolvedSessionId!,
          sku: item.sku.trim(),
          barcode: barcodeVal,
          description: item.description.trim(),
          systemStock: item.systemStock.toString(),
          packQuantity: safeFactor,
          costBasis: 'pack' as const,
          rawCost: boxCostNum.toFixed(4),
          unitCostCalculated: fractionCost.toFixed(4),
          location: item.location || 'Bodega Principal',
          rawMetadata: {
            ...(item.rawMetadata || {}),
            codId: internalCode,
            internalCode,
            barcode: barcodeVal,
            sku: item.sku.trim(),
          },
          requiresRecount: false,
        };
      });

      const chunkSize = 100;
      let countInserted = 0;

      for (let i = 0; i < itemsToInsert.length; i += chunkSize) {
        const chunk = itemsToInsert.slice(i, i + chunkSize);
        await tx.insert(inventoryItems).values(chunk);
        countInserted += chunk.length;
      }

      return { targetSessionId: resolvedSessionId, insertedCount: countInserted };
    });

    return {
      success: true,
      sessionId: targetSessionId,
      insertedCount,
    };
  } catch (error: unknown) {
    console.error('Error al importar artículos en lote:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error al guardar artículos',
    };
  }
}

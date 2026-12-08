'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
} from '@/db/schema';
import { eq, desc, sql } from 'drizzle-orm';
import { logLegalModification } from '@/lib/audit';
import { requireServerAuth, generatePublicReportToken } from '@/lib/auth';
import { persistEvidenceImage } from '@/lib/media-storage';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import crypto from 'crypto';

export interface QuickCountItemInput {
  originalItemId: string;
  sku: string;
  barcode: string | null;
  internalCode?: string | null;
  description: string;
  packQuantity: number;
  unitCost: number;
  boxCost?: number;
  location?: string | null;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
  // Stock que el usuario divisa en su sistema externo (ERP / POS / WMS)
  externalPacks: number;
  externalLoose: number;
  // Conteo físico real verificado en estantería
  countedPacks: number;
  countedLoose: number;
  // Novedad opcional
  hasNovelty?: boolean;
  noveltyType?: string;
  noveltyNotes?: string;
}

export interface QuickInventoryPayload {
  sourceSessionId?: string;
  auditTitle?: string;
  auditDate?: string;
  operatorName: string;
  reason?: string;
  items: QuickCountItemInput[];
}

export async function getExistingSessionsForQuickAudit() {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error, sessions: [] };
    }

    const sessions = await db
      .select({
        id: inventorySessions.id,
        title: inventorySessions.title,
        status: inventorySessions.status,
        createdAt: inventorySessions.createdAt,
      })
      .from(inventorySessions)
      .orderBy(desc(inventorySessions.createdAt));

    return { success: true, sessions };
  } catch (err: any) {
    return { success: false, error: err.message, sessions: [] };
  }
}

export async function getItemsBySession(sessionId: string) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error, items: [] };
    }

    const items = await db
      .select({
        id: inventoryItems.id,
        sessionId: inventoryItems.sessionId,
        sku: inventoryItems.sku,
        barcode: inventoryItems.barcode,
        description: inventoryItems.description,
        systemStock: inventoryItems.systemStock,
        packQuantity: inventoryItems.packQuantity,
        rawCost: inventoryItems.rawCost,
        unitCostCalculated: inventoryItems.unitCostCalculated,
        location: inventoryItems.location,
        rawMetadata: inventoryItems.rawMetadata,
      })
      .from(inventoryItems)
      .where(eq(inventoryItems.sessionId, sessionId))
      .orderBy(inventoryItems.description);

    return { success: true, items };
  } catch (err: any) {
    return { success: false, error: err.message, items: [] };
  }
}

// Procesa y asienta formalmente el Inventario Rápido con Trazabilidad Legal
export async function submitQuickInventoryAudit(payload: QuickInventoryPayload) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();
    const user = auth.user;
    const effectiveUser = user.fullName || user.username;
    const effectiveRole = user.role;

    // Verificar si la sesión origen está abierta antes de permitir actualizar ítems de referencia
    let canUpdateSourceSession = false;
    if (payload.sourceSessionId) {
      const [sourceSession] = await db
        .select({ status: inventorySessions.status })
        .from(inventorySessions)
        .where(eq(inventorySessions.id, payload.sourceSessionId))
        .limit(1);
      canUpdateSourceSession = !!sourceSession && sourceSession.status !== 'closed';
    }

    if (!payload.items || payload.items.length === 0) {
      return { success: false, error: 'Debes seleccionar al menos un ítem para realizar el inventario rápido.' };
    }

    const sessionTitle =
      payload.auditTitle?.trim() ||
      `Inventario Rápido - ${new Date().toLocaleDateString('es-ES')} (${payload.items.length} ítems)`;

    const auditCreatedAt = payload.auditDate ? new Date(payload.auditDate) : new Date();

    let totalTheoreticalFractions = 0;
    let totalPhysicalFractions = 0;
    let totalSurplusFractions = 0;
    let totalShortageFractions = 0;
    let matchedCount = 0;

    const auditSummaryItems: Array<{
      sku: string;
      description: string;
      factor: number;
      externalStockDeclared: string;
      physicalCounted: string;
      diffFractions: number;
      isMatched: boolean;
    }> = [];

    // Persistir fotografías en Supabase Storage (con fallback Base64) antes de abrir la transacción SQL
    const persistedImages = await Promise.all(
      payload.items.map((itemInput) =>
        persistEvidenceImage(itemInput.imageUrl, 'counts', itemInput.sku || itemInput.originalItemId)
      )
    );

    // Precalcular métricas y preparar filas para inserción atómica por lotes
    const prepared = payload.items.map((itemInput, idx) => {
      const factor = Math.max(1, itemInput.packQuantity || 1);
      const resolvedImageUrl = persistedImages[idx];
      const theoreticalFractions = (itemInput.externalPacks * factor) + itemInput.externalLoose;
      const physicalFractions = (itemInput.countedPacks * factor) + itemInput.countedLoose;
      const diff = physicalFractions - theoreticalFractions;

      totalTheoreticalFractions += theoreticalFractions;
      totalPhysicalFractions += physicalFractions;

      if (diff === 0) {
        matchedCount++;
      } else if (diff > 0) {
        totalSurplusFractions += diff;
      } else {
        totalShortageFractions += Math.abs(diff);
      }

      const rawCostVal = itemInput.boxCost !== undefined && itemInput.boxCost > 0
        ? itemInput.boxCost.toString()
        : ((itemInput.unitCost || 0) * factor).toString();
      const unitCostVal = itemInput.unitCost > 0
        ? itemInput.unitCost.toString()
        : (itemInput.boxCost ? (itemInput.boxCost / factor).toFixed(4) : '0');

      auditSummaryItems.push({
        sku: itemInput.sku,
        description: itemInput.description,
        factor,
        externalStockDeclared: `${itemInput.externalPacks} u ${itemInput.externalLoose} f (${theoreticalFractions} fracc.)`,
        physicalCounted: `${itemInput.countedPacks} u ${itemInput.countedLoose} f (${physicalFractions} fracc.)`,
        diffFractions: diff,
        isMatched: diff === 0,
      });

      return {
        itemInput,
        factor,
        theoreticalFractions,
        physicalFractions,
        diff,
        rawCostVal,
        unitCostVal,
        resolvedImageUrl,
        expDate: itemInput.expirationDate ? new Date(itemInput.expirationDate) : null,
      };
    });

    // Ejecutar toda la auditoría rápida dentro de una sola transacción SQL con inserciones por lotes
    const { newSession, closedHash } = await db.transaction(async (tx) => {
      const [createdSession] = await tx
        .insert(inventorySessions)
        .values({
          title: sessionTitle,
          status: 'closed',
          createdBy: effectiveUser,
          createdAt: auditCreatedAt,
        })
        .returning();

      const chunkSize = 100;
      const createdItemIds: string[] = [];

      const itemRows = prepared.map((p) => ({
        sessionId: createdSession.id,
        sku: p.itemInput.sku,
        barcode: p.itemInput.barcode || null,
        description: p.itemInput.description,
        systemStock: p.theoreticalFractions.toString(),
        packQuantity: p.factor,
        costBasis: 'unit',
        rawCost: p.rawCostVal,
        unitCostCalculated: p.unitCostVal,
        location: p.itemInput.location || null,
        batchNumber: p.itemInput.batchNumber || null,
        expirationDate: p.expDate,
        imageUrl: p.resolvedImageUrl,
        requiresRecount: p.diff !== 0,
      }));

      for (let i = 0; i < itemRows.length; i += chunkSize) {
        const inserted = await tx
          .insert(inventoryItems)
          .values(itemRows.slice(i, i + chunkSize))
          .returning({ id: inventoryItems.id });
        for (const row of inserted) {
          createdItemIds.push(row.id);
        }
      }

      const countRows = prepared.map((p, idx) => ({
        sessionId: createdSession.id,
        itemId: createdItemIds[idx],
        inputQuantity: p.physicalFractions.toString(),
        inputUnit: 'unit',
        countedPacks: p.itemInput.countedPacks,
        countedLoose: p.itemInput.countedLoose.toString(),
        countedQuantity: p.physicalFractions.toString(),
        locationScanned: p.itemInput.location || null,
        batchNumber: p.itemInput.batchNumber || null,
        expirationDate: p.expDate,
        imageUrl: p.resolvedImageUrl,
        countedBy: effectiveUser,
        inputMethod: 'manual',
        isRecount: false,
      }));

      for (let i = 0; i < countRows.length; i += chunkSize) {
        await tx.insert(inventoryCounts).values(countRows.slice(i, i + chunkSize));
      }

      const noveltyRows = prepared
        .map((p, idx) => {
          if (!p.itemInput.hasNovelty) return null;
          const totalFractions = (p.itemInput.countedPacks * p.factor) + (p.itemInput.countedLoose || 0);
          return {
            sessionId: createdSession.id,
            itemId: createdItemIds[idx],
            noveltyType: p.itemInput.noveltyType || 'novedad_fisica',
            quantity: (totalFractions > 0 ? totalFractions : 1).toString(),
            batchNumber: p.itemInput.batchNumber || null,
            expirationDate: p.expDate,
            imageUrl: p.resolvedImageUrl,
            notes: p.itemInput.noveltyNotes || 'Reporte de novedad física',
            reportedBy: effectiveUser,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      for (let i = 0; i < noveltyRows.length; i += chunkSize) {
        await tx.insert(inventoryNovelties).values(noveltyRows.slice(i, i + chunkSize));
      }

      // Actualizar ítems originales SOLO si la sesión origen sigue abierta
      if (canUpdateSourceSession) {
        for (const p of prepared) {
          if (
            p.itemInput.originalItemId &&
            (Number(p.unitCostVal) > 0 || p.itemInput.batchNumber || p.itemInput.expirationDate || p.resolvedImageUrl)
          ) {
            await tx
              .update(inventoryItems)
              .set({
                rawCost: Number(p.rawCostVal) > 0 ? p.rawCostVal : undefined,
                unitCostCalculated: Number(p.unitCostVal) > 0 ? p.unitCostVal : undefined,
                batchNumber: p.itemInput.batchNumber || undefined,
                expirationDate: p.expDate || undefined,
                imageUrl: p.resolvedImageUrl || undefined,
              })
              .where(eq(inventoryItems.id, p.itemInput.originalItemId));
          }
        }
      }

      // Generar Sello Criptográfico SHA-256 de Cierre sobre el resumen determinístico completo
      const closedAt = new Date();
      const hashData = JSON.stringify({
        sessionId: createdSession.id,
        operator: effectiveUser,
        role: effectiveRole,
        itemsCount: payload.items.length,
        theoreticalTotal: totalTheoreticalFractions,
        physicalTotal: totalPhysicalFractions,
        totalSurplusFractions,
        totalShortageFractions,
        itemsSummary: auditSummaryItems,
        timestamp: closedAt.toISOString(),
      });
      const hash = crypto.createHash('sha256').update(hashData).digest('hex');

      await tx
        .update(inventorySessions)
        .set({
          closedAt,
          closedHash: hash,
        })
        .where(eq(inventorySessions.id, createdSession.id));

      return { newSession: createdSession, closedHash: hash };
    });

    // Asentar en la Bitácora Legal de Modificaciones
    await logLegalModification({
      sessionId: newSession.id,
      userId: effectiveUser,
      userRole: effectiveRole,
      actionType: 'recount_adjustment',
      entityType: 'inventory_sessions',
      entityId: newSession.id,
      previousValue: null,
      newValue: {
        totalItems: payload.items.length,
        totalTheoreticalFractions,
        totalPhysicalFractions,
        matchedCount,
        discrepantCount: payload.items.length - matchedCount,
        closedHash,
        itemsSummary: auditSummaryItems,
      },
      reason: payload.reason?.trim() || 'Inventario Rápido Móvil / Muestreo Cíclico Formal',
    });

    const shareToken = generatePublicReportToken(newSession.id);

    return {
      success: true,
      sessionId: newSession.id,
      shareToken,
      closedHash,
      summary: {
        totalItems: payload.items.length,
        matchedCount,
        discrepantCount: payload.items.length - matchedCount,
        totalTheoreticalFractions,
        totalPhysicalFractions,
        accuracyPercentage: Math.round((matchedCount / payload.items.length) * 100),
      },
    };
  } catch (error: any) {
    console.error('Error al procesar inventario rápido:', error);
    return { success: false, error: error.message || 'Error en auditoría rápida' };
  }
}

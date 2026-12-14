'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
} from '@/db/schema';
import { eq, desc, sql, and } from 'drizzle-orm';
import { logLegalModification } from '@/lib/audit';
import { requireServerAuth, generatePublicReportToken } from '@/lib/auth';
import { persistEvidenceImage } from '@/lib/media-storage';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import {
  consolidateQuickCountItems,
  QuickLocationEntry,
  QuickNoveltyEntry,
} from '@/lib/inventory-consolidator';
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
  // Entradas individuales cuando el operador consolida múltiples locaciones o novedades
  locationEntries?: QuickLocationEntry[];
  noveltyEntries?: QuickNoveltyEntry[];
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

    // Consolidar automáticamente ítems duplicados (mismo SKU/ID contados en distintas locaciones o con múltiples novedades)
    const consolidatedInputs = consolidateQuickCountItems(payload.items);

    const sessionTitle =
      payload.auditTitle?.trim() ||
      `Inventario Rápido - ${new Date().toLocaleDateString('es-ES')} (${consolidatedInputs.length} ítems)`;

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
      locationsCount: number;
      noveltyBreakdown?: Array<{ noveltyType: string; label: string; totalQuantity: number; formatted: string }>;
    }> = [];

    // Persistir fotografías (principal + entradas por ubicación + entradas de novedad) en Supabase Storage
    const persistedImages = await Promise.all(
      consolidatedInputs.map(async (itemInput) => {
        const mainImg = await persistEvidenceImage(
          itemInput.imageUrl,
          'counts',
          itemInput.sku || itemInput.originalItemId
        );
        const locationImgs = await Promise.all(
          itemInput.locationEntries.map((loc, locIdx) =>
            persistEvidenceImage(
              loc.imageUrl,
              'counts',
              `${itemInput.sku || itemInput.originalItemId}-loc-${locIdx}`
            )
          )
        );
        const noveltyImgs = await Promise.all(
          itemInput.noveltyEntries.map((nov, novIdx) =>
            persistEvidenceImage(
              nov.imageUrl,
              'novelties',
              `${itemInput.sku || itemInput.originalItemId}-nov-${novIdx}`
            )
          )
        );
        return { mainImg, locationImgs, noveltyImgs };
      })
    );

    // Precalcular métricas y preparar filas para inserción atómica por lotes
    const prepared = consolidatedInputs.map((itemInput, idx) => {
      const factor = Math.max(1, itemInput.packQuantity || 1);
      const { mainImg, locationImgs, noveltyImgs } = persistedImages[idx];
      const resolvedImageUrl = mainImg || locationImgs.find(Boolean) || noveltyImgs.find(Boolean) || null;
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
        locationsCount: itemInput.locationEntries.length,
        noveltyBreakdown: itemInput.noveltyBreakdown.length > 0
          ? itemInput.noveltyBreakdown.map((b) => ({
              noveltyType: b.noveltyType,
              label: b.label,
              totalQuantity: b.totalQuantity,
              formatted: b.formatted,
            }))
          : undefined,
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
        locationImgs,
        noveltyImgs,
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

      // Insertar un registro en inventory_counts por cada ubicación/entrada consolidada
      // para preservar trazabilidad completa por ubicación en reportes y auditoría
      const countRows: Array<typeof inventoryCounts.$inferInsert> = [];
      prepared.forEach((p, idx) => {
        const itemId = createdItemIds[idx];
        if (p.itemInput.locationEntries.length > 0) {
          p.itemInput.locationEntries.forEach((locEntry, locIdx) => {
            countRows.push({
              sessionId: createdSession.id,
              itemId,
              inputQuantity: locEntry.totalFractions.toString(),
              inputUnit: 'unit',
              countedPacks: locEntry.countedPacks,
              countedLoose: locEntry.countedLoose.toString(),
              countedQuantity: locEntry.totalFractions.toString(),
              locationScanned: locEntry.location || p.itemInput.location || null,
              batchNumber: locEntry.batchNumber || p.itemInput.batchNumber || null,
              expirationDate: locEntry.expirationDate ? new Date(locEntry.expirationDate) : p.expDate,
              imageUrl: p.locationImgs[locIdx] || p.resolvedImageUrl,
              countedBy: effectiveUser,
              inputMethod: 'manual',
              isRecount: false,
            });
          });
        } else {
          countRows.push({
            sessionId: createdSession.id,
            itemId,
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
          });
        }
      });

      for (let i = 0; i < countRows.length; i += chunkSize) {
        await tx.insert(inventoryCounts).values(countRows.slice(i, i + chunkSize));
      }

      // Insertar cada novedad individual vinculada al único ítem consolidado
      // para que el reporte muestre el total consolidado + el desglose exacto por tipo de novedad
      const noveltyRows: Array<typeof inventoryNovelties.$inferInsert> = [];
      prepared.forEach((p, idx) => {
        const itemId = createdItemIds[idx];
        if (p.itemInput.noveltyEntries.length > 0) {
          p.itemInput.noveltyEntries.forEach((novEntry, novIdx) => {
            const locSuffix = novEntry.location ? ` [Ubicación: ${novEntry.location}]` : '';
            const baseNote = novEntry.notes?.trim() || 'Reporte de novedad física';
            noveltyRows.push({
              sessionId: createdSession.id,
              itemId,
              noveltyType: novEntry.noveltyType || 'novedad_fisica',
              quantity: (novEntry.quantity > 0 ? novEntry.quantity : 1).toString(),
              batchNumber: novEntry.batchNumber || p.itemInput.batchNumber || null,
              expirationDate: novEntry.expirationDate ? new Date(novEntry.expirationDate) : p.expDate,
              imageUrl: p.noveltyImgs[novIdx] || p.resolvedImageUrl,
              notes: locSuffix && !baseNote.includes(novEntry.location || '') ? `${baseNote}${locSuffix}` : baseNote,
              reportedBy: effectiveUser,
            });
          });
        }
      });

      for (let i = 0; i < noveltyRows.length; i += chunkSize) {
        await tx.insert(inventoryNovelties).values(noveltyRows.slice(i, i + chunkSize));
      }

      // Actualizar ítems originales SOLO si la sesión origen sigue abierta y el ítem pertenece a dicha sesión
      if (canUpdateSourceSession && payload.sourceSessionId) {
        const sourceSessionId = payload.sourceSessionId;
        for (const p of prepared) {
          if (
            p.itemInput.originalItemId &&
            !p.itemInput.originalItemId.startsWith('manual-') &&
            !p.itemInput.originalItemId.startsWith('imported-') &&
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
              .where(
                and(
                  eq(inventoryItems.id, p.itemInput.originalItemId),
                  eq(inventoryItems.sessionId, sourceSessionId)
                )
              );
          }
        }
      }

      // Generar Sello Criptográfico SHA-256 de Cierre sobre el resumen determinístico completo
      const closedAt = new Date();
      const hashData = JSON.stringify({
        sessionId: createdSession.id,
        operator: effectiveUser,
        role: effectiveRole,
        itemsCount: consolidatedInputs.length,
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
        totalItems: consolidatedInputs.length,
        rawEntriesCount: payload.items.length,
        totalTheoreticalFractions,
        totalPhysicalFractions,
        matchedCount,
        discrepantCount: consolidatedInputs.length - matchedCount,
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
        totalItems: consolidatedInputs.length,
        matchedCount,
        discrepantCount: consolidatedInputs.length - matchedCount,
        totalTheoreticalFractions,
        totalPhysicalFractions,
        accuracyPercentage: Math.round((matchedCount / consolidatedInputs.length) * 100),
      },
    };
  } catch (error: any) {
    console.error('Error al procesar inventario rápido:', error);
    return { success: false, error: error.message || 'Error en auditoría rápida' };
  }
}

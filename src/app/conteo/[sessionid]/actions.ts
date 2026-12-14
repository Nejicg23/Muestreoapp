'use server';

import { db } from '@/db';
import {
  inventoryCounts,
  inventoryNovelties,
  inventoryItems,
  inventorySessions,
} from '@/db/schema';
import { eq, and, desc } from 'drizzle-orm';
import { calculateBreakdown, computeEffectiveItemCount } from '@/lib/inventory-consolidator';
import { logLegalModification } from '@/lib/audit';
import { requireServerAuth } from '@/lib/auth';
import { persistEvidenceImage } from '@/lib/media-storage';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';

async function assertSessionOpen(sessionId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureSchemaUpToDate();
  const [session] = await db
    .select({ id: inventorySessions.id, status: inventorySessions.status })
    .from(inventorySessions)
    .where(eq(inventorySessions.id, sessionId))
    .limit(1);

  if (!session) {
    return { ok: false, error: 'Sesión de inventario no encontrada.' };
  }
  if (session.status === 'closed') {
    return { ok: false, error: 'La sesión está cerrada y sellada. No se permiten modificaciones.' };
  }
  return { ok: true };
}

// 1. REGISTRO DE CONTEO FÍSICO REGULAR (OPERADOR)
export async function recordDirectCount(payload: {
  sessionId: string;
  itemId: string;
  inputQuantity: number;
  inputUnit: 'unit' | 'pack';
  packQuantity: number;
  locationScanned?: string | null;
  countedBy: string;
  inputMethod: 'scanner' | 'manual';
  isRecount?: boolean;
  batchNumber?: string | null;
  expirationDate?: string | null;
}) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const sessionCheck = await assertSessionOpen(payload.sessionId);
    if (!sessionCheck.ok) {
      return { success: false, error: sessionCheck.error };
    }

    if (typeof payload.inputQuantity !== 'number' || Number.isNaN(payload.inputQuantity) || payload.inputQuantity < 0) {
      return { success: false, error: 'La cantidad ingresada debe ser un número mayor o igual a 0.' };
    }

    const [item] = await db
      .select({ id: inventoryItems.id, packQuantity: inventoryItems.packQuantity })
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.id, payload.itemId),
          eq(inventoryItems.sessionId, payload.sessionId)
        )
      )
      .limit(1);

    if (!item) {
      return { success: false, error: 'El producto no pertenece a esta sesión de inventario.' };
    }

    const effectiveIsRecount =
      Boolean(payload.isRecount) && (auth.user.role === 'admin' || auth.user.role === 'auditor');

    const breakdown = calculateBreakdown(
      payload.inputQuantity,
      payload.inputUnit,
      item.packQuantity || payload.packQuantity
    );

    const inserted = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(inventoryCounts)
        .values({
          sessionId: payload.sessionId,
          itemId: item.id,
          inputQuantity: payload.inputQuantity.toString(),
          inputUnit: payload.inputUnit,
          countedPacks: breakdown.countedPacks,
          countedLoose: breakdown.countedLoose.toString(),
          countedQuantity: breakdown.countedQuantity.toString(),
          locationScanned: payload.locationScanned || null,
          batchNumber: payload.batchNumber || null,
          expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : null,
          countedBy: auth.user.fullName || auth.user.username,
          inputMethod: payload.inputMethod || 'scanner',
          isRecount: effectiveIsRecount,
          recountAuthorizedBy: effectiveIsRecount ? auth.user.fullName || auth.user.username : null,
        })
        .returning();

      if (payload.batchNumber || payload.expirationDate) {
        await tx
          .update(inventoryItems)
          .set({
            batchNumber: payload.batchNumber || undefined,
            expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : undefined,
          })
          .where(
            and(
              eq(inventoryItems.id, item.id),
              eq(inventoryItems.sessionId, payload.sessionId)
            )
          );
      }

      return created;
    });

    return {
      success: true,
      data: inserted,
      breakdown,
    };
  } catch (error: any) {
    console.error('Error al registrar conteo directo:', error);
    return { success: false, error: error.message || 'Error al guardar conteo' };
  }
}

// 2. RECONTEO / MODIFICACIÓN DE CONTEO (AUDITOR Y ADMINISTRADOR)
// Permite al auditor o administrador ajustar formalmente un conteo con justificación legal
export async function executeAuditorRecount(payload: {
  sessionId: string;
  itemId: string;
  newPacks: number; // Unidades / Cajas completas
  newLoose: number; // Fracciones sueltas
  reason: string; // Justificación legal obligatoria
  operatorOverrideName?: string;
  batchNumber?: string | null;
  expirationDate?: string | null;
}) {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return {
        success: false,
        error: 'Permiso denegado. Solo Auditores y Administradores autenticados pueden autorizar reconteos.',
      };
    }

    const sessionCheck = await assertSessionOpen(payload.sessionId);
    if (!sessionCheck.ok) {
      return { success: false, error: sessionCheck.error };
    }

    if (
      Number.isNaN(payload.newPacks) ||
      Number.isNaN(payload.newLoose) ||
      payload.newPacks < 0 ||
      payload.newLoose < 0
    ) {
      return { success: false, error: 'Las cantidades de reconteo no pueden ser negativas.' };
    }

    const effectiveRole = auth.user.role;
    const effectiveUser = auth.user.fullName || auth.user.username;

    if (!payload.reason || payload.reason.trim().length < 5) {
      return {
        success: false,
        error: 'Es obligatoria una justificación de reconteo para el registro legal de modificaciones.',
      };
    }

    // Obtener ítem verificando pertenencia estricta a la sesión
    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.id, payload.itemId),
          eq(inventoryItems.sessionId, payload.sessionId)
        )
      )
      .limit(1);

    if (!item) {
      return { success: false, error: 'Producto no encontrado en esta sesión' };
    }

    // Obtener conteos previos para asentar el valor anterior
    const previousCounts = await db
      .select()
      .from(inventoryCounts)
      .where(
        and(
          eq(inventoryCounts.sessionId, payload.sessionId),
          eq(inventoryCounts.itemId, item.id)
        )
      );

    const prevTotalFractions = computeEffectiveItemCount(previousCounts, item.packQuantity).total;

    const safeFactor = Math.max(1, item.packQuantity || 1);
    const newTotalFractions = (payload.newPacks * safeFactor) + payload.newLoose;

    // Insertar conteo formal de reconteo y actualizar bandera/lote dentro de una transacción atómica
    const insertedRecount = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(inventoryCounts)
        .values({
          sessionId: payload.sessionId,
          itemId: item.id,
          inputQuantity: newTotalFractions.toString(),
          inputUnit: 'unit',
          countedPacks: payload.newPacks,
          countedLoose: payload.newLoose.toString(),
          countedQuantity: newTotalFractions.toString(),
          locationScanned: item.location || null,
          batchNumber: payload.batchNumber || null,
          expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : null,
          countedBy: effectiveUser,
          inputMethod: 'manual',
          isRecount: true,
          recountAuthorizedBy: effectiveUser,
        })
        .returning();

      await tx
        .update(inventoryItems)
        .set({
          requiresRecount: false,
          batchNumber: payload.batchNumber || undefined,
          expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : undefined,
        })
        .where(
          and(
            eq(inventoryItems.id, item.id),
            eq(inventoryItems.sessionId, payload.sessionId)
          )
        );

      return created;
    });

    // ASENTAR EN EL REGISTRO LEGAL DE MODIFICACIONES (TRAZABILIDAD LEGAL)
    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: effectiveRole,
      actionType: 'recount_adjustment',
      entityType: 'inventory_counts',
      entityId: insertedRecount.id,
      itemSku: item.sku,
      itemDescription: item.description,
      previousValue: {
        totalFractions: prevTotalFractions,
        previousCountsCount: previousCounts.length,
      },
      newValue: {
        newPacks: payload.newPacks,
        newLoose: payload.newLoose,
        totalFractions: newTotalFractions,
        recountAuthorizedBy: effectiveUser,
      },
      reason: payload.reason.trim(),
    });

    return {
      success: true,
      data: insertedRecount,
      newTotalFractions,
    };
  } catch (error: any) {
    console.error('Error al ejecutar reconteo de auditor:', error);
    return { success: false, error: error.message || 'Error en reconteo' };
  }
}

// 3. MODIFICAR VALOR EN MEDIO DEL CONTEO (AUDITOR Y ADMINISTRADOR)
// Recibe el valor total por caja y lo calcula por unidad/fracción para estimar el costo
export async function updateItemCostEstimate(payload: {
  sessionId: string;
  itemId: string;
  boxCost: number; // Valor total de la caja completa
  packQuantity?: number; // Factor opcional si también se ajusta (ej: 28)
  reason: string; // Justificación legal
  operatorOverrideName?: string;
}) {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return {
        success: false,
        error: 'Permiso denegado. Solo Auditores y Administradores autenticados pueden modificar costos y valores.',
      };
    }

    const sessionCheck = await assertSessionOpen(payload.sessionId);
    if (!sessionCheck.ok) {
      return { success: false, error: sessionCheck.error };
    }

    if (typeof payload.boxCost !== 'number' || Number.isNaN(payload.boxCost) || payload.boxCost < 0) {
      return { success: false, error: 'El costo por caja debe ser un valor numérico mayor o igual a 0.' };
    }

    const effectiveRole = auth.user.role;
    const effectiveUser = auth.user.fullName || auth.user.username;

    if (!payload.reason || payload.reason.trim().length < 5) {
      return {
        success: false,
        error: 'Es obligatoria una justificación de cambio de costo para la bitácora legal.',
      };
    }

    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.id, payload.itemId),
          eq(inventoryItems.sessionId, payload.sessionId)
        )
      )
      .limit(1);

    if (!item) {
      return { success: false, error: 'Producto no encontrado en esta sesión' };
    }

    const newFactor = Math.max(1, payload.packQuantity || item.packQuantity || 1);
    // Cálculo: Costo Fracción = Costo Caja / Factor
    const calculatedFractionCost = payload.boxCost / newFactor;

    const previousValues = {
      rawCost: item.rawCost,
      costBasis: item.costBasis,
      packQuantity: item.packQuantity,
      unitCostCalculated: item.unitCostCalculated,
    };

    const newValues = {
      rawCost: payload.boxCost.toFixed(4),
      costBasis: 'pack',
      packQuantity: newFactor,
      unitCostCalculated: calculatedFractionCost.toFixed(4),
    };

    // Actualizar en base de datos
    await db
      .update(inventoryItems)
      .set({
        rawCost: newValues.rawCost,
        costBasis: 'pack',
        packQuantity: newFactor,
        unitCostCalculated: newValues.unitCostCalculated,
      })
      .where(
        and(
          eq(inventoryItems.id, item.id),
          eq(inventoryItems.sessionId, payload.sessionId)
        )
      );

    // Asentar en bitácora legal inmutable
    await logLegalModification({
      sessionId: payload.sessionId,
      userId: effectiveUser,
      userRole: effectiveRole,
      actionType: 'cost_updated',
      entityType: 'inventory_items',
      entityId: item.id,
      itemSku: item.sku,
      itemDescription: item.description,
      previousValue: previousValues,
      newValue: {
        ...newValues,
        boxCost: payload.boxCost,
        estimatedFractionCost: calculatedFractionCost,
      },
      reason: payload.reason.trim(),
    });

    return {
      success: true,
      unitCostCalculated: Number(calculatedFractionCost.toFixed(4)),
      boxCost: payload.boxCost,
      packQuantity: newFactor,
    };
  } catch (error: any) {
    console.error('Error al actualizar estimación de costo por caja:', error);
    return { success: false, error: error.message || 'Error al actualizar valor' };
  }
}

// 4. REGISTRO DE NOVEDADES DEL OPERADOR
// Incluye:
// - 'cruce_mercancia': Solicitar al Administrador revisión de cruce
// - 'mal_estado_averia': Reportar mal estado / avería física
// - 'proxima_vencer': Reportar fecha próxima a vencer con lote y vencimiento
// - 'otro': Otras observaciones
export async function recordOperatorNovelty(payload: {
  sessionId: string;
  itemId: string;
  noveltyType: 'cruce_mercancia' | 'mal_estado_averia' | 'proxima_vencer' | 'otro' | string;
  quantity: number;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
  notes?: string | null;
  reportedBy: string;
}) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const sessionCheck = await assertSessionOpen(payload.sessionId);
    if (!sessionCheck.ok) {
      return { success: false, error: sessionCheck.error };
    }

    if (typeof payload.quantity !== 'number' || Number.isNaN(payload.quantity) || payload.quantity < 0) {
      return { success: false, error: 'La cantidad de la novedad debe ser un número mayor o igual a 0.' };
    }

    const effectiveRole = auth.user.role;
    const effectiveUser = auth.user.fullName || auth.user.username;

    const [item] = await db
      .select()
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.id, payload.itemId),
          eq(inventoryItems.sessionId, payload.sessionId)
        )
      )
      .limit(1);

    if (!item) {
      return { success: false, error: 'El producto no pertenece a esta sesión de inventario.' };
    }

    const storedImageUrl = await persistEvidenceImage(
      payload.imageUrl,
      'novelties',
      item.sku || payload.itemId
    );

    const inserted = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(inventoryNovelties)
        .values({
          sessionId: payload.sessionId,
          itemId: item.id,
          noveltyType: payload.noveltyType,
          quantity: payload.quantity.toString(),
          batchNumber: payload.batchNumber || null,
          expirationDate: payload.expirationDate ? new Date(payload.expirationDate) : null,
          imageUrl: storedImageUrl,
          notes: payload.notes || null,
          reportedBy: effectiveUser,
        })
        .returning();

      const itemPatch: { imageUrl?: string; requiresRecount?: boolean } = {};
      if (storedImageUrl) {
        itemPatch.imageUrl = storedImageUrl;
      }
      if (payload.noveltyType === 'cruce_mercancia') {
        itemPatch.requiresRecount = true;
      }

      if (Object.keys(itemPatch).length > 0) {
        await tx
          .update(inventoryItems)
          .set(itemPatch)
          .where(
            and(
              eq(inventoryItems.id, item.id),
              eq(inventoryItems.sessionId, payload.sessionId)
            )
          );
      }

      return created;
    });

    // Registrar trazabilidad legal según tipo de novedad
    if (payload.noveltyType === 'cruce_mercancia') {
      await logLegalModification({
        sessionId: payload.sessionId,
        userId: effectiveUser,
        userRole: effectiveRole,
        actionType: 'cross_check_requested',
        entityType: 'inventory_novelties',
        entityId: inserted.id,
        itemSku: item.sku,
        itemDescription: item.description,
        previousValue: null,
        newValue: {
          noveltyType: payload.noveltyType,
          quantity: payload.quantity,
          notes: payload.notes,
        },
        reason: `Operador solicita revisión de cruce: ${payload.notes || 'Sin nota adicional'}`,
      });
    } else {
      await logLegalModification({
        sessionId: payload.sessionId,
        userId: effectiveUser,
        userRole: effectiveRole,
        actionType: 'novelty_reported',
        entityType: 'inventory_novelties',
        entityId: inserted.id,
        itemSku: item.sku,
        itemDescription: item.description,
        previousValue: null,
        newValue: {
          noveltyType: payload.noveltyType,
          quantity: payload.quantity,
          batchNumber: payload.batchNumber,
          expirationDate: payload.expirationDate,
          notes: payload.notes,
        },
        reason: `Reporte de novedad: ${payload.noveltyType}`,
      });
    }

    return { success: true, data: inserted };
  } catch (error: any) {
    console.error('Error al registrar novedad de operador:', error);
    return { success: false, error: error.message || 'Error al reportar novedad' };
  }
}

// Mantener retrocompatibilidad con invocaciones previas
export async function recordDirectNovelty(payload: {
  sessionId: string;
  itemId: string;
  noveltyType: string;
  quantity: number;
  batchNumber?: string | null;
  expirationDate?: string | null;
  notes?: string | null;
  reportedBy: string;
}) {
  return await recordOperatorNovelty(payload as any);
}

export async function toggleItemRecountFlag(itemId: string, flag: boolean) {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const [item] = await db
      .select({ sessionId: inventoryItems.sessionId })
      .from(inventoryItems)
      .where(eq(inventoryItems.id, itemId))
      .limit(1);

    if (!item) {
      return { success: false, error: 'Producto no encontrado.' };
    }

    const sessionCheck = await assertSessionOpen(item.sessionId);
    if (!sessionCheck.ok) {
      return { success: false, error: sessionCheck.error };
    }

    const [updated] = await db
      .update(inventoryItems)
      .set({ requiresRecount: flag })
      .where(eq(inventoryItems.id, itemId))
      .returning();

    return { success: true, data: updated };
  } catch (error: any) {
    console.error('Error al actualizar bandera de reconteo:', error);
    return { success: false, error: error.message };
  }
}

// 5. ADJUNTAR O ACTUALIZAR IMAGEN / EVIDENCIA FOTOGRÁFICA DE PRODUCTO O NOVEDAD
export async function updateItemImage(itemId: string, imageUrl: string) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const [item] = await db
      .select({ sessionId: inventoryItems.sessionId })
      .from(inventoryItems)
      .where(eq(inventoryItems.id, itemId))
      .limit(1);

    if (!item) {
      return { success: false, error: 'Producto no encontrado.' };
    }

    const sessionCheck = await assertSessionOpen(item.sessionId);
    if (!sessionCheck.ok && auth.user.role === 'operator') {
      return { success: false, error: sessionCheck.error };
    }

    const storedImageUrl = await persistEvidenceImage(imageUrl, 'items', itemId);
    if (!storedImageUrl) {
      return { success: false, error: 'Formato de imagen inválido o superior a 5 MB.' };
    }

    const [updated] = await db
      .update(inventoryItems)
      .set({ imageUrl: storedImageUrl })
      .where(eq(inventoryItems.id, itemId))
      .returning();

    return { success: true, data: updated };
  } catch (error: any) {
    console.error('Error al actualizar imagen de producto:', error);
    return { success: false, error: error.message };
  }
}

export async function updateNoveltyImage(noveltyId: string, imageUrl: string) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const [novelty] = await db
      .select({ sessionId: inventoryNovelties.sessionId })
      .from(inventoryNovelties)
      .where(eq(inventoryNovelties.id, noveltyId))
      .limit(1);

    if (!novelty) {
      return { success: false, error: 'Novedad no encontrada.' };
    }

    const sessionCheck = await assertSessionOpen(novelty.sessionId);
    if (!sessionCheck.ok && auth.user.role === 'operator') {
      return { success: false, error: sessionCheck.error };
    }

    const storedImageUrl = await persistEvidenceImage(imageUrl, 'novelties', noveltyId);
    if (!storedImageUrl) {
      return { success: false, error: 'Formato de imagen inválido o superior a 5 MB.' };
    }

    const [updated] = await db
      .update(inventoryNovelties)
      .set({ imageUrl: storedImageUrl })
      .where(eq(inventoryNovelties.id, noveltyId))
      .returning();

    return { success: true, data: updated };
  } catch (error: any) {
    console.error('Error al actualizar imagen de novedad:', error);
    return { success: false, error: error.message };
  }
}

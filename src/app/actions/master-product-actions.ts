'use server';

import { db } from '@/db';
import { masterProducts, inventoryItems, inventorySessions } from '@/db/schema';
import { getCurrentUser, requireServerAuth } from '@/lib/auth';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import { logLegalModification } from '@/lib/audit';
import { eq, desc, sql, and, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import {
  validateMasterProductUpdate,
  type MasterProductUpdateInput,
} from '@/lib/master-product-validation';

// 1. Listar productos de la base madre (solo activos por defecto, con límite seguro)
export async function listMasterProducts(activeOnly: boolean = true, limit: number = 500) {
  const user = await getCurrentUser();
  if (!user) {
    throw new Error('No autorizado');
  }
  await ensureSchemaUpToDate();

  const safeLimit = Math.min(Math.max(1, limit), 2000);
  const query = activeOnly
    ? db
        .select()
        .from(masterProducts)
        .where(eq(masterProducts.isActive, true))
        .orderBy(desc(masterProducts.updatedAt))
        .limit(safeLimit)
    : db
        .select()
        .from(masterProducts)
        .orderBy(desc(masterProducts.updatedAt))
        .limit(safeLimit);

  const data = await query;
  
  return data.map((p) => ({
    id: p.id,
    sku: p.sku,
    description: p.description,
    barcode: p.barcode,
    boxCost: Number(p.boxCost),
    packQuantity: p.packQuantity,
    unitCostCalculated: p.unitCostCalculated ? Number(p.unitCostCalculated) : undefined,
    location: p.location,
    isActive: p.isActive,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));
}

// 2. Crear nuevo producto en la base madre
export async function createMasterProduct(data: {
  sku: string;
  description: string;
  barcode?: string;
  boxCost: number;
  packQuantity: number;
  unitCostCalculated?: number;
  location?: string;
  isActive?: boolean;
}) {
  const user = await getCurrentUser();
  if (!user || user.role !== 'admin') {
    throw new Error('Acceso no autorizado. Se requieren permisos de administrador.');
  }
  await ensureSchemaUpToDate();

  const sku = data.sku.trim();
  const description = data.description.trim();
  const boxCost = Number(data.boxCost);
  const packQuantity = parseInt(String(data.packQuantity || '1'), 10);

  if (!sku || !description || isNaN(boxCost) || boxCost < 0 || isNaN(packQuantity) || packQuantity <= 0) {
    throw new Error('Datos inválidos para creación de producto maestro.');
  }

  const unitCostCalculated = boxCost > 0 && packQuantity > 0 ? (boxCost / packQuantity).toFixed(4) : undefined;

  const [created] = await db.insert(masterProducts).values({
    sku,
    description,
    barcode: data.barcode?.trim() || undefined,
    boxCost: boxCost.toString(),
    packQuantity,
    unitCostCalculated: data.unitCostCalculated ? data.unitCostCalculated.toString() : unitCostCalculated,
    location: data.location?.trim() || undefined,
    isActive: data.isActive ?? true,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).returning();
  
  return {
    ...created,
    boxCost: Number(created.boxCost),
    unitCostCalculated: created.unitCostCalculated ? Number(created.unitCostCalculated) : undefined,
  };
}

// 3. Comparar items importados contra la base madre (1 sola consulta SQL + índices en memoria O(1))
export async function compareImportedItemsWithMaster(
  importedItems: Array<{
    sku: string;
    barcode?: string;
    description: string;
    boxCost: number;
    packQuantity: number;
  }>
) {
  const user = await getCurrentUser();
  if (!user) {
    throw new Error('No autorizado');
  }
  await ensureSchemaUpToDate();

  if (!importedItems || importedItems.length === 0) {
    return [];
  }

  // Cargar catálogo maestro activo UNA sola vez (elimina N+1 y full table scans dentro del bucle)
  const activeMasters = await db
    .select()
    .from(masterProducts)
    .where(eq(masterProducts.isActive, true));

  const formatMaster = (mp: (typeof activeMasters)[number]) => ({
    ...mp,
    boxCost: Number(mp.boxCost),
    unitCostCalculated: mp.unitCostCalculated ? Number(mp.unitCostCalculated) : undefined,
  });

  const bySku = new Map<string, (typeof activeMasters)[number]>();
  const byBarcode = new Map<string, (typeof activeMasters)[number]>();
  const normalizedDescriptions: Array<{
    descLower: string;
    record: (typeof activeMasters)[number];
  }> = [];

  for (const mp of activeMasters) {
    const skuKey = mp.sku.trim().toLowerCase();
    if (skuKey) bySku.set(skuKey, mp);

    const barcodeKey = mp.barcode?.trim().toLowerCase();
    if (barcodeKey) byBarcode.set(barcodeKey, mp);

    normalizedDescriptions.push({
      descLower: mp.description.toLowerCase(),
      record: mp,
    });
  }

  return importedItems.map((item) => {
    const skuKey = item.sku?.trim().toLowerCase() || '';
    const barcodeKey = item.barcode?.trim().toLowerCase() || '';

    // 1. Coincidencia exacta por SKU (O(1))
    const exactSku = skuKey ? bySku.get(skuKey) : undefined;
    if (exactSku) {
      return {
        masterProduct: formatMaster(exactSku),
        importedItem: item,
        matchType: 'exact_sku' as const,
      };
    }

    // 2. Coincidencia exacta por código de barras (O(1))
    const exactBarcode = barcodeKey ? byBarcode.get(barcodeKey) : undefined;
    if (exactBarcode) {
      return {
        masterProduct: formatMaster(exactBarcode),
        importedItem: item,
        matchType: 'barcode' as const,
      };
    }

    // 3. Coincidencia difusa por descripción en memoria
    const descLower = item.description?.trim().toLowerCase() || '';
    if (descLower.length >= 3) {
      const fuzzy = normalizedDescriptions.find((entry) => entry.descLower.includes(descLower));
      if (fuzzy) {
        return {
          masterProduct: formatMaster(fuzzy.record),
          importedItem: item,
          matchType: 'fuzzy_description' as const,
        };
      }
    }

    return {
      masterProduct: null,
      importedItem: item,
      matchType: 'no_match' as const,
    };
  });
}

export interface MasterProductUpsertInput {
  sku: string;
  barcode?: string | null;
  description: string;
  boxCost: number;
  packQuantity: number;
  unitCostCalculated?: number;
  location?: string | null;
}

/**
 * Inserta o actualiza por lotes productos en la Base Madre (`master_products`)
 * usando UPSERT por `sku` dentro de una transacción SQL.
 */
export async function bulkUpsertMasterProductsAction(
  items: MasterProductUpsertInput[],
  sourceLabel: string = 'Importación Excel/CSV'
): Promise<{
  success: boolean;
  processedCount?: number;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, error: 'No se recibieron productos válidos para importar.' };
    }

    // Deduplicar por SKU para evitar conflicto duplicado dentro del mismo INSERT ... ON CONFLICT
    const deduped = new Map<
      string,
      {
        sku: string;
        barcode: string | null;
        description: string;
        boxCost: string;
        packQuantity: number;
        unitCostCalculated: string;
        location: string | null;
        isActive: boolean;
        updatedAt: Date;
      }
    >();

    const now = new Date();
    for (const raw of items) {
      const sku = String(raw.sku || '').trim().slice(0, 100);
      const description = String(raw.description || '').trim();
      if (!sku || !description) continue;

      const packQuantity = Math.max(1, parseInt(String(raw.packQuantity || '1'), 10) || 1);
      const boxCostNum = Math.max(0, Number(raw.boxCost) || 0);
      const unitCostNum =
        raw.unitCostCalculated !== undefined && Number(raw.unitCostCalculated) > 0
          ? Number(raw.unitCostCalculated)
          : boxCostNum > 0
          ? boxCostNum / packQuantity
          : 0;

      deduped.set(sku.toLowerCase(), {
        sku,
        barcode: raw.barcode ? String(raw.barcode).trim().slice(0, 100) || null : null,
        description,
        boxCost: boxCostNum.toFixed(2),
        packQuantity,
        unitCostCalculated: unitCostNum.toFixed(4),
        location: raw.location ? String(raw.location).trim().slice(0, 100) || null : null,
        isActive: true,
        updatedAt: now,
      });
    }

    const rows = Array.from(deduped.values());
    if (rows.length === 0) {
      return { success: false, error: 'Ninguna fila contenía SKU y descripción válidos.' };
    }

    const chunkSize = 100;
    await db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        await tx
          .insert(masterProducts)
          .values(chunk)
          .onConflictDoUpdate({
            target: masterProducts.sku,
            set: {
              barcode: sql`excluded.barcode`,
              description: sql`excluded.description`,
              boxCost: sql`excluded.box_cost`,
              packQuantity: sql`excluded.pack_quantity`,
              unitCostCalculated: sql`excluded.unit_cost_calculated`,
              location: sql`COALESCE(excluded.location, ${masterProducts.location})`,
              isActive: true,
              updatedAt: now,
            },
          });
      }
    });

    await logLegalModification({
      userId: auth.user.username,
      userRole: auth.user.role,
      actionType: 'master_catalog_imported',
      entityType: 'master_products',
      entityId: 'bulk_upsert',
      previousValue: null,
      newValue: { processedCount: rows.length, source: sourceLabel },
      reason: `Carga/actualización masiva de ${rows.length} productos en Base Madre (${sourceLabel})`,
    });

    revalidatePath('/admin/master-products');
    return { success: true, processedCount: rows.length };
  } catch (err: unknown) {
    console.error('Error en carga masiva de Base Madre:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al guardar en Base Madre',
    };
  }
}

/**
 * Lista sesiones disponibles con su cantidad de ítems para alimentar la Base Madre.
 */
export async function listSessionsForMasterSyncAction(): Promise<{
  success: boolean;
  sessions: Array<{ id: string; title: string; itemCount: number; createdAt: string }>;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return { success: false, sessions: [], error: auth.error };
    }
    await ensureSchemaUpToDate();

    const rows = await db
      .select({
        id: inventorySessions.id,
        title: inventorySessions.title,
        createdAt: inventorySessions.createdAt,
        itemCount: sql<number>`count(${inventoryItems.id})::int`,
      })
      .from(inventorySessions)
      .leftJoin(inventoryItems, eq(inventoryItems.sessionId, inventorySessions.id))
      .groupBy(inventorySessions.id)
      .orderBy(desc(inventorySessions.createdAt))
      .limit(50);

    return {
      success: true,
      sessions: rows.map((r) => ({
        id: r.id,
        title: r.title,
        itemCount: Number(r.itemCount || 0),
        createdAt: r.createdAt.toISOString(),
      })),
    };
  } catch (err: unknown) {
    return {
      success: false,
      sessions: [],
      error: err instanceof Error ? err.message : 'Error al listar sesiones',
    };
  }
}

/**
 * Alimenta/actualiza la Base Madre a partir de todos los ítems de una sesión existente.
 */
export async function syncMasterFromSessionAction(sessionId: string): Promise<{
  success: boolean;
  processedCount?: number;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const [session] = await db
      .select({ id: inventorySessions.id, title: inventorySessions.title })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }

    const items = await db
      .select({
        sku: inventoryItems.sku,
        barcode: inventoryItems.barcode,
        description: inventoryItems.description,
        packQuantity: inventoryItems.packQuantity,
        rawCost: inventoryItems.rawCost,
        unitCostCalculated: inventoryItems.unitCostCalculated,
        location: inventoryItems.location,
      })
      .from(inventoryItems)
      .where(eq(inventoryItems.sessionId, sessionId));

    if (items.length === 0) {
      return { success: false, error: 'La sesión seleccionada no contiene productos.' };
    }

    const payload: MasterProductUpsertInput[] = items.map((it) => ({
      sku: it.sku,
      barcode: it.barcode,
      description: it.description,
      packQuantity: Math.max(1, it.packQuantity || 1),
      boxCost: Number(it.rawCost) || 0,
      unitCostCalculated: Number(it.unitCostCalculated) || 0,
      location: it.location,
    }));

    return await bulkUpsertMasterProductsAction(payload, `Sesión: ${session.title}`);
  } catch (err: unknown) {
    console.error('Error sincronizando Base Madre desde sesión:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al sincronizar desde sesión',
    };
  }
}

export interface UpdatedMasterProductDTO {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  boxCost: number;
  packQuantity: number;
  unitCostCalculated: number;
  location: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Actualiza un producto maestro individual en la Base Madre (nombre, SKU, código de barras,
 * precio/costo por caja, factor de empaque, costo unitario, ubicación y estado).
 * Restringido a Administradores y asentado en la bitácora legal de modificaciones.
 */
export async function updateMasterProductAction(
  payload: MasterProductUpdateInput
): Promise<{
  success: boolean;
  product?: UpdatedMasterProductDTO;
  error?: string;
}> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }
    await ensureSchemaUpToDate();

    const validated = validateMasterProductUpdate(payload);
    if (!validated.ok) {
      return { success: false, error: validated.error };
    }
    const clean = validated.data;

    const [existing] = await db
      .select()
      .from(masterProducts)
      .where(eq(masterProducts.id, clean.id))
      .limit(1);

    if (!existing) {
      return { success: false, error: 'El producto maestro no existe o fue eliminado.' };
    }

    // Verificar colisión de SKU contra otro registro distinto
    if (existing.sku !== clean.sku) {
      const [duplicate] = await db
        .select({ id: masterProducts.id, description: masterProducts.description })
        .from(masterProducts)
        .where(and(eq(masterProducts.sku, clean.sku), ne(masterProducts.id, clean.id)))
        .limit(1);

      if (duplicate) {
        return {
          success: false,
          error: `Ya existe otro producto con el SKU "${clean.sku}" (${duplicate.description}).`,
        };
      }
    }

    const now = new Date();
    const [updated] = await db
      .update(masterProducts)
      .set({
        sku: clean.sku,
        barcode: clean.barcode,
        description: clean.description,
        boxCost: clean.boxCost,
        packQuantity: clean.packQuantity,
        unitCostCalculated: clean.unitCostCalculated,
        location: clean.location,
        isActive: clean.isActive,
        updatedAt: now,
      })
      .where(eq(masterProducts.id, clean.id))
      .returning();

    if (!updated) {
      return { success: false, error: 'No se pudo actualizar el producto maestro.' };
    }

    await logLegalModification({
      userId: `${auth.user.fullName} (@${auth.user.username})`,
      userRole: auth.user.role,
      actionType: 'master_product_updated',
      entityType: 'master_products',
      entityId: updated.id,
      itemSku: updated.sku,
      itemDescription: updated.description,
      previousValue: {
        sku: existing.sku,
        barcode: existing.barcode,
        description: existing.description,
        boxCost: Number(existing.boxCost),
        packQuantity: existing.packQuantity,
        unitCostCalculated: Number(existing.unitCostCalculated),
        location: existing.location,
        isActive: existing.isActive,
      },
      newValue: {
        sku: updated.sku,
        barcode: updated.barcode,
        description: updated.description,
        boxCost: Number(updated.boxCost),
        packQuantity: updated.packQuantity,
        unitCostCalculated: Number(updated.unitCostCalculated),
        location: updated.location,
        isActive: updated.isActive,
      },
      reason: clean.reason,
    });

    revalidatePath('/admin/master-products');

    return {
      success: true,
      product: {
        id: updated.id,
        sku: updated.sku,
        barcode: updated.barcode,
        description: updated.description,
        boxCost: Number(updated.boxCost),
        packQuantity: updated.packQuantity,
        unitCostCalculated: Number(updated.unitCostCalculated),
        location: updated.location,
        isActive: updated.isActive,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    };
  } catch (err: unknown) {
    const pgCode =
      (err as { code?: string; cause?: { code?: string } })?.code ||
      (err as { code?: string; cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return {
        success: false,
        error: 'Ya existe otro producto maestro registrado con ese SKU.',
      };
    }
    console.error('Error actualizando producto maestro:', err);
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Error al actualizar el producto maestro',
    };
  }
}

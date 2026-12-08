'use server';

import { db } from '@/db';
import { masterProducts } from '@/db/schema';
import { getCurrentUser } from '@/lib/auth';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import { eq, desc } from 'drizzle-orm';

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

export interface QuantityBreakdown {
  countedPacks: number;
  countedLoose: number;
  countedQuantity: number;
}

/**
 * Convierte una cantidad base de fracciones a su representación en Unidades/Cajas (u) y Fracciones (f)
 * Ejemplos:
 * formatStockBreakdown(218, 30) -> { packs: 7, loose: 8, formatted: "7 u 8 f" }
 * formatStockBreakdown(60, 30) -> { packs: 2, loose: 0, formatted: "2 u" }
 * formatStockBreakdown(7, 20) -> { packs: 0, loose: 7, formatted: "7 f" }
 * formatStockBreakdown(0, 30) -> { packs: 0, loose: 0, formatted: "0 u" }
 */
export function formatStockBreakdown(
  totalBaseUnits: number,
  packQuantity: number
): { packs: number; loose: number; formatted: string; fullFormatted: string } {
  const safeFactor = Math.max(1, packQuantity || 1);
  const total = Math.max(0, totalBaseUnits || 0);

  if (safeFactor === 1) {
    return {
      packs: total,
      loose: 0,
      formatted: `${total} u`,
      fullFormatted: `${total} u`,
    };
  }

  const packs = Math.floor(total / safeFactor);
  const loose = Math.round(total % safeFactor);

  let formatted = '';
  if (packs > 0 && loose > 0) {
    formatted = `${packs} u ${loose} f`;
  } else if (packs > 0) {
    formatted = `${packs} u`;
  } else if (loose > 0) {
    formatted = `${loose} f`;
  } else {
    formatted = '0 u';
  }

  const fullFormatted = `${packs} u ${loose} f (${total} fracc.)`;

  return { packs, loose, formatted, fullFormatted };
}

export function calculateBreakdown(
  inputQuantity: number,
  inputUnit: 'unit' | 'pack',
  packQuantity: number
): QuantityBreakdown {
  const safePackQty = Math.max(1, packQuantity || 1);

  if (inputUnit === 'pack') {
    const totalUnits = inputQuantity * safePackQty;
    const packs = Math.floor(inputQuantity);
    const fractionalPart = inputQuantity - packs;
    const loose = Math.round(fractionalPart * safePackQty);

    return {
      countedPacks: packs,
      countedLoose: loose,
      countedQuantity: totalUnits,
    };
  } else {
    // inputUnit === 'unit'
    const packs = Math.floor(inputQuantity / safePackQty);
    const loose = inputQuantity % safePackQty;

    return {
      countedPacks: packs,
      countedLoose: Number(loose.toFixed(2)),
      countedQuantity: inputQuantity,
    };
  }
}

export interface ConsolidatedItem {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  location: string | null;                    // Ubicación del catálogo (maestra)
  packQuantity: number;
  systemStock: number;
  unitCostCalculated: number;
  requiresRecount: boolean;
  totalCounted: number;
  countedPacks: number;
  countedLoose: number;
  difference: number;
  differencePercentage: number;
  costImpact: number;
  countsCount: number;                        // Total de veces que se contó este ítem
  locations: string[];                        // Ubicaciones únicas donde se contó
  locationsCount: number;                     // Cantidad de ubicaciones distintas
  status: 'uncounted' | 'matched' | 'surplus' | 'shortage';
  hasNovelties: boolean;
  noveltiesCount: number;
  batchNumber?: string | null;
  expirationDate?: Date | string | null;
  imageUrl?: string | null;
}

export interface InventorySummary {
  totalItems: number;
  countedItems: number;
  uncountedItems: number;
  progressPercentage: number;
  matchedItems: number;
  discrepantItems: number;
  requiresRecountCount: number;
  noveltiesTotal: number;
  netCostImpact: number;
  totalSurplusCost: number;
  totalShortageCost: number;
}

export interface CountEntryLike {
  countedQuantity: string | number;
  countedPacks?: number;
  countedLoose?: string | number;
  isRecount?: boolean;
  countedAt?: Date | string | null;
}

/**
 * Calcula la cantidad efectiva consolidada de un ítem respetando la regla legal de reconteos:
 * - Si existen uno o más reconteos autorizados (`isRecount === true`), el reconteo más reciente
 *   reemplaza los conteos anteriores y solo se suman conteos regulares registrados después de él.
 * - Si no hay reconteos, se suman todos los conteos parciales (ej. distintos pasillos).
 * - Siempre renormaliza `packs` y `loose` con respecto a `packQuantity`.
 */
export function computeEffectiveItemCount(
  itemCounts: CountEntryLike[],
  packQuantity: number = 1
): { total: number; packs: number; loose: number; count: number; hasRecount: boolean } {
  if (!itemCounts || itemCounts.length === 0) {
    return { total: 0, packs: 0, loose: 0, count: 0, hasRecount: false };
  }

  // Normalizar orden cronológico ascendente para evaluar precedencia de reconteos
  const withTime = itemCounts.map((c, idx) => {
    const parsedTime = c.countedAt ? new Date(c.countedAt).getTime() : NaN;
    return {
      entry: c,
      time: Number.isNaN(parsedTime) ? idx : parsedTime,
      hasExplicitTime: !Number.isNaN(parsedTime),
      originalIndex: idx,
    };
  });

  // Si tienen timestamps explícitos, ordenar ascendente por tiempo (en empate, preservar orden original)
  // Si NO tienen timestamps explícitos, asumir orden descendente por defecto (como retorna la BD / UI) e invertir
  const anyExplicitTime = withTime.some((w) => w.hasExplicitTime);
  const chronological = anyExplicitTime
    ? [...withTime].sort((a, b) => a.time - b.time || b.originalIndex - a.originalIndex)
    : [...withTime].reverse();

  let latestRecountIdx = -1;
  for (let i = 0; i < chronological.length; i++) {
    if (chronological[i].entry.isRecount) {
      latestRecountIdx = i;
    }
  }

  let total = 0;
  if (latestRecountIdx !== -1) {
    // El último reconteo autorizado establece la base definitiva; solo sumar conteos posteriores
    total = Number(chronological[latestRecountIdx].entry.countedQuantity) || 0;
    for (let i = latestRecountIdx + 1; i < chronological.length; i++) {
      total += Number(chronological[i].entry.countedQuantity) || 0;
    }
  } else {
    for (const item of chronological) {
      total += Number(item.entry.countedQuantity) || 0;
    }
  }

  const safeFactor = Math.max(1, packQuantity || 1);
  const normalizedTotal = Number(total.toFixed(2));
  const packs = safeFactor === 1 ? Math.floor(normalizedTotal) : Math.floor(normalizedTotal / safeFactor);
  const loose = safeFactor === 1 ? Number((normalizedTotal - packs).toFixed(2)) : Number((normalizedTotal % safeFactor).toFixed(2));

  return {
    total: normalizedTotal,
    packs,
    loose,
    count: itemCounts.length,
    hasRecount: latestRecountIdx !== -1,
  };
}

export function consolidateSessionData(
  items: Array<{
    id: string;
    sku: string;
    barcode: string | null;
    description: string;
    systemStock: string | number;
    packQuantity: number;
    unitCostCalculated: string | number;
    location: string | null;
    requiresRecount: boolean;
    batchNumber?: string | null;
    expirationDate?: Date | string | null;
    imageUrl?: string | null;
  }>,
  counts: Array<{
    itemId: string;
    countedQuantity: string | number;
    countedPacks: number;
    countedLoose: string | number;
    locationScanned?: string | null;
    isRecount?: boolean;
    countedAt?: Date | string | null;
  }>,
  novelties: Array<{
    itemId: string | null;
  }> = []
): { consolidated: ConsolidatedItem[]; summary: InventorySummary } {
  // Agrupar conteos crudos por ítem para aplicar precedencia de reconteos y renormalizar empaques
  const rawCountsByItem = new Map<string, typeof counts>();
  for (const c of counts) {
    const list = rawCountsByItem.get(c.itemId);
    if (list) {
      list.push(c);
    } else {
      rawCountsByItem.set(c.itemId, [c]);
    }
  }

  // Count novelties per item
  const noveltiesCountByItem = new Map<string, number>();
  for (const n of novelties) {
    if (n.itemId) {
      noveltiesCountByItem.set(
        n.itemId,
        (noveltiesCountByItem.get(n.itemId) || 0) + 1
      );
    }
  }

  let totalSurplusCost = 0;
  let totalShortageCost = 0;
  let matchedItems = 0;
  let countedCount = 0;
  let recountCount = 0;

  // Ubicaciones únicas donde se contó cada ítem (para conteos duplicados en distintas ubicaciones)
  const locationsByItem = new Map<string, string[]>();
  for (const c of counts) {
    if (c.locationScanned) {
      const existing = locationsByItem.get(c.itemId) || [];
      if (!existing.includes(c.locationScanned)) {
        existing.push(c.locationScanned);
        locationsByItem.set(c.itemId, existing);
      }
    }
  }

  const consolidated: ConsolidatedItem[] = items.map((item) => {
    const stock = Number(item.systemStock) || 0;
    const unitCost = Number(item.unitCostCalculated) || 0;
    const itemCounts = rawCountsByItem.get(item.id) || [];
    const countInfo = computeEffectiveItemCount(itemCounts, item.packQuantity);
    const hasCounts = countInfo.count > 0;
    const totalCounted = hasCounts ? countInfo.total : 0;
    const countedPacks = hasCounts ? countInfo.packs : 0;
    const countedLoose = hasCounts ? countInfo.loose : 0;

    let difference = 0;
    let diffPct = 0;
    let status: ConsolidatedItem['status'] = 'uncounted';

    if (hasCounts) {
      countedCount++;
      difference = totalCounted - stock;
      if (stock > 0) {
        diffPct = (difference / stock) * 100;
      } else {
        diffPct = totalCounted > 0 ? 100 : 0;
      }

      if (Math.abs(difference) < 0.0001) {
        status = 'matched';
        matchedItems++;
      } else if (difference > 0) {
        status = 'surplus';
      } else {
        status = 'shortage';
      }
    }

    const costImpact = difference * unitCost;
    if (status === 'surplus') {
      totalSurplusCost += costImpact;
    } else if (status === 'shortage') {
      totalShortageCost += Math.abs(costImpact);
    }

    if (item.requiresRecount) {
      recountCount++;
    }

    const novCount = noveltiesCountByItem.get(item.id) || 0;

    return {
      id: item.id,
      sku: item.sku,
      barcode: item.barcode,
      description: item.description,
      location: item.location,
      packQuantity: item.packQuantity,
      systemStock: stock,
      unitCostCalculated: unitCost,
      requiresRecount: item.requiresRecount,
      totalCounted,
      countedPacks,
      countedLoose,
      difference,
      differencePercentage: Number(diffPct.toFixed(2)),
      costImpact: Number(costImpact.toFixed(2)),
      countsCount: countInfo?.count || 0,
      locations: locationsByItem.get(item.id) || [],
      locationsCount: (locationsByItem.get(item.id) || []).length,
      status,
      hasNovelties: novCount > 0,
      noveltiesCount: novCount,
      batchNumber: item.batchNumber || null,
      expirationDate: item.expirationDate || null,
      imageUrl: item.imageUrl || null,
    };
  });

  const totalItems = items.length;
  const uncountedItems = totalItems - countedCount;
  const progressPercentage =
    totalItems > 0 ? Math.round((countedCount / totalItems) * 100) : 0;
  const discrepantItems = countedCount - matchedItems;
  const netCostImpact = totalSurplusCost - totalShortageCost;

  return {
    consolidated,
    summary: {
      totalItems,
      countedItems: countedCount,
      uncountedItems,
      progressPercentage,
      matchedItems,
      discrepantItems,
      requiresRecountCount: recountCount,
      noveltiesTotal: novelties.length,
      netCostImpact: Number(netCostImpact.toFixed(2)),
      totalSurplusCost: Number(totalSurplusCost.toFixed(2)),
      totalShortageCost: Number(totalShortageCost.toFixed(2)),
    },
  };
}

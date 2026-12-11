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

export const NOVELTY_TYPE_OPTIONS = [
  { value: 'mal_estado_averia', label: 'Mal Estado / Avería' },
  { value: 'proxima_vencer', label: 'Próximo a Vencer' },
  { value: 'vencido', label: 'Producto Vencido' },
  { value: 'cruce_mercancia', label: 'Cruce de Mercancía' },
  { value: 'empaque_danado', label: 'Empaque Dañado / Roto' },
  { value: 'faltante_empaque', label: 'Faltante en Empaque' },
  { value: 'novedad_fisica', label: 'Novedad Física General' },
  { value: 'otro', label: 'Otra Novedad' },
] as const;

export function getNoveltyTypeLabel(type?: string | null): string {
  if (!type) return 'Novedad Física';
  const normalized = type.trim().toLowerCase();
  const found = NOVELTY_TYPE_OPTIONS.find((opt) => opt.value === normalized);
  if (found) return found.label;
  return normalized
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface LocationCountBreakdown {
  location: string;
  total: number;
  packs: number;
  loose: number;
  count: number;
}

export interface NoveltyTypeBreakdown {
  noveltyType: string;
  label: string;
  totalQuantity: number;
  packs: number;
  loose: number;
  formatted: string;
  entriesCount: number;
  batches: string[];
  notes: string[];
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
  locationBreakdown?: LocationCountBreakdown[]; // Desglose de cantidades por ubicación
  status: 'uncounted' | 'matched' | 'surplus' | 'shortage';
  hasNovelties: boolean;
  noveltiesCount: number;
  noveltyBreakdown?: NoveltyTypeBreakdown[];  // Desglose de cantidades por tipo de novedad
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
    noveltyType?: string | null;
    quantity?: string | number | null;
    batchNumber?: string | null;
    notes?: string | null;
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

  // Agrupar novedades por ítem para conteo y desglose por tipo
  const rawNoveltiesByItem = new Map<string, typeof novelties>();
  for (const n of novelties) {
    if (n.itemId) {
      const list = rawNoveltiesByItem.get(n.itemId);
      if (list) {
        list.push(n);
      } else {
        rawNoveltiesByItem.set(n.itemId, [n]);
      }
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

    const itemNovelties = rawNoveltiesByItem.get(item.id) || [];
    const novCount = itemNovelties.length;

    // Calcular desglose por ubicación de los conteos efectivos del ítem
    const locationMap = new Map<string, { total: number; count: number }>();
    if (itemCounts.length > 0) {
      // Respetar la misma precedencia de reconteos que computeEffectiveItemCount
      const withTime = itemCounts.map((c, idx) => {
        const parsedTime = c.countedAt ? new Date(c.countedAt).getTime() : NaN;
        return {
          entry: c,
          time: Number.isNaN(parsedTime) ? idx : parsedTime,
          hasExplicitTime: !Number.isNaN(parsedTime),
          originalIndex: idx,
        };
      });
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
      const effectiveEntries =
        latestRecountIdx !== -1 ? chronological.slice(latestRecountIdx) : chronological;

      for (const w of effectiveEntries) {
        const loc = (w.entry.locationScanned || '').trim() || 'Sin ubicación';
        const prev = locationMap.get(loc) || { total: 0, count: 0 };
        prev.total += Number(w.entry.countedQuantity) || 0;
        prev.count += 1;
        locationMap.set(loc, prev);
      }
    }

    const locationBreakdown: LocationCountBreakdown[] = Array.from(locationMap.entries()).map(
      ([loc, stats]) => {
        const b = formatStockBreakdown(stats.total, item.packQuantity);
        return {
          location: loc,
          total: Number(stats.total.toFixed(2)),
          packs: b.packs,
          loose: b.loose,
          count: stats.count,
        };
      }
    );

    // Calcular desglose de novedades por tipo de novedad para este ítem
    const novTypeMap = new Map<
      string,
      { totalQuantity: number; entriesCount: number; batches: string[]; notes: string[] }
    >();
    for (const n of itemNovelties) {
      const nType = (n.noveltyType || 'novedad_fisica').trim().toLowerCase();
      const qty = Number(n.quantity) || 0;
      const prev = novTypeMap.get(nType) || {
        totalQuantity: 0,
        entriesCount: 0,
        batches: [],
        notes: [],
      };
      prev.totalQuantity += qty;
      prev.entriesCount += 1;
      if (n.batchNumber && !prev.batches.includes(n.batchNumber)) {
        prev.batches.push(n.batchNumber);
      }
      if (n.notes && !prev.notes.includes(n.notes)) {
        prev.notes.push(n.notes);
      }
      novTypeMap.set(nType, prev);
    }

    const noveltyBreakdown: NoveltyTypeBreakdown[] = Array.from(novTypeMap.entries()).map(
      ([nType, stats]) => {
        const b = formatStockBreakdown(stats.totalQuantity, item.packQuantity);
        return {
          noveltyType: nType,
          label: getNoveltyTypeLabel(nType),
          totalQuantity: Number(stats.totalQuantity.toFixed(2)),
          packs: b.packs,
          loose: b.loose,
          formatted: b.formatted,
          entriesCount: stats.entriesCount,
          batches: stats.batches,
          notes: stats.notes,
        };
      }
    );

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
      locationBreakdown,
      status,
      hasNovelties: novCount > 0,
      noveltiesCount: novCount,
      noveltyBreakdown,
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


// ============================================================================
// CONSOLIDACIÓN DE DUPLICADOS PARA INVENTARIO RÁPIDO, INVERSO Y NOVEDADES
// ============================================================================

export interface QuickLocationEntry {
  location: string;
  countedPacks: number;
  countedLoose: number;
  totalFractions: number;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
}

export interface QuickNoveltyEntry {
  noveltyType: string;
  countedPacks: number;
  countedLoose: number;
  quantity: number;
  location?: string | null;
  batchNumber?: string | null;
  expirationDate?: string | null;
  notes?: string | null;
  imageUrl?: string | null;
}

export interface QuickCountConsolidationInput {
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
  externalPacks: number;
  externalLoose: number;
  countedPacks: number;
  countedLoose: number;
  hasNovelty?: boolean;
  noveltyType?: string;
  noveltyNotes?: string;
  locationEntries?: QuickLocationEntry[];
  noveltyEntries?: QuickNoveltyEntry[];
}

export interface ConsolidatedQuickCountItem extends QuickCountConsolidationInput {
  mergedCount: number;
  locationEntries: QuickLocationEntry[];
  noveltyEntries: QuickNoveltyEntry[];
  noveltyBreakdown: NoveltyTypeBreakdown[];
}

function getQuickItemCanonicalKey(item: QuickCountConsolidationInput): string {
  const skuKey = (item.sku || '').trim().toLowerCase();
  // Si es un ítem manual (originalItemId comienza con "manual-"), agrupar por SKU si existe
  if (item.originalItemId && !item.originalItemId.startsWith('manual-')) {
    return `id:${item.originalItemId}`;
  }
  if (skuKey) {
    return `sku:${skuKey}`;
  }
  return `desc:${(item.description || '').trim().toLowerCase()}`;
}

/**
 * Consolida ítems duplicados en Inventario Rápido, Conteo Inverso y Novedades.
 * - Suma los conteos físicos de las distintas ubicaciones/entradas y renormaliza cajas y fracciones.
 * - Mantiene el stock teórico del sistema sin duplicarlo.
 * - Conserva cada entrada por ubicación en `locationEntries` para insertar conteos trazables en BD.
 * - En Novedades, consolida los duplicados del mismo producto pero preserva cada registro
 *   en `noveltyEntries` y genera el desglose exacto por tipo de novedad en `noveltyBreakdown`.
 */
export function consolidateQuickCountItems(
  items: QuickCountConsolidationInput[]
): ConsolidatedQuickCountItem[] {
  if (!items || items.length === 0) return [];

  const groups = new Map<string, QuickCountConsolidationInput[]>();
  const order: string[] = [];

  for (const item of items) {
    const key = getQuickItemCanonicalKey(item);
    const existing = groups.get(key);
    if (existing) {
      existing.push(item);
    } else {
      groups.set(key, [item]);
      order.push(key);
    }
  }

  return order.map((key) => {
    const group = groups.get(key)!;
    const base = group[0];
    const factor = Math.max(1, base.packQuantity || 1);

    // Stock del sistema: no se duplica; tomar el último valor explícito mayor a 0 o el del primer elemento
    let bestExternalPacks = base.externalPacks || 0;
    let bestExternalLoose = factor <= 1 ? 0 : (base.externalLoose || 0);
    for (const entry of group) {
      const extTotal = (entry.externalPacks || 0) * factor + (factor <= 1 ? 0 : (entry.externalLoose || 0));
      if (extTotal > 0) {
        bestExternalPacks = entry.externalPacks || 0;
        bestExternalLoose = factor <= 1 ? 0 : (entry.externalLoose || 0);
      }
    }

    // Costo: conservar el primero válido (> 0)
    let unitCost = base.unitCost || 0;
    let boxCost = base.boxCost;
    for (const entry of group) {
      if (entry.unitCost && entry.unitCost > 0) {
        unitCost = entry.unitCost;
      }
      if (entry.boxCost && entry.boxCost > 0) {
        boxCost = entry.boxCost;
      }
    }

    // Recolectar entradas por ubicación (respetando si un ítem ya venía parcialmente consolidado)
    const locationEntries: QuickLocationEntry[] = [];
    const noveltyEntries: QuickNoveltyEntry[] = [];
    let totalPhysicalFractions = 0;
    let mergedCount = 0;

    for (const entry of group) {
      if (entry.locationEntries && entry.locationEntries.length > 0) {
        for (const locEntry of entry.locationEntries) {
          const entryTotal = (locEntry.countedPacks || 0) * factor + (factor <= 1 ? 0 : (locEntry.countedLoose || 0));
          totalPhysicalFractions += entryTotal;
          mergedCount += 1;
          locationEntries.push({
            ...locEntry,
            countedLoose: factor <= 1 ? 0 : (locEntry.countedLoose || 0),
            totalFractions: entryTotal,
          });
        }
      } else {
        const entryLoose = factor <= 1 ? 0 : (entry.countedLoose || 0);
        const entryTotal = (entry.countedPacks || 0) * factor + entryLoose;
        totalPhysicalFractions += entryTotal;
        mergedCount += 1;
        locationEntries.push({
          location: (entry.location || '').trim() || `Ubicación ${mergedCount}`,
          countedPacks: entry.countedPacks || 0,
          countedLoose: entryLoose,
          totalFractions: entryTotal,
          batchNumber: entry.batchNumber || null,
          expirationDate: entry.expirationDate || null,
          imageUrl: entry.imageUrl || null,
        });
      }

      if (entry.noveltyEntries && entry.noveltyEntries.length > 0) {
        for (const novEntry of entry.noveltyEntries) {
          noveltyEntries.push(novEntry);
        }
      } else if (entry.hasNovelty) {
        const entryLoose = factor <= 1 ? 0 : (entry.countedLoose || 0);
        const entryTotal = (entry.countedPacks || 0) * factor + entryLoose;
        noveltyEntries.push({
          noveltyType: (entry.noveltyType || 'novedad_fisica').trim().toLowerCase(),
          countedPacks: entry.countedPacks || 0,
          countedLoose: entryLoose,
          quantity: entryTotal > 0 ? entryTotal : 1,
          location: (entry.location || '').trim() || null,
          batchNumber: entry.batchNumber || null,
          expirationDate: entry.expirationDate || null,
          notes: entry.noveltyNotes?.trim() || null,
          imageUrl: entry.imageUrl || null,
        });
      }
    }

    // Renormalizar total físico en cajas + fracciones
    const normalizedPhysical = formatStockBreakdown(totalPhysicalFractions, factor);

    // Ubicaciones únicas para metadato principal
    const uniqueLocations = Array.from(
      new Set(
        locationEntries
          .map((e) => e.location.trim())
          .filter((l) => l.length > 0)
      )
    );

    // Desglose consolidado por tipo de novedad
    const novByType = new Map<
      string,
      { totalQuantity: number; entriesCount: number; batches: string[]; notes: string[] }
    >();
    for (const n of noveltyEntries) {
      const nType = (n.noveltyType || 'novedad_fisica').trim().toLowerCase();
      const prev = novByType.get(nType) || {
        totalQuantity: 0,
        entriesCount: 0,
        batches: [],
        notes: [],
      };
      prev.totalQuantity += Number(n.quantity) || 0;
      prev.entriesCount += 1;
      if (n.batchNumber && !prev.batches.includes(n.batchNumber)) {
        prev.batches.push(n.batchNumber);
      }
      if (n.notes && !prev.notes.includes(n.notes)) {
        prev.notes.push(n.notes);
      }
      novByType.set(nType, prev);
    }

    const noveltyBreakdown: NoveltyTypeBreakdown[] = Array.from(novByType.entries()).map(
      ([nType, stats]) => {
        const b = formatStockBreakdown(stats.totalQuantity, factor);
        return {
          noveltyType: nType,
          label: getNoveltyTypeLabel(nType),
          totalQuantity: Number(stats.totalQuantity.toFixed(2)),
          packs: b.packs,
          loose: b.loose,
          formatted: b.formatted,
          entriesCount: stats.entriesCount,
          batches: stats.batches,
          notes: stats.notes,
        };
      }
    );

    const firstImage = group.find((g) => g.imageUrl)?.imageUrl || null;
    const firstBatch = group.find((g) => g.batchNumber)?.batchNumber || null;
    const firstExp = group.find((g) => g.expirationDate)?.expirationDate || null;
    const combinedNotes = noveltyEntries
      .map((n) => `${getNoveltyTypeLabel(n.noveltyType)} (${formatStockBreakdown(n.quantity, factor).formatted})${n.notes ? `: ${n.notes}` : ''}`)
      .join(' | ');

    return {
      ...base,
      packQuantity: factor,
      unitCost,
      boxCost,
      location: uniqueLocations.length > 0 ? uniqueLocations.join(' / ') : base.location || null,
      batchNumber: firstBatch,
      expirationDate: firstExp,
      imageUrl: firstImage,
      externalPacks: bestExternalPacks,
      externalLoose: bestExternalLoose,
      countedPacks: normalizedPhysical.packs,
      countedLoose: normalizedPhysical.loose,
      hasNovelty: noveltyEntries.length > 0,
      noveltyType: noveltyBreakdown.length === 1
        ? noveltyBreakdown[0].noveltyType
        : noveltyBreakdown.length > 1
        ? 'multiple'
        : base.noveltyType,
      noveltyNotes: combinedNotes || base.noveltyNotes,
      mergedCount,
      locationEntries,
      noveltyEntries,
      noveltyBreakdown,
    };
  });
}

export interface RawNoveltyRecord {
  id?: string;
  itemId: string | null;
  noveltyType: string;
  quantity: string | number;
  batchNumber?: string | null;
  expirationDate?: Date | string | null;
  imageUrl?: string | null;
  notes?: string | null;
  reportedBy: string;
  createdAt?: Date | string;
}

export interface ConsolidatedNoveltyGroup {
  key: string;
  itemId: string | null;
  sku: string;
  description: string;
  packQuantity: number;
  location: string | null;
  totalQuantity: number;
  formattedTotal: string;
  entriesCount: number;
  primaryImageUrl: string | null;
  breakdownByType: NoveltyTypeBreakdown[];
  entries: RawNoveltyRecord[];
}

/**
 * Consolida registros de novedades duplicados por ítem (para reportes y vista de novedades),
 * sumando el total afectado y detallando cuánto corresponde a cada tipo de novedad.
 */
export function consolidateNoveltiesByItem(
  novelties: RawNoveltyRecord[],
  items: Array<{
    id: string;
    sku: string;
    description: string;
    packQuantity: number;
    location?: string | null;
    imageUrl?: string | null;
  }> = []
): ConsolidatedNoveltyGroup[] {
  if (!novelties || novelties.length === 0) return [];

  const itemMap = new Map(items.map((i) => [i.id, i]));
  const groups = new Map<string, RawNoveltyRecord[]>();
  const order: string[] = [];

  for (let idx = 0; idx < novelties.length; idx++) {
    const nov = novelties[idx];
    const matching = nov.itemId ? itemMap.get(nov.itemId) : undefined;
    const key = matching
      ? `item:${matching.id}`
      : nov.itemId
      ? `item:${nov.itemId}`
      : `orphan:${nov.id || idx}`;

    const list = groups.get(key);
    if (list) {
      list.push(nov);
    } else {
      groups.set(key, [nov]);
      order.push(key);
    }
  }

  return order.map((key) => {
    const entries = groups.get(key)!;
    const first = entries[0];
    const matching = first.itemId ? itemMap.get(first.itemId) : undefined;
    const factor = Math.max(1, matching?.packQuantity || 1);

    let totalQuantity = 0;
    const byType = new Map<
      string,
      { totalQuantity: number; entriesCount: number; batches: string[]; notes: string[] }
    >();

    for (const entry of entries) {
      const qty = Number(entry.quantity) || 0;
      totalQuantity += qty;
      const nType = (entry.noveltyType || 'novedad_fisica').trim().toLowerCase();
      const prev = byType.get(nType) || {
        totalQuantity: 0,
        entriesCount: 0,
        batches: [],
        notes: [],
      };
      prev.totalQuantity += qty;
      prev.entriesCount += 1;
      if (entry.batchNumber && !prev.batches.includes(entry.batchNumber)) {
        prev.batches.push(entry.batchNumber);
      }
      if (entry.notes && !prev.notes.includes(entry.notes)) {
        prev.notes.push(entry.notes);
      }
      byType.set(nType, prev);
    }

    const breakdownByType: NoveltyTypeBreakdown[] = Array.from(byType.entries()).map(
      ([nType, stats]) => {
        const b = formatStockBreakdown(stats.totalQuantity, factor);
        return {
          noveltyType: nType,
          label: getNoveltyTypeLabel(nType),
          totalQuantity: Number(stats.totalQuantity.toFixed(2)),
          packs: b.packs,
          loose: b.loose,
          formatted: b.formatted,
          entriesCount: stats.entriesCount,
          batches: stats.batches,
          notes: stats.notes,
        };
      }
    );

    const totalBreakdown = formatStockBreakdown(totalQuantity, factor);
    const primaryImageUrl =
      entries.find((e) => e.imageUrl)?.imageUrl || matching?.imageUrl || null;

    return {
      key,
      itemId: first.itemId,
      sku: matching?.sku || 'N/A',
      description: matching?.description || first.notes || 'Ítem con novedad',
      packQuantity: factor,
      location: matching?.location || null,
      totalQuantity: Number(totalQuantity.toFixed(2)),
      formattedTotal: totalBreakdown.formatted,
      entriesCount: entries.length,
      primaryImageUrl,
      breakdownByType,
      entries,
    };
  });
}

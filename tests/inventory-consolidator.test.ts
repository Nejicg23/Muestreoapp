import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatStockBreakdown,
  calculateBreakdown,
  computeEffectiveItemCount,
  consolidateSessionData,
  consolidateQuickCountItems,
  consolidateNoveltiesByItem,
} from '../src/lib/inventory-consolidator';

describe('formatStockBreakdown', () => {
  it('desglosa cajas y fracciones cuando packQuantity > 1', () => {
    const res = formatStockBreakdown(218, 30);
    assert.equal(res.packs, 7);
    assert.equal(res.loose, 8);
    assert.equal(res.formatted, '7 u 8 f');
  });

  it('muestra solo cajas o solo fracciones cuando corresponde', () => {
    assert.equal(formatStockBreakdown(60, 30).formatted, '2 u');
    assert.equal(formatStockBreakdown(7, 20).formatted, '7 f');
    assert.equal(formatStockBreakdown(0, 30).formatted, '0 u');
  });

  it('trata factor 1x1 sin fracciones sueltas', () => {
    const res = formatStockBreakdown(12, 1);
    assert.equal(res.packs, 12);
    assert.equal(res.loose, 0);
    assert.equal(res.formatted, '12 u');
  });
});

describe('calculateBreakdown', () => {
  it('convierte entrada en cajas a unidades totales', () => {
    const res = calculateBreakdown(2.5, 'pack', 20);
    assert.equal(res.countedPacks, 2);
    assert.equal(res.countedLoose, 10);
    assert.equal(res.countedQuantity, 50);
  });

  it('convierte entrada en fracciones a cajas + fracciones', () => {
    const res = calculateBreakdown(55, 'unit', 20);
    assert.equal(res.countedPacks, 2);
    assert.equal(res.countedLoose, 15);
    assert.equal(res.countedQuantity, 55);
  });
});

describe('computeEffectiveItemCount', () => {
  it('suma conteos parciales en distintos pasillos y renormaliza cajas/fracciones', () => {
    const res = computeEffectiveItemCount(
      [
        { countedQuantity: 15, countedAt: '2026-12-01T10:00:00Z', isRecount: false },
        { countedQuantity: 20, countedAt: '2026-12-01T10:05:00Z', isRecount: false },
      ],
      30
    );
    assert.equal(res.total, 35);
    assert.equal(res.packs, 1);
    assert.equal(res.loose, 5);
    assert.equal(res.count, 2);
    assert.equal(res.hasRecount, false);
  });

  it('reemplaza conteos previos cuando existe un reconteo autorizado', () => {
    const res = computeEffectiveItemCount(
      [
        { countedQuantity: 8, countedAt: '2026-12-01T10:10:00Z', isRecount: true },
        { countedQuantity: 10, countedAt: '2026-12-01T10:00:00Z', isRecount: false },
      ],
      10
    );
    assert.equal(res.total, 8);
    assert.equal(res.packs, 0);
    assert.equal(res.loose, 8);
    assert.equal(res.hasRecount, true);
  });

  it('usa el último reconteo cuando hay múltiples reconteos sucesivos', () => {
    const res = computeEffectiveItemCount(
      [
        { countedQuantity: 10, countedAt: '2026-12-01T10:00:00Z', isRecount: false },
        { countedQuantity: 12, countedAt: '2026-12-01T10:10:00Z', isRecount: true },
        { countedQuantity: 9, countedAt: '2026-12-01T10:20:00Z', isRecount: true },
      ],
      1
    );
    assert.equal(res.total, 9);
    assert.equal(res.packs, 9);
    assert.equal(res.loose, 0);
    assert.equal(res.hasRecount, true);
  });

  it('suma conteos regulares registrados después del último reconteo', () => {
    const res = computeEffectiveItemCount(
      [
        { countedQuantity: 10, countedAt: '2026-12-01T10:00:00Z', isRecount: false },
        { countedQuantity: 6, countedAt: '2026-12-01T10:10:00Z', isRecount: true },
        { countedQuantity: 2, countedAt: '2026-12-01T10:15:00Z', isRecount: false },
      ],
      1
    );
    assert.equal(res.total, 8);
    assert.equal(res.hasRecount, true);
  });
});

describe('consolidateSessionData', () => {
  it('calcula sobrantes, faltantes, matched, uncounted e impacto financiero neto', () => {
    const items = [
      {
        id: 'item-match',
        sku: 'SKU-1',
        barcode: '111',
        description: 'Producto Exacto',
        systemStock: '20',
        packQuantity: 10,
        unitCostCalculated: '2.00',
        location: 'A1',
        requiresRecount: false,
      },
      {
        id: 'item-short',
        sku: 'SKU-2',
        barcode: '222',
        description: 'Producto Faltante Total',
        systemStock: '10',
        packQuantity: 1,
        unitCostCalculated: '5.00',
        location: 'A2',
        requiresRecount: true,
      },
      {
        id: 'item-surplus',
        sku: 'SKU-3',
        barcode: '333',
        description: 'Producto Sobrante',
        systemStock: '5',
        packQuantity: 1,
        unitCostCalculated: '4.00',
        location: 'B1',
        requiresRecount: false,
      },
      {
        id: 'item-uncounted',
        sku: 'SKU-4',
        barcode: null,
        description: 'Sin Contar',
        systemStock: '15',
        packQuantity: 5,
        unitCostCalculated: '1.00',
        location: 'B2',
        requiresRecount: false,
      },
    ];

    const counts = [
      {
        itemId: 'item-match',
        countedQuantity: '12',
        countedPacks: 1,
        countedLoose: '2',
        locationScanned: 'Pasillo A',
        isRecount: false,
        countedAt: '2026-12-01T09:00:00Z',
      },
      {
        itemId: 'item-match',
        countedQuantity: '8',
        countedPacks: 0,
        countedLoose: '8',
        locationScanned: 'Pasillo B',
        isRecount: false,
        countedAt: '2026-12-01T09:05:00Z',
      },
      // Operador contó 10, pero auditor hizo reconteo a 0 (faltante total)
      {
        itemId: 'item-short',
        countedQuantity: '10',
        countedPacks: 10,
        countedLoose: '0',
        isRecount: false,
        countedAt: '2026-12-01T09:00:00Z',
      },
      {
        itemId: 'item-short',
        countedQuantity: '0',
        countedPacks: 0,
        countedLoose: '0',
        isRecount: true,
        countedAt: '2026-12-01T09:30:00Z',
      },
      {
        itemId: 'item-surplus',
        countedQuantity: '8',
        countedPacks: 8,
        countedLoose: '0',
        isRecount: false,
        countedAt: '2026-12-01T09:10:00Z',
      },
    ];

    const { consolidated, summary } = consolidateSessionData(items, counts, [{ itemId: 'item-short' }]);

    const matchItem = consolidated.find((i) => i.id === 'item-match')!;
    assert.equal(matchItem.status, 'matched');
    assert.equal(matchItem.totalCounted, 20);
    assert.equal(matchItem.countedPacks, 2);
    assert.equal(matchItem.countedLoose, 0);
    assert.deepEqual(matchItem.locations, ['Pasillo A', 'Pasillo B']);

    const shortItem = consolidated.find((i) => i.id === 'item-short')!;
    assert.equal(shortItem.status, 'shortage');
    assert.equal(shortItem.totalCounted, 0);
    assert.equal(shortItem.difference, -10);
    assert.equal(shortItem.costImpact, -50);
    assert.equal(shortItem.hasNovelties, true);

    const surplusItem = consolidated.find((i) => i.id === 'item-surplus')!;
    assert.equal(surplusItem.status, 'surplus');
    assert.equal(surplusItem.difference, 3);
    assert.equal(surplusItem.costImpact, 12);

    const uncountedItem = consolidated.find((i) => i.id === 'item-uncounted')!;
    assert.equal(uncountedItem.status, 'uncounted');

    assert.equal(summary.totalItems, 4);
    assert.equal(summary.countedItems, 3);
    assert.equal(summary.uncountedItems, 1);
    assert.equal(summary.matchedItems, 1);
    assert.equal(summary.discrepantItems, 2);
    assert.equal(summary.totalSurplusCost, 12);
    assert.equal(summary.totalShortageCost, 50);
    assert.equal(summary.netCostImpact, -38);
  });
});


describe('consolidateQuickCountItems', () => {
  it('consolida conteos duplicados de un mismo ítem en 3 locaciones sin duplicar el stock teórico', () => {
    const result = consolidateQuickCountItems([
      {
        originalItemId: 'item-1',
        sku: 'MED-100',
        barcode: '786100',
        description: 'Paracetamol 500mg Caja x30',
        packQuantity: 30,
        unitCost: 0.5,
        boxCost: 15,
        location: 'Pasillo A',
        externalPacks: 3,
        externalLoose: 0,
        countedPacks: 1,
        countedLoose: 15,
      },
      {
        originalItemId: 'item-1',
        sku: 'MED-100',
        barcode: '786100',
        description: 'Paracetamol 500mg Caja x30',
        packQuantity: 30,
        unitCost: 0.5,
        boxCost: 15,
        location: 'Bodega B',
        externalPacks: 3,
        externalLoose: 0,
        countedPacks: 1,
        countedLoose: 20,
      },
      {
        originalItemId: 'item-1',
        sku: 'MED-100',
        barcode: '786100',
        description: 'Paracetamol 500mg Caja x30',
        packQuantity: 30,
        unitCost: 0.5,
        boxCost: 15,
        location: 'Mostrador',
        externalPacks: 0,
        externalLoose: 0,
        countedPacks: 0,
        countedLoose: 5,
      },
    ]);

    assert.equal(result.length, 1);
    const consolidated = result[0];
    // 45 + 50 + 5 = 100 fracciones -> 3 cajas y 10 fracciones
    assert.equal(consolidated.countedPacks, 3);
    assert.equal(consolidated.countedLoose, 10);
    // Stock sistema se mantiene en 3u 0f (no se triplica)
    assert.equal(consolidated.externalPacks, 3);
    assert.equal(consolidated.externalLoose, 0);
    assert.equal(consolidated.mergedCount, 3);
    assert.equal(consolidated.locationEntries.length, 3);
    assert.equal(consolidated.location, 'Pasillo A / Bodega B / Mostrador');
  });

  it('consolida duplicados en novedades detallando cantidades por cada tipo de novedad', () => {
    const result = consolidateQuickCountItems([
      {
        originalItemId: 'item-2',
        sku: 'MED-200',
        barcode: '786200',
        description: 'Ibuprofeno 400mg Caja x20',
        packQuantity: 20,
        unitCost: 1,
        location: 'Estante 1',
        batchNumber: 'L-01',
        expirationDate: '2026-12-30',
        externalPacks: 0,
        externalLoose: 0,
        countedPacks: 2,
        countedLoose: 0,
        hasNovelty: true,
        noveltyType: 'proxima_vencer',
        noveltyNotes: 'Vence en 30 días',
      },
      {
        originalItemId: 'item-2',
        sku: 'MED-200',
        barcode: '786200',
        description: 'Ibuprofeno 400mg Caja x20',
        packQuantity: 20,
        unitCost: 1,
        location: 'Estante 2',
        batchNumber: 'L-02',
        expirationDate: '2027-06-15',
        externalPacks: 0,
        externalLoose: 0,
        countedPacks: 0,
        countedLoose: 15,
        hasNovelty: true,
        noveltyType: 'mal_estado_averia',
        noveltyNotes: 'Blíster roto',
      },
      {
        originalItemId: 'item-2',
        sku: 'MED-200',
        barcode: '786200',
        description: 'Ibuprofeno 400mg Caja x20',
        packQuantity: 20,
        unitCost: 1,
        location: 'Bodega',
        batchNumber: 'L-01',
        expirationDate: '2026-12-30',
        externalPacks: 0,
        externalLoose: 0,
        countedPacks: 0,
        countedLoose: 10,
        hasNovelty: true,
        noveltyType: 'proxima_vencer',
        noveltyNotes: 'Segundo lote cercano',
      },
    ]);

    assert.equal(result.length, 1);
    const item = result[0];
    // Total: 40 + 15 + 10 = 65 fracc -> 3u 5f
    assert.equal(item.countedPacks, 3);
    assert.equal(item.countedLoose, 5);
    assert.equal(item.noveltyEntries.length, 3);
    assert.equal(item.noveltyBreakdown.length, 2);

    const prox = item.noveltyBreakdown.find((b) => b.noveltyType === 'proxima_vencer')!;
    assert.equal(prox.totalQuantity, 50);
    assert.equal(prox.formatted, '2 u 10 f');
    assert.equal(prox.entriesCount, 2);

    const averia = item.noveltyBreakdown.find((b) => b.noveltyType === 'mal_estado_averia')!;
    assert.equal(averia.totalQuantity, 15);
    assert.equal(averia.formatted, '15 f');
    assert.equal(averia.entriesCount, 1);
  });
});

describe('consolidateNoveltiesByItem', () => {
  it('agrupa novedades repetidas del mismo ítem y desglosa por tipo', () => {
    const groups = consolidateNoveltiesByItem(
      [
        {
          id: 'n1',
          itemId: 'item-1',
          noveltyType: 'mal_estado_averia',
          quantity: '10',
          batchNumber: 'L1',
          notes: 'Caja golpeada',
          reportedBy: 'Op1',
        },
        {
          id: 'n2',
          itemId: 'item-1',
          noveltyType: 'proxima_vencer',
          quantity: '25',
          batchNumber: 'L2',
          notes: 'Vence pronto',
          reportedBy: 'Op1',
        },
        {
          id: 'n3',
          itemId: 'item-1',
          noveltyType: 'mal_estado_averia',
          quantity: '5',
          batchNumber: 'L3',
          notes: 'Humedad',
          reportedBy: 'Op2',
        },
      ],
      [
        {
          id: 'item-1',
          sku: 'SKU-A',
          description: 'Amoxicilina x10',
          packQuantity: 10,
          location: 'A1',
        },
      ]
    );

    assert.equal(groups.length, 1);
    assert.equal(groups[0].totalQuantity, 40);
    assert.equal(groups[0].formattedTotal, '4 u');
    assert.equal(groups[0].entriesCount, 3);
    assert.equal(groups[0].breakdownByType.length, 2);

    const averia = groups[0].breakdownByType.find((b) => b.noveltyType === 'mal_estado_averia')!;
    assert.equal(averia.totalQuantity, 15);
    assert.equal(averia.formatted, '1 u 5 f');

    const prox = groups[0].breakdownByType.find((b) => b.noveltyType === 'proxima_vencer')!;
    assert.equal(prox.totalQuantity, 25);
    assert.equal(prox.formatted, '2 u 5 f');
  });
});

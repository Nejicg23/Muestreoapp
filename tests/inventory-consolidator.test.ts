import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatStockBreakdown,
  calculateBreakdown,
  computeEffectiveItemCount,
  consolidateSessionData,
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

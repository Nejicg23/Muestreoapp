import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateShortageItem,
  computeShortageConsolidation,
  parseEntryDate,
} from '../src/lib/shortage-surplus-utils';

describe('shortage-surplus duplicate detection and consolidation', () => {
  const existing = [
    {
      id: 'item-1',
      sku: '001527',
      barcode: '770123450001',
      description: 'Paracetamol 500mg Caja x 30',
    },
    {
      id: 'item-2',
      sku: '002010',
      barcode: null,
      description: 'Ibuprofeno 400mg Tabletas',
    },
  ];

  it('detecta duplicados por SKU, código de barras o descripción normalizada', () => {
    const bySku = findDuplicateShortageItem(existing, {
      sku: '  001527 ',
      description: 'Otro nombre',
    });
    assert.equal(bySku?.item.id, 'item-1');
    assert.equal(bySku?.matchedBy, 'sku');

    const byBarcode = findDuplicateShortageItem(existing, {
      sku: '999999',
      barcode: '770123450001',
      description: 'Otro nombre',
    });
    assert.equal(byBarcode?.item.id, 'item-1');
    assert.equal(byBarcode?.matchedBy, 'barcode');

    const byDesc = findDuplicateShortageItem(existing, {
      sku: '',
      description: '  ibuprofeno   400mg   tabletas ',
    });
    assert.equal(byDesc?.item.id, 'item-2');
    assert.equal(byDesc?.matchedBy, 'description');

    const none = findDuplicateShortageItem(existing, {
      sku: '009999',
      description: 'Alcohol Antiséptico 70%',
    });
    assert.equal(none, null);
  });

  it('calcula suma, resta/compensación, conciliación a 0 e inversión de signo correctamente', () => {
    // Faltante -5 + otro faltante -2 => suma a -7
    const inc = computeShortageConsolidation(
      { systemStock: 10, physicalCount: 5 },
      { systemTotal: 10, physicalTotal: 8 }
    );
    assert.equal(inc.previousDiff, -5);
    assert.equal(inc.incomingDiff, -2);
    assert.equal(inc.combinedSystem, 20);
    assert.equal(inc.combinedPhysical, 13);
    assert.equal(inc.combinedDiff, -7);
    assert.equal(inc.resultStatus, 'shortage');
    assert.equal(inc.effect, 'increased');

    // Faltante -5 + hallazgo físico +2 => resta al faltante (-3)
    const red = computeShortageConsolidation(
      { systemStock: 10, physicalCount: 5 },
      { systemTotal: 0, physicalTotal: 2 }
    );
    assert.equal(red.combinedDiff, -3);
    assert.equal(red.resultStatus, 'shortage');
    assert.equal(red.effect, 'reduced');

    // Faltante -5 + sobrante +5 => concilia a 0
    const rec = computeShortageConsolidation(
      { systemStock: 10, physicalCount: 5 },
      { systemTotal: 0, physicalTotal: 5 }
    );
    assert.equal(rec.combinedDiff, 0);
    assert.equal(rec.resultStatus, 'matched');
    assert.equal(rec.effect, 'reconciled');

    // Faltante -5 + sobrante +8 => invierte a sobrante +3
    const flip = computeShortageConsolidation(
      { systemStock: 10, physicalCount: 5 },
      { systemTotal: 0, physicalTotal: 8 }
    );
    assert.equal(flip.combinedDiff, 3);
    assert.equal(flip.resultStatus, 'surplus');
    assert.equal(flip.effect, 'flipped');
  });

  it('parsea fechas YYYY-MM-DD elegidas por el usuario sin devolver Invalid Date', () => {
    const d = parseEntryDate('2026-12-19');
    assert.equal(Number.isNaN(d.getTime()), false);
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 11);
    assert.equal(d.getDate(), 19);

    const fallback = parseEntryDate('fecha-invalida');
    assert.equal(Number.isNaN(fallback.getTime()), false);
  });
});

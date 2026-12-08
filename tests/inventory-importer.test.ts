import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStockUnits,
  parseValor,
  extractPackagingFactor,
  parseRowsMatrix,
} from '../src/lib/inventory-importer';

describe('inventory-importer parsing helpers', () => {
  it('parseStockUnits interpreta formatos de unidades y fracciones', () => {
    assert.deepEqual(parseStockUnits('2 u 5 f'), { packs: 2, loose: 5, rawString: '2 u 5 f' });
    assert.deepEqual(parseStockUnits('3u'), { packs: 3, loose: 0, rawString: '3u' });
    assert.deepEqual(parseStockUnits('7 f'), { packs: 0, loose: 7, rawString: '7 f' });
    assert.deepEqual(parseStockUnits('-'), { packs: 0, loose: 0, rawString: '-' });
    assert.deepEqual(parseStockUnits('15'), { packs: 0, loose: 15, rawString: '15' });
  });

  it('parseValor limpia monedas, espacios y comas decimales', () => {
    assert.equal(parseValor('$12.50'), 12.5);
    assert.equal(parseValor('USD 8,75'), 8.75);
    assert.equal(parseValor(-5), 0);
    assert.equal(parseValor(''), 0);
  });

  it('extractPackagingFactor detecta factores 1xN en nombres de productos', () => {
    const det30 = extractPackagingFactor('AMOXICILINA 500MG CAJA X 30 CAPS');
    assert.equal(det30.factor, 30);

    const det100 = extractPackagingFactor('GUANTES NITRILO 1x100');
    assert.equal(det100.factor, 100);
  });

  it('parseRowsMatrix mapea encabezados flexibles y calcula costos unitarios', () => {
    const rows = [
      ['Cód.Id', 'Cod. Barra', 'Producto', 'Stk-Sis', 'Costo Promedio'],
      ['INT-001', '770123450001', 'IBUPROFENO 400MG 1x20', '2 u 5 f', '$10.00'],
      ['INT-002', '770123450002', 'ALCOHOL 70% FRASCO 1x1', '4 u', '3.50'],
    ];

    const parsed = parseRowsMatrix(rows);
    assert.equal(parsed.length, 2);

    assert.equal(parsed[0].internalCode, 'INT-001');
    assert.equal(parsed[0].barcode, '770123450001');
    assert.equal(parsed[0].factor, 20);
    assert.equal(parsed[0].calculatedStock, 45);
    assert.equal(parsed[0].boxCost, 10);
    assert.equal(parsed[0].unitCostCalculated, 0.5);

    assert.equal(parsed[1].factor, 1);
    assert.equal(parsed[1].calculatedStock, 4);
    assert.equal(parsed[1].boxCost, 3.5);
  });
});

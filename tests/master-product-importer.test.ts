import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMasterProductsMatrix,
  parseMasterProductsCSV,
} from '../src/lib/master-product-importer';

describe('master-product-importer', () => {
  it('parsea formato COSTO.xlsx (Cód.Id, Cod. Barra, Descripción, Costo Prom., PVP) e ignora reportes Crystal', () => {
    const rows = [
      ['inInventarioAlfabetico.rpt', '', '', '', ''],
      ['Cód.Id', 'Cod. Barra', 'Descripción', 'Costo Prom.', 'PVP'],
      ['001527', '7861061100763', '6 COPIN COMx25MGx100', '10.5339', '$17.00'],
      ['041697', 'SINCODIGO', 'ABANIX SUSx30ML', '2,4560', '3,68'],
      ['Página 1 de 5', '', '', '', ''],
    ];

    const parsed = parseMasterProductsMatrix(rows);
    assert.equal(parsed.length, 2);

    assert.equal(parsed[0].sku, '001527');
    assert.equal(parsed[0].barcode, '7861061100763');
    assert.equal(parsed[0].boxCost, 17);
    assert.equal(parsed[0].unitCostCalculated, 10.5339);

    assert.equal(parsed[1].sku, '041697');
    assert.equal(parsed[1].barcode, '041697');
    assert.equal(parsed[1].boxCost, 3.68);
    assert.equal(parsed[1].unitCostCalculated, 2.456);
  });

  it('deduplica SKUs repetidos y calcula costo unitario automáticamente a partir de factor 1xN', () => {
    const csv = [
      'SKU,Producto,Valor,Ubicación',
      'MED-1,AMOXICILINA 500MG 1x30,15.00,Pasillo A',
      'MED-1,AMOXICILINA 500MG 1x30 ACTUALIZADA,18.00,Pasillo B',
    ].join('\n');

    const parsed = parseMasterProductsCSV(csv);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].sku, 'MED-1');
    assert.equal(parsed[0].description, 'AMOXICILINA 500MG 1x30 ACTUALIZADA');
    assert.equal(parsed[0].packQuantity, 30);
    assert.equal(parsed[0].boxCost, 18);
    assert.equal(parsed[0].unitCostCalculated, 0.6);
    assert.equal(parsed[0].location, 'Pasillo B');
  });
});

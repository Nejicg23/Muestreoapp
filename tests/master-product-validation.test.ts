import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateMasterProductUpdate } from '../src/lib/master-product-validation';

describe('validateMasterProductUpdate', () => {
  it('normaliza campos válidos y recalcula costo unitario automáticamente (boxCost / packQuantity)', () => {
    const res = validateMasterProductUpdate({
      id: 'prod-123',
      sku: '  001234  ',
      barcode: ' 7701234567890 ',
      description: '  Amoxicilina 500mg Caja x 30  ',
      boxCost: 15,
      packQuantity: 30,
      autoCalculateUnitCost: true,
      location: ' Pasillo A ',
      isActive: true,
      reason: 'Corregir factor importado',
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.data.sku, '001234');
    assert.equal(res.data.barcode, '7701234567890');
    assert.equal(res.data.description, 'Amoxicilina 500mg Caja x 30');
    assert.equal(res.data.boxCost, '15.00');
    assert.equal(res.data.packQuantity, 30);
    assert.equal(res.data.unitCostCalculated, '0.5000');
    assert.equal(res.data.location, 'Pasillo A');
    assert.equal(res.data.reason, 'Corregir factor importado');
  });

  it('respeta costo unitario manual cuando autoCalculateUnitCost es false', () => {
    const res = validateMasterProductUpdate({
      id: 'prod-123',
      sku: '103962',
      description: 'Producto con Costo Promedio propio',
      boxCost: 29.99,
      packQuantity: 10,
      unitCostCalculated: 1.855,
      autoCalculateUnitCost: false,
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.data.boxCost, '29.99');
    assert.equal(res.data.unitCostCalculated, '1.8550');
    assert.equal(res.data.barcode, null);
    assert.equal(res.data.location, null);
  });

  it('rechaza SKU vacío, descripción vacía, precio negativo o factor inválido', () => {
    assert.equal(
      validateMasterProductUpdate({
        id: 'p1',
        sku: '   ',
        description: 'Valido',
        boxCost: 10,
        packQuantity: 1,
      }).ok,
      false
    );

    assert.equal(
      validateMasterProductUpdate({
        id: 'p1',
        sku: 'SKU-1',
        description: '',
        boxCost: 10,
        packQuantity: 1,
      }).ok,
      false
    );

    assert.equal(
      validateMasterProductUpdate({
        id: 'p1',
        sku: 'SKU-1',
        description: 'Valido',
        boxCost: -5,
        packQuantity: 1,
      }).ok,
      false
    );

    assert.equal(
      validateMasterProductUpdate({
        id: 'p1',
        sku: 'SKU-1',
        description: 'Valido',
        boxCost: 10,
        packQuantity: 0,
      }).ok,
      false
    );

    assert.equal(
      validateMasterProductUpdate({
        id: 'p1',
        sku: 'SKU-1',
        description: 'Valido',
        boxCost: 10,
        packQuantity: 2.5,
      }).ok,
      false
    );
  });
});

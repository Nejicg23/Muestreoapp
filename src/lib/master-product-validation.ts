export interface MasterProductUpdateInput {
  id: string;
  sku: string;
  barcode?: string | null;
  description: string;
  boxCost: number;
  packQuantity: number;
  unitCostCalculated?: number | null;
  autoCalculateUnitCost?: boolean;
  location?: string | null;
  isActive?: boolean;
  reason?: string;
}

export interface NormalizedMasterProductUpdate {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  boxCost: string;
  boxCostNum: number;
  packQuantity: number;
  unitCostCalculated: string;
  unitCostNum: number;
  location: string | null;
  isActive: boolean;
  reason: string;
}

export type ValidateMasterProductUpdateResult =
  | { ok: true; data: NormalizedMasterProductUpdate }
  | { ok: false; error: string };

/**
 * Valida y normaliza los campos editables de un Producto Maestro (Base Madre).
 * Soporta recálculo automático de costo unitario (boxCost / packQuantity) o valor manual.
 */
export function validateMasterProductUpdate(
  input: MasterProductUpdateInput
): ValidateMasterProductUpdateResult {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id) {
    return { ok: false, error: 'Identificador de producto inválido.' };
  }

  const sku = typeof input.sku === 'string' ? input.sku.trim().slice(0, 100) : '';
  if (!sku) {
    return { ok: false, error: 'El SKU / Cód. Id es obligatorio.' };
  }

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (!description) {
    return { ok: false, error: 'El nombre o descripción del producto es obligatorio.' };
  }

  const boxCostNum = Number(input.boxCost);
  if (!Number.isFinite(boxCostNum) || boxCostNum < 0) {
    return { ok: false, error: 'El precio / costo por caja debe ser un número mayor o igual a 0.' };
  }

  const packQuantity = Number(input.packQuantity);
  if (!Number.isInteger(packQuantity) || packQuantity <= 0 || packQuantity > 100000) {
    return {
      ok: false,
      error: 'El factor de empaque debe ser un número entero mayor a 0.',
    };
  }

  let unitCostNum: number;
  if (input.autoCalculateUnitCost !== false || input.unitCostCalculated === undefined || input.unitCostCalculated === null) {
    unitCostNum = boxCostNum > 0 ? boxCostNum / packQuantity : 0;
  } else {
    const manualUnit = Number(input.unitCostCalculated);
    if (!Number.isFinite(manualUnit) || manualUnit < 0) {
      return {
        ok: false,
        error: 'El costo unitario debe ser un número mayor o igual a 0.',
      };
    }
    unitCostNum = manualUnit;
  }

  const barcode =
    typeof input.barcode === 'string' ? input.barcode.trim().slice(0, 100) || null : null;
  const location =
    typeof input.location === 'string' ? input.location.trim().slice(0, 100) || null : null;
  const isActive = typeof input.isActive === 'boolean' ? input.isActive : true;
  const reason =
    typeof input.reason === 'string' && input.reason.trim().length > 0
      ? input.reason.trim().slice(0, 300)
      : 'Depuración y corrección de producto en Base Madre';

  return {
    ok: true,
    data: {
      id,
      sku,
      barcode,
      description,
      boxCost: boxCostNum.toFixed(2),
      boxCostNum,
      packQuantity,
      unitCostCalculated: unitCostNum.toFixed(4),
      unitCostNum,
      location,
      isActive,
      reason,
    },
  };
}

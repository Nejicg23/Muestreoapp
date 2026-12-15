"use client";

import React, { useState } from 'react';
import {
  X,
  Save,
  RefreshCw,
  AlertCircle,
  Pencil,
  Calculator,
} from 'lucide-react';
import {
  updateMasterProductAction,
  type UpdatedMasterProductDTO,
} from '@/app/actions/master-product-actions';

export interface EditableMasterProduct {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  boxCost: string | number;
  packQuantity: number;
  unitCostCalculated: string | number | null;
  location: string | null;
  isActive: boolean;
}

interface EditMasterProductModalProps {
  product: EditableMasterProduct;
  onClose: () => void;
  onSaved: (updated: UpdatedMasterProductDTO) => void;
}

export default function EditMasterProductModal({
  product,
  onClose,
  onSaved,
}: EditMasterProductModalProps) {
  const initialBoxCost = Number(product.boxCost || 0);
  const initialPack = Math.max(1, Number(product.packQuantity || 1));
  const initialUnitCost = Number(product.unitCostCalculated || 0);
  const expectedAutoUnit = initialBoxCost > 0 ? initialBoxCost / initialPack : 0;
  // Si el ítem tenía un Costo Promedio independiente (distinto a boxCost / factor), no sobrescribirlo por accidente
  const startsAsAuto =
    initialUnitCost === 0 || Math.abs(initialUnitCost - expectedAutoUnit) < 0.005;

  const [sku, setSku] = useState(product.sku || '');
  const [barcode, setBarcode] = useState(product.barcode || '');
  const [description, setDescription] = useState(product.description || '');
  const [boxCost, setBoxCost] = useState(String(initialBoxCost));
  const [packQuantity, setPackQuantity] = useState(String(initialPack));
  const [unitCost, setUnitCost] = useState(
    initialUnitCost > 0 ? initialUnitCost.toFixed(4) : expectedAutoUnit.toFixed(4)
  );
  const [autoCalcUnit, setAutoCalcUnit] = useState(startsAsAuto);
  const [location, setLocation] = useState(product.location || '');
  const [isActive, setIsActive] = useState(Boolean(product.isActive));
  const [reason, setReason] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedBox = Number(boxCost);
  const parsedPack = parseInt(packQuantity, 10);
  const computedAutoUnit =
    Number.isFinite(parsedBox) && parsedBox >= 0 && Number.isInteger(parsedPack) && parsedPack > 0
      ? parsedBox / parsedPack
      : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanSku = sku.trim();
    const cleanDesc = description.trim();
    const boxNum = parseFloat(boxCost);
    const packNum = parseInt(packQuantity, 10);
    const unitNum = parseFloat(unitCost);

    if (!cleanSku) {
      setError('El código SKU / Cód. Id es obligatorio.');
      return;
    }
    if (!cleanDesc) {
      setError('El nombre o descripción del producto es obligatorio.');
      return;
    }
    if (!Number.isFinite(boxNum) || boxNum < 0) {
      setError('El precio / costo por caja debe ser un número mayor o igual a 0.');
      return;
    }
    if (!Number.isInteger(packNum) || packNum <= 0) {
      setError('El factor de empaque debe ser un entero mayor a 0.');
      return;
    }
    if (!autoCalcUnit && (!Number.isFinite(unitNum) || unitNum < 0)) {
      setError('El costo unitario debe ser un número mayor o igual a 0.');
      return;
    }

    setIsSaving(true);
    try {
      const res = await updateMasterProductAction({
        id: product.id,
        sku: cleanSku,
        barcode: barcode.trim() || null,
        description: cleanDesc,
        boxCost: boxNum,
        packQuantity: packNum,
        unitCostCalculated: autoCalcUnit ? undefined : unitNum,
        autoCalculateUnitCost: autoCalcUnit,
        location: location.trim() || null,
        isActive,
        reason: reason.trim() || undefined,
      });

      if (!res.success || !res.product) {
        setError(res.error || 'No se pudieron guardar los cambios.');
        return;
      }

      onSaved(res.product);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error inesperado al guardar.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={() => !isSaving && onClose()}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full sm:max-w-lg max-h-[92dvh] sm:max-h-[90dvh] rounded-t-2xl sm:rounded-2xl bg-[#141416] border-t sm:border border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Encabezado fijo */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 sm:px-5 sm:py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
              <Pencil className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white leading-tight truncate">
                Editar Producto en Base Madre
              </h2>
              <p className="text-[11px] text-[#A1A1AA] truncate">
                Nombre, códigos, precios y factor de empaque
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
            aria-label="Cerrar modal de edición"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Cuerpo desplazable */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-4 space-y-3">
          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Nombre / Descripción */}
          <div>
            <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
              Nombre / Descripción *
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={isSaving}
              required
              placeholder="Ej. Paracetamol 500mg Caja x 20"
              className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
            />
          </div>

          {/* SKU y Código de Barras */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            <div>
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Código SKU / Id *
              </label>
              <input
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                disabled={isSaving}
                required
                placeholder="Ej. 001234"
                className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm font-mono text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div>
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Cód. de Barras
              </label>
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                disabled={isSaving}
                placeholder="Opcional"
                className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm font-mono text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {/* Precio Caja y Factor de Empaque */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            <div>
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Precio / Caja ($) *
              </label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={boxCost}
                onChange={(e) => setBoxCost(e.target.value)}
                disabled={isSaving}
                required
                className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div>
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Factor (1xN) *
              </label>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                min="1"
                value={packQuantity}
                onChange={(e) => setPackQuantity(e.target.value)}
                disabled={isSaving}
                required
                className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {/* Costo Unitario / Fracción */}
          <div className="p-2.5 sm:p-3 rounded-xl bg-[#0E0E10] border border-white/[0.08] space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="text-[11px] sm:text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Calculator className="w-3.5 h-3.5 text-cyan-400" />
                <span>Costo Unitario ($)</span>
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoCalcUnit}
                  disabled={isSaving}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAutoCalcUnit(checked);
                    if (checked) {
                      setUnitCost(computedAutoUnit.toFixed(4));
                    }
                  }}
                  className="rounded border-white/20 bg-[#1B1B1F] accent-cyan-400"
                />
                <span>Auto (Precio ÷ Factor)</span>
              </label>
            </div>

            {autoCalcUnit ? (
              <div className="flex items-center justify-between text-xs font-mono px-3 py-1.5 rounded-lg bg-[#1B1B1F] border border-white/[0.06]">
                <span className="text-[#A1A1AA]">
                  ${Number.isFinite(parsedBox) ? parsedBox.toFixed(2) : '0.00'} ÷{' '}
                  {Number.isInteger(parsedPack) && parsedPack > 0 ? parsedPack : 1}
                </span>
                <span className="text-emerald-400 font-bold">
                  ${computedAutoUnit.toFixed(4)}
                </span>
              </div>
            ) : (
              <input
                type="number"
                inputMode="decimal"
                step="0.0001"
                min="0"
                value={unitCost}
                onChange={(e) => setUnitCost(e.target.value)}
                disabled={isSaving}
                className="w-full px-3 py-1.5 rounded-lg bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm font-mono text-emerald-300 focus:outline-none focus:border-cyan-400"
              />
            )}
          </div>

          {/* Ubicación y Estado */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            <div>
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Ubicación
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                disabled={isSaving}
                placeholder="Ej. Pasillo A"
                className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="flex flex-col justify-end">
              <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
                Estado
              </label>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setIsActive((prev) => !prev)}
                className={`w-full px-3 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer truncate ${
                  isActive
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-rose-500/15 border-rose-500/35 text-rose-300 hover:bg-rose-500/20'
                }`}
              >
                {isActive ? 'Activo' : 'Inactivo'}
              </button>
            </div>
          </div>

          {/* Motivo para bitácora */}
          <div>
            <label className="block text-[11px] sm:text-xs font-semibold text-slate-300 mb-1">
              Motivo del ajuste (opcional)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={isSaving}
              placeholder="Ej. Factor importado mal desde Excel"
              className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-sm text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
            />
          </div>
        </div>

        {/* Pie fijo siempre visible por encima de BottomNav y teclado móvil */}
        <div
          className="shrink-0 flex items-center justify-end gap-2 px-4 pt-3 sm:px-5 border-t border-white/[0.08] bg-[#141416]"
          style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        >
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#0C0C0E] text-xs font-bold disabled:opacity-40 cursor-pointer inline-flex items-center justify-center gap-1.5"
          >
            {isSaving ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>{isSaving ? 'Guardando...' : 'Guardar Cambios'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

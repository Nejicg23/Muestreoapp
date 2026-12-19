'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  X,
  PlusCircle,
  FileWarning,
  RefreshCw,
  Calendar,
  TrendingDown,
  TrendingUp,
  CheckCircle2,
  ArrowRightLeft,
} from 'lucide-react';
import {
  formatStockBreakdown,
  NOVELTY_TYPE_OPTIONS,
} from '@/lib/inventory-consolidator';
import {
  computeShortageConsolidation,
} from '@/lib/shortage-surplus-utils';
import type { ShortageSurplusItem } from '@/app/actions/shortage-surplus';

export interface DuplicateCandidatePayload {
  sessionId: string;
  sku: string;
  barcode: string | null;
  description: string;
  packQuantity: number;
  boxCost: number;
  systemPacks: number;
  systemLoose: number;
  physicalPacks: number;
  physicalLoose: number;
  location: string | null;
  notes: string | null;
  registeredAt: string;
}

interface DuplicateShortageDialogProps {
  existingItem: ShortageSurplusItem;
  matchedBy: 'sku' | 'barcode' | 'description';
  candidate: DuplicateCandidatePayload;
  isSubmitting: boolean;
  onCancel: () => void;
  onConsolidateSum: () => Promise<void>;
  onAddAsNovelty: (novelty: {
    noveltyType: string;
    quantity: number;
    batchNumber: string | null;
    expirationDate: string | null;
    notes: string | null;
  }) => Promise<void>;
}

function formatSignedDiff(diff: number, packQuantity: number): string {
  if (Math.abs(diff) < 0.0001) return '0 u (Cuadrado)';
  const absFmt = formatStockBreakdown(Math.abs(diff), packQuantity).formatted;
  return `${diff > 0 ? '+' : '-'}${absFmt} (${diff > 0 ? '+' : ''}${diff} f)`;
}

export default function DuplicateShortageDialog({
  existingItem,
  matchedBy,
  candidate,
  isSubmitting,
  onCancel,
  onConsolidateSum,
  onAddAsNovelty,
}: DuplicateShortageDialogProps) {
  const factor = Math.max(1, existingItem.packQuantity || candidate.packQuantity || 1);

  const calc = useMemo(() => {
    const incomingSystem =
      candidate.systemPacks * factor + (factor <= 1 ? 0 : candidate.systemLoose);
    const incomingPhysical =
      candidate.physicalPacks * factor + (factor <= 1 ? 0 : candidate.physicalLoose);
    return computeShortageConsolidation(
      {
        systemStock: existingItem.systemStock,
        physicalCount: existingItem.totalCounted,
      },
      {
        systemTotal: incomingSystem,
        physicalTotal: incomingPhysical,
      }
    );
  }, [existingItem, candidate, factor]);

  const [mode, setMode] = useState<'sum' | 'novelty'>('sum');
  const [noveltyType, setNoveltyType] = useState<string>('novedad_fisica');
  const [noveltyQty, setNoveltyQty] = useState<string>(() => {
    const suggested =
      Math.abs(calc.incomingDiff) > 0
        ? Math.abs(calc.incomingDiff)
        : calc.incomingPhysical > 0
        ? calc.incomingPhysical
        : 1;
    return String(suggested);
  });
  const [noveltyBatch, setNoveltyBatch] = useState('');
  const [noveltyExpiry, setNoveltyExpiry] = useState('');
  const [noveltyNotes, setNoveltyNotes] = useState(candidate.notes || '');

  const matchLabel =
    matchedBy === 'sku'
      ? 'mismo código SKU'
      : matchedBy === 'barcode'
      ? 'mismo código de barras'
      : 'mismo nombre/descripción';

  const effectBadge = (() => {
    switch (calc.effect) {
      case 'reconciled':
        return {
          cls: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300',
          icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
          text: 'Compensa exactamente la diferencia anterior → queda en 0 (Conciliado)',
        };
      case 'reduced':
        return {
          cls: 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300',
          icon: <TrendingUp className="w-3.5 h-3.5 shrink-0" />,
          text: 'Resta / compensa parte de la diferencia ya ingresada',
        };
      case 'increased':
        return {
          cls: 'bg-rose-500/15 border-rose-500/35 text-rose-300',
          icon: <TrendingDown className="w-3.5 h-3.5 shrink-0" />,
          text: 'Suma a la diferencia ya ingresada en el mismo sentido',
        };
      case 'flipped':
        return {
          cls: 'bg-indigo-500/15 border-indigo-500/35 text-indigo-300',
          icon: <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />,
          text: 'Supera la diferencia anterior e invierte el signo (faltante ⇄ sobrante)',
        };
      default:
        return {
          cls: 'bg-white/[0.06] border-white/[0.12] text-slate-300',
          icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
          text: 'Mantiene la diferencia neta actual (entrada cuadrada)',
        };
    }
  })();

  const handleConfirm = async () => {
    if (mode === 'sum') {
      await onConsolidateSum();
    } else {
      const qty = Math.max(0.01, parseFloat(noveltyQty) || 1);
      await onAddAsNovelty({
        noveltyType,
        quantity: qty,
        batchNumber: noveltyBatch.trim() || null,
        expirationDate: noveltyExpiry || null,
        notes: noveltyNotes.trim() || null,
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={() => !isSubmitting && onCancel()}
    >
      <div
        className="w-full sm:max-w-lg max-h-[92dvh] rounded-t-2xl sm:rounded-2xl bg-[#141416] border-t sm:border border-amber-500/35 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-start justify-between gap-3 px-4 py-3.5 border-b border-white/[0.08]">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white leading-tight">
                Ítem ya registrado en el listado
              </h2>
              <p className="text-[11px] text-amber-200/80 mt-0.5">
                Coincidencia detectada por {matchLabel}. Elige si deseas consolidar sumando/restando o añadirlo como novedad.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] cursor-pointer shrink-0"
            aria-label="Cerrar diálogo de duplicado"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-3.5 text-xs">
          {/* Ficha del ítem existente */}
          <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.08] space-y-1">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-mono text-[11px] font-bold text-cyan-300">
                SKU: {existingItem.sku} • 1x{factor}
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-[#A1A1AA] font-mono">
                <Calendar className="w-3 h-3 text-cyan-400" />
                Ingresado: {new Date(existingItem.registeredAt).toLocaleDateString('es-ES')}
              </span>
            </div>
            <div className="text-sm font-bold text-white leading-snug">
              {existingItem.description}
            </div>
          </div>

          {/* Selector de acción: Sumar / Consolidar vs Añadir como Novedad */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setMode('sum')}
              className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                mode === 'sum'
                  ? 'bg-cyan-500/15 border-cyan-400/60 text-white'
                  : 'bg-[#111113] border-white/[0.08] text-[#A1A1AA] hover:text-white'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold text-xs">
                <PlusCircle className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>Sumar / Consolidar</span>
              </div>
              <p className="text-[10px] text-[#A1A1AA] mt-0.5 leading-snug">
                Calcula si suma o resta al saldo ya ingresado
              </p>
            </button>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setMode('novelty')}
              className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                mode === 'novelty'
                  ? 'bg-amber-500/15 border-amber-400/60 text-white'
                  : 'bg-[#111113] border-white/[0.08] text-[#A1A1AA] hover:text-white'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold text-xs">
                <FileWarning className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Añadir como Novedad</span>
              </div>
              <p className="text-[10px] text-[#A1A1AA] mt-0.5 leading-snug">
                Registra incidencia sin alterar el conteo actual
              </p>
            </button>
          </div>

          {mode === 'sum' ? (
            <div className="space-y-2.5">
              {/* Desglose matemático en vivo */}
              <div className="rounded-xl bg-[#0E0E10] border border-white/[0.08] divide-y divide-white/[0.06] font-mono text-[11px]">
                <div className="p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[#A1A1AA] font-sans block text-[10px]">
                      Ya ingresado (Fís {calc.previousPhysical} / Sis {calc.previousSystem})
                    </span>
                    <strong className="text-white">Saldo actual</strong>
                  </div>
                  <span
                    className={`font-bold ${
                      calc.previousDiff < 0
                        ? 'text-rose-400'
                        : calc.previousDiff > 0
                        ? 'text-cyan-300'
                        : 'text-emerald-400'
                    }`}
                  >
                    {formatSignedDiff(calc.previousDiff, factor)}
                  </span>
                </div>

                <div className="p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[#A1A1AA] font-sans block text-[10px]">
                      Nuevo ingreso (Fís {calc.incomingPhysical} / Sis {calc.incomingSystem})
                    </span>
                    <strong className="text-white">Movimiento a aplicar</strong>
                  </div>
                  <span
                    className={`font-bold ${
                      calc.incomingDiff < 0
                        ? 'text-rose-400'
                        : calc.incomingDiff > 0
                        ? 'text-cyan-300'
                        : 'text-slate-300'
                    }`}
                  >
                    {formatSignedDiff(calc.incomingDiff, factor)}
                  </span>
                </div>

                <div className="p-3 bg-white/[0.03] flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[#A1A1AA] font-sans block text-[10px]">
                      Consolidado (Fís {calc.combinedPhysical} / Sis {calc.combinedSystem})
                    </span>
                    <strong className="text-white text-xs font-sans">Resultado final</strong>
                  </div>
                  <span
                    className={`font-bold text-xs ${
                      calc.combinedDiff < 0
                        ? 'text-rose-400'
                        : calc.combinedDiff > 0
                        ? 'text-cyan-300'
                        : 'text-emerald-400'
                    }`}
                  >
                    {formatSignedDiff(calc.combinedDiff, factor)}
                  </span>
                </div>
              </div>

              <div
                className={`p-2.5 rounded-xl border text-[11px] font-medium flex items-center gap-2 ${effectBadge.cls}`}
              >
                {effectBadge.icon}
                <span>{effectBadge.text}</span>
              </div>
            </div>
          ) : (
            <div className="space-y-3 p-3 rounded-xl bg-[#0E0E10] border border-white/[0.08]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Tipo de Novedad
                  </label>
                  <select
                    value={noveltyType}
                    disabled={isSubmitting}
                    onChange={(e) => setNoveltyType(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-xs text-white focus:outline-none focus:border-amber-400"
                  >
                    {NOVELTY_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Cantidad afectada (fracc.)
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    step="any"
                    value={noveltyQty}
                    disabled={isSubmitting}
                    onChange={(e) => setNoveltyQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Lote (opcional)
                  </label>
                  <input
                    type="text"
                    value={noveltyBatch}
                    disabled={isSubmitting}
                    onChange={(e) => setNoveltyBatch(e.target.value)}
                    placeholder="Ej. L-2026"
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Vencimiento (opcional)
                  </label>
                  <input
                    type="date"
                    value={noveltyExpiry}
                    disabled={isSubmitting}
                    onChange={(e) => setNoveltyExpiry(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                  Detalle de la Novedad
                </label>
                <input
                  type="text"
                  value={noveltyNotes}
                  disabled={isSubmitting}
                  onChange={(e) => setNoveltyNotes(e.target.value)}
                  placeholder="Ej. Caja averiada en estantería / producto cruzado..."
                  className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-base sm:text-xs text-white focus:outline-none focus:border-amber-400"
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer fijo */}
        <div
          className="shrink-0 px-4 pt-3 border-t border-white/[0.08] bg-[#141416] flex items-center gap-2"
          style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        >
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => void handleConfirm()}
            className={`flex-1 px-4 py-2.5 rounded-xl text-[#0C0C0E] text-xs font-bold disabled:opacity-40 cursor-pointer inline-flex items-center justify-center gap-1.5 ${
              mode === 'sum'
                ? 'bg-cyan-500 hover:bg-cyan-400'
                : 'bg-amber-400 hover:bg-amber-300'
            }`}
          >
            {isSubmitting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {isSubmitting
                ? 'Procesando...'
                : mode === 'sum'
                ? 'Confirmar y Consolidar'
                : 'Registrar como Novedad'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

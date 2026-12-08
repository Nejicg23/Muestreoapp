"use client";

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Save, AlertCircle, CheckCircle2 } from 'lucide-react';

export default function MasterProductCreatePage() {
  const router = useRouter();
  const [formData, setFormData] = useState({
    sku: '',
    barcode: '',
    description: '',
    boxCost: '',
    packQuantity: '1',
    location: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setIsSubmitting(true);

    try {
      const sku = formData.sku.trim();
      const description = formData.description.trim();
      const boxCost = parseFloat(formData.boxCost);
      const packQuantity = parseInt(formData.packQuantity, 10) || 1;

      if (!sku) throw new Error('El SKU / Cód. Id es obligatorio.');
      if (!description) throw new Error('La descripción es obligatoria.');
      if (Number.isNaN(boxCost) || boxCost < 0) {
        throw new Error('El costo por caja debe ser un número mayor o igual a 0.');
      }

      const res = await fetch('/api/master-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku,
          barcode: formData.barcode.trim() || undefined,
          description,
          boxCost,
          packQuantity,
          location: formData.location.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Error del servidor al guardar producto');
      }

      setSuccess(`Producto ${data.product.sku} guardado correctamente en Base Madre.`);
      setTimeout(() => {
        router.push('/admin/master-products');
      }, 900);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-6 py-6 pb-24 space-y-5">
      <div className="flex items-center gap-3 bg-[#141416] p-4 sm:p-5 rounded-2xl border border-white/[0.08]">
        <Link
          href="/admin/master-products"
          className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-300 shrink-0"
          aria-label="Volver a Base Madre"
        >
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white">Nuevo Producto Maestro</h1>
          <p className="text-xs text-[#A1A1AA]">
            Registra un producto individual en el catálogo permanente de Base Madre.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="bg-[#141416] border border-white/[0.08] rounded-2xl p-4 sm:p-6 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              SKU / Cód. Id *
            </label>
            <input
              type="text"
              required
              value={formData.sku}
              onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
              placeholder="Ej: 001527"
              className="md-input"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Código de Barras (EAN)
            </label>
            <input
              type="text"
              value={formData.barcode}
              onChange={(e) => setFormData({ ...formData, barcode: e.target.value })}
              placeholder="Ej: 7861061100763"
              className="md-input"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-300">
            Descripción / Nombre del Producto *
          </label>
          <input
            type="text"
            required
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            placeholder="Ej: AMOXICILINA 500MG CAJA X 30"
            className="md-input"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Costo por Caja / PVP ($) *
            </label>
            <input
              type="number"
              required
              min="0"
              step="0.01"
              value={formData.boxCost}
              onChange={(e) => setFormData({ ...formData, boxCost: e.target.value })}
              placeholder="0.00"
              className="md-input font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Factor de Empaque (1xN) *
            </label>
            <input
              type="number"
              required
              min="1"
              step="1"
              value={formData.packQuantity}
              onChange={(e) => setFormData({ ...formData, packQuantity: e.target.value })}
              placeholder="1"
              className="md-input font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Ubicación
            </label>
            <input
              type="text"
              value={formData.location}
              onChange={(e) => setFormData({ ...formData, location: e.target.value })}
              placeholder="Ej: Pasillo A - Estante 2"
              className="md-input"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/[0.08]">
          <Link
            href="/admin/master-products"
            className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200"
          >
            Cancelar
          </Link>
          <button
            type="submit"
            disabled={isSubmitting}
            className="px-5 py-2.5 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{isSubmitting ? 'Guardando...' : 'Guardar Producto'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

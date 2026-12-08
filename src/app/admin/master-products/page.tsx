"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Search,
  Plus,
  Package,
  Barcode,
  MapPin,
  DollarSign,
  Layers,
  ChevronLeft,
  ChevronRight,
  X,
  Eye,
  AlertCircle,
} from 'lucide-react';

interface MasterProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  description: string;
  boxCost: string | number;
  packQuantity: number;
  unitCostCalculated: string | number | null;
  location: string | null;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

const PAGE_SIZE = 36;

export default function MasterProductsPage() {
  const [products, setProducts] = useState<MasterProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [selectedProduct, setSelectedProduct] = useState<MasterProductRow | null>(null);

  // Debounce de 300ms en búsqueda y reinicio de página
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Carga paginada con AbortController para prevenir condiciones de carrera
  useEffect(() => {
    const controller = new AbortController();

    async function loadProducts() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(PAGE_SIZE),
        });
        if (debouncedSearch) {
          params.set('q', debouncedSearch);
        }

        const res = await fetch(`/api/master-products?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Error al cargar productos maestros');
        }

        setProducts(Array.isArray(data.products) ? data.products : []);
        setTotalCount(Number(data.totalCount ?? data.total ?? 0));
        setTotalPages(Math.max(1, Number(data.totalPages ?? 1)));
      } catch (e: unknown) {
        if (e instanceof Error && e.name === 'AbortError') return;
        const message = e instanceof Error ? e.message : 'Error al cargar productos';
        setError(message);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadProducts();
    return () => controller.abort();
  }, [debouncedSearch, page]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 pb-24 space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#141416] p-5 rounded-2xl border border-white/[0.08]">
        <div className="flex items-center gap-3">
          <Link
            href="/admin"
            className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-300 transition-colors shrink-0"
            aria-label="Volver al Panel de Administración"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Base Madre — Productos Maestros
            </h1>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              {loading
                ? 'Consultando catálogo maestro...'
                : `${totalCount.toLocaleString('es-ES')} producto${totalCount === 1 ? '' : 's'} ${debouncedSearch ? `para "${debouncedSearch}"` : 'registrados'}`}
            </p>
          </div>
        </div>

        <Link
          href="/admin/master-products/create"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-semibold transition-colors shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Nuevo Producto</span>
        </Link>
      </div>

      {/* Barra de búsqueda */}
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#71717A] pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por Cód. Id / SKU, Descripción o Código de Barras..."
          className="w-full pl-10 pr-10 py-3 bg-[#17171A] border border-white/[0.1] rounded-xl text-sm text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400 transition-colors"
          aria-label="Buscar productos por Cód. Id, Descripción o Código de Barras"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#71717A] hover:text-white p-1"
            aria-label="Limpiar búsqueda"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center gap-3 text-rose-300 text-sm">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Listado */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-36 md-skeleton rounded-2xl" />
          ))}
        </div>
      ) : products.length === 0 ? (
        <div className="p-10 text-center rounded-2xl bg-[#141416] border border-white/[0.08] space-y-2">
          <Package className="w-10 h-10 text-[#71717A] mx-auto" />
          <p className="text-sm font-semibold text-white">No se encontraron productos</p>
          <p className="text-xs text-[#A1A1AA]">
            {debouncedSearch
              ? 'Intenta con otro código interno, código de barras o palabra clave.'
              : 'Aún no hay productos cargados en la base madre.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {products.map((product) => (
            <div
              key={product.id}
              className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08] hover:border-cyan-500/40 transition-colors flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-mono font-bold text-cyan-300 bg-cyan-950/60 border border-cyan-800/50 px-2 py-0.5 rounded-md">
                    SKU: {product.sku}
                  </span>
                  <span className="text-[11px] font-mono text-[#A1A1AA] bg-white/[0.05] px-2 py-0.5 rounded-md">
                    1x{product.packQuantity || 1}
                  </span>
                </div>

                {product.barcode && product.barcode !== product.sku && (
                  <div className="text-[11px] font-mono text-[#71717A] mt-1.5 flex items-center gap-1">
                    <Barcode className="w-3 h-3 shrink-0" />
                    <span className="truncate">{product.barcode}</span>
                  </div>
                )}

                <div className="text-sm font-semibold text-white mt-2 line-clamp-2">
                  {product.description || '—'}
                </div>
              </div>

              <div className="pt-2.5 border-t border-white/[0.06] flex items-center justify-between gap-2">
                <div className="text-xs space-y-0.5">
                  <div className="text-emerald-400 font-mono font-bold">
                    Unit: ${Number(product.unitCostCalculated || product.boxCost || 0).toFixed(4)}
                  </div>
                  <div className="text-[#71717A] font-mono text-[11px]">
                    Caja: ${Number(product.boxCost || 0).toFixed(2)}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedProduct(product)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-white transition-colors cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Detalles</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Paginación */}
      {!loading && totalPages > 1 && (
        <div className="flex items-center justify-between gap-4 pt-2 border-t border-white/[0.08]">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#17171A] border border-white/[0.08] text-xs font-medium text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            Anterior
          </button>

          <span className="text-xs text-[#A1A1AA] font-mono">
            Página {page} de {totalPages}
          </span>

          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#17171A] border border-white/[0.08] text-xs font-medium text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            Siguiente
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Modal de Detalles del Producto */}
      {selectedProduct && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedProduct(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[#141416] border border-white/[0.12] p-5 space-y-4 shadow-2xl animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-mono uppercase tracking-wider text-cyan-400">
                  Ficha de Producto Maestro
                </span>
                <h2 className="text-base font-bold text-white mt-0.5 leading-snug">
                  {selectedProduct.description}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                aria-label="Cerrar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <Package className="w-3.5 h-3.5" /> SKU / Cód. Id
                </div>
                <div className="font-mono font-bold text-white break-all">{selectedProduct.sku}</div>
              </div>

              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <Barcode className="w-3.5 h-3.5" /> Código de Barras
                </div>
                <div className="font-mono text-white break-all">
                  {selectedProduct.barcode || 'No asignado'}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <DollarSign className="w-3.5 h-3.5" /> Costo por Caja
                </div>
                <div className="font-mono font-bold text-emerald-400">
                  ${Number(selectedProduct.boxCost || 0).toFixed(2)}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <DollarSign className="w-3.5 h-3.5" /> Costo Unitario
                </div>
                <div className="font-mono font-bold text-cyan-300">
                  ${Number(selectedProduct.unitCostCalculated || 0).toFixed(4)}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <Layers className="w-3.5 h-3.5" /> Empaque
                </div>
                <div className="font-mono text-white">1x{selectedProduct.packQuantity || 1}</div>
              </div>

              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                <div className="text-[#71717A] flex items-center gap-1 mb-1">
                  <MapPin className="w-3.5 h-3.5" /> Ubicación
                </div>
                <div className="text-white truncate">
                  {selectedProduct.location || 'Sin ubicación'}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[#71717A] pt-2 border-t border-white/[0.08]">
              <span>
                Estado:{' '}
                <strong className={selectedProduct.isActive ? 'text-emerald-400' : 'text-rose-400'}>
                  {selectedProduct.isActive ? 'Activo' : 'Inactivo'}
                </strong>
              </span>
              <span className="font-mono">ID: {selectedProduct.id.slice(0, 8)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

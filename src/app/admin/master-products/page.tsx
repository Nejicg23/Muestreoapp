"use client";

import React, { useState, useEffect, useCallback } from 'react';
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
  Upload,
  Database,
  CheckCircle2,
  FileSpreadsheet,
  RefreshCw,
  Pencil,
} from 'lucide-react';
import EditMasterProductModal from './EditMasterProductModal';
import {
  parseMasterProductsBuffer,
  parseMasterProductsCSV,
  type ParsedMasterProduct,
} from '@/lib/master-product-importer';
import {
  bulkUpsertMasterProductsAction,
  listSessionsForMasterSyncAction,
  syncMasterFromSessionAction,
  type UpdatedMasterProductDTO,
} from '@/app/actions/master-product-actions';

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

interface SessionSummary {
  id: string;
  title: string;
  itemCount: number;
  createdAt: string;
}

const PAGE_SIZE = 36;
const UPLOAD_BATCH_SIZE = 400;

export default function MasterProductsPage() {
  const [products, setProducts] = useState<MasterProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState<MasterProductRow | null>(null);
  const [editingProduct, setEditingProduct] = useState<MasterProductRow | null>(null);

  // Modal Importar Excel/CSV
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [parsedItems, setParsedItems] = useState<ParsedMasterProduct[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);

  // Modal Alimentar desde Sesión
  const [isSessionSyncOpen, setIsSessionSyncOpen] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [isSyncingSession, setIsSyncingSession] = useState(false);
  const [sessionSyncError, setSessionSyncError] = useState<string | null>(null);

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
  }, [debouncedSearch, page, reloadTick]);

  const handleSelectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportFileName(file.name);

    try {
      const lower = file.name.toLowerCase();
      let items: ParsedMasterProduct[];
      if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
        const text = await file.text();
        items = parseMasterProductsCSV(text);
      } else {
        const buffer = await file.arrayBuffer();
        items = parseMasterProductsBuffer(buffer);
      }

      if (items.length === 0) {
        setParsedItems([]);
        setImportError(
          'No se detectaron productos válidos. Verifica que el archivo tenga columnas de SKU/Cód.Id (o Cod. Barra) y Descripción/Producto.'
        );
        return;
      }

      setParsedItems(items);
    } catch (err: unknown) {
      setParsedItems([]);
      setImportError(err instanceof Error ? err.message : 'No se pudo leer el archivo seleccionado.');
    }
  };

  const handleConfirmImport = async () => {
    if (parsedItems.length === 0) return;
    setIsImporting(true);
    setImportError(null);
    setImportProgress({ done: 0, total: parsedItems.length });

    let totalProcessed = 0;
    try {
      for (let i = 0; i < parsedItems.length; i += UPLOAD_BATCH_SIZE) {
        const batch = parsedItems.slice(i, i + UPLOAD_BATCH_SIZE);
        const res = await bulkUpsertMasterProductsAction(
          batch,
          importFileName || 'Archivo Excel/CSV'
        );
        if (!res.success) {
          throw new Error(res.error || 'Error importando lote a Base Madre');
        }
        totalProcessed += res.processedCount || batch.length;
        setImportProgress({
          done: Math.min(parsedItems.length, i + batch.length),
          total: parsedItems.length,
        });
      }

      setIsImportOpen(false);
      setParsedItems([]);
      setImportFileName('');
      setPage(1);
      setReloadTick((t) => t + 1);
      setBanner({
        type: 'ok',
        text: `Base Madre actualizada: ${totalProcessed.toLocaleString('es-ES')} productos creados/actualizados correctamente.`,
      });
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : 'Error durante la importación.');
    } finally {
      setIsImporting(false);
      setImportProgress(null);
    }
  };

  const openSessionSyncModal = useCallback(async () => {
    setIsSessionSyncOpen(true);
    setSessionSyncError(null);
    setLoadingSessions(true);
    try {
      const res = await listSessionsForMasterSyncAction();
      if (res.success) {
        const withItems = res.sessions.filter((s) => s.itemCount > 0);
        setSessions(withItems);
        setSelectedSessionId(withItems[0]?.id || '');
      } else {
        setSessionSyncError(res.error || 'No se pudieron cargar las sesiones');
      }
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const handleConfirmSessionSync = async () => {
    if (!selectedSessionId) return;
    setIsSyncingSession(true);
    setSessionSyncError(null);
    try {
      const res = await syncMasterFromSessionAction(selectedSessionId);
      if (!res.success) {
        setSessionSyncError(res.error || 'No se pudo sincronizar la sesión');
        return;
      }

      setIsSessionSyncOpen(false);
      setPage(1);
      setReloadTick((t) => t + 1);
      setBanner({
        type: 'ok',
        text: `Base Madre alimentada desde la sesión: ${(res.processedCount || 0).toLocaleString('es-ES')} productos sincronizados.`,
      });
    } finally {
      setIsSyncingSession(false);
    }
  };

  const handleProductUpdated = useCallback((updated: UpdatedMasterProductDTO) => {
    setProducts((prev) =>
      prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
    );
    setSelectedProduct((prev) =>
      prev && prev.id === updated.id ? { ...prev, ...updated } : prev
    );
    setEditingProduct(null);
    setBanner({
      type: 'ok',
      text: `Producto "${updated.sku} — ${updated.description}" actualizado correctamente en Base Madre.`,
    });
  }, []);

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-5 pb-24 space-y-5 overflow-x-hidden">
      {/* Encabezado */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-[#141416] p-4 sm:p-5 rounded-2xl border border-white/[0.08]">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/admin"
            className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-300 transition-colors shrink-0"
            aria-label="Volver al Panel de Administración"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-2xl font-bold text-white tracking-tight leading-tight">
              Base Madre — Productos Maestros
            </h1>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              {loading
                ? 'Consultando catálogo maestro...'
                : `${totalCount.toLocaleString('es-ES')} producto${totalCount === 1 ? '' : 's'} ${debouncedSearch ? `para "${debouncedSearch}"` : 'registrados'}`}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 lg:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setParsedItems([]);
              setImportFileName('');
              setIsImportOpen(true);
            }}
            className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Upload className="w-4 h-4 shrink-0" />
            <span>Importar Excel / CSV</span>
          </button>

          <button
            type="button"
            onClick={openSessionSyncModal}
            className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Database className="w-4 h-4 shrink-0" />
            <span>Desde Sesión</span>
          </button>

          <Link
            href="/admin/master-products/create"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-semibold transition-colors"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Nuevo Producto</span>
          </Link>
        </div>
      </div>

      {/* Banner de confirmación */}
      {banner && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-medium border flex items-center justify-between gap-3 ${
            banner.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="p-1 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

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
        <div className="p-8 sm:p-10 text-center rounded-2xl bg-[#141416] border border-white/[0.08] space-y-3">
          <Package className="w-10 h-10 text-[#71717A] mx-auto" />
          <p className="text-sm font-semibold text-white">No se encontraron productos</p>
          <p className="text-xs text-[#A1A1AA] max-w-md mx-auto">
            {debouncedSearch
              ? 'Intenta con otro código interno, código de barras o palabra clave.'
              : 'Puedes alimentar la Base Madre subiendo tu Excel/CSV (ej. COSTO.xlsx), sincronizando una sesión ya cargada o creando productos manualmente.'}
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
                  <div className="flex items-center gap-1.5">
                    {!product.isActive && (
                      <span className="text-[10px] font-semibold text-rose-300 bg-rose-500/15 border border-rose-500/30 px-1.5 py-0.5 rounded-md">
                        Inactivo
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-[#A1A1AA] bg-white/[0.05] px-2 py-0.5 rounded-md">
                      1x{product.packQuantity || 1}
                    </span>
                  </div>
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
                    Caja/PVP: ${Number(product.boxCost || 0).toFixed(2)}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditingProduct(product)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-semibold text-cyan-300 transition-colors cursor-pointer"
                    aria-label={`Editar ${product.description}`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedProduct(product)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-white transition-colors cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Ver</span>
                  </button>
                </div>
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

      {/* Modal: Importar Excel / CSV a Base Madre */}
      {isImportOpen && (
        <div
          className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !isImporting && setIsImportOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[#141416] border border-white/[0.12] p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white">Importar Excel / CSV a Base Madre</h2>
                  <p className="text-[11px] text-[#A1A1AA]">
                    Inserta nuevos SKUs y actualiza costos/descripciones existentes automáticamente.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isImporting}
                onClick={() => setIsImportOpen(false)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block border-2 border-dashed border-white/[0.15] hover:border-cyan-400/60 rounded-2xl p-5 text-center cursor-pointer bg-[#1B1B1F] transition-colors">
              <Upload className="w-7 h-7 text-cyan-400 mx-auto mb-2" />
              <span className="text-xs font-semibold text-white block">
                {importFileName || 'Toca para seleccionar archivo .xlsx, .xls o .csv'}
              </span>
              <span className="text-[11px] text-[#71717A] block mt-1">
                Columnas compatibles: Cód.Id / SKU, Cod. Barra, Descripción / Producto, Costo Prom., PVP / Valor, Factor
              </span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv,.txt"
                disabled={isImporting}
                onChange={handleSelectFile}
                className="hidden"
              />
            </label>

            {importError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{importError}</span>
              </div>
            )}

            {parsedItems.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-emerald-400 font-semibold">
                    {parsedItems.length.toLocaleString('es-ES')} productos únicos listos para cargar
                  </span>
                  <span className="text-[11px] text-[#71717A]">Vista previa (primeros 5)</span>
                </div>

                <div className="rounded-xl bg-[#0C0C0E] border border-white/[0.08] divide-y divide-white/[0.06] text-xs">
                  {parsedItems.slice(0, 5).map((item) => (
                    <div key={item.sku} className="p-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] text-cyan-300">
                          {item.sku} {item.barcode && item.barcode !== item.sku ? `• ${item.barcode}` : ''} • 1x{item.packQuantity}
                        </div>
                        <div className="text-white truncate">{item.description}</div>
                      </div>
                      <div className="text-right font-mono shrink-0 text-[11px]">
                        <div className="text-emerald-400">${item.unitCostCalculated.toFixed(4)}</div>
                        <div className="text-[#71717A]">${item.boxCost.toFixed(2)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {importProgress && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono text-cyan-300">
                  <span>Importando lotes...</span>
                  <span>
                    {importProgress.done} / {importProgress.total}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-200"
                    style={{
                      width: `${Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
              <button
                type="button"
                disabled={isImporting}
                onClick={() => setIsImportOpen(false)}
                className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={parsedItems.length === 0 || isImporting}
                onClick={handleConfirmImport}
                className="px-4 py-2 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-semibold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
              >
                {isImporting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{isImporting ? 'Guardando...' : 'Cargar a Base Madre'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Alimentar Base Madre desde Sesión existente */}
      {isSessionSyncOpen && (
        <div
          className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !isSyncingSession && setIsSessionSyncOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[#141416] border border-white/[0.12] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <Database className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white">Alimentar desde Sesión</h2>
                  <p className="text-[11px] text-[#A1A1AA]">
                    Copia o actualiza los productos de una sesión hacia la Base Madre.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSyncingSession}
                onClick={() => setIsSessionSyncOpen(false)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {sessionSyncError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {sessionSyncError}
              </div>
            )}

            {loadingSessions ? (
              <div className="py-6 text-center text-xs text-[#A1A1AA]">Cargando sesiones...</div>
            ) : sessions.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#A1A1AA]">
                No hay sesiones con productos cargados todavía.
              </div>
            ) : (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-300 block">
                  Selecciona la sesión fuente
                </label>
                <select
                  value={selectedSessionId}
                  onChange={(e) => setSelectedSessionId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-xs text-white focus:outline-none focus:border-amber-400"
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.itemCount} productos)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
              <button
                type="button"
                disabled={isSyncingSession}
                onClick={() => setIsSessionSyncOpen(false)}
                className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!selectedSessionId || isSyncingSession}
                onClick={handleConfirmSessionSync}
                className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#0C0C0E] text-xs font-semibold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
              >
                {isSyncingSession && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{isSyncingSession ? 'Sincronizando...' : 'Sincronizar a Base Madre'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Detalles del Producto */}
      {selectedProduct && (
        <div
          className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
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
                  <DollarSign className="w-3.5 h-3.5" /> Costo por Caja / PVP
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

            <div className="flex items-center justify-between gap-3 text-[11px] text-[#71717A] pt-3 border-t border-white/[0.08]">
              <div className="flex items-center gap-3">
                <span>
                  Estado:{' '}
                  <strong className={selectedProduct.isActive ? 'text-emerald-400' : 'text-rose-400'}>
                    {selectedProduct.isActive ? 'Activo' : 'Inactivo'}
                  </strong>
                </span>
                <span className="font-mono">ID: {selectedProduct.id.slice(0, 8)}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = selectedProduct;
                  setSelectedProduct(null);
                  setEditingProduct(target);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-xs font-semibold text-cyan-300 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Editar producto</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Edición de Producto Maestro */}
      {editingProduct && (
        <EditMasterProductModal
          product={editingProduct}
          onClose={() => setEditingProduct(null)}
          onSaved={handleProductUpdated}
        />
      )}
    </div>
  );
}

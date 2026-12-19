'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import {
  ArrowLeft,
  Plus,
  Search,
  TrendingDown,
  TrendingUp,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Printer,
  ShieldCheck,
  RefreshCw,
  Edit3,
  Trash2,
  History,
  X,
  AlertTriangle,
  Lock,
  Unlock,
  Scale,
  MapPin,
  DollarSign,
  ChevronDown,
  ChevronUp,
  Check,
  Calendar,
} from 'lucide-react';
import {
  type ShortageSurplusItem,
  type ShortageSurplusSessionSummary,
  type CatalogSuggestion,
  listShortageSurplusSessionsAction,
  createShortageSurplusSessionAction,
  loadShortageSurplusSessionAction,
  searchCatalogForShortageAction,
  addShortageSurplusItemAction,
  reviseShortageSurplusItemAction,
  consolidateShortageSurplusItemAction,
  addShortageSurplusNoveltyAction,
  deleteShortageSurplusItemAction,
} from '@/app/actions/shortage-surplus';
import { closeInventorySession } from '@/app/actions/sync';
import {
  formatStockBreakdown,
  type InventorySummary,
} from '@/lib/inventory-consolidator';
import {
  enqueueOfflineMutation,
  isLikelyNetworkError,
  OFFLINE_SYNC_COMPLETED_EVENT,
} from '@/lib/offline-sync-manager';
import { findDuplicateShortageItem } from '@/lib/shortage-surplus-utils';
import DuplicateShortageDialog, {
  type DuplicateCandidatePayload,
} from './DuplicateShortageDialog';

interface ActiveSessionPayload {
  session: {
    id: string;
    title: string;
    status: string;
    createdBy: string;
    createdAt: string;
    closedAt: string | null;
    closedHash: string | null;
  };
  items: ShortageSurplusItem[];
  summary: InventorySummary;
}

interface Props {
  currentUser: {
    id: string;
    username: string;
    fullName: string;
    role: 'admin' | 'auditor' | 'operator';
  };
  initialSessions: ShortageSurplusSessionSummary[];
  initialActiveSession: ActiveSessionPayload | null;
}

export default function ShortageSurplusClient({
  currentUser,
  initialSessions,
  initialActiveSession,
}: Props) {
  const [sessions, setSessions] = useState<ShortageSurplusSessionSummary[]>(initialSessions);
  const [active, setActive] = useState<ActiveSessionPayload | null>(initialActiveSession);
  const [isLoadingSession, setIsLoadingSession] = useState(false);

  // Modal crear nueva sesión persistente
  const [isNewSessionModalOpen, setIsNewSessionModalOpen] = useState(false);
  const [newSessionTitle, setNewSessionTitle] = useState(
    () => `Seguimiento ${new Date().toLocaleDateString('es-ES')}`
  );
  const [isCreatingSession, setIsCreatingSession] = useState(false);

  // Formulario de registro de ítem (Físico vs Sistema)
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [description, setDescription] = useState('');
  const [packQuantity, setPackQuantity] = useState<number>(1);
  const [boxCost, setBoxCost] = useState<string>('');
  const [systemPacks, setSystemPacks] = useState<number>(0);
  const [systemLoose, setSystemLoose] = useState<number>(0);
  const [physicalPacks, setPhysicalPacks] = useState<number>(0);
  const [physicalLoose, setPhysicalLoose] = useState<number>(0);
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [entryDate, setEntryDate] = useState<string>(() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });
  const [isAddingItem, setIsAddingItem] = useState(false);

  // Diálogo de consolidación / novedad al detectar un ítem duplicado en el listado
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    existingItem: ShortageSurplusItem;
    matchedBy: 'sku' | 'barcode' | 'description';
    candidate: DuplicateCandidatePayload;
  } | null>(null);
  const [isResolvingDuplicate, setIsResolvingDuplicate] = useState(false);

  // Autocompletado opcional contra Base Madre
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogSuggestion[]>([]);
  const [isSearchingCatalog, setIsSearchingCatalog] = useState(false);

  // Filtros de la lista de ítems
  const [filterType, setFilterType] = useState<'all' | 'shortage' | 'surplus' | 'matched'>('all');
  const [listSearch, setListSearch] = useState('');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  // Modal de Revisión / Corrección de un ítem existente
  const [reviseTarget, setReviseTarget] = useState<ShortageSurplusItem | null>(null);
  const [revSystemPacks, setRevSystemPacks] = useState<number>(0);
  const [revSystemLoose, setRevSystemLoose] = useState<number>(0);
  const [revPhysicalPacks, setRevPhysicalPacks] = useState<number>(0);
  const [revPhysicalLoose, setRevPhysicalLoose] = useState<number>(0);
  const [revLocation, setRevLocation] = useState('');
  const [revNotes, setRevNotes] = useState('');
  const [isRevising, setIsRevising] = useState(false);

  // Cierre opcional de sesión
  const [isClosingSession, setIsClosingSession] = useState(false);

  // Mensajes de feedback
  const [banner, setBanner] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Búsqueda debounce en catálogo maestro
  useEffect(() => {
    const q = catalogQuery.trim();
    if (q.length < 2) {
      setCatalogResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsSearchingCatalog(true);
      try {
        const res = await searchCatalogForShortageAction(q);
        if (!cancelled && res.success) {
          setCatalogResults(res.results);
        }
      } finally {
        if (!cancelled) setIsSearchingCatalog(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [catalogQuery]);

  const isClosed = active?.session.status === 'closed';

  // Cálculo en vivo del formulario
  const liveCalc = useMemo(() => {
    const factor = Math.max(1, Math.floor(Number(packQuantity) || 1));
    const sysTotal = (Math.max(0, systemPacks) * factor) + (factor <= 1 ? 0 : Math.max(0, systemLoose));
    const phyTotal = (Math.max(0, physicalPacks) * factor) + (factor <= 1 ? 0 : Math.max(0, physicalLoose));
    const diff = phyTotal - sysTotal;
    const boxCostNum = Math.max(0, parseFloat(boxCost) || 0);
    const unitCost = factor > 0 ? boxCostNum / factor : 0;
    const costImpact = diff * unitCost;
    const diffFormatted = formatStockBreakdown(Math.abs(diff), factor).formatted;
    return {
      factor,
      sysTotal,
      phyTotal,
      diff,
      unitCost,
      costImpact,
      diffFormatted,
      status:
        Math.abs(diff) < 0.0001
          ? ('matched' as const)
          : diff < 0
          ? ('shortage' as const)
          : ('surplus' as const),
    };
  }, [packQuantity, systemPacks, systemLoose, physicalPacks, physicalLoose, boxCost]);

  // Estadísticas en vivo de la sesión activa
  const sessionStats = useMemo(() => {
    const items = active?.items || [];
    let shortages = 0;
    let surpluses = 0;
    let corrected = 0;
    let shortageCost = 0;
    let surplusCost = 0;

    for (const item of items) {
      if (item.status === 'shortage') {
        shortages++;
        shortageCost += Math.abs(item.costImpact);
      } else if (item.status === 'surplus') {
        surpluses++;
        surplusCost += item.costImpact;
      } else if (item.status === 'matched') {
        corrected++;
      }
    }

    return {
      total: items.length,
      shortages,
      surpluses,
      corrected,
      shortageCost,
      surplusCost,
      netImpact: surplusCost - shortageCost,
    };
  }, [active]);

  // Lista filtrada
  const filteredItems = useMemo(() => {
    const items = active?.items || [];
    const q = listSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (filterType !== 'all' && item.status !== filterType) return false;
      if (!q) return true;
      return (
        item.description.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode && item.barcode.toLowerCase().includes(q)) ||
        (item.location && item.location.toLowerCase().includes(q)) ||
        (item.notes && item.notes.toLowerCase().includes(q))
      );
    });
  }, [active, filterType, listSearch]);

  const refreshSessionsAndActive = async (targetId?: string) => {
    const listRes = await listShortageSurplusSessionsAction();
    if (listRes.success) {
      setSessions(listRes.sessions);
    }
    const idToLoad = targetId || active?.session.id;
    if (idToLoad) {
      const loadRes = await loadShortageSurplusSessionAction(idToLoad);
      if (loadRes.success && loadRes.session && loadRes.summary) {
        setActive({
          session: loadRes.session,
          items: loadRes.items || [],
          summary: loadRes.summary,
        });
      }
    }
  };

  // Recargar automáticamente cuando la sincronización offline envíe cambios pendientes al servidor
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSynced = () => {
      void refreshSessionsAndActive(active?.session.id);
    };
    window.addEventListener(OFFLINE_SYNC_COMPLETED_EVENT, onSynced);
    return () => {
      window.removeEventListener(OFFLINE_SYNC_COMPLETED_EVENT, onSynced);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.session.id]);

  const handleSelectSession = async (sessionId: string) => {
    if (!sessionId) return;
    setIsLoadingSession(true);
    setBanner(null);
    try {
      const res = await loadShortageSurplusSessionAction(sessionId);
      if (res.success && res.session && res.summary) {
        setActive({
          session: res.session,
          items: res.items || [],
          summary: res.summary,
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'No se pudo cargar la sesión.' });
      }
    } finally {
      setIsLoadingSession(false);
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSessionTitle.trim()) return;
    setIsCreatingSession(true);
    setBanner(null);
    try {
      const res = await createShortageSurplusSessionAction({ title: newSessionTitle });
      if (res.success && res.sessionId) {
        setIsNewSessionModalOpen(false);
        await refreshSessionsAndActive(res.sessionId);
        setBanner({
          type: 'ok',
          text: 'Sesión persistente creada. Puedes agregar ítems y volver a revisarlos o corregirlos cuando lo necesites.',
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'No se pudo crear la sesión.' });
      }
    } finally {
      setIsCreatingSession(false);
    }
  };

  const handlePickCatalogItem = (suggestion: CatalogSuggestion) => {
    setSku(suggestion.sku);
    setBarcode(suggestion.barcode || '');
    setDescription(suggestion.description);
    setPackQuantity(Math.max(1, suggestion.packQuantity || 1));
    setBoxCost(suggestion.boxCost > 0 ? suggestion.boxCost.toFixed(2) : '');
    setLocation(suggestion.location || '');
    setCatalogQuery('');
    setCatalogResults([]);
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active) {
      setBanner({ type: 'error', text: 'Primero crea o selecciona una sesión persistente.' });
      return;
    }
    if (!description.trim()) {
      setBanner({ type: 'error', text: 'Ingresa el nombre o descripción del ítem.' });
      return;
    }

    const resetAddForm = () => {
      setSku('');
      setBarcode('');
      setDescription('');
      setPackQuantity(1);
      setBoxCost('');
      setSystemPacks(0);
      setSystemLoose(0);
      setPhysicalPacks(0);
      setPhysicalLoose(0);
      setLocation('');
      setNotes('');
    };

    const payload: DuplicateCandidatePayload = {
      sessionId: active.session.id,
      sku: sku.trim(),
      barcode: barcode.trim() || null,
      description: description.trim(),
      packQuantity: Math.max(1, packQuantity || 1),
      boxCost: parseFloat(boxCost) || 0,
      systemPacks,
      systemLoose: packQuantity <= 1 ? 0 : systemLoose,
      physicalPacks,
      physicalLoose: packQuantity <= 1 ? 0 : physicalLoose,
      location: location.trim() || null,
      notes: notes.trim() || null,
      registeredAt: entryDate,
    };

    // Detectar si el ítem ya existe en el listado activo para mostrar el diálogo de consolidación o novedad
    const duplicateMatch = findDuplicateShortageItem(active.items, {
      sku: payload.sku,
      barcode: payload.barcode,
      description: payload.description,
    });
    if (duplicateMatch) {
      setDuplicatePrompt({
        existingItem: duplicateMatch.item,
        matchedBy: duplicateMatch.matchedBy,
        candidate: payload,
      });
      return;
    }

    setIsAddingItem(true);
    setBanner(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineMutation(
          'shortage_add_item',
          `Faltante/Sobrante: ${payload.description}`,
          payload
        );
        resetAddForm();
        setBanner({
          type: 'ok',
          text: 'Sin conexión: ítem guardado en modo offline. Se sincronizará automáticamente al recuperar señal.',
        });
        return;
      }

      const res = await addShortageSurplusItemAction(payload);

      if (res.success) {
        await refreshSessionsAndActive(active.session.id);
        resetAddForm();
        setBanner({
          type: 'ok',
          text: 'Ítem registrado y calculado en la sesión persistente.',
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'Error al registrar ítem.' });
      }
    } catch (err: unknown) {
      if (isLikelyNetworkError(err)) {
        await enqueueOfflineMutation(
          'shortage_add_item',
          `Faltante/Sobrante: ${payload.description}`,
          payload
        );
        resetAddForm();
        setBanner({
          type: 'ok',
          text: 'Conexión perdida: ítem respaldado offline en tu dispositivo. Se enviará al servidor al reconectar.',
        });
      } else {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Error al registrar ítem.',
        });
      }
    } finally {
      setIsAddingItem(false);
    }
  };

  const handleDuplicateConsolidateSum = async () => {
    if (!active || !duplicatePrompt) return;
    const { existingItem, candidate } = duplicatePrompt;
    const payload = {
      sessionId: active.session.id,
      itemId: existingItem.id,
      addSystemPacks: candidate.systemPacks,
      addSystemLoose: candidate.systemLoose,
      addPhysicalPacks: candidate.physicalPacks,
      addPhysicalLoose: candidate.physicalLoose,
      location: candidate.location,
      notes: candidate.notes,
      registeredAt: candidate.registeredAt,
    };

    const clearAfterResolve = () => {
      setDuplicatePrompt(null);
      setSku('');
      setBarcode('');
      setDescription('');
      setPackQuantity(1);
      setBoxCost('');
      setSystemPacks(0);
      setSystemLoose(0);
      setPhysicalPacks(0);
      setPhysicalLoose(0);
      setLocation('');
      setNotes('');
    };

    setIsResolvingDuplicate(true);
    setBanner(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineMutation(
          'shortage_consolidate_item',
          `Consolidar duplicado: ${existingItem.description}`,
          payload
        );
        clearAfterResolve();
        setBanner({
          type: 'ok',
          text: `Sin conexión: consolidación de "${existingItem.description}" guardada offline para sincronizar al reconectar.`,
        });
        return;
      }

      const res = await consolidateShortageSurplusItemAction(payload);
      if (res.success) {
        await refreshSessionsAndActive(active.session.id);
        clearAfterResolve();
        const statusMsg =
          res.resultStatus === 'matched'
            ? 'quedó cuadrado en 0'
            : res.resultStatus === 'shortage'
            ? `faltante actualizado (${res.combinedDiff} f)`
            : `sobrante actualizado (+${res.combinedDiff} f)`;
        setBanner({
          type: 'ok',
          text: `Ítem "${existingItem.description}" consolidado correctamente: ${statusMsg}.`,
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'Error al consolidar ítem duplicado.' });
      }
    } catch (err: unknown) {
      if (isLikelyNetworkError(err)) {
        await enqueueOfflineMutation(
          'shortage_consolidate_item',
          `Consolidar duplicado: ${existingItem.description}`,
          payload
        );
        clearAfterResolve();
        setBanner({
          type: 'ok',
          text: `Conexión perdida: consolidación de "${existingItem.description}" respaldada offline.`,
        });
      } else {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Error al consolidar ítem duplicado.',
        });
      }
    } finally {
      setIsResolvingDuplicate(false);
    }
  };

  const handleDuplicateAddAsNovelty = async (novelty: {
    noveltyType: string;
    quantity: number;
    batchNumber: string | null;
    expirationDate: string | null;
    notes: string | null;
  }) => {
    if (!active || !duplicatePrompt) return;
    const { existingItem, candidate } = duplicatePrompt;
    const payload = {
      sessionId: active.session.id,
      itemId: existingItem.id,
      noveltyType: novelty.noveltyType,
      quantity: novelty.quantity,
      batchNumber: novelty.batchNumber,
      expirationDate: novelty.expirationDate,
      notes: novelty.notes,
      registeredAt: candidate.registeredAt,
    };

    const clearAfterResolve = () => {
      setDuplicatePrompt(null);
      setSku('');
      setBarcode('');
      setDescription('');
      setPackQuantity(1);
      setBoxCost('');
      setSystemPacks(0);
      setSystemLoose(0);
      setPhysicalPacks(0);
      setPhysicalLoose(0);
      setLocation('');
      setNotes('');
    };

    setIsResolvingDuplicate(true);
    setBanner(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineMutation(
          'shortage_add_novelty',
          `Novedad: ${existingItem.description}`,
          payload
        );
        clearAfterResolve();
        setBanner({
          type: 'ok',
          text: `Sin conexión: novedad de "${existingItem.description}" guardada offline para sincronizar al reconectar.`,
        });
        return;
      }

      const res = await addShortageSurplusNoveltyAction(payload);
      if (res.success) {
        await refreshSessionsAndActive(active.session.id);
        clearAfterResolve();
        setBanner({
          type: 'ok',
          text: `Novedad registrada correctamente sobre "${existingItem.description}" sin duplicar el ítem.`,
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'Error al registrar novedad.' });
      }
    } catch (err: unknown) {
      if (isLikelyNetworkError(err)) {
        await enqueueOfflineMutation(
          'shortage_add_novelty',
          `Novedad: ${existingItem.description}`,
          payload
        );
        clearAfterResolve();
        setBanner({
          type: 'ok',
          text: `Conexión perdida: novedad de "${existingItem.description}" respaldada offline.`,
        });
      } else {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Error al registrar novedad.',
        });
      }
    } finally {
      setIsResolvingDuplicate(false);
    }
  };

  const openReviseModal = (item: ShortageSurplusItem) => {
    const sysB = formatStockBreakdown(item.systemStock, item.packQuantity);
    const phyB = formatStockBreakdown(item.totalCounted, item.packQuantity);
    setReviseTarget(item);
    setRevSystemPacks(sysB.packs);
    setRevSystemLoose(item.packQuantity <= 1 ? 0 : sysB.loose);
    setRevPhysicalPacks(phyB.packs);
    setRevPhysicalLoose(item.packQuantity <= 1 ? 0 : phyB.loose);
    setRevLocation(item.location || '');
    setRevNotes('');
  };

  const handleConfirmRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !reviseTarget) return;
    const payload = {
      sessionId: active.session.id,
      itemId: reviseTarget.id,
      systemPacks: revSystemPacks,
      systemLoose: reviseTarget.packQuantity <= 1 ? 0 : revSystemLoose,
      physicalPacks: revPhysicalPacks,
      physicalLoose: reviseTarget.packQuantity <= 1 ? 0 : revPhysicalLoose,
      location: revLocation,
      revisionNotes: revNotes,
    };

    setIsRevising(true);
    setBanner(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineMutation(
          'shortage_revise_item',
          `Revisión: ${reviseTarget.description}`,
          payload
        );
        setReviseTarget(null);
        setBanner({
          type: 'ok',
          text: `Sin conexión: revisión de "${reviseTarget.description}" guardada offline. Se sincronizará automáticamente al reconectar.`,
        });
        return;
      }

      const res = await reviseShortageSurplusItemAction(payload);
      if (res.success) {
        await refreshSessionsAndActive(active.session.id);
        setReviseTarget(null);
        setBanner({
          type: 'ok',
          text: `Revisión guardada para ${reviseTarget.description}. El informe se actualizó automáticamente.`,
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'Error al guardar revisión.' });
      }
    } catch (err: unknown) {
      if (isLikelyNetworkError(err)) {
        await enqueueOfflineMutation(
          'shortage_revise_item',
          `Revisión: ${reviseTarget.description}`,
          payload
        );
        setReviseTarget(null);
        setBanner({
          type: 'ok',
          text: `Conexión perdida: revisión de "${reviseTarget.description}" respaldada offline para sincronizar al reconectar.`,
        });
      } else {
        setBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Error al guardar revisión.',
        });
      }
    } finally {
      setIsRevising(false);
    }
  };

  const handleDeleteItem = async (item: ShortageSurplusItem) => {
    if (!active || isClosed) return;
    if (!confirm(`¿Eliminar "${item.description}" de esta sesión?`)) return;
    const res = await deleteShortageSurplusItemAction({
      sessionId: active.session.id,
      itemId: item.id,
    });
    if (res.success) {
      await refreshSessionsAndActive(active.session.id);
      setBanner({ type: 'ok', text: `Ítem "${item.description}" eliminado.` });
    } else {
      setBanner({ type: 'error', text: res.error || 'No se pudo eliminar el ítem.' });
    }
  };

  const handleCloseSession = async () => {
    if (!active || isClosed) return;
    if (
      !confirm(
        '¿Cerrar y sellar definitivamente esta sesión con SHA-256? Una vez cerrada no podrás corregir más ítems en esta sesión.'
      )
    ) {
      return;
    }
    setIsClosingSession(true);
    setBanner(null);
    try {
      const res = await closeInventorySession(active.session.id);
      if (res.success) {
        await refreshSessionsAndActive(active.session.id);
        setBanner({
          type: 'ok',
          text: 'Sesión cerrada y sellada criptográficamente (SHA-256).',
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'No se pudo cerrar la sesión.' });
      }
    } finally {
      setIsClosingSession(false);
    }
  };

  const handleExportExcel = () => {
    if (!active) return;
    const wb = XLSX.utils.book_new();

    const summaryRows = [
      { Parámetro: 'Sesión de Seguimiento', Valor: active.session.title },
      { Parámetro: 'Estado', Valor: isClosed ? 'Cerrada y Sellada' : 'Persistente / Abierta' },
      { Parámetro: 'Creada por', Valor: active.session.createdBy },
      { Parámetro: 'Fecha Creación', Valor: new Date(active.session.createdAt).toLocaleString('es-ES') },
      { Parámetro: 'Total Ítems Evaluados', Valor: sessionStats.total },
      { Parámetro: 'Faltantes Activos', Valor: sessionStats.shortages },
      { Parámetro: 'Sobrantes Activos', Valor: sessionStats.surpluses },
      { Parámetro: 'Corregidos / Cuadrados', Valor: sessionStats.corrected },
      { Parámetro: 'Impacto por Faltantes ($)', Valor: Number((-sessionStats.shortageCost).toFixed(2)) },
      { Parámetro: 'Impacto por Sobrantes ($)', Valor: Number(sessionStats.surplusCost.toFixed(2)) },
      { Parámetro: 'Impacto Neto ($)', Valor: Number(sessionStats.netImpact.toFixed(2)) },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Resumen');

    const detailRows = active.items.map((item) => {
      const sysFmt = formatStockBreakdown(item.systemStock, item.packQuantity).formatted;
      const phyFmt = formatStockBreakdown(item.totalCounted, item.packQuantity).formatted;
      const diffFmt =
        item.difference === 0
          ? '0 u'
          : `${item.difference > 0 ? '+' : '-'}${formatStockBreakdown(Math.abs(item.difference), item.packQuantity).formatted}`;

      return {
        SKU: item.sku,
        Descripción: item.description,
        Ubicación: item.location || '',
        'Factor (1xN)': `1x${item.packQuantity}`,
        'Sistema (Fracc)': item.systemStock,
        'Sistema (Desglose)': sysFmt,
        'Físico (Fracc)': item.totalCounted,
        'Físico (Desglose)': phyFmt,
        'Diferencia (Fracc)': item.difference,
        'Diferencia (Desglose)': diffFmt,
        Estado:
          item.status === 'shortage'
            ? 'FALTANTE'
            : item.status === 'surplus'
            ? 'SOBRANTE'
            : 'CORREGIDO / CUADRADO',
        'Impacto ($)': item.costImpact,
        'Fecha de Ingreso': item.registeredAt
          ? new Date(item.registeredAt).toLocaleString('es-ES')
          : '',
        Revisiones: item.revisions.length,
        'Última Nota': item.notes || '',
        'Última Revisión': item.lastRevisedAt
          ? new Date(item.lastRevisedAt).toLocaleString('es-ES')
          : '',
      };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailRows), 'Faltantes y Sobrantes');

    const revisionRows = active.items.flatMap((item) =>
      item.revisions.map((rev) => ({
        SKU: item.sku,
        Producto: item.description,
        Fecha: new Date(rev.timestamp).toLocaleString('es-ES'),
        'Revisado Por': rev.revisedBy,
        'Sistema Anterior': rev.previousSystem,
        'Físico Anterior': rev.previousPhysical,
        'Dif. Anterior': rev.previousDiff,
        'Sistema Nuevo': rev.newSystem,
        'Físico Nuevo': rev.newPhysical,
        'Dif. Nueva': rev.newDiff,
        Motivo: rev.notes,
      }))
    );
    if (revisionRows.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(revisionRows), 'Historial Revisiones');
    }

    const cleanTitle = active.session.title.replace(/[^a-zA-Z0-9-_]/g, '_');
    XLSX.writeFile(wb, `Faltantes_Sobrantes_${cleanTitle}.xlsx`);
  };

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24 space-y-5">
      {/* Cabecera */}
      <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Link
              href="/"
              className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-300 transition-colors shrink-0 mt-0.5"
              aria-label="Volver al inicio"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
                  <Scale className="w-5 h-5 text-cyan-400 shrink-0" />
                  <span>Reportes de Faltantes y Sobrantes</span>
                </h1>
                {active && (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold border inline-flex items-center gap-1 ${
                      isClosed
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                        : 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                    }`}
                  >
                    {isClosed ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    {isClosed ? 'Cerrada y Sellada' : 'Sesión Persistente Abierta'}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#A1A1AA] mt-0.5">
                Digita ítems con cantidades en <strong>Físico</strong> y <strong>Sistema</strong>, genera el informe y vuelve en cualquier momento a revisar y corregir diferencias persistentes.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setNewSessionTitle(`Seguimiento ${new Date().toLocaleDateString('es-ES')}`);
              setIsNewSessionModalOpen(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Nueva Sesión Persistente</span>
          </button>
        </div>

        {/* Selector de Sesión Persistente + Acciones de Informe */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-3 border-t border-white/[0.06]">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <select
              value={active?.session.id || ''}
              onChange={(e) => handleSelectSession(e.target.value)}
              disabled={isLoadingSession}
              className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-cyan-400"
              aria-label="Seleccionar sesión persistente"
            >
              {sessions.length === 0 ? (
                <option value="">No hay sesiones todavía — crea una nueva</option>
              ) : (
                <>
                  {!active && <option value="">Selecciona una sesión...</option>}
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.status === 'closed' ? '🔒 ' : '🟢 '}
                      {s.title} ({s.itemsCount} ítems)
                    </option>
                  ))}
                </>
              )}
            </select>
            {isLoadingSession && <RefreshCw className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />}
          </div>

          {active && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={active.items.length === 0}
                className="px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer transition-colors"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>

              <Link
                href={`/sesion/${active.session.id}/reporte`}
                className="px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Informe Final / PDF</span>
              </Link>

              {!isClosed && active.items.length > 0 && (
                <button
                  type="button"
                  onClick={handleCloseSession}
                  disabled={isClosingSession}
                  className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isClosingSession ? 'Sellando...' : 'Cerrar y Sellar'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Banner de feedback */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl text-xs font-medium border flex items-center justify-between gap-3 ${
            banner.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Si aún no hay sesión activa, invitar a crear una */}
      {!active ? (
        <div className="bg-[#141416] border border-dashed border-white/[0.12] rounded-2xl p-10 text-center space-y-3">
          <Scale className="w-10 h-10 text-cyan-400 mx-auto opacity-80" />
          <h2 className="text-base font-bold text-white">
            Crea tu primera sesión persistente de Faltantes y Sobrantes
          </h2>
          <p className="text-xs text-[#A1A1AA] max-w-md mx-auto leading-relaxed">
            Podrás digitar cada producto con su cantidad física y de sistema, obtener el cálculo automático e informe final, y volver días después para revisar y corregir si el faltante persiste.
          </p>
          <button
            type="button"
            onClick={() => setIsNewSessionModalOpen(true)}
            className="px-4 py-2.5 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Crear Sesión Persistente</span>
          </button>
        </div>
      ) : (
        <>
          {/* KPIs en Vivo */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="p-3.5 rounded-2xl bg-[#141416] border border-white/[0.08]">
              <span className="text-[11px] text-[#A1A1AA] block">Ítems Evaluados</span>
              <span className="text-xl font-bold text-white font-mono mt-1 block">
                {sessionStats.total}
              </span>
            </div>
            <div className="p-3.5 rounded-2xl bg-[#141416] border border-rose-500/20">
              <span className="text-[11px] text-rose-300 flex items-center justify-between">
                <span>Faltantes Activos</span>
                <TrendingDown className="w-3.5 h-3.5" />
              </span>
              <span className="text-xl font-bold text-rose-400 font-mono mt-1 block">
                {sessionStats.shortages}
              </span>
            </div>
            <div className="p-3.5 rounded-2xl bg-[#141416] border border-cyan-500/20">
              <span className="text-[11px] text-cyan-300 flex items-center justify-between">
                <span>Sobrantes Activos</span>
                <TrendingUp className="w-3.5 h-3.5" />
              </span>
              <span className="text-xl font-bold text-cyan-300 font-mono mt-1 block">
                {sessionStats.surpluses}
              </span>
            </div>
            <div className="p-3.5 rounded-2xl bg-[#141416] border border-emerald-500/20">
              <span className="text-[11px] text-emerald-300 flex items-center justify-between">
                <span>Corregidos ✓</span>
                <CheckCircle2 className="w-3.5 h-3.5" />
              </span>
              <span className="text-xl font-bold text-emerald-400 font-mono mt-1 block">
                {sessionStats.corrected}
              </span>
            </div>
            <div className="col-span-2 lg:col-span-1 p-3.5 rounded-2xl bg-[#141416] border border-white/[0.08]">
              <span className="text-[11px] text-[#A1A1AA] flex items-center justify-between">
                <span>Impacto Neto</span>
                <DollarSign className="w-3.5 h-3.5 text-slate-400" />
              </span>
              <span
                className={`text-xl font-bold font-mono mt-1 block ${
                  sessionStats.netImpact < 0
                    ? 'text-rose-400'
                    : sessionStats.netImpact > 0
                    ? 'text-cyan-300'
                    : 'text-emerald-400'
                }`}
              >
                {sessionStats.netImpact >= 0 ? '+' : '-'}${Math.abs(sessionStats.netImpact).toFixed(2)}
              </span>
            </div>
          </div>

          {/* Formulario para Digitar Ítem (Físico vs Sistema) */}
          {!isClosed && (
            <form
              onSubmit={handleAddItem}
              className="bg-[#141416] border border-white/[0.08] rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                <div>
                  <h2 className="text-sm font-bold text-white flex items-center gap-2">
                    <Plus className="w-4 h-4 text-cyan-400" />
                    <span>Digitar Ítem: Físico vs Sistema</span>
                  </h2>
                  <p className="text-[11px] text-[#A1A1AA]">
                    Busca en tu catálogo maestro para autocompletar o digita el ítem manualmente.
                  </p>
                </div>

                {/* Cálculo en vivo */}
                <div
                  className={`px-3 py-1.5 rounded-xl border text-xs font-mono font-bold flex items-center gap-2 shrink-0 ${
                    liveCalc.status === 'shortage'
                      ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                      : liveCalc.status === 'surplus'
                      ? 'bg-cyan-500/15 border-cyan-500/30 text-cyan-300'
                      : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  }`}
                >
                  {liveCalc.status === 'shortage' ? (
                    <>
                      <TrendingDown className="w-4 h-4" />
                      <span>Faltante: -{liveCalc.diffFormatted} ({liveCalc.diff} fracc.)</span>
                    </>
                  ) : liveCalc.status === 'surplus' ? (
                    <>
                      <TrendingUp className="w-4 h-4" />
                      <span>Sobrante: +{liveCalc.diffFormatted} (+{liveCalc.diff} fracc.)</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Cuadrado (0 diferencia)</span>
                    </>
                  )}
                </div>
              </div>

              {/* Buscador opcional de Base Madre */}
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="Opcional: buscar en Base Madre por nombre, SKU o código de barras para autocompletar..."
                  className="w-full pl-9 pr-4 py-2 bg-[#1B1B1F] border border-white/[0.08] rounded-xl text-xs text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
                />
                {isSearchingCatalog && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400 absolute right-3 top-1/2 -translate-y-1/2" />
                )}
                {catalogResults.length > 0 && (
                  <div className="absolute z-20 left-0 right-0 mt-1 bg-[#1B1B1F] border border-white/[0.12] rounded-xl shadow-2xl max-h-56 overflow-y-auto divide-y divide-white/[0.06]">
                    {catalogResults.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => handlePickCatalogItem(s)}
                        className="w-full px-3 py-2 text-left hover:bg-cyan-500/10 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <span className="text-xs font-semibold text-white block truncate">
                            {s.description}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            SKU: {s.sku} • Factor: 1x{s.packQuantity}
                            {s.boxCost > 0 ? ` • Caja: $${s.boxCost.toFixed(2)}` : ''}
                          </span>
                        </div>
                        <span className="text-[10px] font-bold text-cyan-300 shrink-0">
                          Usar →
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Datos del Producto */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                <div className="sm:col-span-3">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold block mb-1">
                    SKU / Código (opcional)
                  </label>
                  <input
                    type="text"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="Ej: 1527 o SKU-01"
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white font-mono text-xs focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="text-[11px] text-white font-semibold block mb-1">
                    Descripción del Ítem <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Ej: Paracetamol 500mg Caja x30"
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white text-xs focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold block mb-1">
                    Factor (1xN)
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={packQuantity}
                    onChange={(e) => setPackQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white font-mono text-xs text-center focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold block mb-1">
                    Costo Caja ($)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={boxCost}
                    onChange={(e) => setBoxCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white font-mono text-xs text-center focus:outline-none focus:border-cyan-400"
                  />
                </div>
              </div>

              {/* Cantidades: Sistema vs Físico */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {/* Bloque Sistema */}
                <div className="p-3 rounded-xl bg-cyan-950/20 border border-cyan-500/25 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-cyan-300 text-xs">
                      Cantidad en Sistema (ERP / Teórico)
                    </span>
                    <span className="font-mono text-[10px] text-cyan-200">
                      Total: {liveCalc.sysTotal} fracc.
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Cajas / Unid. (u)</label>
                      <input
                        type="number"
                        min="0"
                        value={systemPacks}
                        onChange={(e) => setSystemPacks(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-3 py-2 bg-[#111113] border border-cyan-500/30 rounded-xl text-white font-mono font-bold text-center text-sm focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">
                        Fracciones (f) {packQuantity <= 1 && '(1x1)'}
                      </label>
                      <input
                        type="number"
                        min="0"
                        disabled={packQuantity <= 1}
                        value={packQuantity <= 1 ? 0 : systemLoose}
                        onChange={(e) => setSystemLoose(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-3 py-2 bg-[#111113] border border-cyan-500/30 disabled:opacity-40 rounded-xl text-white font-mono font-bold text-center text-sm focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                  </div>
                </div>

                {/* Bloque Físico */}
                <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/25 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-300 text-xs">
                      Cantidad en Físico (Conteo Real)
                    </span>
                    <span className="font-mono text-[10px] text-emerald-200">
                      Total: {liveCalc.phyTotal} fracc.
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Cajas / Unid. (u)</label>
                      <input
                        type="number"
                        min="0"
                        value={physicalPacks}
                        onChange={(e) => setPhysicalPacks(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-3 py-2 bg-[#111113] border border-emerald-500/30 rounded-xl text-white font-mono font-bold text-center text-sm focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">
                        Fracciones (f) {packQuantity <= 1 && '(1x1)'}
                      </label>
                      <input
                        type="number"
                        min="0"
                        disabled={packQuantity <= 1}
                        value={packQuantity <= 1 ? 0 : physicalLoose}
                        onChange={(e) => setPhysicalLoose(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-3 py-2 bg-[#111113] border border-emerald-500/30 disabled:opacity-40 rounded-xl text-white font-mono font-bold text-center text-sm focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Fecha de ingreso, Ubicación, Nota y Botón Guardar */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end text-xs">
                <div className="sm:col-span-3">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold flex items-center gap-1 mb-1">
                    <Calendar className="w-3 h-3 text-cyan-400" />
                    <span>Fecha de Ingreso</span>
                  </label>
                  <input
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white font-mono text-xs focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold block mb-1">
                    Ubicación (opcional)
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Ej: Pasillo A, Bodega"
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white text-xs focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="text-[11px] text-[#A1A1AA] font-semibold block mb-1">
                    Observación inicial (opcional)
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Ej: Posible despacho sin facturar..."
                    className="w-full px-3 py-2 bg-[#111113] border border-white/[0.1] rounded-xl text-white text-xs focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    disabled={isAddingItem || !description.trim()}
                    className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-bold text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{isAddingItem ? 'Guardando...' : 'Agregar Ítem'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Filtros y Buscador de la Sesión */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', label: `Todos (${sessionStats.total})` },
                  { key: 'shortage', label: `Faltantes (${sessionStats.shortages})` },
                  { key: 'surplus', label: `Sobrantes (${sessionStats.surpluses})` },
                  { key: 'matched', label: `Corregidos (${sessionStats.corrected})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilterType(tab.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                    filterType === tab.key
                      ? 'bg-white text-[#0C0C0E] border-white'
                      : 'bg-[#141416] text-[#A1A1AA] border-white/[0.08] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#71717A]" />
              <input
                type="text"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder="Filtrar ítems registrados..."
                className="w-full pl-8 pr-3 py-1.5 bg-[#141416] border border-white/[0.08] rounded-xl text-xs text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          {/* Listado de Seguimiento Persistente */}
          {filteredItems.length === 0 ? (
            <div className="p-10 text-center rounded-2xl bg-[#141416] border border-white/[0.08] space-y-2">
              <AlertTriangle className="w-8 h-8 text-[#71717A] mx-auto" />
              <p className="text-sm font-semibold text-white">
                {active.items.length === 0
                  ? 'Aún no hay ítems en esta sesión'
                  : 'No hay ítems que coincidan con el filtro'}
              </p>
              <p className="text-xs text-[#A1A1AA]">
                {active.items.length === 0
                  ? 'Digita tu primer ítem arriba con sus cantidades en Físico y Sistema para calcular la diferencia.'
                  : 'Prueba cambiando el filtro superior.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredItems.map((item) => {
                const isShortage = item.status === 'shortage';
                const isSurplus = item.status === 'surplus';
                const isMatched = item.status === 'matched';
                const sysFmt = formatStockBreakdown(item.systemStock, item.packQuantity).formatted;
                const phyFmt = formatStockBreakdown(item.totalCounted, item.packQuantity).formatted;
                const diffFmt = formatStockBreakdown(Math.abs(item.difference), item.packQuantity).formatted;
                const isExpanded = expandedHistoryId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`p-4 rounded-2xl bg-[#141416] border space-y-3 transition-colors ${
                      isShortage
                        ? 'border-rose-500/25'
                        : isSurplus
                        ? 'border-cyan-500/25'
                        : 'border-emerald-500/25'
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-mono font-bold text-cyan-300 bg-cyan-950/60 border border-cyan-800/50 px-2 py-0.5 rounded-md">
                            {item.sku}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                              isShortage
                                ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                : isSurplus
                                ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            }`}
                          >
                            {isShortage ? (
                              <>
                                <TrendingDown className="w-3 h-3" />
                                <span>Faltante (-{diffFmt})</span>
                              </>
                            ) : isSurplus ? (
                              <>
                                <TrendingUp className="w-3 h-3" />
                                <span>Sobrante (+{diffFmt})</span>
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Corregido / Cuadrado ✓</span>
                              </>
                            )}
                          </span>
                          {item.packQuantity > 1 && (
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/[0.04] text-[#A1A1AA] border border-white/[0.06]">
                              1x{item.packQuantity}
                            </span>
                          )}
                          {item.location && (
                            <span className="text-[10px] inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.04] text-slate-300 border border-white/[0.06]">
                              <MapPin className="w-2.5 h-2.5 text-cyan-400" />
                              {item.location}
                            </span>
                          )}
                          {item.revisions.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistoryId(isExpanded ? null : item.id)
                              }
                              className="text-[10px] inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold cursor-pointer hover:bg-amber-500/25"
                            >
                              <History className="w-3 h-3" />
                              <span>
                                {item.revisions.length}{' '}
                                {item.revisions.length === 1 ? 'revisión' : 'revisiones'}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                          )}
                        </div>

                        <h3 className="text-sm font-bold text-white leading-snug">
                          {item.description}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#A1A1AA]">
                          <span>
                            Sistema:{' '}
                            <strong className="font-mono text-cyan-200">{sysFmt}</strong>{' '}
                            <span className="text-[10px] font-mono">({item.systemStock} f)</span>
                          </span>
                          <span>
                            Físico:{' '}
                            <strong className="font-mono text-emerald-300">{phyFmt}</strong>{' '}
                            <span className="text-[10px] font-mono">({item.totalCounted} f)</span>
                          </span>
                          {Math.abs(item.costImpact) > 0 && (
                            <span>
                              Impacto:{' '}
                              <strong
                                className={`font-mono ${
                                  isShortage ? 'text-rose-400' : 'text-cyan-300'
                                }`}
                              >
                                {item.costImpact >= 0 ? '+' : '-'}$
                                {Math.abs(item.costImpact).toFixed(2)}
                              </strong>
                            </span>
                          )}
                          {item.registeredAt && (
                            <span className="text-[10px] inline-flex items-center gap-1 text-cyan-300/90 font-mono">
                              <Calendar className="w-3 h-3" />
                              Ingresado: {new Date(item.registeredAt).toLocaleDateString('es-ES')}
                            </span>
                          )}
                          {item.lastRevisedAt && item.lastRevisedAt !== item.registeredAt && (
                            <span className="text-[10px] inline-flex items-center gap-1 text-slate-400">
                              <Clock className="w-3 h-3" />
                              Act: {new Date(item.lastRevisedAt).toLocaleString('es-ES')}
                            </span>
                          )}
                        </div>

                        {item.notes && (
                          <p className="text-[11px] text-slate-300 bg-white/[0.03] border border-white/[0.06] rounded-lg px-2.5 py-1.5">
                            Nota: {item.notes}
                          </p>
                        )}
                      </div>

                      {/* Acciones de Revisión / Corrección */}
                      {!isClosed && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openReviseModal(item)}
                            className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
                              isMatched
                                ? 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.1] text-slate-200'
                                : 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/40 text-amber-200'
                            }`}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>{isMatched ? 'Revisar' : 'Revisar / Corregir'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteItem(item)}
                            className="p-2 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 border border-white/[0.08] text-slate-400 hover:text-rose-300 cursor-pointer transition-colors"
                            title="Eliminar ítem"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Historial de Revisiones Expandible */}
                    {isExpanded && item.revisions.length > 0 && (
                      <div className="pt-3 border-t border-white/[0.06] space-y-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300 block">
                          Historial de Seguimiento y Correcciones ({item.revisions.length})
                        </span>
                        <div className="space-y-1.5">
                          {item.revisions.map((rev, idx) => (
                            <div
                              key={idx}
                              className="p-2.5 rounded-xl bg-[#111113] border border-white/[0.06] text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                            >
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2 font-mono">
                                  <span className="text-slate-400">
                                    Dif: {rev.previousDiff > 0 ? `+${rev.previousDiff}` : rev.previousDiff}
                                  </span>
                                  <span className="text-slate-500">→</span>
                                  <span
                                    className={`font-bold ${
                                      rev.newDiff === 0
                                        ? 'text-emerald-400'
                                        : rev.newDiff < 0
                                        ? 'text-rose-400'
                                        : 'text-cyan-300'
                                    }`}
                                  >
                                    {rev.newDiff === 0
                                      ? '0 (Corregido ✓)'
                                      : rev.newDiff > 0
                                      ? `+${rev.newDiff} (Sobrante)`
                                      : `${rev.newDiff} (Faltante)`}
                                  </span>
                                  <span className="text-[10px] text-slate-400">
                                    (Sist: {rev.newSystem} | Fís: {rev.newPhysical})
                                  </span>
                                </div>
                                <p className="text-slate-300">{rev.notes}</p>
                              </div>
                              <div className="text-[10px] text-slate-400 shrink-0 text-right">
                                <div>{rev.revisedBy}</div>
                                <div>{new Date(rev.timestamp).toLocaleString('es-ES')}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* MODAL: CREAR NUEVA SESIÓN PERSISTENTE */}
      {isNewSessionModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !isCreatingSession && setIsNewSessionModalOpen(false)}
        >
          <form
            onSubmit={handleCreateSession}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#141416] border border-white/[0.12] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-white">Nueva Sesión Persistente</h2>
                <p className="text-xs text-[#A1A1AA] mt-0.5">
                  Quedará guardada en base de datos para revisar y corregir faltantes o sobrantes con el tiempo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsNewSessionModalOpen(false)}
                className="p-1 text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                Nombre de la Sesión
              </label>
              <input
                type="text"
                required
                value={newSessionTitle}
                onChange={(e) => setNewSessionTitle(e.target.value)}
                placeholder="Ej: Faltantes Farmacia - Semana 2"
                className="w-full px-3 py-2.5 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-sm text-white focus:outline-none focus:border-cyan-400"
                autoFocus
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsNewSessionModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isCreatingSession || !newSessionTitle.trim()}
                className="px-4 py-2 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                {isCreatingSession ? 'Creando...' : 'Crear Sesión'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: REVISAR / CORREGIR ÍTEM PERSISTENTE */}
      {reviseTarget && (() => {
        const factor = Math.max(1, reviseTarget.packQuantity || 1);
        const nextSys = revSystemPacks * factor + (factor <= 1 ? 0 : revSystemLoose);
        const nextPhy = revPhysicalPacks * factor + (factor <= 1 ? 0 : revPhysicalLoose);
        const nextDiff = nextPhy - nextSys;
        const nextDiffFmt = formatStockBreakdown(Math.abs(nextDiff), factor).formatted;

        return (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => !isRevising && setReviseTarget(null)}
          >
            <form
              onSubmit={handleConfirmRevision}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl bg-[#141416] border border-amber-500/30 p-5 space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] pb-3">
                <div className="min-w-0">
                  <span className="text-[10px] font-mono uppercase text-amber-400 font-bold">
                    Revisar y Corregir Diferencia • SKU {reviseTarget.sku} (1x{factor})
                  </span>
                  <h2 className="text-sm font-bold text-white mt-0.5">
                    {reviseTarget.description}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setReviseTarget(null)}
                  className="p-1 text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Botón rápido para marcar corregido (Físico = Sistema) */}
              <button
                type="button"
                onClick={() => {
                  setRevPhysicalPacks(revSystemPacks);
                  setRevPhysicalLoose(revSystemLoose);
                  if (!revNotes.trim()) {
                    setRevNotes('Faltante encontrado / diferencia conciliada al 100%.');
                  }
                }}
                className="w-full py-2 px-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Check className="w-4 h-4" />
                <span>Igualar Físico = Sistema (Marcar Corregido ✓)</span>
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-cyan-950/20 border border-cyan-500/25 space-y-2">
                  <span className="font-bold text-cyan-300 block">Sistema Actualizado</span>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Cajas (u)</label>
                      <input
                        type="number"
                        min="0"
                        value={revSystemPacks}
                        onChange={(e) => setRevSystemPacks(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-2.5 py-2 bg-[#111113] border border-cyan-500/30 rounded-xl text-white font-mono font-bold text-center"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Fracc. (f)</label>
                      <input
                        type="number"
                        min="0"
                        disabled={factor <= 1}
                        value={factor <= 1 ? 0 : revSystemLoose}
                        onChange={(e) => setRevSystemLoose(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-2.5 py-2 bg-[#111113] border border-cyan-500/30 disabled:opacity-40 rounded-xl text-white font-mono font-bold text-center"
                      />
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/25 space-y-2">
                  <span className="font-bold text-emerald-300 block">Físico Recontado</span>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Cajas (u)</label>
                      <input
                        type="number"
                        min="0"
                        value={revPhysicalPacks}
                        onChange={(e) => setRevPhysicalPacks(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-2.5 py-2 bg-[#111113] border border-emerald-500/30 rounded-xl text-white font-mono font-bold text-center"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-1">Fracc. (f)</label>
                      <input
                        type="number"
                        min="0"
                        disabled={factor <= 1}
                        value={factor <= 1 ? 0 : revPhysicalLoose}
                        onChange={(e) => setRevPhysicalLoose(Math.max(0, parseInt(e.target.value) || 0))}
                        className="w-full px-2.5 py-2 bg-[#111113] border border-emerald-500/30 disabled:opacity-40 rounded-xl text-white font-mono font-bold text-center"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Resultado calculado de la revisión */}
              <div
                className={`p-2.5 rounded-xl border text-xs font-mono font-bold flex items-center justify-between ${
                  nextDiff === 0
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : nextDiff < 0
                    ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                    : 'bg-cyan-500/15 border-cyan-500/30 text-cyan-300'
                }`}
              >
                <span>Nuevo estado tras revisión:</span>
                <span>
                  {nextDiff === 0
                    ? 'Corregido / Cuadrado (0) ✓'
                    : nextDiff < 0
                    ? `Persiste Faltante (-${nextDiffFmt})`
                    : `Persiste Sobrante (+${nextDiffFmt})`}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div>
                  <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                    Ubicación (opcional)
                  </label>
                  <input
                    type="text"
                    value={revLocation}
                    onChange={(e) => setRevLocation(e.target.value)}
                    placeholder="Ej: Bodega B"
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.1] text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                    Motivo / Nota de Revisión
                  </label>
                  <textarea
                    rows={2}
                    value={revNotes}
                    onChange={(e) => setRevNotes(e.target.value)}
                    placeholder="Ej: Se revisó nuevamente en bodega y aparecieron 2 cajas / Persiste faltante tras verificación."
                    className="w-full px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.1] text-white resize-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
                <button
                  type="button"
                  disabled={isRevising}
                  onClick={() => setReviseTarget(null)}
                  className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isRevising}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0C0C0E] text-xs font-bold cursor-pointer disabled:opacity-40"
                >
                  {isRevising ? 'Guardando...' : 'Guardar Revisión'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}
      {/* Modal de Consolidación o Novedad al detectar Ítem Duplicado */}
      {duplicatePrompt && (
        <DuplicateShortageDialog
          existingItem={duplicatePrompt.existingItem}
          matchedBy={duplicatePrompt.matchedBy}
          candidate={duplicatePrompt.candidate}
          isSubmitting={isResolvingDuplicate}
          onCancel={() => setDuplicatePrompt(null)}
          onConsolidateSum={handleDuplicateConsolidateSum}
          onAddAsNovelty={handleDuplicateAddAsNovelty}
        />
      )}
    </div>
  );
}

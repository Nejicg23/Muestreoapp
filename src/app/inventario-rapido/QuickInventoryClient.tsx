'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import {
  Smartphone,
  Search,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  ClipboardCheck,
  Package,
  Layers,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Sparkles,
  Printer,
  ChevronRight,
  Minus,
  RefreshCw,
  TrendingUp,
  TrendingDown,
  User,
  Database,
  Check,
  Hash,
  Upload,
  FileSpreadsheet,
  SlidersHorizontal,
  X,
  FileText,
  DollarSign,
  AlertOctagon,
  Camera,
  Image as ImageIcon,
  Calendar,
  ExternalLink,
  Share2,
  MapPin,
} from 'lucide-react';
import { compressAndConvertToBase64 } from '@/lib/image-helper';
import {
  QuickCountItemInput,
  submitQuickInventoryAudit,
  getItemsBySession,
} from '@/app/actions/quick-inventory';
import { syncOfflineBatch } from '@/app/actions/sync';
import {
  formatStockBreakdown,
  consolidateQuickCountItems,
  NOVELTY_TYPE_OPTIONS,
  getNoveltyTypeLabel,
} from '@/lib/inventory-consolidator';
import {
  parseExcelBuffer,
  parseCSVText,
  ParsedInventoryItem,
} from '@/lib/inventory-importer';
import {
  enqueueOfflineMutation,
  isLikelyNetworkError,
  saveLocalDraft,
  loadLocalDraft,
  deleteLocalDraft,
  openGlobalSyncModal,
} from '@/lib/offline-sync-manager';

const QUICK_INVENTORY_DRAFT_KEY = 'quick_inventory_draft_v1';

interface SessionOption {
  id: string;
  title: string;
  status: string;
  createdAt: string | Date;
  itemCount?: number;
}

interface RawItem {
  id: string;
  sessionId?: string;
  sku: string;
  barcode: string | null;
  internalCode?: string | null;
  rawMetadata?: any;
  description: string;
  systemStock: string | number;
  packQuantity: number;
  rawCost: string | number;
  unitCostCalculated: string | number;
  location: string | null;
  batchNumber?: string | null;
  expirationDate?: string | Date | null;
  imageUrl?: string | null;
  boxCost?: number | string | null;
}

interface Props {
  sessions: SessionOption[];
  initialSessionId?: string;
  initialItems: RawItem[];
  currentUser?: {
    id: string;
    username: string;
    fullName: string;
    role: string;
  } | null;
  initialMode?: 'standard' | 'reverse' | 'novedades';
}

interface ActiveDatabaseInfo {
  source: 'session' | 'file' | 'pasted';
  sessionId?: string;
  name: string;
  totalItems: number;
}

export default function QuickInventoryClient({
  sessions,
  initialSessionId,
  initialItems,
  currentUser,
  initialMode,
}: Props) {
  // Estado de la base de datos activa
  const [activeDb, setActiveDb] = useState<ActiveDatabaseInfo | null>(() => {
    if (initialSessionId && initialItems.length > 0) {
      const s = sessions.find((item) => item.id === initialSessionId);
      return {
        source: 'session',
        sessionId: initialSessionId,
        name: s?.title || 'Sesión Seleccionada',
        totalItems: initialItems.length,
      };
    }
    if (sessions.length > 0 && initialItems.length > 0) {
      return {
        source: 'session',
        sessionId: sessions[0].id,
        name: sessions[0].title,
        totalItems: initialItems.length,
      };
    }
    return null;
  });

  // Catálogo completo de ítems de la base de datos activa
  const [dbItems, setDbItems] = useState<RawItem[]>(initialItems);

  // MODALIDAD DE CONTEO:
  const [countMode, setCountMode] = useState<'standard' | 'reverse' | 'novedades'>(
    initialMode || 'reverse'
  );
  const [verifiedChecks, setVerifiedChecks] = useState<Record<string, boolean>>({});

  // ETAPA DEL FLUJO SECUENCIAL:
  // 1 = Elegir los ítems a contar
  // 2 = Paso intermedio (Stock Sistema en modo estándar | Conteo Físico en modo inverso)
  // 3 = Paso final (Conteo Físico en modo estándar | Cotejo con Check/Visto contra Sistema en modo inverso)
  const [countStage, setCountStage] = useState<1 | 2 | 3>(1);

  // Control del modal selector / cargador de Base de Datos
  const [showDbSelector, setShowDbSelector] = useState<boolean>(
    !initialSessionId && initialItems.length === 0
  );
  const [dbTab, setDbTab] = useState<'upload' | 'paste' | 'existing'>('existing');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [pastedData, setPastedData] = useState('');
  const [parsedPreviewItems, setParsedPreviewItems] = useState<ParsedInventoryItem[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);

  // Buscador para seleccionar ítems
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  // Ítem activo que el operador acaba de buscar y está contando en este instante (Modo Conteo Inverso - Paso 1)
  const [activeDraftItem, setActiveDraftItem] = useState<QuickCountItemInput | null>(null);

  // Ítems con conteo registrado por el operador para el informe final (solo estos se contabilizan)
  const [selectedQueue, setSelectedQueue] = useState<QuickCountItemInput[]>([]);

  // Modal para agregar ítem manual no catalogado
  const [manualItemModal, setManualItemModal] = useState<{
    isOpen: boolean;
    sku: string;
    description: string;
    packQuantity: number;
    externalPacks: number;
    externalLoose: number;
    boxCost: number;
    location: string;
  } | null>(null);

  // Datos formales del operador y auditoría
  const [operatorName, setOperatorName] = useState(
    currentUser?.fullName || 'Operador Móvil'
  );
  const [auditDate, setAuditDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [auditReason, setAuditReason] = useState(
    initialMode === 'novedades'
      ? 'Reporte Oficial de Novedades e Incidencias'
      : 'Muestreo Cíclico / Conteo Rápido'
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      const m = p.get('mode');
      if (m === 'novedades' || m === 'reverse' || m === 'standard') {
        setCountMode(m);
        if (m === 'novedades') {
          setAuditReason('Reporte Oficial de Novedades e Incidencias');
        }
      }
    }
  }, []);
  const [noveltyBatch, setNoveltyBatch] = useState("");
  const [noveltyExpiration, setNoveltyExpiration] = useState("");
  const [noveltyType, setNoveltyType] = useState("otro");
  const [noveltyNotes, setNoveltyNotes] = useState("");
  const [showNoveltyModal, setShowNoveltyModal] = useState(false);

  // Auto-save: Guardar sesión automáticamente al momento de abrirse
  // y guardar conteos mientras el operador trabaja para evitar pérdida de datos
  useEffect(() => {
    let timeoutId: NodeJS.Timeout | null = null;

    const autoSaveSession = async () => {
      try {
        if (!initialSessionId || dbItems.length === 0) return;

        // Preparar datos para guardar: conteos actuales del operador
        const countsToSave = selectedQueue.map((item) => ({
          clientUuid: item.originalItemId || `${item.sku}-${Date.now()}`,
          sessionId: initialSessionId,
          itemId: item.originalItemId || `${item.sku}-${Date.now()}`,
          inputQuantity: item.externalPacks * Math.max(1, item.packQuantity) + item.externalLoose,
          inputUnit: 'unit' as 'unit' | 'pack',
          countedPacks: item.countedPacks || 0,
          countedLoose: item.countedLoose || 0,
          countedQuantity: item.countedPacks * Math.max(1, item.packQuantity) + item.countedLoose,
          locationScanned: item.location || null,
          countedBy: operatorName || 'Operador Móvil',
          inputMethod: 'manual' as 'manual',
          isRecount: false,
          countedAt: new Date().toISOString(),
        }));

        // Guardar conteos en el servidor mediante syncOfflineBatch
        if (countsToSave.length > 0) {
          await syncOfflineBatch({
            sessionId: initialSessionId,
            counts: countsToSave,
            novelties: [],
          });
        }
      } catch (err: any) {
        console.warn('Auto-save error:', err);
      }
    };

    // Ejecutar auto-save inmediatamente al montar si hay una sesión activa
    autoSaveSession();

    // Configurar intervalo de guardado cada 30 segundos mientras la sesión está activa
    timeoutId = setInterval(autoSaveSession, 30000);

    // Limpiar intervalo al desmontar el componente
    return () => {
      if (timeoutId) {
        clearInterval(timeoutId);
      }
    };
  }, [initialSessionId, dbItems, selectedQueue, operatorName, syncOfflineBatch]); // Dependencies

  const [viewImageModal, setViewImageModal] = useState<{ url: string; title: string } | null>(null);
  const [offlineSavedReceipt, setOfflineSavedReceipt] = useState<{
    itemCount: number;
    savedAt: string;
    operator: string;
  } | null>(null);
  const draftHydratedRef = React.useRef(false);

  // Restaurar borrador offline en IndexedDB al abrir la app (evita pérdida si se cierra sin cobertura)
  useEffect(() => {
    let cancelled = false;
    loadLocalDraft<{
      selectedQueue: QuickCountItemInput[];
      verifiedChecks: Record<string, boolean>;
      countMode: 'reverse' | 'standard' | 'novedades';
      countStage: 1 | 2 | 3;
      operatorName: string;
      auditReason: string;
    }>(QUICK_INVENTORY_DRAFT_KEY)
      .then((draft) => {
        if (cancelled) return;
        if (draft?.data && Array.isArray(draft.data.selectedQueue) && draft.data.selectedQueue.length > 0) {
          setSelectedQueue((prev) => (prev.length === 0 ? draft.data.selectedQueue : prev));
          if (draft.data.verifiedChecks) setVerifiedChecks(draft.data.verifiedChecks);
          if (draft.data.countMode && !initialMode) setCountMode(draft.data.countMode);
          if (draft.data.countStage) setCountStage(draft.data.countStage);
          if (draft.data.operatorName) setOperatorName(draft.data.operatorName);
          if (draft.data.auditReason) setAuditReason(draft.data.auditReason);
        }
      })
      .finally(() => {
        draftHydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-guardar borrador local en IndexedDB con debounce de 500ms
  useEffect(() => {
    if (!draftHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      if (selectedQueue.length > 0) {
        void saveLocalDraft(QUICK_INVENTORY_DRAFT_KEY, {
          selectedQueue,
          verifiedChecks,
          countMode,
          countStage,
          operatorName,
          auditReason,
        });
      } else {
        void deleteLocalDraft(QUICK_INVENTORY_DRAFT_KEY);
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [selectedQueue, verifiedChecks, countMode, countStage, operatorName, auditReason]);

  // Comprobante final una vez asentado
  const [completedVoucher, setCompletedVoucher] = useState<{
    sessionId: string;
    shareToken?: string;
    closedHash: string;
    summary: {
      totalItems: number;
      matchedCount: number;
      discrepantCount: number;
      totalTheoreticalFractions: number;
      totalPhysicalFractions: number;
      accuracyPercentage: number;
    };
  } | null>(null);

  // MANEJO DE ARCHIVOS SUBIDOS (EXCEL / CSV)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadedFileName(file.name);
    setParseError(null);

    try {
      const buffer = await file.arrayBuffer();
      let items: ParsedInventoryItem[] = [];

      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = new TextDecoder('utf-8').decode(buffer);
        items = parseCSVText(text);
      } else {
        items = parseExcelBuffer(buffer);
      }

      if (items.length === 0) {
        setParseError('No se encontraron filas legibles en el archivo.');
      } else {
        setParsedPreviewItems(items);
      }
    } catch (err: any) {
      setParseError('Error al leer el archivo: ' + (err.message || 'Formato no soportado'));
    }
  };

  // MANEJO DE TEXTO PEGADO
  const handleParsePastedText = () => {
    if (!pastedData.trim()) return;
    setParseError(null);
    try {
      const items = parseCSVText(pastedData);
      if (items.length === 0) {
        setParseError('No se encontraron columnas reconocidas en el texto.');
      } else {
        setParsedPreviewItems(items);
      }
    } catch (err: any) {
      setParseError('Error al interpretar texto: ' + err.message);
    }
  };

  // APLICAR BASE DE DATOS DESDE ARCHIVO O TEXTO PEGADO
  const handleApplyImportedDatabase = () => {
    if (parsedPreviewItems.length === 0) {
      alert('Primero carga un archivo o pega los datos para interpretarlos.');
      return;
    }

    const converted: RawItem[] = parsedPreviewItems.map((p, idx) => ({
      id: `imported-${Date.now()}-${idx}`,
      sku: p.sku,
      barcode: p.internalCode || p.barcode || p.sku || null,
      internalCode: p.internalCode || p.barcode || p.sku || null,
      rawMetadata: { internalCode: p.internalCode, sku: p.sku },
      description: p.description,
      systemStock: p.calculatedStock,
      packQuantity: p.factor,
      rawCost: p.boxCost,
      unitCostCalculated: p.unitCostCalculated,
      location: 'Bodega Principal',
    }));

    setDbItems(converted);
    setActiveDb({
      source: dbTab === 'upload' ? 'file' : 'pasted',
      name: uploadedFileName || `Datos Pegados (${new Date().toLocaleTimeString('es-ES')})`,
      totalItems: converted.length,
    });
    setShowDbSelector(false);
    setParsedPreviewItems([]);
    setParseError(null);
  };

  // CARGAR BASE DE DATOS DESDE SESIÓN EXISTENTE
  const handleSelectExistingSession = async (session: SessionOption) => {
    setLoadingSessionId(session.id);
    try {
      const res = await getItemsBySession(session.id);
      if (res.success && res.items) {
        setDbItems(res.items);
        setActiveDb({
          source: 'session',
          sessionId: session.id,
          name: session.title,
          totalItems: res.items.length,
        });
        setShowDbSelector(false);
      } else {
        alert(res.error || 'Error al obtener ítems de la sesión.');
      }
    } catch (err: any) {
      alert(err.message || 'Error al cargar la base de datos seleccionada');
    } finally {
      setLoadingSessionId(null);
    }
  };

  // Mapa de cuántas veces ya fue agregado cada ítem (para permitir conteos en múltiples locaciones o múltiples novedades)
  const queueCountByItemId = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of selectedQueue) {
      map.set(s.originalItemId, (map.get(s.originalItemId) || 0) + 1);
    }
    if (activeDraftItem) {
      map.set(activeDraftItem.originalItemId, (map.get(activeDraftItem.originalItemId) || 0) + 1);
    }
    return map;
  }, [selectedQueue, activeDraftItem]);

  // Vista consolidada en vivo (para detectar duplicados y desglosar por ubicación o tipo de novedad)
  const consolidatedPreview = useMemo(
    () => consolidateQuickCountItems(selectedQueue),
    [selectedQueue]
  );
  const duplicateEntriesCount = Math.max(0, selectedQueue.length - consolidatedPreview.length);

  // Consolidar manualmente la cola actual (agrupando duplicados y conservando desglose por ubicación/novedad)
  const handleConsolidateDuplicates = () => {
    if (duplicateEntriesCount <= 0) return;
    setSelectedQueue((prev) => consolidateQuickCountItems(prev));
    setVerifiedChecks({});
  };

  // Agregar un conteo parcial adicional en otra ubicación para un ítem en Modo Estándar (Paso 3)
  const [extraLocModal, setExtraLocModal] = useState<{
    index: number;
    location: string;
    packs: number;
    loose: number;
  } | null>(null);

  const handleConfirmExtraLocationCount = () => {
    if (!extraLocModal) return;
    const target = selectedQueue[extraLocModal.index];
    if (!target) {
      setExtraLocModal(null);
      return;
    }
    const factor = Math.max(1, target.packQuantity || 1);
    const addPacks = Math.max(0, extraLocModal.packs || 0);
    const addLoose = factor <= 1 ? 0 : Math.max(0, extraLocModal.loose || 0);
    const addTotal = addPacks * factor + addLoose;
    if (addTotal <= 0) {
      alert('Ingresa al menos 1 caja o fracción para sumar desde la nueva ubicación.');
      return;
    }

    const baseEntries =
      target.locationEntries && target.locationEntries.length > 0
        ? target.locationEntries
        : [
            {
              location: (target.location || '').trim() || 'Ubicación 1',
              countedPacks: target.countedPacks || 0,
              countedLoose: factor <= 1 ? 0 : (target.countedLoose || 0),
              totalFractions: (target.countedPacks || 0) * factor + (factor <= 1 ? 0 : (target.countedLoose || 0)),
              batchNumber: target.batchNumber || null,
              expirationDate: target.expirationDate || null,
              imageUrl: target.imageUrl || null,
            },
          ];

    const newEntry = {
      location: extraLocModal.location.trim() || `Ubicación ${baseEntries.length + 1}`,
      countedPacks: addPacks,
      countedLoose: addLoose,
      totalFractions: addTotal,
      batchNumber: target.batchNumber || null,
      expirationDate: target.expirationDate || null,
      imageUrl: null,
    };

    const nextEntries = [...baseEntries, newEntry];
    const grandTotal = nextEntries.reduce((sum, e) => sum + e.totalFractions, 0);
    const normalized = formatStockBreakdown(grandTotal, factor);
    const uniqueLocs = Array.from(new Set(nextEntries.map((e) => e.location).filter(Boolean)));

    setSelectedQueue((prev) =>
      prev.map((item, i) =>
        i === extraLocModal.index
          ? {
              ...item,
              countedPacks: normalized.packs,
              countedLoose: normalized.loose,
              location: uniqueLocs.join(' / '),
              locationEntries: nextEntries,
            }
          : item
      )
    );
    setExtraLocModal(null);
  };

  // FILTRO DE BÚSQUEDA EN TIEMPO REAL (permite volver a seleccionar ítems ya contados para consolidar duplicados)
  const searchResults = useMemo(() => {
    if (!searchQuery.trim() || dbItems.length === 0) return [];
    const q = searchQuery.toLowerCase().trim();

    return dbItems
      .filter((item) => {
        const itemInternal = (
          item.internalCode ||
          item.rawMetadata?.codId ||
          item.rawMetadata?.internalCode ||
          item.sku ||
          ''
        ).toLowerCase();
        const itemBarcode = (
          item.barcode ||
          item.rawMetadata?.barcode ||
          ''
        ).toLowerCase();
        return (
          item.description.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          itemInternal.includes(q) ||
          itemBarcode.includes(q)
        );
      })
      .slice(0, 10);
  }, [dbItems, searchQuery]);

  // PREPARAR ÍTEM DESDE EL CATÁLOGO
  const buildQuickCountItem = (item: RawItem): QuickCountItemInput => {
    const factor = Math.max(1, item.packQuantity || 1);
    const initialTheoretical = Number(item.systemStock) || 0;
    const initialBreakdown = formatStockBreakdown(initialTheoretical, factor);
    const rawCostNum = Number(item.rawCost) || 0;
    const unitCostNum = Number(item.unitCostCalculated) || (factor > 0 && rawCostNum > 0 ? rawCostNum / factor : 0);
    const calculatedBoxCost = rawCostNum > 0 ? rawCostNum : (unitCostNum * factor);
    const resolvedInternal = item.internalCode || item.rawMetadata?.internalCode || item.barcode || item.sku || null;

    return {
      originalItemId: item.id,
      sku: item.sku,
      barcode: resolvedInternal,
      internalCode: resolvedInternal,
      description: item.description,
      packQuantity: factor,
      unitCost: unitCostNum,
      boxCost: calculatedBoxCost > 0 ? calculatedBoxCost : undefined,
      location: item.location,
      batchNumber: item.batchNumber || null,
      expirationDate: item.expirationDate
        ? (typeof item.expirationDate === 'string'
            ? item.expirationDate.split('T')[0]
            : new Date(item.expirationDate).toISOString().split('T')[0])
        : null,
      imageUrl: item.imageUrl || null,
      externalPacks: initialBreakdown.packs,
      externalLoose: factor <= 1 ? 0 : initialBreakdown.loose,
      countedPacks: 0,
      countedLoose: 0,
      hasNovelty: false,
    };
  };

  // SELECCIONAR ÍTEM DEL BUSCADOR
  const handleAddItemToQueue = (item: RawItem) => {
    const newItem = buildQuickCountItem(item);

    // MODO NOVEDADES: abrir tarjeta de captura de novedad inmediata
    if (countMode === "novedades") {
      const draft = { ...newItem };
      draft.hasNovelty = true;
      draft.noveltyType = 'mal_estado_averia';
      draft.batchNumber = item.batchNumber || '';
      draft.expirationDate = item.expirationDate
        ? (typeof item.expirationDate === 'string'
            ? item.expirationDate.split('T')[0]
            : new Date(item.expirationDate).toISOString().split('T')[0])
        : new Date().toISOString().split('T')[0];
      draft.noveltyNotes = '';
      draft.imageUrl = item.imageUrl || null;
      draft.countedPacks = 0;
      draft.countedLoose = 0;
      setActiveDraftItem(draft);
      setSearchQuery('');
      return;
    }
    

    if (countMode === 'reverse') {
      // En Conteo Inverso: el operador busca el ítem, registra su conteo físico al instante y luego va por el siguiente
      if (activeDraftItem) {
        setSelectedQueue((prev) => [...prev, activeDraftItem]);
      }
      setActiveDraftItem(newItem);
      setSearchQuery('');
    } else {
      setSelectedQueue((prev) => [...prev, newItem]);
      setSearchQuery('');
    }
  };

  // GUARDAR CONTEO DEL ÍTEM ACTUAL E IR POR EL SIGUIENTE (MODO CONTEO INVERSO - PASO 1)
  const handleSaveDraftCountAndNext = () => {
    if (!activeDraftItem) return;
    setSelectedQueue((prev) => [...prev, activeDraftItem]);
    setActiveDraftItem(null);
    setSearchQuery('');
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 50);
  };

  // TERMINAR DE REGISTRAR CONTEOS FÍSICOS Y PASAR AL SISTEMA EXTERNO (MODO CONTEO INVERSO)
  // Consolida automáticamente ítems duplicados (mismo producto contado en distintas locaciones)
  const handleFinishReverseCounting = () => {
    const combinedQueue = activeDraftItem
      ? [...selectedQueue, activeDraftItem]
      : [...selectedQueue];

    if (activeDraftItem) {
      setActiveDraftItem(null);
    }
    if (combinedQueue.length === 0) {
      alert('Primero busca al menos un producto y registra su conteo físico.');
      return;
    }
    const consolidated = consolidateQuickCountItems(combinedQueue);
    setSelectedQueue(consolidated);
    setVerifiedChecks({});
    setCountStage(3);
  };

  // AGREGAR ÍTEM MANUAL NO CATALOGADO
  const handleSaveManualItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualItemModal) return;
    if (!manualItemModal.sku.trim()) {
      alert('Ingresa el SKU o código del producto.');
      return;
    }
    if (!manualItemModal.description.trim()) {
      alert('Ingresa la descripción del producto.');
      return;
    }

    const factor = Math.max(1, manualItemModal.packQuantity || 1);
    const boxCost = Math.max(0, manualItemModal.boxCost || 0);
    const unitCost = factor > 0 ? boxCost / factor : 0;

    const newItem: QuickCountItemInput = {
      originalItemId: `manual-${Date.now()}`,
      sku: manualItemModal.sku.trim(),
      barcode: null,
      description: manualItemModal.description.trim(),
      packQuantity: factor,
      unitCost,
      location: manualItemModal.location || 'Bodega',
      externalPacks: Math.max(0, manualItemModal.externalPacks || 0),
      externalLoose: Math.max(0, manualItemModal.externalLoose || 0),
      countedPacks: 0,
      countedLoose: 0,
      hasNovelty: false,
    };

    if (countMode === 'reverse') {
      if (activeDraftItem) {
        setSelectedQueue((prev) => [...prev, activeDraftItem]);
      }
      setActiveDraftItem(newItem);
    } else {
      setSelectedQueue((prev) => [...prev, newItem]);
    }
    setManualItemModal(null);
  };

  // QUITAR ÍTEM DE LA COLA
  const handleRemoveFromQueue = (index: number) => {
    setSelectedQueue((prev) => prev.filter((_, i) => i !== index));
  };

  // ACTUALIZAR VALORES DE UN ÍTEM EN LA COLA
  const handleUpdateQueueItem = (
    index: number,
    field: keyof QuickCountItemInput,
    value: any
  ) => {
    setSelectedQueue((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item))
    );
  };

  // PONER O QUITAR CHECK / VISTO (✓) EN MODO CONTEO INVERSO
  const handleToggleCheckMatch = (index: number) => {
    const target = selectedQueue[index];
    if (!target) return;
    const key = `${target.originalItemId}-${index}`;
    const nextChecked = !verifiedChecks[key];

    setVerifiedChecks((prev) => ({
      ...prev,
      [key]: nextChecked,
    }));

    if (nextChecked) {
      // Igualar automáticamente el stock del sistema externo con lo contado físicamente
      setSelectedQueue((prev) =>
        prev.map((item, i) =>
          i === index
            ? {
                ...item,
                externalPacks: item.countedPacks,
                externalLoose: item.countedLoose,
              }
            : item
        )
      );
    }
  };

  // MARCAR TODOS LOS ÍTEMS CON CHECK / VISTO (✓) DE CONFORMIDAD
  const handleCheckAllMatches = () => {
    const newChecks: Record<string, boolean> = {};
    setSelectedQueue((prev) =>
      prev.map((item, idx) => {
        const key = `${item.originalItemId}-${idx}`;
        newChecks[key] = true;
        return {
          ...item,
          externalPacks: item.countedPacks,
          externalLoose: item.countedLoose,
        };
      })
    );
    setVerifiedChecks(newChecks);
  };

  // ASENTAR FORMALMENTE EL INVENTARIO RÁPIDO (con respaldo automático OFFLINE si no hay conexión)
  const handleSubmitQuickAudit = async () => {
    if (selectedQueue.length === 0) {
      alert('Debes agregar al menos un ítem para realizar el inventario rápido.');
      return;
    }
    if (!operatorName.trim()) {
      alert('Debes ingresar el nombre del operador responsable.');
      return;
    }

    const auditPayload = {
      sourceSessionId: activeDb?.sessionId,
      operatorName,
      auditDate,
      reason: auditReason,
      items: selectedQueue,
    };

    const queueOffline = async () => {
      const count = selectedQueue.length;
      await enqueueOfflineMutation(
        'quick_audit',
        `Inventario Rápido (${count} ítem${count === 1 ? '' : 's'})`,
        auditPayload
      );
      await deleteLocalDraft(QUICK_INVENTORY_DRAFT_KEY);
      setOfflineSavedReceipt({
        itemCount: count,
        savedAt: new Date().toLocaleTimeString('es-ES'),
        operator: operatorName,
      });
      setSelectedQueue([]);
      setVerifiedChecks({});
      setCountStage(1);
    };

    setIsSubmitting(true);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await queueOffline();
        return;
      }

      const res = await submitQuickInventoryAudit(auditPayload);

      if (res.success && res.sessionId && res.closedHash && res.summary) {
        await deleteLocalDraft(QUICK_INVENTORY_DRAFT_KEY);
        setCompletedVoucher({
          sessionId: res.sessionId,
          shareToken: (res as any).shareToken,
          closedHash: res.closedHash,
          summary: res.summary,
        });
      } else {
        alert(res.error || 'Error al asentar inventario rápido');
      }
    } catch (err: any) {
      if (isLikelyNetworkError(err)) {
        await queueOffline();
      } else {
        alert(err.message || 'Error de comunicación');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // COMPROBANTE DE GUARDADO OFFLINE
  if (offlineSavedReceipt) {
    return (
      <div className="w-full max-w-xl mx-auto px-3 sm:px-6 pt-3 sm:pt-5 space-y-5 pb-24 overflow-x-hidden">
        <div className="bg-[#141416] border border-amber-500/35 rounded-2xl p-5 sm:p-7 space-y-5 text-center">
          <div className="w-12 h-12 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-7 h-7" />
          </div>

          <div>
            <span className="px-2.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30">
              Guardado en Modo Offline (IndexedDB)
            </span>
            <h1 className="text-xl font-bold text-white mt-2">
              Auditoría Respaldada en tu Dispositivo
            </h1>
            <p className="text-xs text-[#A1A1AA] mt-1.5 leading-relaxed">
              Se almacenaron <strong className="text-white">{offlineSavedReceipt.itemCount}</strong> ítem{offlineSavedReceipt.itemCount === 1 ? '' : 's'} por{' '}
              <strong className="text-white">{offlineSavedReceipt.operator}</strong> ({offlineSavedReceipt.savedAt}).
              Se enviarán automáticamente al servidor en cuanto detecte conexión, o cuando pulses sincronizar.
            </p>
          </div>

          <div className="space-y-2.5 pt-2">
            <button
              type="button"
              onClick={() => openGlobalSyncModal()}
              className="w-full py-3 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#0C0C0E] font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>Abrir Centro de Sincronización</span>
            </button>
            <button
              type="button"
              onClick={() => setOfflineSavedReceipt(null)}
              className="w-full py-2.5 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 font-semibold text-xs transition-colors cursor-pointer"
            >
              Iniciar Otro Conteo Rápido
            </button>
          </div>
        </div>
      </div>
    );
  }

  // VOUCHER / COMPROBANTE FINAL
  if (completedVoucher) {
    return (
      <div className="w-full max-w-xl mx-auto px-3 sm:px-6 pt-3 sm:pt-5 space-y-5 pb-24 overflow-x-hidden">
        <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-4 sm:p-7 space-y-5 text-center">
          <div className="w-12 h-12 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-7 h-7" />
          </div>

          <div>
            <span className="px-2.5 py-0.5 rounded text-[10px] font-medium uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              Conteo Rápido Asentado & Certificado
            </span>
            <h1 className="text-xl font-bold text-white mt-2">
              Comprobante Formal de Inventario
            </h1>
            <p className="text-xs text-[#71717A] mt-1">
              Operador: <strong className="text-[#D4D4D8] font-medium">{operatorName}</strong> • {new Date().toLocaleString('es-ES')}
            </p>
          </div>

          {/* Sello SHA-256 */}
          <div className="p-3 bg-[#111113] rounded-xl border border-white/[0.08] text-left space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[#71717A]">
              <span className="flex items-center gap-1 font-medium text-emerald-400">
                <ShieldCheck className="w-4 h-4" />
                Sello Criptográfico (SHA-256)
              </span>
              <span className="font-mono text-[9px]">Inmutable</span>
            </div>
            <div className="font-mono text-[10px] text-[#A1A1AA] break-all select-all">
              {completedVoucher.closedHash}
            </div>
          </div>

          {/* Resumen */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-3 rounded-xl bg-[#111113] border border-white/[0.08]">
              <span className="text-[10px] text-[#71717A] block uppercase font-medium">Auditados</span>
              <span className="text-xl font-semibold text-white font-mono mt-0.5 block">
                {completedVoucher.summary.totalItems}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-[#111113] border border-white/[0.08]">
              <span className="text-[10px] text-emerald-400 block uppercase font-medium">Exactos</span>
              <span className="text-xl font-semibold text-emerald-400 font-mono mt-0.5 block">
                {completedVoucher.summary.matchedCount}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-[#111113] border border-white/[0.08]">
              <span className="text-[10px] text-rose-400 block uppercase font-medium">Diferencias</span>
              <span className="text-xl font-semibold text-rose-400 font-mono mt-0.5 block">
                {completedVoucher.summary.discrepantCount}
              </span>
            </div>
          </div>

          {/* Acciones */}
          <div className="space-y-2 pt-2">
            {/* BOTÓN IMPRIMIR / GENERAR PDF */}
            <a
              href={`/sesion/${completedVoucher.sessionId}/reporte?print=true`}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Generar / Imprimir PDF Oficial</span>
            </a>

            {/* BOTÓN VER EN LÍNEA (CON FOTOS Y NOTAS) */}
            <a
              href={
                completedVoucher.shareToken
                  ? `/compartir/${completedVoucher.sessionId}?key=${completedVoucher.shareToken}`
                  : `/sesion/${completedVoucher.sessionId}/reporte`
              }
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-600/25 cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Ver en Línea (Con Fotos y Notas Detalladas)</span>
            </a>

            {/* COPIAR ENLACE PÚBLICO */}
            {completedVoucher.shareToken && (
              <button
                type="button"
                onClick={async () => {
                  const url = `${window.location.origin}/compartir/${completedVoucher.sessionId}?key=${completedVoucher.shareToken}`;
                  await navigator.clipboard.writeText(url);
                  alert('¡Enlace público copiado al portapapeles!');
                }}
                className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-xs flex items-center justify-center gap-2 transition-all border border-slate-700 cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                <span>Copiar Enlace para Compartir</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setCompletedVoucher(null);
                setSelectedQueue([]);
                setActiveDraftItem(null);
                setCountStage(1);
              }}
              className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>
                {countMode === 'novedades'
                  ? 'Iniciar Otro Reporte de Novedades'
                  : 'Realizar Otro Inventario Rápido'}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-2xl mx-auto px-3 sm:px-6 pt-3 sm:pt-5 space-y-4 sm:space-y-5 pb-24 overflow-x-hidden">
      {/* Encabezado Industrial */}
      <div className="bg-[#141416] p-3.5 sm:p-5 rounded-2xl border border-white/[0.08] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/[0.05] border border-white/[0.08] flex items-center justify-center text-white shrink-0">
              <Smartphone className="w-4 h-4 sm:w-5 sm:h-5 text-[#A1A1AA]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h1 className="text-base sm:text-xl font-bold text-white tracking-tight">
                  {countMode === 'novedades' ? 'Reporte de Novedades' : 'Inventario Rápido'}
                </h1>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-medium border ${
                    countMode === 'reverse'
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                      : countMode === 'novedades'
                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                      : 'bg-white/[0.06] text-[#A1A1AA] border-white/[0.08]'
                  }`}
                >
                  {countMode === 'reverse'
                    ? 'Inverso Activo'
                    : countMode === 'novedades'
                    ? 'Novedades Activo'
                    : 'Estándar Activo'}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-[#71717A] mt-0.5 leading-snug">
                {countMode === 'reverse'
                  ? 'Paso 1: Registra el conteo físico ➔ Paso 2: Valida contra el stock del sistema (✓).'
                  : countMode === 'novedades'
                  ? 'Registra cantidades, lote, fecha, foto y observaciones por producto.'
                  : 'Paso 1: Elige ítems ➔ Paso 2: Asigna stock del sistema ➔ Paso 3: Cuenta físicamente.'}
              </p>
            </div>
          </div>
        </div>

        {/* SELECTOR DE MODO COMPACTO EN UNA SOLA FILA EN MÓVIL */}
        <div className="m3-segmented-group grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => {
              setCountMode('reverse');
              setCountStage(1);
              setAuditReason('Muestreo Rápido (Conteo Inverso con Visto)');
            }}
            className={`m3-segmented-btn !px-1.5 sm:!px-3 !py-2 !gap-1 sm:!gap-1.5 text-[11px] sm:text-xs min-w-0 ${
              countMode === 'reverse'
                ? '!bg-emerald-600/30 !text-emerald-300 border border-emerald-500/40 shadow-sm'
                : ''
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate sm:hidden">Inverso ✓</span>
            <span className="hidden sm:inline truncate">Conteo Inverso ✓</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCountMode('standard');
              setCountStage(1);
              setAuditReason('Muestreo Cíclico / Conteo Rápido');
            }}
            className={`m3-segmented-btn !px-1.5 sm:!px-3 !py-2 !gap-1 sm:!gap-1.5 text-[11px] sm:text-xs min-w-0 ${
              countMode === 'standard'
                ? '!bg-cyan-600/30 !text-cyan-300 border border-cyan-500/40 shadow-sm'
                : ''
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate sm:hidden">Estándar</span>
            <span className="hidden sm:inline truncate">Conteo Estándar</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCountMode('novedades');
              setCountStage(1);
              setAuditReason('Modo Reporte de Novedades');
            }}
            className={`m3-segmented-btn !px-1.5 sm:!px-3 !py-2 !gap-1 sm:!gap-1.5 text-[11px] sm:text-xs min-w-0 ${
              countMode === 'novedades'
                ? '!bg-amber-600/30 !text-amber-300 border border-amber-500/40 shadow-sm'
                : ''
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Novedades</span>
          </button>
        </div>

        {/* STEPPER DINÁMICO SEGÚN MODO */}
        {countMode === 'reverse' ? (
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => setCountStage(1)}
              className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-left transition-all cursor-pointer min-w-0 ${
                countStage === 1 || countStage === 2
                  ? 'bg-emerald-500/20 border-emerald-500/50 text-white shadow-md shadow-emerald-500/10'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <span className="text-[9px] font-mono font-bold uppercase block text-emerald-400 truncate">
                Paso 1 (Físico)
              </span>
              <span className="text-[11px] sm:text-xs font-bold block truncate mt-0.5">
                1. Buscar y Contar
              </span>
            </button>

            <button
              type="button"
              disabled={selectedQueue.length === 0 && !activeDraftItem}
              onClick={handleFinishReverseCounting}
              className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-left transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer min-w-0 ${
                countStage === 3
                  ? 'bg-cyan-500/20 border-cyan-500/50 text-white shadow-md shadow-cyan-500/10'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <span className="text-[9px] font-mono font-bold uppercase block text-cyan-400 truncate">
                Paso 2 (Validar)
              </span>
              <span className="text-[11px] sm:text-xs font-bold block truncate mt-0.5">
                2. Visto ✓ ({selectedQueue.length + (activeDraftItem ? 1 : 0)})
              </span>
            </button>
          </div>
        ) : countMode === 'novedades' ? (
          <div className="pt-2 border-t border-slate-800/80">
            <div className="p-2.5 rounded-xl sm:rounded-2xl border bg-amber-500/15 border-amber-500/40 text-white flex items-center justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <span className="text-[9px] font-mono font-bold uppercase block text-amber-400">
                  Modo Reporte de Novedades
                </span>
                <span className="text-[11px] sm:text-xs font-semibold block leading-snug mt-0.5 text-slate-100">
                  Registra productos con novedades y finaliza para generar PDF y vista web
                </span>
              </div>
              <span className="text-xs font-mono font-bold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-1 rounded-lg shrink-0">
                {selectedQueue.length} {selectedQueue.length === 1 ? 'ítem' : 'ítems'}
              </span>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => setCountStage(1)}
              className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-left transition-all cursor-pointer min-w-0 ${
                countStage === 1
                  ? 'bg-cyan-500/20 border-cyan-500/50 text-white shadow-md shadow-cyan-500/10'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <span className="text-[9px] font-mono font-bold uppercase block text-cyan-400">Paso 1</span>
              <span className="text-[11px] sm:text-xs font-bold block truncate mt-0.5">Elegir</span>
            </button>

            <button
              type="button"
              disabled={selectedQueue.length === 0}
              onClick={() => setCountStage(2)}
              className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-left transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer min-w-0 ${
                countStage === 2
                  ? 'bg-cyan-500/20 border-cyan-500/50 text-white shadow-md shadow-cyan-500/10'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <span className="text-[9px] font-mono font-bold uppercase block text-cyan-400">
                Paso 2
              </span>
              <span className="text-[11px] sm:text-xs font-bold block truncate mt-0.5">
                Sistema ({selectedQueue.length})
              </span>
            </button>

            <button
              type="button"
              disabled={selectedQueue.length === 0}
              onClick={() => setCountStage(3)}
              className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-left transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer min-w-0 ${
                countStage === 3
                  ? 'bg-emerald-500/20 border-emerald-500/50 text-white shadow-md shadow-emerald-500/10'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <span className="text-[9px] font-mono font-bold uppercase block text-emerald-400">Paso 3</span>
              <span className="text-[11px] sm:text-xs font-bold block truncate mt-0.5">
                Físico
              </span>
            </button>
          </div>
        )}
      </div>

      {/* BANNER DE BASE DE DATOS ACTIVA */}
      {activeDb && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <Database className="w-4 h-4 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <span className="font-bold text-white block truncate">{activeDb.name}</span>
              <span className="text-[10px] text-slate-400 font-mono">
                {dbItems.length} productos en catálogo • Solo se contabilizarán en el informe los ítems que cuentes ({selectedQueue.length})
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowDbSelector(true)}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold shrink-0 border border-slate-700"
          >
            Cambiar Base
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* PASO 1: BUSCAR ÍTEM Y REGISTRAR CONTEO (INVERSO) O ELEGIR ÍTEMS (ESTÁNDAR) */}
      {/* ========================================================================= */}
      {countStage === 1 && (
        <div className="space-y-4">
          <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <span
                  className={`w-7 h-7 rounded-full font-bold text-xs flex items-center justify-center border shrink-0 ${
                    countMode === 'reverse'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : countMode === 'novedades'
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                      : 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30'
                  }`}
                >
                  1
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-sm font-bold text-white">
                    {countMode === 'reverse'
                      ? 'Buscar Producto y Registrar su Conteo Físico'
                      : countMode === 'novedades'
                      ? 'Buscar Producto y Registrar Novedad'
                      : 'Elegir Ítems para la Auditoría'}
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    {countMode === 'reverse'
                      ? 'Busca el ítem que vas a contar, registra sus cajas/fracciones y ve por el siguiente. Tú decides cuándo terminar.'
                      : countMode === 'novedades'
                      ? 'Busca y selecciona los productos con novedad (lote, vencimiento, foto). Cada ítem será registrado en el reporte oficial.'
                      : 'Busca y selecciona los productos que auditarás en esta ronda. Luego asignarás el stock del sistema en el Paso 2.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  setManualItemModal({
                    isOpen: true,
                    sku: `MAN-${Date.now().toString().slice(-4)}`,
                    description: '',
                    packQuantity: 1,
                    externalPacks: 0,
                    externalLoose: 0,
                    boxCost: 0,
                    location: 'Bodega Principal',
                  })
                }
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold border border-slate-700 flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Manual</span>
              </button>
            </div>

            {/* Input de Búsqueda */}
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  countMode === 'reverse'
                    ? 'Buscar por Cód. Id, Descripción o Código de Barras...'
                    : 'Buscar por Cód. Id, Descripción o Código de Barras (ej: 1527, Copin, 7861...)...'
                }
                className="w-full pl-10 pr-4 py-3 bg-slate-950 border border-slate-700 rounded-2xl text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* Coincidencias de Búsqueda (DISEÑO COMPACTO Y TÁCTIL PARA MÓVILES) */}
            {searchResults.length > 0 && (
              <div
                className="m3-list-group max-h-[55vh] touch-scroll-container shadow-2xl"
                style={{
                  WebkitOverflowScrolling: 'touch',
                  overscrollBehavior: 'contain',
                  touchAction: 'pan-y',
                }}
              >
                <div className="px-3 py-2 text-[10px] uppercase font-bold tracking-wider text-slate-400 bg-white/[0.02] border-b border-white/[0.06] flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Search className="w-3 h-3 text-cyan-400" />
                    <span>Productos encontrados ({searchResults.length})</span>
                  </span>
                  <span className="text-[9px] text-cyan-300 font-medium lowercase">
                    Toca un ítem para seleccionarlo
                  </span>
                </div>
                {searchResults.map((item) => {
                  const codId = item.internalCode || item.rawMetadata?.codId || item.sku;
                  const cost = Number(item.boxCost || (item as any).cost || item.rawCost || 0);
                  const existingTimes = queueCountByItemId.get(item.id) || 0;
                  return (
                    <div
                      key={item.id}
                      onClick={() => handleAddItemToQueue(item)}
                      className="m3-search-item active:scale-[0.99] active:bg-cyan-500/10 cursor-pointer"
                    >
                      {/* Información Compacta en 2 Líneas */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-white block text-xs sm:text-sm truncate leading-tight">
                            {item.description}
                          </span>
                          {existingTimes > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono text-[9px] font-bold shrink-0">
                              {existingTimes}x en lista
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400 font-mono mt-0.5">
                          <span className="text-cyan-300 font-bold">Cód: {codId}</span>
                          {item.barcode && item.barcode !== codId && (
                            <span>• Bar: {item.barcode}</span>
                          )}
                          <span>• Factor: 1x{item.packQuantity}</span>
                          {cost > 0 && (
                            <span className="text-emerald-400 font-bold">• ${cost.toFixed(2)}</span>
                          )}
                        </div>
                      </div>

                      {/* Botón de Acción Compacto */}
                      <div
                        className={`rounded-full px-2.5 py-1 text-white font-bold text-[11px] flex items-center gap-1 shrink-0 shadow-sm transition-transform active:scale-90 ${
                          countMode === 'novedades'
                            ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/30'
                            : countMode === 'reverse'
                            ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/25'
                            : 'bg-cyan-600 hover:bg-cyan-500 shadow-cyan-600/25'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">
                          {existingTimes > 0
                            ? countMode === 'novedades'
                              ? '+ Otra Novedad'
                              : '+ Otra Ubic.'
                            : countMode === 'novedades'
                            ? 'Novedad'
                            : countMode === 'reverse'
                            ? 'Contar'
                            : 'Elegir'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* ===================================================================== */}
            {/* TARJETA ACTIVA DE REGISTRO DE NOVEDAD (MODO NOVEDADES)                */}
            {/* ===================================================================== */}
            {countMode === 'novedades' && activeDraftItem && (() => {
              const factor = Math.max(1, activeDraftItem.packQuantity || 1);
              const physicalTotal = (activeDraftItem.countedPacks * factor) + activeDraftItem.countedLoose;

              return (
                <div className="p-3.5 sm:p-5 rounded-2xl bg-[#17171A] border border-amber-500/30 space-y-4">
                  <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] pb-3">
                    <div className="min-w-0 flex-1">
                      <span className="inline-block max-w-full break-words px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20 font-mono text-[10px] font-medium uppercase leading-relaxed">
                        Novedad • Cód: {activeDraftItem.barcode || activeDraftItem.sku} • SKU: {activeDraftItem.sku} (1x{factor})
                      </span>
                      <h3 className="text-sm sm:text-base font-semibold text-white mt-1.5 break-words">
                        {activeDraftItem.description}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveDraftItem(null)}
                      className="p-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white text-xs"
                      title="Cancelar este ítem"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Aviso de consolidación si el ítem ya tiene novedades previas */}
                  {(() => {
                    const prevConsolidated = consolidatedPreview.find(
                      (c) => c.originalItemId === activeDraftItem.originalItemId
                    );
                    if (!prevConsolidated || prevConsolidated.noveltyBreakdown.length === 0) return null;
                    return (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-1.5">
                        <div className="flex items-center gap-1.5 text-amber-300 font-semibold">
                          <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>
                            Este ítem ya tiene {prevConsolidated.noveltyEntries.length} novedad(es) — se consolidará detallando cada tipo:
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {prevConsolidated.noveltyBreakdown.map((b) => (
                            <span
                              key={b.noveltyType}
                              className="px-2 py-0.5 rounded bg-slate-900/80 border border-amber-500/25 text-amber-200 font-mono text-[10px]"
                            >
                              {b.label}: <strong>{b.formatted}</strong>
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* 0. Tipo de Novedad y Ubicación */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="text-xs font-bold text-amber-300 flex items-center gap-1 mb-1.5">
                        <span>Tipo de Novedad</span>
                        <span className="text-rose-400 text-sm">*</span>
                      </label>
                      <select
                        value={activeDraftItem.noveltyType || 'mal_estado_averia'}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            noveltyType: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                      >
                        {NOVELTY_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                        Ubicación / Pasillo (Opcional)
                      </label>
                      <input
                        type="text"
                        placeholder="Ej: Pasillo A, Bodega 2"
                        value={activeDraftItem.location || ''}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            location: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  {/* 1. Cantidades (Obligatorio) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-amber-300 flex items-center gap-1">
                        <span>1. Cantidad Afectada</span>
                        <span className="text-rose-400 text-sm">*</span>
                      </label>
                      <span className="text-[11px] font-mono font-bold text-amber-300 bg-amber-500/15 px-2.5 py-0.5 rounded-lg border border-amber-500/30">
                        Total: {physicalTotal} {physicalTotal === 1 ? 'unidad' : 'unidades'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] text-slate-300 font-bold block">
                            Cajas Completas (u)
                          </label>
                          <div className="flex items-center gap-1">
                            {[1, 5, 10].map((inc) => (
                              <button
                                key={inc}
                                type="button"
                                onClick={() =>
                                  setActiveDraftItem({
                                    ...activeDraftItem,
                                    countedPacks: activeDraftItem.countedPacks + inc,
                                  })
                                }
                                className="m3-inc-chip"
                              >
                                +{inc}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  countedPacks: 0,
                                })
                              }
                              className="m3-inc-chip text-rose-400"
                            >
                              0
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedPacks: Math.max(0, activeDraftItem.countedPacks - 1),
                              })
                            }
                            className="m3-touch-btn"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={activeDraftItem.countedPacks}
                            onChange={(e) =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedPacks: Math.max(0, parseInt(e.target.value) || 0),
                              })
                            }
                            className="w-full h-11 bg-slate-950 border border-slate-700 rounded-2xl text-center font-mono font-semibold text-white text-base outline-none focus:border-amber-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedPacks: activeDraftItem.countedPacks + 1,
                              })
                            }
                            className="m3-touch-btn text-amber-300"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] text-slate-300 font-bold block">
                            Unidades Sueltas (f)
                          </label>
                          <div className="flex items-center gap-1">
                            {[1, 5, 10].map((inc) => (
                              <button
                                key={inc}
                                type="button"
                                onClick={() =>
                                  setActiveDraftItem({
                                    ...activeDraftItem,
                                    countedLoose: activeDraftItem.countedLoose + inc,
                                  })
                                }
                                className="m3-inc-chip"
                              >
                                +{inc}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  countedLoose: 0,
                                })
                              }
                              className="m3-inc-chip text-rose-400"
                            >
                              0
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedLoose: Math.max(0, activeDraftItem.countedLoose - 1),
                              })
                            }
                            className="m3-touch-btn"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={activeDraftItem.countedLoose}
                            onChange={(e) =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedLoose: Math.max(0, parseInt(e.target.value) || 0),
                              })
                            }
                            className="w-full h-11 bg-slate-950 border border-slate-700 rounded-2xl text-center font-mono font-semibold text-white text-base outline-none focus:border-amber-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedLoose: activeDraftItem.countedLoose + 1,
                              })
                            }
                            className="m3-touch-btn text-amber-300"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 2. Lote y Fecha (Obligatorios) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="text-xs font-bold text-amber-300 flex items-center gap-1 mb-1.5">
                        <span>2. Número de Lote</span>
                        <span className="text-rose-400 text-sm">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Ej: LOTE-2025-01A"
                        value={activeDraftItem.batchNumber || ''}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            batchNumber: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    <div>
                      <label className="text-xs font-bold text-amber-300 flex items-center gap-1 mb-1.5">
                        <span>3. Fecha de Novedad / Vto</span>
                        <span className="text-rose-400 text-sm">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={activeDraftItem.expirationDate || new Date().toISOString().split('T')[0]}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            expirationDate: e.target.value,
                          })
                        }
                        className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  {/* 3. Nota de la Novedad (Opcional) */}
                  <div className="space-y-1.5 text-xs">
                    <label className="text-xs font-semibold text-slate-300 block">
                      4. Nota u Observación de la Novedad (Opcional)
                    </label>
                    <textarea
                      rows={2}
                      value={activeDraftItem.noveltyNotes || ''}
                      onChange={(e) =>
                        setActiveDraftItem({
                          ...activeDraftItem,
                          noveltyNotes: e.target.value,
                        })
                      }
                      placeholder="Ej: Empaque roto en transporte, fecha corta de vencimiento, producto abollado..."
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 resize-none placeholder-slate-500"
                    />
                  </div>

                  {/* 4. Evidencia Fotográfica / Imagen (Opcional) */}
                  <div className="space-y-2 text-xs border-t border-slate-800 pt-3">
                    <label className="text-xs font-semibold text-slate-300 block">
                      5. Evidencia Fotográfica (Opcional)
                    </label>

                    <div className="flex items-center gap-3">
                      {activeDraftItem.imageUrl ? (
                        <div className="relative group shrink-0">
                          <img
                            src={activeDraftItem.imageUrl}
                            alt="Foto novedad"
                            onClick={() => setViewImageModal({ url: activeDraftItem.imageUrl!, title: activeDraftItem.description })}
                            className="w-16 h-16 object-cover rounded-xl border-2 border-amber-500/60 cursor-pointer shadow hover:opacity-90"
                          />
                          <button
                            type="button"
                            onClick={() => setActiveDraftItem({ ...activeDraftItem, imageUrl: null })}
                            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center text-[10px] shadow"
                            title="Eliminar foto"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <label className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/40 font-bold text-xs flex items-center gap-2 cursor-pointer transition-colors shadow">
                          <Camera className="w-4 h-4 text-amber-400" />
                          <span>Tomar Foto con Cámara / Subir Imagen</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                try {
                                  const base64 = await compressAndConvertToBase64(file);
                                  setActiveDraftItem({ ...activeDraftItem, imageUrl: base64 });
                                } catch (err: any) {
                                  alert('Error al procesar foto: ' + err.message);
                                }
                              }
                            }}
                          />
                        </label>
                      )}

                      {activeDraftItem.imageUrl && (
                        <label className="text-[11px] text-slate-400 hover:text-amber-300 cursor-pointer underline">
                          Cambiar foto
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                try {
                                  const base64 = await compressAndConvertToBase64(file);
                                  setActiveDraftItem({ ...activeDraftItem, imageUrl: base64 });
                                } catch (err: any) {
                                  alert('Error al procesar foto: ' + err.message);
                                }
                              }
                            }}
                          />
                        </label>
                      )}
                    </div>
                  </div>

                  {/* Botón Guardar Novedad e ir al siguiente ítem */}
                  <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() => setActiveDraftItem(null)}
                      className="px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white text-xs font-bold transition-colors cursor-pointer"
                    >
                      Cancelar este ítem
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const factorVal = Math.max(1, activeDraftItem.packQuantity || 1);
                        const totalQty = (activeDraftItem.countedPacks * factorVal) + activeDraftItem.countedLoose;
                        if (totalQty <= 0) {
                          alert('Debes ingresar al menos 1 unidad o caja para registrar la novedad.');
                          return;
                        }
                        if (!activeDraftItem.batchNumber?.trim()) {
                          alert('El número de lote es obligatorio.');
                          return;
                        }
                        if (!activeDraftItem.expirationDate) {
                          alert('La fecha de la novedad es obligatoria.');
                          return;
                        }

                        // Agregar a la cola de novedades
                        const itemToSave = {
                          ...activeDraftItem,
                          hasNovelty: true,
                          noveltyType: activeDraftItem.noveltyType || 'mal_estado_averia',
                          batchNumber: activeDraftItem.batchNumber.trim(),
                          noveltyNotes: activeDraftItem.noveltyNotes?.trim() || getNoveltyTypeLabel(activeDraftItem.noveltyType || 'mal_estado_averia'),
                        };

                        setSelectedQueue((prev) => [...prev, itemToSave]);
                        setActiveDraftItem(null);
                        setSearchQuery('');
                        setTimeout(() => {
                          searchInputRef.current?.focus();
                        }, 100);
                      }}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Guardar Novedad y Siguiente Ítem</span>
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* ===================================================================== */}
            {/* TARJETA ACTIVA DE CONTEO INMEDIATO (SOLO EN MODO CONTEO INVERSO)      */}
            {/* ===================================================================== */}
            {countMode === 'reverse' && activeDraftItem && (() => {
              const factor = Math.max(1, activeDraftItem.packQuantity || 1);
              const physicalTotal = activeDraftItem.countedPacks * factor + activeDraftItem.countedLoose;

              return (
                <div className="p-3.5 sm:p-5 rounded-2xl bg-[#17171A] border border-emerald-500/30 space-y-4">
                  <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] pb-3">
                    <div className="min-w-0 flex-1">
                      <span className="inline-block max-w-full break-words px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-mono text-[10px] font-medium uppercase leading-relaxed">
                        Contando • Cód: {activeDraftItem.barcode || activeDraftItem.sku} • SKU: {activeDraftItem.sku} (1x{factor})
                      </span>
                      <h3 className="text-sm sm:text-base font-semibold text-white mt-1.5 break-words">
                        {activeDraftItem.description}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveDraftItem(null)}
                      className="p-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white text-xs"
                      title="Cancelar este ítem"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Aviso de consolidación si el ítem ya fue contado previamente */}
                  {(() => {
                    const prevConsolidated = consolidatedPreview.find(
                      (c) => c.originalItemId === activeDraftItem.originalItemId
                    );
                    if (!prevConsolidated) return null;
                    const prevTotal = prevConsolidated.countedPacks * factor + prevConsolidated.countedLoose;
                    return (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-amber-300 font-semibold">
                            <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            <span>
                              Ya contado {prevConsolidated.mergedCount} {prevConsolidated.mergedCount === 1 ? 'vez' : 'veces'} — se consolidará automáticamente
                            </span>
                          </span>
                          <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/30 shrink-0">
                            Previo: {formatStockBreakdown(prevTotal, factor).formatted}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {prevConsolidated.locationEntries.map((loc, lIdx) => (
                            <span
                              key={lIdx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900/80 border border-amber-500/20 text-[10px] text-amber-200 font-mono"
                            >
                              <MapPin className="w-2.5 h-2.5 text-amber-400" />
                              {loc.location}: <strong>{formatStockBreakdown(loc.totalFractions, factor).formatted}</strong>
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Ubicación donde se encontró este conteo (para distinguir locaciones duplicadas) */}
                  <div className="text-xs">
                    <label className="text-[11px] text-slate-300 font-semibold mb-1 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Ubicación / Locación (opcional, útil si está en varios sitios)</span>
                    </label>
                    <input
                      type="text"
                      placeholder="Ej: Pasillo A, Estante 2, Bodega..."
                      value={activeDraftItem.location || ''}
                      onChange={(e) =>
                        setActiveDraftItem({
                          ...activeDraftItem,
                          location: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-emerald-500"
                    />
                  </div>

                  {/* Controles de Cajas y Fracciones Físicas (MATERIAL YOU TACTILE STEPPERS & INCREMENTS) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-[11px] text-emerald-300 block font-bold">
                          Cajas Físicas (u)
                        </label>
                        <div className="flex items-center gap-1">
                          {[1, 5, 10].map((inc) => (
                            <button
                              key={inc}
                              type="button"
                              onClick={() =>
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  countedPacks: activeDraftItem.countedPacks + inc,
                                })
                              }
                              className="m3-inc-chip"
                            >
                              +{inc}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setActiveDraftItem({
                                ...activeDraftItem,
                                countedPacks: 0,
                              })
                            }
                            className="m3-inc-chip text-rose-400"
                          >
                            0
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedPacks: Math.max(0, activeDraftItem.countedPacks - 1),
                            })
                          }
                          className="m3-touch-btn"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="0"
                          value={activeDraftItem.countedPacks}
                          onChange={(e) =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedPacks: Math.max(0, parseInt(e.target.value) || 0),
                            })
                          }
                          className="w-full h-11 px-2 bg-slate-950 border border-slate-700 rounded-2xl text-white font-mono font-semibold text-center text-base outline-none focus:border-emerald-400"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedPacks: activeDraftItem.countedPacks + 1,
                            })
                          }
                          className="m3-touch-btn text-emerald-300"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-[11px] text-emerald-300 block font-bold">
                          Fracciones Físicas (f)
                        </label>
                        {factor > 1 && (
                          <div className="flex items-center gap-1">
                            {[1, 5, 10].map((inc) => (
                              <button
                                key={inc}
                                type="button"
                                onClick={() =>
                                  setActiveDraftItem({
                                    ...activeDraftItem,
                                    countedLoose: activeDraftItem.countedLoose + inc,
                                  })
                                }
                                className="m3-inc-chip"
                              >
                                +{inc}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  countedLoose: 0,
                                })
                              }
                              className="m3-inc-chip text-rose-400"
                            >
                              0
                            </button>
                          </div>
                        )}
                        {factor <= 1 && (
                          <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20">
                            1x1
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={factor <= 1}
                          onClick={() =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedLoose: Math.max(0, activeDraftItem.countedLoose - 1),
                            })
                          }
                          className="m3-touch-btn disabled:opacity-30 disabled:pointer-events-none"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="0"
                          disabled={factor <= 1}
                          value={factor <= 1 ? 0 : activeDraftItem.countedLoose}
                          onChange={(e) =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedLoose: Math.max(0, parseInt(e.target.value) || 0),
                            })
                          }
                          className="w-full h-11 px-2 bg-slate-950 border border-slate-700 disabled:border-slate-800 disabled:bg-slate-900/50 rounded-2xl text-white font-mono font-semibold text-center text-base outline-none focus:border-emerald-400"
                        />
                        <button
                          type="button"
                          disabled={factor <= 1}
                          onClick={() =>
                            setActiveDraftItem({
                              ...activeDraftItem,
                              countedLoose: activeDraftItem.countedLoose + 1,
                            })
                          }
                          className="m3-touch-btn text-emerald-300 disabled:opacity-30 disabled:pointer-events-none"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Lote, Vencimiento y Foto opcionales en el acto */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-800/80 text-xs">
                    <div>
                      <label className="text-[10px] text-slate-400 block mb-0.5">
                        Lote / Batch (opcional)
                      </label>
                      <input
                        type="text"
                        placeholder="Ej: L-48920"
                        value={activeDraftItem.batchNumber || ''}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            batchNumber: e.target.value,
                          })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-0.5">
                        <label className="text-[10px] text-slate-400 block">
                          Vencimiento (opcional)
                        </label>
                        <div className="flex items-center gap-1">
                          {[
                            { label: '+3M', m: 3 },
                            { label: '+6M', m: 6 },
                            { label: '+1A', m: 12 },
                            { label: '+2A', m: 24 },
                          ].map((shortcut) => (
                            <button
                              key={shortcut.label}
                              type="button"
                              onClick={() => {
                                const d = new Date();
                                d.setMonth(d.getMonth() + shortcut.m);
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  expirationDate: d.toISOString().split('T')[0],
                                });
                              }}
                              className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 hover:bg-emerald-900 text-emerald-300 border border-slate-700"
                            >
                              {shortcut.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="date"
                        value={activeDraftItem.expirationDate || ''}
                        onChange={(e) =>
                          setActiveDraftItem({
                            ...activeDraftItem,
                            expirationDate: e.target.value,
                          })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* Foto y Botón de Guardar Conteo e Ir por el Siguiente */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-800/80">
                    <div className="flex items-center gap-2">
                      {activeDraftItem.imageUrl && (
                        <img
                          src={activeDraftItem.imageUrl}
                          alt="Foto"
                          className="w-9 h-9 rounded-lg object-cover border border-emerald-500/50"
                        />
                      )}
                      <label className="cursor-pointer px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-bold flex items-center gap-1.5">
                        <Camera className="w-3.5 h-3.5" />
                        <span>{activeDraftItem.imageUrl ? 'Cambiar Foto' : 'Foto / Etiqueta'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              try {
                                const base64 = await compressAndConvertToBase64(file);
                                setActiveDraftItem({
                                  ...activeDraftItem,
                                  imageUrl: base64,
                                });
                              } catch (err: any) {
                                alert('Error al procesar la imagen: ' + err.message);
                              }
                            }
                          }}
                        />
                      </label>

                      <span className="text-xs font-mono font-bold text-emerald-300 px-2.5 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                        Total: {physicalTotal} fracc.
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveDraftCountAndNext}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Guardar Conteo y Siguiente Producto</span>
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* Mensaje guía cuando aún no se ha buscado ningún producto */}
            {selectedQueue.length === 0 && !activeDraftItem && dbItems.length > 0 && (
              <div className="p-4 rounded-2xl bg-slate-950/60 border border-dashed border-slate-800 text-center space-y-2">
                <Package className="w-7 h-7 text-slate-500 mx-auto" />
                {countMode === 'reverse' ? (
                  <p className="text-xs text-slate-400">
                    Escribe arriba el nombre o SKU del primer producto que tienes frente a ti para registrar su conteo físico.{' '}
                    <strong className="text-emerald-300">
                      Solo los ítems que cuentes aparecerán en el informe final.
                    </strong>
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-slate-400">
                      Escribe arriba el nombre de cualquier producto o selecciona una muestra rápida:
                    </p>
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          dbItems.slice(0, 5).forEach((i) => handleAddItemToQueue(i));
                        }}
                        className="text-xs font-bold text-cyan-400 bg-cyan-950/40 hover:bg-cyan-900/40 px-3 py-1.5 rounded-xl border border-cyan-800/40"
                      >
                        Elegir primeros 5
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          dbItems.slice(0, 10).forEach((i) => handleAddItemToQueue(i));
                        }}
                        className="text-xs font-bold text-indigo-400 bg-indigo-950/40 hover:bg-indigo-900/40 px-3 py-1.5 rounded-xl border border-indigo-800/40"
                      >
                        Elegir primeros 10
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* LISTA DE ÍTEMS YA CONTADOS (MODO INVERSO) O SELECCIONADOS (MODO ESTÁNDAR) */}
          {selectedQueue.length > 0 && (
            <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
                  <ClipboardCheck className="w-4 h-4 text-emerald-400" />
                  <span>
                    {countMode === 'reverse'
                      ? `Ítems con Conteo Físico Registrado (${selectedQueue.length})`
                      : countMode === 'novedades'
                      ? `Novedades Registradas (${selectedQueue.length})`
                      : `Ítems Seleccionados para Auditar (${selectedQueue.length})`}
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedQueue([])}
                  className="text-[11px] text-rose-400 hover:underline"
                >
                  Limpiar lista
                </button>
              </div>

              {/* Banner de Consolidación de Duplicados */}
              {duplicateEntriesCount > 0 && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-start gap-2 text-xs text-amber-200">
                    <Layers className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold block">
                        Se detectaron {duplicateEntriesCount}{' '}
                        {duplicateEntriesCount === 1 ? 'registro duplicado' : 'registros duplicados'} ({consolidatedPreview.length} productos únicos)
                      </span>
                      <span className="text-[11px] text-amber-300/80 block">
                        {countMode === 'novedades'
                          ? 'Al sellar se consolidarán por producto detallando las cantidades de cada tipo de novedad.'
                          : 'Al consolidar se sumarán los conteos de las distintas locaciones sin duplicar el producto.'}
                      </span>
                    </div>
                  </div>
                  {countMode !== 'novedades' && (
                    <button
                      type="button"
                      onClick={handleConsolidateDuplicates}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Consolidar Duplicados Ahora</span>
                    </button>
                  )}
                </div>
              )}

              {/* Vista Consolidada de Novedades por Producto (cuando hay duplicados en modo Novedades) */}
              {countMode === 'novedades' && duplicateEntriesCount > 0 && (
                <div className="p-3 rounded-2xl bg-slate-950/90 border border-amber-500/30 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-amber-300 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-amber-400" />
                      <span>Vista Consolidada por Producto ({consolidatedPreview.length})</span>
                    </span>
                    <span className="text-slate-400 font-mono text-[10px]">
                      Desglose automático por tipo de novedad
                    </span>
                  </div>
                  <div className="space-y-2">
                    {consolidatedPreview.map((cons) => {
                      const cFactor = Math.max(1, cons.packQuantity || 1);
                      const cTotal = cons.countedPacks * cFactor + cons.countedLoose;
                      return (
                        <div
                          key={`cons-nov-${cons.originalItemId}-${cons.sku}`}
                          className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-white truncate">
                              {cons.description}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px] font-bold shrink-0">
                              Total: {formatStockBreakdown(cTotal, cFactor).formatted}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {cons.noveltyBreakdown.map((b) => (
                              <span
                                key={b.noveltyType}
                                className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-200 border border-amber-500/30 font-mono text-[10px]"
                              >
                                {b.label}: <strong>{b.formatted}</strong> ({b.totalQuantity} fracc.)
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* MATERIAL YOU FLAT LIST FOR QUEUED ITEMS */}
              <div className="m3-list-group max-h-96 overflow-y-auto">
                {selectedQueue.map((item, idx) => {
                  const factor = Math.max(1, item.packQuantity || 1);
                  const physicalTotal = item.countedPacks * factor + item.countedLoose;
                  const codId = item.barcode || (item as any).internalCode || item.sku;

                  return (
                    <div
                      key={`${item.originalItemId}-${idx}`}
                      className="m3-list-item flex-col sm:flex-row !items-start sm:!items-center gap-3 hover:bg-white/[0.03]"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1 w-full">
                        <div className="w-9 h-9 rounded-2xl bg-white/[0.04] border border-white/[0.08] text-slate-300 font-mono font-bold text-xs flex items-center justify-center shrink-0">
                          {idx + 1}
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="font-bold text-white block text-xs sm:text-sm truncate">
                            {item.description}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="m3-inc-chip text-[10px]">
                              Cód: <strong className="text-white ml-0.5">{codId}</strong>
                            </span>
                            <span className="m3-inc-chip text-[10px]">
                              Factor: 1x{factor}
                            </span>
                            {item.location && (
                              <span className="m3-inc-chip text-[10px] text-cyan-300">
                                <MapPin className="w-2.5 h-2.5 inline mr-0.5" />
                                {item.location}
                              </span>
                            )}
                            {item.locationEntries && item.locationEntries.length > 1 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono text-[9px] font-bold">
                                Consolidado ({item.locationEntries.length} ubic.)
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {countMode === 'reverse' && (
                        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-white/[0.04]">
                          <div className="flex items-center gap-1.5">
                            <div className="flex items-center gap-1 bg-slate-950 border border-emerald-500/30 rounded-xl px-2 py-1">
                              <span className="text-[10px] text-emerald-400 font-bold">Cajas:</span>
                              <input
                                type="number"
                                min="0"
                                value={item.countedPacks}
                                onChange={(e) =>
                                  handleUpdateQueueItem(
                                    idx,
                                    'countedPacks',
                                    Math.max(0, parseInt(e.target.value) || 0)
                                  )
                                }
                                className="w-10 bg-transparent text-white font-mono font-bold text-center outline-none"
                              />
                            </div>
                            {factor > 1 && (
                              <div className="flex items-center gap-1 bg-slate-950 border border-emerald-500/30 rounded-xl px-2 py-1">
                                <span className="text-[10px] text-emerald-400 font-bold">Fracc:</span>
                                <input
                                  type="number"
                                  min="0"
                                  value={item.countedLoose}
                                  onChange={(e) =>
                                    handleUpdateQueueItem(
                                      idx,
                                      'countedLoose',
                                      Math.max(0, parseInt(e.target.value) || 0)
                                    )
                                  }
                                  className="w-10 bg-transparent text-white font-mono font-bold text-center outline-none"
                                />
                              </div>
                            )}
                          </div>
                          <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px] font-bold">
                            {physicalTotal} fracc.
                          </span>
                        </div>
                      )}

                      {countMode === 'novedades' && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-white/[0.04]">
                          {item.imageUrl && (
                            <img
                              src={item.imageUrl}
                              alt="Foto"
                              onClick={() => setViewImageModal({ url: item.imageUrl!, title: item.description })}
                              className="w-10 h-10 object-cover rounded-xl border border-amber-500/50 cursor-pointer shadow hover:opacity-80 shrink-0"
                            />
                          )}
                          <span className="px-2.5 py-1 rounded-full bg-purple-500/15 text-purple-200 border border-purple-500/30 font-semibold text-[10px]">
                            {getNoveltyTypeLabel(item.noveltyType)}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono text-[10px] font-bold">
                            Lote: {item.batchNumber}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[10px] font-bold">
                            {item.expirationDate}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px] font-bold">
                            {formatStockBreakdown(physicalTotal, factor).formatted}
                          </span>
                        </div>
                      )}

                      {countMode === 'standard' && (
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="px-3 py-1 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[11px] font-bold">
                            Seleccionado ✓
                          </span>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => handleRemoveFromQueue(idx)}
                        className="p-1.5 text-slate-500 hover:text-rose-400 self-end sm:self-center transition-colors cursor-pointer"
                        title="Quitar ítem (no se incluirá en el informe)"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Botón para Terminar Conteos e Ir a Sistema Externo (Inverso) o Paso 2 (Estándar) o Finalizar Novedades */}
              <div className="pt-2 space-y-2">
                {countMode === 'novedades' ? (
                  <div className="pt-2 space-y-3">
                    <div className="p-3 rounded-2xl bg-amber-950/30 border border-amber-500/20 text-xs text-amber-200 flex items-center justify-between gap-2">
                      <span>
                        ✓ Puedes seguir buscando y registrando más novedades arriba, o finalizar el reporte oficial cuando estés listo.
                      </span>
                      <span className="font-mono font-bold shrink-0 text-amber-400">
                        {selectedQueue.length} {selectedQueue.length === 1 ? 'novedad lista' : 'novedades listas'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-950/80 p-3 rounded-2xl border border-slate-800">
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1 font-semibold">
                          Auditor / Responsable:
                        </label>
                        <input
                          type="text"
                          value={operatorName}
                          onChange={(e) => setOperatorName(e.target.value)}
                          placeholder="Nombre del auditor"
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1 font-semibold">
                          Título del Reporte:
                        </label>
                        <input
                          type="text"
                          value={auditReason}
                          onChange={(e) => setAuditReason(e.target.value)}
                          placeholder="Reporte Oficial de Novedades"
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isSubmitting || selectedQueue.length === 0}
                      onClick={handleSubmitQuickAudit}
                      className="w-full py-3 px-4 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          <span>Generando Reporte Oficial...</span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="w-4 h-4" />
                          <span>Finalizar y Sellar Novedades ({selectedQueue.length} ítems)</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : countMode === 'reverse' ? (
                  <>
                    <div className="p-2.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] text-[#A1A1AA] flex items-center justify-between gap-2">
                      <span>
                        Puedes seguir buscando y contando más productos arriba, o avanzar.
                      </span>
                      <span className="font-mono text-[#D4D4D8] shrink-0 font-medium">
                        {selectedQueue.length} ítems seleccionados
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleFinishReverseCounting}
                      className="w-full py-3 px-4 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <span>
                        Validar contra Stock del Sistema ({selectedQueue.length} ítems)
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (duplicateEntriesCount > 0) {
                        setSelectedQueue((prev) => consolidateQuickCountItems(prev));
                      }
                      setCountStage(2);
                    }}
                    className="w-full py-3 px-4 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>
                      Continuar al Paso 2: Asignar Stock del Sistema
                      {duplicateEntriesCount > 0 ? ` (${consolidatedPreview.length} únicos)` : ''}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* PASO 2 (MODO INVERSO): CONTEO FÍSICO CIEGO PRIMERO EN ESTANTERÍA           */}
      {/* ========================================================================= */}
      {countStage === 2 && countMode === 'reverse' && (
        <div className="space-y-4">
          <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-xs flex items-center justify-center border border-emerald-500/30">
                  2
                </span>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Conteo Físico en Estantería (Primero Físico)
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Cuenta físicamente lo que tienes frente a ti en Cajas (u) y Fracciones (f). En el siguiente paso lo compararás con tu sistema.
                  </p>
                </div>
              </div>
              <span className="text-xs text-emerald-400 font-mono font-bold shrink-0">
                {selectedQueue.length} ítems
              </span>
            </div>

            <div className="space-y-3">
              {selectedQueue.map((item, index) => {
                const factor = Math.max(1, item.packQuantity || 1);
                const physicalTotal = item.countedPacks * factor + item.countedLoose;

                return (
                  <div
                    key={`rev-step2-${item.originalItemId}-${index}`}
                    className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] text-emerald-400 font-bold">
                          Cód: {item.barcode || (item as any).internalCode || item.sku} • SKU: {item.sku} • Factor: 1x{factor}
                        </span>
                        <h3 className="text-xs font-bold text-white mt-0.5 truncate">
                          {item.description}
                        </h3>
                      </div>
                      <span className="text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-lg font-mono shrink-0 font-bold">
                        Contado: {physicalTotal} fracc.
                      </span>
                    </div>

                    {/* Inputs de Conteo Físico */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {/* Cajas Físicas (u) */}
                      <div>
                        <label className="text-[10px] text-emerald-400 block mb-1 font-semibold">
                          Cajas Físicas (u)
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                Math.max(0, item.countedPacks - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={item.countedPacks}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-emerald-500/40 rounded-xl text-white font-mono font-bold text-center outline-none focus:ring-1 focus:ring-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                item.countedPacks + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Fracciones Físicas (f) */}
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] text-emerald-400 block font-semibold">
                            Fracciones Físicas (f)
                          </label>
                          {factor <= 1 && (
                            <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20">
                              No fracciona (1x1)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                Math.max(0, item.countedLoose - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            disabled={factor <= 1}
                            value={factor <= 1 ? 0 : item.countedLoose}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-emerald-500/40 disabled:bg-slate-950/60 disabled:text-slate-500 rounded-xl text-white font-mono font-bold text-center outline-none focus:ring-1 focus:ring-emerald-500"
                          />
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                item.countedLoose + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Lote, Fecha de Vencimiento y Foto opcional en el conteo físico */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs">
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-0.5">
                          Lote / Batch (opcional)
                        </label>
                        <input
                          type="text"
                          placeholder="Ej: L-48920"
                          value={item.batchNumber || ''}
                          onChange={(e) => handleUpdateQueueItem(index, 'batchNumber', e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-0.5">
                          <label className="text-[10px] text-slate-400 block">
                            Vencimiento (opcional)
                          </label>
                          <div className="flex items-center gap-1">
                            {[
                              { label: '+3M', m: 3 },
                              { label: '+6M', m: 6 },
                              { label: '+1A', m: 12 },
                              { label: '+2A', m: 24 },
                            ].map((shortcut) => (
                              <button
                                key={shortcut.label}
                                type="button"
                                onClick={() => {
                                  const d = new Date();
                                  d.setMonth(d.getMonth() + shortcut.m);
                                  handleUpdateQueueItem(index, 'expirationDate', d.toISOString().split('T')[0]);
                                }}
                                className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 hover:bg-cyan-900 text-cyan-300 border border-slate-700"
                              >
                                {shortcut.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <input
                          type="date"
                          value={item.expirationDate || ''}
                          onChange={(e) => handleUpdateQueueItem(index, 'expirationDate', e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>

                    {/* Captura rápida de foto durante el conteo físico */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-800/60 text-xs">
                      <div className="flex items-center gap-2">
                        {item.imageUrl && (
                          <img
                            src={item.imageUrl}
                            alt="Evidencia"
                            onClick={() =>
                              setViewImageModal({
                                url: item.imageUrl!,
                                title: item.description,
                              })
                            }
                            className="w-9 h-9 object-cover rounded-lg border border-cyan-500/50 cursor-pointer"
                          />
                        )}
                        <label className="cursor-pointer px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-[11px] font-bold flex items-center gap-1.5 transition-colors">
                          <Camera className="w-3.5 h-3.5" />
                          <span>{item.imageUrl ? 'Cambiar Foto' : 'Foto / Etiqueta'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                try {
                                  const base64 = await compressAndConvertToBase64(file);
                                  handleUpdateQueueItem(index, 'imageUrl', base64);
                                } catch (err: any) {
                                  alert('Error al procesar la imagen: ' + err.message);
                                }
                              }
                            }}
                          />
                        </label>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateQueueItem(index, 'hasNovelty', !item.hasNovelty)
                        }
                        className={`text-[10px] font-bold px-2.5 py-1.5 rounded-lg border transition-all ${
                          item.hasNovelty
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                            : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white'
                        }`}
                      >
                        {item.hasNovelty ? 'Novedad Activa' : '+ Novedad'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Navegación entre Paso 1 y Paso 3 */}
            <div className="pt-2 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => setCountStage(1)}
                className="px-4 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Volver a Elegir Ítems</span>
              </button>

              <button
                type="button"
                onClick={() => setCountStage(3)}
                className="px-4 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span>Continuar al Paso 3: Validar contra Sistema (✓)</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* PASO 2 (MODO ESTÁNDAR): ASIGNAR LAS CANTIDADES QUE EL SISTEMA DESPLIEGA   */}
      {/* ========================================================================= */}
      {countStage === 2 && countMode === 'standard' && (
        <div className="space-y-4">
          <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-cyan-500/20 text-cyan-300 font-bold text-xs flex items-center justify-center border border-cyan-500/30">
                  2
                </span>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Asignar Stock que Despliega el Sistema
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Ingresa lo que tu sistema externo (ERP, POS o pantalla) dice que debe haber en Cajas (u) y Fracciones (f).
                  </p>
                </div>
              </div>
              <span className="text-xs text-cyan-400 font-mono font-bold">
                {selectedQueue.length} ítems
              </span>
            </div>

            {/* Listado de Ítems para Ingresar Stock del Sistema */}
            <div className="space-y-3">
              {selectedQueue.map((item, index) => {
                const factor = Math.max(1, item.packQuantity || 1);
                const theoreticalTotal = (item.externalPacks * factor) + item.externalLoose;

                return (
                  <div
                    key={`${item.originalItemId}-${index}`}
                    className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] text-cyan-400 font-bold">
                          Cód: {item.barcode || (item as any).internalCode || item.sku} • SKU: {item.sku} • Factor: 1x{factor}
                        </span>
                        <h3 className="text-xs font-bold text-white mt-0.5 truncate">
                          {item.description}
                        </h3>
                      </div>
                      <span className="text-[10px] text-slate-400 font-mono shrink-0 font-bold">
                        Total: {theoreticalTotal} fracc.
                      </span>
                    </div>

                    {/* Inputs de Cajas y Fracciones de Sistema */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {/* Cajas (u) */}
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">
                          Cajas en Sistema (u)
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'externalPacks',
                                Math.max(0, item.externalPacks - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={item.externalPacks}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'externalPacks',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'externalPacks',
                                item.externalPacks + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Fracciones (f) */}
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] text-slate-400 block">
                            Fracciones en Sistema (f)
                          </label>
                          {factor <= 1 && (
                            <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20">
                              No fracciona (1x1)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'externalLoose',
                                Math.max(0, item.externalLoose - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            disabled={factor <= 1}
                            value={factor <= 1 ? 0 : item.externalLoose}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'externalLoose',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-slate-700 disabled:bg-slate-950/60 disabled:text-slate-500 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-cyan-500"
                          />
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'externalLoose',
                                item.externalLoose + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Asignación o Edición del Valor de la Caja / Fracción */}
                    <div className="pt-2 border-t border-slate-800/80">
                      {(!item.unitCost || item.unitCost <= 0) ? (
                        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <span className="text-amber-300 flex items-center gap-1.5 font-medium">
                            <DollarSign className="w-4 h-4 shrink-0 text-amber-400" />
                            Sin valor monetario asignado. Ingresa el costo de la caja para calcular impacto:
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-auto">
                            <span className="text-slate-400 font-bold">$</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Costo Caja ($)"
                              value={item.boxCost || ''}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                const uCost = factor > 0 ? val / factor : val;
                                handleUpdateQueueItem(index, 'boxCost', val);
                                handleUpdateQueueItem(index, 'unitCost', uCost);
                              }}
                              className="w-28 px-2.5 py-1 bg-slate-900 border border-amber-500/50 rounded-lg text-white font-mono text-xs font-bold outline-none focus:ring-1 focus:ring-amber-400"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between text-[11px] text-slate-400 bg-slate-900/50 px-3 py-1.5 rounded-xl border border-slate-800">
                          <span className="flex items-center gap-1">
                            <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
                            Valor Caja: <strong className="text-white">${((item.boxCost || item.unitCost * factor)).toFixed(2)}</strong> (Unitario: ${item.unitCost.toFixed(4)})
                          </span>
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-slate-400">Modificar $:</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={item.boxCost || (item.unitCost * factor).toFixed(2)}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                const uCost = factor > 0 ? val / factor : val;
                                handleUpdateQueueItem(index, 'boxCost', val);
                                handleUpdateQueueItem(index, 'unitCost', uCost);
                              }}
                              className="w-20 px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-white font-mono text-[11px] outline-none focus:border-cyan-500"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Navegación entre Paso 1 y Paso 3 */}
            <div className="pt-2 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setCountStage(1)}
                className="px-4 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs flex items-center gap-2 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Volver a Elegir Ítems</span>
              </button>

              <button
                type="button"
                onClick={() => setCountStage(3)}
                className="px-4 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center gap-2 transition-colors cursor-pointer"
              >
                <span>Continuar al Paso 3: Conteo Físico Real</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* PASO 2 (MODO INVERSO): COMPARAR CON SISTEMA EXTERNO Y PONER CHECK/VISTO ✓ */}
      {/* ========================================================================= */}
      {countStage === 3 && countMode === 'reverse' && (
        <div className="space-y-4">
          <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="w-7 h-7 rounded-full bg-cyan-500/20 text-cyan-300 font-bold text-xs flex items-center justify-center border border-cyan-500/30 shrink-0">
                  2
                </span>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Conteo del Sistema Externo y Poner Visto (✓)
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Compara tus {selectedQueue.length} ítems contados con tu sistema externo: pon <strong>Check / Visto (✓)</strong> si concuerdan o ingresa la cantidad del sistema.{' '}
                    <span className="text-emerald-300 font-semibold">
                      Lo que no contaste no se incluye en el informe final.
                    </span>
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleCheckAllMatches}
                className="px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-bold text-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-all shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>✓ Visto a Todos (Todo Concuerda)</span>
              </button>
            </div>

            {/* Listado de Ítems para poner Check / Visto o ingresar diferencia */}
            <div className="space-y-3">
              {selectedQueue.map((item, index) => {
                const factor = Math.max(1, item.packQuantity || 1);
                const physicalTotal = item.countedPacks * factor + item.countedLoose;
                const theoreticalTotal = item.externalPacks * factor + item.externalLoose;
                const diff = physicalTotal - theoreticalTotal;
                const checkKey = `${item.originalItemId}-${index}`;
                const isCheckedMatch = Boolean(verifiedChecks[checkKey]) && diff === 0;
                const unitCostSafe = item.unitCost || 0;
                const impactUSD = diff * unitCostSafe;

                return (
                  <div
                    key={`rev-step3-${item.originalItemId}-${index}`}
                    className={`p-4 rounded-2xl border transition-all space-y-3 ${
                      isCheckedMatch
                        ? 'bg-emerald-950/20 border-emerald-500/50 shadow-md shadow-emerald-950/30'
                        : 'bg-slate-950 border-slate-800'
                    }`}
                  >
                    {/* Cabecera del Producto y Resumen del Conteo Físico */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] text-cyan-400 font-bold">
                          Cód: {item.barcode || (item as any).internalCode || item.sku} • SKU: {item.sku} • Factor: 1x{factor}
                        </span>
                        <h3 className="text-xs sm:text-sm font-bold text-white mt-0.5 truncate">
                          {item.description}
                        </h3>
                      </div>

                      {/* Lo que el operador contó físicamente en el Paso 2 */}
                      <div className="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-xs font-bold shrink-0 flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 text-emerald-400" />
                        <span>
                          Físico Contado: {item.countedPacks}u {item.countedLoose}f ({physicalTotal} fracc.)
                        </span>
                      </div>
                    </div>

                    {/* Desglose por locación si el ítem fue consolidado de múltiples conteos */}
                    {item.locationEntries && item.locationEntries.length > 1 && (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-1.5">
                        <div className="text-[10px] font-bold text-amber-300 flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-amber-400" />
                          <span>Consolidado de {item.locationEntries.length} conteos en distintas locaciones:</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {item.locationEntries.map((loc, lIdx) => (
                            <span
                              key={lIdx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 border border-amber-500/25 text-[10px] text-amber-200 font-mono"
                            >
                              <MapPin className="w-2.5 h-2.5 text-amber-400" />
                              <span>{loc.location}:</span>
                              <strong>{formatStockBreakdown(loc.totalFractions, factor).formatted}</strong>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* BOTÓN DE CHECK / VISTO (✓) DE CONCORDANCIA CON EL SISTEMA */}
                    <button
                      type="button"
                      onClick={() => handleToggleCheckMatch(index)}
                      className={`w-full p-3.5 rounded-2xl border-2 font-bold text-xs sm:text-sm flex items-center justify-between gap-3 transition-all cursor-pointer ${
                        isCheckedMatch
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200 shadow-lg shadow-emerald-500/15'
                          : 'bg-[#121212] hover:bg-[#1a1a1a] border-[#2c2c2c] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-3 text-left">
                        <div
                          className={`w-7 h-7 rounded-xl flex items-center justify-center border-2 transition-all shrink-0 ${
                            isCheckedMatch
                              ? 'bg-emerald-500 border-emerald-400 text-slate-950 scale-105'
                              : 'bg-slate-900 border-slate-600 text-transparent'
                          }`}
                        >
                          <Check className="w-5 h-5 stroke-[3]" />
                        </div>
                        <div>
                          <span className="block font-semibold">
                            {isCheckedMatch
                              ? '✓ VISTO APLICADO: Concuerda con el Sistema Externo'
                              : 'Marcar Visto (✓) si concuerda con tu Sistema Externo'}
                          </span>
                          <span className="text-[11px] font-normal text-slate-400 block">
                            {isCheckedMatch
                              ? `Confirmado: El sistema externo también refleja ${item.countedPacks} cajas y ${item.countedLoose} fracciones.`
                              : 'Toca aquí para dar el visto bueno si las cantidades son idénticas, o ingresa abajo lo que muestra tu sistema.'}
                          </span>
                        </div>
                      </div>

                      <span
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold shrink-0 ${
                          isCheckedMatch
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {isCheckedMatch ? '✓ CONCUERDA' : 'PONER VISTO'}
                      </span>
                    </button>

                    {/* Si NO está marcado con Visto (o si el operador desea ajustar la cantidad del sistema externo) */}
                    {!isCheckedMatch && (
                      <div className="p-3 rounded-xl bg-[#121212] border border-[#262626] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-amber-300 font-semibold">
                          <span>¿El sistema externo muestra una cantidad distinta? Ingrésala aquí:</span>
                          <span className="font-mono text-cyan-400">
                            Sistema: {theoreticalTotal} fracc.
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="text-[10px] text-slate-400 block mb-1">
                              Cajas según Sistema (u)
                            </label>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalPacks',
                                    Math.max(0, item.externalPacks - 1)
                                  )
                                }
                                className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min="0"
                                value={item.externalPacks}
                                onChange={(e) =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalPacks',
                                    Math.max(0, parseInt(e.target.value) || 0)
                                  )
                                }
                                className="w-full px-2 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-cyan-500"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalPacks',
                                    item.externalPacks + 1
                                  )
                                }
                                className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                              >
                                +
                              </button>
                            </div>
                          </div>

                          <div>
                            <label className="text-[10px] text-slate-400 block mb-1">
                              Fracciones según Sistema (f)
                            </label>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={factor <= 1}
                                onClick={() =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalLoose',
                                    Math.max(0, item.externalLoose - 1)
                                  )
                                }
                                className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 font-bold flex items-center justify-center shrink-0"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min="0"
                                disabled={factor <= 1}
                                value={factor <= 1 ? 0 : item.externalLoose}
                                onChange={(e) =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalLoose',
                                    Math.max(0, parseInt(e.target.value) || 0)
                                  )
                                }
                                className="w-full px-2 py-2 bg-slate-900 border border-slate-700 disabled:bg-slate-950/60 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-cyan-500"
                              />
                              <button
                                type="button"
                                disabled={factor <= 1}
                                onClick={() =>
                                  handleUpdateQueueItem(
                                    index,
                                    'externalLoose',
                                    item.externalLoose + 1
                                  )
                                }
                                className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-200 font-bold flex items-center justify-center shrink-0"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Resultado de Diferencia y Costo */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                          <div>
                            {diff === 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono">
                                <Check className="w-3 h-3" />
                                Exacto (0 fracc. • $0.00 USD)
                              </span>
                            ) : diff > 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-mono">
                                <TrendingUp className="w-3 h-3" />
                                Sobrante (+{diff} fracc. • +${impactUSD.toFixed(2)} USD)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 font-mono">
                                <TrendingDown className="w-3 h-3" />
                                Faltante ({diff} fracc. • -${Math.abs(impactUSD).toFixed(2)} USD)
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                            <span>Costo Caja $:</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={item.boxCost || (item.unitCost * factor).toFixed(2)}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                const uCost = factor > 0 ? val / factor : val;
                                handleUpdateQueueItem(index, 'boxCost', val);
                                handleUpdateQueueItem(index, 'unitCost', uCost);
                              }}
                              className="w-20 px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-white font-mono text-[11px]"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* ASENTAMIENTO Y FIRMA FORMAL EN MODO INVERSO */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 pt-4">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                Formalización y Sello Legal del Conteo Inverso
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Operador Responsable
                  </label>
                  <input
                    type="text"
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Fecha de Conteo / Auditoría
                  </label>
                  <input
                    type="date"
                    value={auditDate}
                    onChange={(e) => setAuditDate(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Motivo del Muestreo
                  </label>
                  <input
                    type="text"
                    value={auditReason}
                    onChange={(e) => setAuditReason(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setCountStage(1)}
                  className="px-4 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Volver a Buscar / Registrar Conteos Físicos</span>
                </button>

                <button
                  type="button"
                  disabled={isSubmitting || selectedQueue.length === 0}
                  onClick={handleSubmitQuickAudit}
                  className="px-4 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Sellando...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Finalizar y Sellar Conteo Inverso</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* PASO 3 (MODO ESTÁNDAR): CONTAR LAS CANTIDADES FÍSICAS REALES              */}
      {/* ========================================================================= */}
      {countStage === 3 && countMode === 'standard' && (
        <div className="space-y-4">
          <div className="bg-[#141416] border border-white/[0.08] rounded-2xl p-3.5 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-xs flex items-center justify-center border border-emerald-500/30">
                  3
                </span>
                <div>
                  <h2 className="text-sm font-bold text-white">Conteo Físico Real en Estantería</h2>
                  <p className="text-[11px] text-slate-400">
                    Cuenta físicamente lo que hay en anaquel. El sistema calculará la diferencia contra el Paso 2.
                  </p>
                </div>
              </div>
              <span className="text-xs text-emerald-400 font-mono font-bold">
                {selectedQueue.length} ítems
              </span>
            </div>

            {/* Listado de Ítems para Conteo Físico y Comparación */}
            <div className="space-y-3">
              {selectedQueue.map((item, index) => {
                const factor = Math.max(1, item.packQuantity || 1);
                const theoreticalTotal = (item.externalPacks * factor) + item.externalLoose;
                const physicalTotal = (item.countedPacks * factor) + item.countedLoose;
                const diff = physicalTotal - theoreticalTotal;

                return (
                  <div
                    key={`${item.originalItemId}-${index}`}
                    className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] text-slate-400">
                          Cód: {item.barcode || (item as any).internalCode || item.sku} • SKU: {item.sku} • Factor: 1x{factor}
                        </span>
                        <h3 className="text-xs font-bold text-white mt-0.5 truncate">
                          {item.description}
                        </h3>
                      </div>
                      {/* Chip del stock del sistema del Paso 2 */}
                      <span className="text-[10px] bg-slate-900 px-2 py-0.5 rounded-lg text-cyan-300 border border-slate-800 font-mono shrink-0">
                        Sistema: {item.externalPacks}u {item.externalLoose}f ({theoreticalTotal})
                      </span>
                    </div>

                    {/* Consolidación multi-ubicación en Modo Estándar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/60 p-2 rounded-xl border border-slate-800/80">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        {item.locationEntries && item.locationEntries.length > 1 ? (
                          <>
                            <span className="font-bold text-amber-300 flex items-center gap-1">
                              <Layers className="w-3 h-3 text-amber-400" />
                              Consolidado ({item.locationEntries.length}):
                            </span>
                            {item.locationEntries.map((loc, lIdx) => (
                              <span
                                key={lIdx}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-950 border border-amber-500/25 text-amber-200 font-mono"
                              >
                                <MapPin className="w-2.5 h-2.5 text-amber-400" />
                                {loc.location}: <strong>{formatStockBreakdown(loc.totalFractions, factor).formatted}</strong>
                              </span>
                            ))}
                          </>
                        ) : (
                          <span className="text-slate-400 flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-slate-500" />
                            <span>¿Encontrado en otra ubicación? Suma otro conteo aquí.</span>
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setExtraLocModal({
                            index,
                            location: '',
                            packs: 0,
                            loose: 0,
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold text-[10px] flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>+ Otra ubicación</span>
                      </button>
                    </div>

                    {/* Inputs de Conteo Físico Real */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {/* Cajas Físicas (u) */}
                      <div>
                        <label className="text-[10px] text-emerald-400 block mb-1 font-semibold">
                          Cajas Físicas Contadas (u)
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                Math.max(0, item.countedPacks - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={item.countedPacks}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-emerald-500/40 rounded-xl text-white font-mono font-bold text-center outline-none focus:ring-1 focus:ring-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedPacks',
                                item.countedPacks + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Fracciones Físicas (f) */}
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] text-emerald-400 block font-semibold">
                            Fracciones Físicas Contadas (f)
                          </label>
                          {factor <= 1 && (
                            <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20">
                              No fracciona (1x1)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                Math.max(0, item.countedLoose - 1)
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            disabled={factor <= 1}
                            value={factor <= 1 ? 0 : item.countedLoose}
                            onChange={(e) =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-2 py-2 bg-slate-900 border border-emerald-500/40 disabled:bg-slate-950/60 disabled:text-slate-500 rounded-xl text-white font-mono font-bold text-center outline-none focus:ring-1 focus:ring-emerald-500"
                          />
                          <button
                            type="button"
                            disabled={factor <= 1}
                            onClick={() =>
                              handleUpdateQueueItem(
                                index,
                                'countedLoose',
                                item.countedLoose + 1
                              )
                            }
                            className="w-8 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-slate-200 font-bold flex items-center justify-center shrink-0"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Valor del Producto y Cuantificación del Impacto Monetario */}
                    <div className="pt-2 border-t border-slate-800/80 space-y-2">
                      {(!item.unitCost || item.unitCost <= 0) ? (
                        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <span className="text-amber-300 flex items-center gap-1.5 font-medium">
                            <DollarSign className="w-4 h-4 shrink-0 text-amber-400" />
                            Sin valor asignado. Añade el costo caja para cuantificar el impacto monetario:
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-auto">
                            <span className="text-slate-400 font-bold">$</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Costo Caja ($)"
                              value={item.boxCost || ''}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                const uCost = factor > 0 ? val / factor : val;
                                handleUpdateQueueItem(index, 'boxCost', val);
                                handleUpdateQueueItem(index, 'unitCost', uCost);
                              }}
                              className="w-28 px-2.5 py-1 bg-slate-900 border border-amber-500/50 rounded-lg text-white font-mono text-xs font-bold outline-none focus:ring-1 focus:ring-amber-400"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between text-[11px] text-slate-400 bg-slate-900/50 px-3 py-1.5 rounded-xl border border-slate-800">
                          <span className="flex items-center gap-1">
                            <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
                            Valor Caja: <strong className="text-white">${((item.boxCost || item.unitCost * factor)).toFixed(2)}</strong> (Unitario: ${item.unitCost.toFixed(4)})
                          </span>
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-slate-400">Modificar $:</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={item.boxCost || (item.unitCost * factor).toFixed(2)}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                const uCost = factor > 0 ? val / factor : val;
                                handleUpdateQueueItem(index, 'boxCost', val);
                                handleUpdateQueueItem(index, 'unitCost', uCost);
                              }}
                              className="w-20 px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-white font-mono text-[11px] outline-none focus:border-cyan-500"
                            />
                          </div>
                        </div>
                      )}

                      {/* Comparación Inmediata de Diferencias con Cuantificación Monetaria */}
                      <div className="flex items-center justify-between pt-1 text-xs">
                        {(() => {
                          const unitCostSafe = item.unitCost || 0;
                          const impactUSD = diff * unitCostSafe;

                          return (
                            <div className="flex items-center gap-2">
                              {diff === 0 ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono">
                                  <Check className="w-3 h-3" />
                                  Exacto (0 fracc. • $0.00 USD)
                                </span>
                              ) : diff > 0 ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-mono">
                                  <TrendingUp className="w-3 h-3" />
                                  Sobrante (+{diff} fracc. • +${impactUSD.toFixed(2)} USD)
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 font-mono">
                                  <TrendingDown className="w-3 h-3" />
                                  Faltante ({diff} fracc. • -${Math.abs(impactUSD).toFixed(2)} USD)
                                </span>
                              )}
                            </div>
                          );
                        })()}

                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateQueueItem(index, 'hasNovelty', !item.hasNovelty)
                          }
                          className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition-all ${
                            item.hasNovelty
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                              : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-white'
                          }`}
                        >
                          {item.hasNovelty ? 'Novedad Activa' : '+ Novedad'}
                        </button>
                      </div>

                      {/* Captura de Fecha de Vencimiento y Lote (Opcional) con Atajos Rápidos */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-800/60 text-xs">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">
                            Lote / Batch (opcional)
                          </label>
                          <input
                            type="text"
                            placeholder="Ej: L-48920"
                            value={item.batchNumber || ''}
                            onChange={(e) => handleUpdateQueueItem(index, 'batchNumber', e.target.value)}
                            className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-cyan-500"
                          />
                        </div>
                        <div>
                          <div className="flex items-center justify-between mb-0.5">
                            <label className="text-[10px] text-slate-400 block">
                              Fecha de Vencimiento (opcional)
                            </label>
                            {/* Atajos Rápidos de Fechas */}
                            <div className="flex items-center gap-1">
                              {[
                                { label: '+3M', m: 3 },
                                { label: '+6M', m: 6 },
                                { label: '+1A', m: 12 },
                                { label: '+2A', m: 24 },
                              ].map((shortcut) => (
                                <button
                                  key={shortcut.label}
                                  type="button"
                                  onClick={() => {
                                    const d = new Date();
                                    d.setMonth(d.getMonth() + shortcut.m);
                                    handleUpdateQueueItem(index, 'expirationDate', d.toISOString().split('T')[0]);
                                  }}
                                  className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 hover:bg-cyan-900 text-cyan-300 border border-slate-700"
                                  title={`Asignar ${shortcut.m} meses desde hoy`}
                                >
                                  {shortcut.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <input
                            type="date"
                            value={item.expirationDate || ''}
                            onChange={(e) => handleUpdateQueueItem(index, 'expirationDate', e.target.value)}
                            className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-xs outline-none focus:border-cyan-500"
                          />
                        </div>
                      </div>

                      {/* Captura de Imagen / Evidencia Fotográfica o Etiqueta (Móvil y PC) */}
                      <div className="pt-2 border-t border-slate-800/60 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-slate-400 font-semibold flex items-center gap-1.5">
                            <Camera className="w-3.5 h-3.5 text-cyan-400" />
                            Registro Fotográfico / Foto de Etiqueta o Daño
                          </span>
                          {item.imageUrl && (
                            <button
                              type="button"
                              onClick={() => handleUpdateQueueItem(index, 'imageUrl', null)}
                              className="text-[10px] text-rose-400 hover:underline cursor-pointer"
                            >
                              Eliminar foto
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-3 mt-1.5">
                          {item.imageUrl && (
                            <div className="flex items-center gap-2">
                              <img
                                src={item.imageUrl}
                                alt="Evidencia"
                                onClick={() =>
                                  setViewImageModal({
                                    url: item.imageUrl!,
                                    title: item.description,
                                  })
                                }
                                className="w-12 h-12 object-cover rounded-xl border border-cyan-500/50 cursor-pointer shadow-md hover:opacity-80 transition-opacity"
                                title="Haz clic para ampliar"
                              />
                              <span className="text-[10px] text-emerald-400 font-bold flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" /> Foto registrada
                              </span>
                            </div>
                          )}

                          <label className="cursor-pointer px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-bold flex items-center gap-1.5 transition-colors">
                            <Camera className="w-3.5 h-3.5" />
                            <span>{item.imageUrl ? 'Cambiar Foto' : 'Tomar Foto / Subir Imagen'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              className="hidden"
                              onChange={async (e) => {
                                const file = e.target.files?.[0];
                                if (file) {
                                  try {
                                    const base64 = await compressAndConvertToBase64(file);
                                    handleUpdateQueueItem(index, 'imageUrl', base64);
                                  } catch (err: any) {
                                    alert('Error al procesar la imagen: ' + err.message);
                                  }
                                }
                              }}
                            />
                          </label>
                        </div>
                      </div>

                      {/* Alerta de Cuarentena / Próximo a Vencer (< 3 meses) */}
                      {item.expirationDate && (() => {
                        const exp = new Date(item.expirationDate);
                        const diffDays = Math.ceil((exp.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                        if (diffDays <= 0) {
                          return (
                            <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs font-medium flex items-center gap-1.5">
                              <AlertOctagon className="w-4 h-4 shrink-0 text-rose-400" />
                              <span>Producto vencido (hace {Math.abs(diffDays)} días)</span>
                            </div>
                          );
                        }
                        if (diffDays <= 90) {
                          return (
                            <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs font-medium flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
                              <span>Próximo a vencer ({diffDays} días restantes / &lt; 3 meses) — Marcar para custodia</span>
                            </div>
                          );
                        }
                        return (
                          <div className="p-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs font-medium flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                            <span>Vigente ({diffDays} días restantes)</span>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Novedades si está activa */}
                    {item.hasNovelty && (
                      <div className="p-2.5 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-1.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-amber-300 text-[11px]">Tipo de Novedad</span>
                          <select
                            value={item.noveltyType || 'mal_estado'}
                            onChange={(e) =>
                              handleUpdateQueueItem(index, 'noveltyType', e.target.value)
                            }
                            className="bg-slate-900 border border-amber-500/40 text-amber-200 text-xs rounded-lg px-2 py-1"
                          >
                            <option value="mal_estado">Avería / Daño</option>
                            <option value="cruce_mercancia">Cruce de Mercancía</option>
                            <option value="vencimiento">Próxima a Vencer</option>
                            <option value="otro">Otro</option>
                          </select>
                        </div>
                        <input
                          type="text"
                          placeholder="Detalle o nota (ej: empaque roto)..."
                          value={item.noveltyNotes || ''}
                          onChange={(e) =>
                            handleUpdateQueueItem(index, 'noveltyNotes', e.target.value)
                          }
                          className="w-full px-2.5 py-1 bg-slate-950 border border-amber-500/30 rounded-lg text-white text-xs outline-none"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* ASENTAMIENTO Y FIRMA FORMAL */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 pt-4">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                Formalización y Sello Legal
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Operador Responsable
                  </label>
                  <input
                    type="text"
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Fecha de Conteo / Auditoría
                  </label>
                  <input
                    type="date"
                    value={auditDate}
                    onChange={(e) => setAuditDate(e.target.value)}
                    required
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">
                    Motivo del Muestreo
                  </label>
                  <input
                    type="text"
                    value={auditReason}
                    onChange={(e) => setAuditReason(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setCountStage(2)}
                  className="px-4 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs flex items-center gap-1.5 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Volver a Paso 2</span>
                </button>

                <button
                  type="button"
                  disabled={isSubmitting || selectedQueue.length === 0}
                  onClick={handleSubmitQuickAudit}
                  className="px-4 py-2.5 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Sellando...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Finalizar y Sellar Inventario Rápido</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CAMBIAR / CARGAR BASE DE DATOS */}
      {showDbSelector && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#17171A] border border-white/[0.08] rounded-2xl p-5 sm:p-6 max-w-lg w-full space-y-4 shadow-xl relative">
            {activeDb && (
              <button
                type="button"
                onClick={() => setShowDbSelector(false)}
                className="absolute right-4 top-4 p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            )}

            <div>
              <h2 className="text-base font-bold text-white">Base de Datos para el Conteo</h2>
              <p className="text-xs text-slate-400">
                Selecciona una base de datos existente o sube un archivo nuevo para el inventario.
              </p>
            </div>

            {/* Pestañas */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-950 rounded-2xl border border-slate-800 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setDbTab('existing')}
                className={`py-2 rounded-xl transition-all ${
                  dbTab === 'existing' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Existentes ({sessions.length})
              </button>
              <button
                type="button"
                onClick={() => setDbTab('upload')}
                className={`py-2 rounded-xl transition-all ${
                  dbTab === 'upload' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Subir Excel
              </button>
              <button
                type="button"
                onClick={() => setDbTab('paste')}
                className={`py-2 rounded-xl transition-all ${
                  dbTab === 'paste' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Pegar Filas
              </button>
            </div>

            {dbTab === 'existing' && (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {sessions.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-4">
                    No hay bases previas. Sube un archivo Excel en la otra pestaña.
                  </p>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.id}
                      className="p-3 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-white block truncate">{s.title}</span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {s.itemCount ? `${s.itemCount} productos` : 'Catálogo'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={loadingSessionId === s.id}
                        onClick={() => handleSelectExistingSession(s)}
                        className="px-3 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold text-[11px] shrink-0"
                      >
                        {loadingSessionId === s.id ? 'Cargando...' : 'Seleccionar'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {dbTab === 'upload' && (
              <div className="space-y-3">
                <div className="border-2 border-dashed border-slate-700 hover:border-cyan-500/60 rounded-2xl p-5 text-center cursor-pointer relative bg-slate-950/60">
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleFileUpload}
                    className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                  />
                  <Upload className="w-7 h-7 text-cyan-400 mx-auto mb-1.5" />
                  <span className="text-xs font-bold text-white block">
                    {uploadedFileName || 'Arrastrar o seleccionar archivo Excel (.xlsx / .csv)'}
                  </span>
                </div>
                {parsedPreviewItems.length > 0 && (
                  <button
                    type="button"
                    onClick={handleApplyImportedDatabase}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs shadow-lg shadow-emerald-600/30"
                  >
                    Usar {parsedPreviewItems.length} Productos
                  </button>
                )}
              </div>
            )}

            {dbTab === 'paste' && (
              <div className="space-y-2">
                <textarea
                  placeholder="Pega las filas copiadas de Excel..."
                  value={pastedData}
                  onChange={(e) => setPastedData(e.target.value)}
                  rows={3}
                  className="w-full p-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={handleParsePastedText}
                  className="w-full py-2 rounded-xl bg-slate-800 text-cyan-400 text-xs font-bold"
                >
                  Interpretar
                </button>
                {parsedPreviewItems.length > 0 && (
                  <button
                    type="button"
                    onClick={handleApplyImportedDatabase}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold shadow-lg shadow-emerald-600/30"
                  >
                    Usar {parsedPreviewItems.length} Productos
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL ÍTEM MANUAL */}
      {manualItemModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveManualItem}
            className="bg-[#17171A] border border-white/[0.08] rounded-2xl p-5 sm:p-6 max-w-md w-full space-y-4 shadow-xl relative"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Agregar Ítem Manual</h2>
              <button
                type="button"
                onClick={() => setManualItemModal(null)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">SKU / Código</label>
                  <input
                    type="text"
                    value={manualItemModal.sku}
                    onChange={(e) =>
                      setManualItemModal({ ...manualItemModal, sku: e.target.value })
                    }
                    required
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white font-mono outline-none"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">Factor (1xN)</label>
                  <input
                    type="number"
                    min="1"
                    value={manualItemModal.packQuantity}
                    onChange={(e) =>
                      setManualItemModal({
                        ...manualItemModal,
                        packQuantity: Math.max(1, parseInt(e.target.value) || 1),
                      })
                    }
                    required
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white font-mono outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Descripción del Producto</label>
                <input
                  type="text"
                  value={manualItemModal.description}
                  onChange={(e) =>
                    setManualItemModal({ ...manualItemModal, description: e.target.value })
                  }
                  required
                  placeholder="Ej: Paracetamol 500mg Tab x20"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white outline-none"
                />
              </div>

              {/* Cantidades que despliega el sistema para el ítem manual */}
              <div className="p-3 bg-slate-950 rounded-2xl border border-slate-800 space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-400 block">
                  Stock que Despliega el Sistema
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">Cajas (u)</label>
                    <input
                      type="number"
                      min="0"
                      value={manualItemModal.externalPacks}
                      onChange={(e) =>
                        setManualItemModal({
                          ...manualItemModal,
                          externalPacks: Math.max(0, parseInt(e.target.value) || 0),
                        })
                      }
                      className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-center outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">Fracciones (f)</label>
                    <input
                      type="number"
                      min="0"
                      value={manualItemModal.externalLoose}
                      onChange={(e) =>
                        setManualItemModal({
                          ...manualItemModal,
                          externalLoose: Math.max(0, parseInt(e.target.value) || 0),
                        })
                      }
                      className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-center outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setManualItemModal(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold"
              >
                Agregar a Selección
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: VISOR DE FOTO / EVIDENCIA */}
      {viewImageModal && (
        <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#17171A] border border-white/[0.08] rounded-2xl max-w-lg w-full p-4 space-y-3 relative shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="text-xs font-bold text-white truncate max-w-[280px]">
                {viewImageModal.title}
              </span>
              <button
                type="button"
                onClick={() => setViewImageModal(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="rounded-2xl overflow-hidden bg-black flex items-center justify-center max-h-[70vh]">
              <img
                src={viewImageModal.url}
                alt={viewImageModal.title}
                className="w-full h-auto object-contain max-h-[70vh]"
              />
            </div>
          </div>
        </div>
      )}

      {/* MODAL: AGREGAR CONTEO EN OTRA UBICACIÓN (CONSOLIDACIÓN EN MODO ESTÁNDAR) */}
      {extraLocModal && selectedQueue[extraLocModal.index] && (() => {
        const target = selectedQueue[extraLocModal.index];
        const factor = Math.max(1, target.packQuantity || 1);
        const addTotal = (extraLocModal.packs || 0) * factor + (factor <= 1 ? 0 : (extraLocModal.loose || 0));
        const currentTotal = (target.countedPacks || 0) * factor + (factor <= 1 ? 0 : (target.countedLoose || 0));
        return (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-[#17171A] border border-amber-500/30 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="min-w-0">
                  <span className="text-[10px] font-mono uppercase text-amber-400 font-bold flex items-center gap-1">
                    <Layers className="w-3.5 h-3.5" />
                    Consolidar Conteo de Otra Ubicación
                  </span>
                  <h3 className="text-sm font-bold text-white mt-0.5 truncate">
                    {target.description}
                  </h3>
                  <span className="text-[11px] text-slate-400 font-mono">
                    Acumulado actual: {formatStockBreakdown(currentTotal, factor).formatted} ({currentTotal} fracc.)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setExtraLocModal(null)}
                  className="text-slate-400 hover:text-white p-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="text-[11px] text-slate-300 font-semibold block mb-1">
                    Nueva Ubicación / Locación
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: Bodega B, Estante 4, Mostrador..."
                    value={extraLocModal.location}
                    onChange={(e) =>
                      setExtraLocModal({ ...extraLocModal, location: e.target.value })
                    }
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs outline-none focus:border-amber-500"
                    autoFocus
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] text-emerald-400 font-semibold block mb-1">
                      Cajas (u)
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={extraLocModal.packs}
                      onChange={(e) =>
                        setExtraLocModal({
                          ...extraLocModal,
                          packs: Math.max(0, parseInt(e.target.value) || 0),
                        })
                      }
                      className="w-full px-3 py-2 bg-slate-900 border border-emerald-500/40 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-emerald-400"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-emerald-400 font-semibold block mb-1">
                      Fracciones (f)
                    </label>
                    <input
                      type="number"
                      min="0"
                      disabled={factor <= 1}
                      value={factor <= 1 ? 0 : extraLocModal.loose}
                      onChange={(e) =>
                        setExtraLocModal({
                          ...extraLocModal,
                          loose: Math.max(0, parseInt(e.target.value) || 0),
                        })
                      }
                      className="w-full px-3 py-2 bg-slate-900 border border-emerald-500/40 disabled:opacity-40 rounded-xl text-white font-mono font-bold text-center outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between font-mono text-[11px]">
                  <span className="text-emerald-300">Nuevo total consolidado:</span>
                  <strong className="text-emerald-200">
                    {formatStockBreakdown(currentTotal + addTotal, factor).formatted} ({currentTotal + addTotal} fracc.)
                  </strong>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setExtraLocModal(null)}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmExtraLocationCount}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Sumar y Consolidar</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

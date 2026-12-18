'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  Wifi,
  WifiOff,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
  X,
  Trash2,
  CloudUpload,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  getTotalPendingSummary,
  syncAllOfflineData,
  deletePendingEntry,
  OFFLINE_QUEUE_EVENT,
  OPEN_SYNC_MODAL_EVENT,
  type OfflinePendingSummary,
} from '@/lib/offline-sync-manager';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const EMPTY_SUMMARY: OfflinePendingSummary = {
  total: 0,
  counts: 0,
  novelties: 0,
  mutations: 0,
  entries: [],
};

export default function PwaRegistrar() {
  const pathname = usePathname();
  const router = useRouter();

  const [isOnline, setIsOnline] = useState(true);
  const [summary, setSummary] = useState<OfflinePendingSummary>(EMPTY_SUMMARY);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [lastSyncInfo, setLastSyncInfo] = useState<{
    time: string;
    ok: boolean;
    message: string;
  } | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  const syncingRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4500);
  }, []);

  const refreshQueue = useCallback(async () => {
    const next = await getTotalPendingSummary();
    setSummary(next);
    return next;
  }, []);

  const handleSyncNow = useCallback(
    async (options?: { silentIfEmpty?: boolean; refreshServer?: boolean }) => {
      if (syncingRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (!options?.silentIfEmpty) {
          showToast(false, 'Sin conexión. Los datos siguen guardados en tu dispositivo.');
        }
        return;
      }

      const current = await getTotalPendingSummary();
      if (current.total === 0) {
        setSummary(current);
        if (options?.refreshServer) {
          setIsSyncing(true);
          try {
            router.refresh();
            const nowStr = new Date().toLocaleTimeString('es-ES');
            setLastSyncInfo({
              time: nowStr,
              ok: true,
              message: 'Datos actualizados desde el servidor (sin pendientes locales).',
            });
            showToast(true, 'Datos actualizados con el servidor.');
          } finally {
            setIsSyncing(false);
          }
        }
        return;
      }

      syncingRef.current = true;
      setIsSyncing(true);
      try {
        const res = await syncAllOfflineData();
        const after = await refreshQueue();
        const nowStr = new Date().toLocaleTimeString('es-ES');

        if (res.syncedTotal > 0 && res.failedTotal === 0) {
          const msg = `${res.syncedTotal} registro${res.syncedTotal === 1 ? '' : 's'} sincronizado${res.syncedTotal === 1 ? '' : 's'} con el servidor.`;
          setLastSyncInfo({ time: nowStr, ok: true, message: msg });
          showToast(true, msg);
          router.refresh();
        } else if (res.syncedTotal > 0 && res.failedTotal > 0) {
          const msg = `${res.syncedTotal} sincronizados, ${res.failedTotal} con error (${after.total} pendientes).`;
          setLastSyncInfo({ time: nowStr, ok: false, message: msg });
          showToast(false, msg);
          router.refresh();
        } else if (res.failedTotal > 0) {
          const msg = res.errors[0] || 'No se pudieron sincronizar los pendientes.';
          setLastSyncInfo({ time: nowStr, ok: false, message: msg });
          if (!options?.silentIfEmpty) {
            showToast(false, msg);
          }
        }
      } finally {
        syncingRef.current = false;
        setIsSyncing(false);
      }
    },
    [refreshQueue, router, showToast]
  );

  // Registro de Service Worker, detección de actualizaciones e instalación PWA
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const envTimer = window.setTimeout(() => {
      const standaloneMatch =
        window.matchMedia?.('(display-mode: standalone)').matches ||
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
      setIsStandalone(standaloneMatch);

      const ua = navigator.userAgent || '';
      setIsIosSafari(/iPad|iPhone|iPod/.test(ua) && !/CriOS|FxiOS/.test(ua));
      setIsOnline(navigator.onLine);
    }, 0);

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
      showToast(true, 'StockSync Pro instalada como aplicación PWA.');
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);

    let swMessageHandler: ((ev: MessageEvent) => void) | null = null;
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          if (registration.waiting) {
            setWaitingWorker(registration.waiting);
          }
          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                setWaitingWorker(installing);
              }
            });
          });
        })
        .catch((err) => {
          console.warn('[PWA] No se pudo registrar el Service Worker:', err);
        });

      swMessageHandler = (event: MessageEvent) => {
        if (event.data && event.data.type === 'TRIGGER_SYNC') {
          void handleSyncNow({ silentIfEmpty: true });
        }
      };
      navigator.serviceWorker.addEventListener('message', swMessageHandler);
    }

    return () => {
      window.clearTimeout(envTimer);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      if (swMessageHandler && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', swMessageHandler);
      }
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [handleSyncNow, showToast]);

  // Escuchar cambios de conectividad, cola local y visibilidad de pestaña para autosync
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onOnline = () => {
      setIsOnline(true);
      showToast(true, 'Conexión detectada. Sincronizando datos pendientes...');
      void handleSyncNow({ silentIfEmpty: true });
    };

    const onOffline = () => {
      setIsOnline(false);
      showToast(false, 'Sin conexión. Modo Offline activo: tus datos se guardarán localmente.');
    };

    const onQueueChanged = () => {
      void refreshQueue();
    };

    const onOpenModal = () => {
      void refreshQueue();
      setIsModalOpen(true);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void handleSyncNow({ silentIfEmpty: true });
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, onQueueChanged);
    window.addEventListener(OPEN_SYNC_MODAL_EVENT, onOpenModal);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Carga inicial de cola y autosync si ya hay conexión
    const initTimer = window.setTimeout(async () => {
      const pending = await refreshQueue();
      if (pending.total > 0 && navigator.onLine) {
        void handleSyncNow({ silentIfEmpty: true });
      }
    }, 600);

    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, onQueueChanged);
      window.removeEventListener(OPEN_SYNC_MODAL_EVENT, onOpenModal);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [handleSyncNow, refreshQueue, showToast]);

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  const handleApplySwUpdate = () => {
    if (waitingWorker) {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      window.location.reload();
    }
  };

  // No mostrar controles flotantes en login ni en reportes públicos compartidos
  if (pathname === '/login' || pathname?.startsWith('/compartir')) {
    return null;
  }

  return (
    <>
      {/* Toast flotante breve de estado de red/sincronización */}
      {toast && (
        <div
          className={`no-print fixed top-3 left-1/2 -translate-x-1/2 z-[65] max-w-[92vw] sm:max-w-md px-3.5 py-2 rounded-xl border text-xs font-medium shadow-2xl backdrop-blur-md flex items-center gap-2 ${
            toast.ok
              ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
              : 'bg-amber-950/90 border-amber-500/40 text-amber-200'
          }`}
        >
          {toast.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          )}
          <span className="truncate">{toast.text}</span>
        </div>
      )}

      {/* Pill flotante discreto sobre BottomNav para estado Offline / Pendientes / Sync manual / Instalar PWA */}
      <div
        className="no-print fixed right-3 z-[60] flex items-center gap-1.5"
        style={{ bottom: 'calc(4.6rem + env(safe-area-inset-bottom))' }}
      >
        {waitingWorker && (
          <button
            type="button"
            onClick={handleApplySwUpdate}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold shadow-lg border border-indigo-400/40 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Actualizar</span>
          </button>
        )}

        {installPrompt && !isStandalone && (
          <button
            type="button"
            onClick={handleInstallPwa}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-cyan-500 hover:bg-cyan-400 text-[#0C0C0E] text-[11px] font-bold shadow-lg cursor-pointer"
            title="Instalar StockSync Pro en tu dispositivo"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Instalar App</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            void refreshQueue();
            setIsModalOpen(true);
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-full border text-[11px] font-semibold shadow-xl backdrop-blur-md transition-all cursor-pointer ${
            !isOnline
              ? 'bg-amber-950/95 border-amber-500/50 text-amber-200'
              : summary.total > 0
              ? 'bg-cyan-950/95 border-cyan-400/60 text-cyan-200'
              : 'bg-[#141416]/90 border-white/[0.14] text-slate-300 hover:text-white hover:border-cyan-500/40'
          }`}
          aria-label="Centro PWA y sincronización offline"
        >
          {isSyncing ? (
            <RefreshCw className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
          ) : !isOnline ? (
            <WifiOff className="w-3.5 h-3.5 text-amber-400" />
          ) : summary.total > 0 ? (
            <CloudUpload className="w-3.5 h-3.5 text-cyan-400" />
          ) : (
            <Wifi className="w-3.5 h-3.5 text-emerald-400" />
          )}

          {isSyncing ? (
            <span>Sincronizando...</span>
          ) : !isOnline ? (
            <span>Offline{summary.total > 0 ? ` (${summary.total})` : ''}</span>
          ) : summary.total > 0 ? (
            <span>Sync ({summary.total})</span>
          ) : (
            <span className="hidden sm:inline">Sincronizado</span>
          )}
        </button>
      </div>

      {/* Modal: Centro PWA y Sincronización Offline */}
      {isModalOpen && (
        <div
          className="no-print fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !isSyncing && setIsModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-md max-h-[88dvh] rounded-t-2xl sm:rounded-2xl bg-[#141416] border-t sm:border border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3.5 border-b border-white/[0.08]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                    isOnline
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                      : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                  }`}
                >
                  {isOnline ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-white leading-tight">
                    Modo Offline y Sincronización PWA
                  </h2>
                  <p className="text-[11px] text-[#A1A1AA]">
                    {isOnline
                      ? 'Conectado • Sincronización automática activa'
                      : 'Sin conexión • Los datos se guardan localmente'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                aria-label="Cerrar centro de sincronización"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-3.5">
              {/* Resumen de cola local */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                  <span className="text-[10px] text-[#71717A] uppercase block">Pendientes</span>
                  <span className="text-lg font-bold font-mono text-white">{summary.total}</span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                  <span className="text-[10px] text-[#71717A] uppercase block">Conteos</span>
                  <span className="text-lg font-bold font-mono text-cyan-400">
                    {summary.counts + summary.novelties}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#1B1B1F] border border-white/[0.06]">
                  <span className="text-[10px] text-[#71717A] uppercase block">Módulos</span>
                  <span className="text-lg font-bold font-mono text-amber-400">
                    {summary.mutations}
                  </span>
                </div>
              </div>

              {lastSyncInfo && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                    lastSyncInfo.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  }`}
                >
                  {lastSyncInfo.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div>{lastSyncInfo.message}</div>
                    <div className="text-[10px] opacity-75 font-mono mt-0.5">
                      Último intento: {lastSyncInfo.time}
                    </div>
                  </div>
                </div>
              )}

              {/* Lista de registros pendientes en IndexedDB */}
              {summary.entries.length === 0 ? (
                <div className="p-4 rounded-xl bg-[#0E0E10] border border-white/[0.06] text-center space-y-1">
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 mx-auto" />
                  <p className="text-xs font-semibold text-white">Todo está al día</p>
                  <p className="text-[11px] text-[#71717A]">
                    No hay conteos, novedades ni auditorías pendientes por enviar al servidor.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Cola almacenada en este dispositivo ({summary.entries.length})
                  </div>
                  <div className="rounded-xl bg-[#0E0E10] border border-white/[0.08] divide-y divide-white/[0.06]">
                    {summary.entries.map((entry) => (
                      <div
                        key={`${entry.kind}-${entry.id}`}
                        className="p-2.5 flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate">{entry.label}</div>
                          <div className="text-[10px] text-[#71717A] font-mono">
                            {new Date(entry.createdAt).toLocaleString('es-ES')}
                          </div>
                          {entry.lastError && (
                            <div className="text-[10px] text-rose-300 mt-0.5 break-words">
                              Error: {entry.lastError}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={isSyncing}
                          onClick={async () => {
                            await deletePendingEntry(entry.kind, entry.id);
                            await refreshQueue();
                          }}
                          className="p-1.5 rounded-lg text-[#71717A] hover:text-rose-400 hover:bg-rose-500/10 shrink-0 cursor-pointer"
                          title="Descartar registro local"
                          aria-label={`Descartar ${entry.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Instalación PWA */}
              <div className="p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.08] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Smartphone className="w-4 h-4 text-cyan-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Aplicación Instalable (PWA)</div>
                    <div className="text-[10px] text-[#A1A1AA]">
                      {isStandalone
                        ? 'Instalada y ejecutándose en modo aplicación.'
                        : installPrompt
                        ? 'Instálala en tu pantalla de inicio para acceso offline rápido.'
                        : isIosSafari
                        ? 'En Safari toca Compartir → "Añadir a pantalla de inicio".'
                        : 'Usa el menú del navegador → "Instalar aplicación".'}
                    </div>
                  </div>
                </div>
                {installPrompt && !isStandalone && (
                  <button
                    type="button"
                    onClick={handleInstallPwa}
                    className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-[#0C0C0E] text-[11px] font-bold shrink-0 cursor-pointer"
                  >
                    Instalar
                  </button>
                )}
              </div>
            </div>

            {/* Footer fijo con botón de sincronización manual */}
            <div
              className="shrink-0 px-4 pt-3 border-t border-white/[0.08] bg-[#141416] flex items-center gap-2"
              style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
            >
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                disabled={isSyncing || !isOnline}
                onClick={() => void handleSyncNow({ refreshServer: true })}
                className="flex-1 px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#0C0C0E] text-xs font-bold disabled:opacity-40 cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>
                  {isSyncing
                    ? 'Sincronizando...'
                    : !isOnline
                    ? 'Esperando conexión...'
                    : summary.total > 0
                    ? `Sincronizar (${summary.total}) con Servidor`
                    : 'Actualizar datos del Servidor'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

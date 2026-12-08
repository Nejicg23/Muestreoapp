'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  AlertTriangle,
  TrendingDown,
  TrendingUp,
  FileCheck,
  X,
} from 'lucide-react';
import {
  type DiscrepancyRow,
  type SessionOption,
  listDiscrepanciesAction,
  syncSessionDiscrepanciesAction,
  resolveDiscrepancyAction,
} from '@/app/actions/discrepancies';
import { formatStockBreakdown } from '@/lib/inventory-consolidator';

interface Props {
  currentUser: {
    id: string;
    username: string;
    fullName: string;
    role: 'admin' | 'auditor' | 'operator';
  };
  initialDiscrepancies: DiscrepancyRow[];
  sessions: SessionOption[];
}

export default function DiscrepanciesClient({
  currentUser,
  initialDiscrepancies,
  sessions,
}: Props) {
  const [discrepancies, setDiscrepancies] = useState<DiscrepancyRow[]>(initialDiscrepancies);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [selectedSessionId, setSelectedSessionId] = useState<string>(sessions[0]?.id || '');
  const [isSyncing, setIsSyncing] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const [targetRow, setTargetRow] = useState<DiscrepancyRow | null>(null);
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [auditorNotes, setAuditorNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const stats = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let pendingImpact = 0;

    for (const d of discrepancies) {
      if (d.status === 'pending') {
        pending++;
        pendingImpact += d.costImpact;
      } else if (d.status === 'approved') {
        approved++;
      } else {
        rejected++;
      }
    }
    return { pending, approved, rejected, pendingImpact };
  }, [discrepancies]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return discrepancies;
    return discrepancies.filter((d) => d.status === statusFilter);
  }, [discrepancies, statusFilter]);

  const reloadList = async () => {
    const res = await listDiscrepanciesAction('all');
    if (res.success) {
      setDiscrepancies(res.discrepancies);
    }
  };

  const handleSyncSession = async () => {
    if (!selectedSessionId) return;
    setIsSyncing(true);
    setBanner(null);
    try {
      const res = await syncSessionDiscrepanciesAction(selectedSessionId);
      if (res.success) {
        await reloadList();
        setBanner({
          type: 'ok',
          text: `Detección completada: ${res.createdCount || 0} nueva(s) discrepancia(s) registrada(s) (${res.skippedCount || 0} ya existían).`,
        });
      } else {
        setBanner({ type: 'error', text: res.error || 'No se pudo detectar discrepancias' });
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const openResolutionModal = (row: DiscrepancyRow, nextDecision: 'approved' | 'rejected') => {
    setTargetRow(row);
    setDecision(nextDecision);
    setAuditorNotes('');
  };

  const handleConfirmResolution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetRow) return;
    setIsSubmitting(true);
    setBanner(null);
    try {
      const res = await resolveDiscrepancyAction({
        discrepancyId: targetRow.id,
        decision,
        auditorNotes,
      });
      if (res.success) {
        await reloadList();
        setBanner({
          type: 'ok',
          text: `Discrepancia de ${targetRow.sku} marcada como ${decision === 'approved' ? 'APROBADA' : 'RECHAZADA (enviada a reconteo)'}.`,
        });
        setTargetRow(null);
      } else {
        setBanner({ type: 'error', text: res.error || 'No se pudo registrar la decisión' });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 pb-24 space-y-6">
      {/* Cabecera */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#141416] p-5 rounded-2xl border border-white/[0.08]">
        <div className="flex items-center gap-3">
          <Link
            href={currentUser.role === 'admin' ? '/admin' : '/'}
            className="w-9 h-9 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-300 transition-colors shrink-0"
            aria-label="Volver"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Aprobación Formal de Discrepancias
            </h1>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Auditor activo: <strong className="text-white">{currentUser.fullName}</strong> ({currentUser.role.toUpperCase()})
            </p>
          </div>
        </div>

        {/* Detectar desde sesión */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <select
            value={selectedSessionId}
            onChange={(e) => setSelectedSessionId(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#1B1B1F] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-cyan-400"
            aria-label="Seleccionar sesión para detectar discrepancias"
          >
            {sessions.length === 0 ? (
              <option value="">Sin sesiones registradas</option>
            ) : (
              sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            disabled={!selectedSessionId || isSyncing}
            onClick={handleSyncSession}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] text-xs font-semibold disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Detectando...' : 'Detectar de Sesión'}</span>
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08]">
          <div className="text-xs text-[#A1A1AA] flex items-center justify-between">
            <span>Pendientes</span>
            <Clock className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-bold text-white mt-1">{stats.pending}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08]">
          <div className="text-xs text-[#A1A1AA] flex items-center justify-between">
            <span>Aprobadas</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold text-emerald-400 mt-1">{stats.approved}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08]">
          <div className="text-xs text-[#A1A1AA] flex items-center justify-between">
            <span>Rechazadas (Reconteo)</span>
            <XCircle className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-2xl font-bold text-rose-400 mt-1">{stats.rejected}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08]">
          <div className="text-xs text-[#A1A1AA] flex items-center justify-between">
            <span>Impacto Pendiente</span>
            <AlertTriangle className="w-4 h-4 text-cyan-400" />
          </div>
          <div
            className={`text-2xl font-bold font-mono mt-1 ${
              stats.pendingImpact < 0 ? 'text-rose-400' : stats.pendingImpact > 0 ? 'text-cyan-300' : 'text-white'
            }`}
          >
            {stats.pendingImpact >= 0 ? '+' : '-'}${Math.abs(stats.pendingImpact).toFixed(2)}
          </div>
        </div>
      </div>

      {/* Banner feedback */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl text-xs font-medium border flex items-center justify-between gap-3 ${
            banner.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="p-1 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filtros */}
      <div className="m3-segmented-group max-w-md">
        {(
          [
            { key: 'pending', label: `Pendientes (${stats.pending})` },
            { key: 'approved', label: `Aprobadas (${stats.approved})` },
            { key: 'rejected', label: `Rechazadas (${stats.rejected})` },
            { key: 'all', label: `Todas (${discrepancies.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`m3-segmented-btn ${statusFilter === tab.key ? 'm3-segmented-btn-active' : ''}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Lista de Discrepancias */}
      {filtered.length === 0 ? (
        <div className="p-10 text-center rounded-2xl bg-[#141416] border border-white/[0.08] space-y-2">
          <FileCheck className="w-10 h-10 text-[#71717A] mx-auto" />
          <p className="text-sm font-semibold text-white">No hay discrepancias en esta vista</p>
          <p className="text-xs text-[#A1A1AA]">
            Selecciona una sesión arriba y pulsa &ldquo;Detectar de Sesión&rdquo; para importar diferencias pendientes de aprobación.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((row) => {
            const isShortage = row.discrepancy < 0;
            const sysFmt = formatStockBreakdown(row.systemQuantity, row.packQuantity).formatted;
            const phyFmt = formatStockBreakdown(row.physicalCount, row.packQuantity).formatted;

            return (
              <div
                key={row.id}
                className="p-4 rounded-2xl bg-[#141416] border border-white/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono font-bold text-cyan-300 bg-cyan-950/60 border border-cyan-800/50 px-2 py-0.5 rounded-md">
                      {row.sku}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                        isShortage
                          ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                          : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      }`}
                    >
                      {isShortage ? <TrendingDown className="w-3 h-3" /> : <TrendingUp className="w-3 h-3" />}
                      {isShortage ? `Faltante (${row.discrepancy})` : `Sobrante (+${row.discrepancy})`}
                    </span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                        row.status === 'approved'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : row.status === 'rejected'
                          ? 'bg-rose-500/15 text-rose-300'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {row.status === 'approved'
                        ? 'Aprobada'
                        : row.status === 'rejected'
                        ? 'Rechazada'
                        : 'Pendiente'}
                    </span>
                  </div>

                  <p className="text-sm font-semibold text-white leading-snug">{row.description}</p>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#A1A1AA]">
                    <span>Sesión: <strong className="text-slate-200">{row.sessionTitle}</strong></span>
                    <span>Sistema: <strong className="font-mono text-white">{sysFmt}</strong></span>
                    <span>Físico: <strong className="font-mono text-white">{phyFmt}</strong></span>
                    <span>
                      Impacto:{' '}
                      <strong className={`font-mono ${isShortage ? 'text-rose-400' : 'text-cyan-300'}`}>
                        {row.costImpact >= 0 ? '+' : '-'}${Math.abs(row.costImpact).toFixed(2)}
                      </strong>
                    </span>
                  </div>

                  {row.auditorNotes && (
                    <p className="text-[11px] text-slate-300 bg-white/[0.04] border border-white/[0.06] rounded-lg px-2.5 py-1.5 mt-1">
                      Nota de auditoría: {row.auditorNotes}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/sesion/${row.sessionId}/reporte`}
                    className="px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-slate-200 transition-colors"
                  >
                    Ver Reporte
                  </Link>
                  {row.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        onClick={() => openResolutionModal(row, 'approved')}
                        className="px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Aprobar
                      </button>
                      <button
                        type="button"
                        onClick={() => openResolutionModal(row, 'rejected')}
                        className="px-3.5 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Rechazar
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal de resolución */}
      {targetRow && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !isSubmitting && setTargetRow(null)}
        >
          <form
            onSubmit={handleConfirmResolution}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#141416] border border-white/[0.12] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-mono uppercase tracking-wider text-cyan-400">
                  {decision === 'approved' ? 'Aprobar Discrepancia' : 'Rechazar y Solicitar Reconteo'}
                </span>
                <h2 className="text-base font-bold text-white mt-0.5">{targetRow.description}</h2>
                <p className="text-xs text-[#A1A1AA] font-mono mt-0.5">
                  SKU {targetRow.sku} • Dif: {targetRow.discrepancy > 0 ? `+${targetRow.discrepancy}` : targetRow.discrepancy}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTargetRow(null)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300 block">
                Justificación de Auditoría (obligatoria, mín. 5 caracteres)
              </label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={auditorNotes}
                onChange={(e) => setAuditorNotes(e.target.value)}
                placeholder={
                  decision === 'approved'
                    ? 'Ej. Diferencia verificada físicamente contra kardex y acta firmada.'
                    : 'Ej. Posible caja sin contar en bodega secundaria; requiere nuevo reconteo.'
                }
                className="w-full p-3 rounded-xl bg-[#1B1B1F] border border-white/[0.12] text-sm text-white placeholder-[#71717A] focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setTargetRow(null)}
                className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-slate-200 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSubmitting || auditorNotes.trim().length < 5}
                className={`px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-40 ${
                  decision === 'approved'
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-[#0C0C0E]'
                    : 'bg-rose-500 hover:bg-rose-400 text-white'
                }`}
              >
                {isSubmitting
                  ? 'Guardando...'
                  : decision === 'approved'
                  ? 'Confirmar Aprobación'
                  : 'Rechazar y Marcar Reconteo'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

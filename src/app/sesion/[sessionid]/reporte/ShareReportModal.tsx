'use client';

import React from 'react';
import {
  Share2,
  X,
  Globe,
  Check,
  Copy,
  ExternalLink,
  Printer,
} from 'lucide-react';
import QrCode from '@/app/components/QrCode';

interface ShareReportModalProps {
  isOpen: boolean;
  publicShareUrl: string;
  copiedLink: boolean;
  onClose: () => void;
  onCopyLink: () => void;
  onPrintPdf: () => void;
}

export default function ShareReportModal({
  isOpen,
  publicShareUrl,
  copiedLink,
  onClose,
  onCopyLink,
  onPrintPdf,
}: ShareReportModalProps) {
  if (!isOpen || !publicShareUrl) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 no-print">
      <div className="bg-[#121212] border border-[#2c2c2c] rounded-3xl max-w-lg w-full p-6 sm:p-7 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#262626] pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
              <Share2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-white text-base">
                Informe en Línea &amp; PDF Interactivo
              </h3>
              <span className="text-[11px] text-slate-400">
                Datos en Supabase • Vista verificada con firma HMAC
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg cursor-pointer"
            aria-label="Cerrar modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 rounded-2xl bg-[#1a1a1a] border border-[#2c2c2c] flex flex-col sm:flex-row items-center gap-4">
          <QrCode
            value={publicShareUrl}
            alt="QR del Informe"
            className="w-28 h-28 rounded-xl border-2 border-white p-1 bg-white shrink-0 shadow-md"
          />
          <div className="space-y-2 text-xs text-slate-300">
            <div className="font-bold text-white flex items-center gap-1.5">
              <Globe className="w-4 h-4 text-cyan-400 shrink-0" />
              <span>Acceso Directo sin Contraseña (Solo Lectura)</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Cualquier persona que reciba el PDF o este enlace podrá consultar la versión detallada del informe de forma estática/interactiva sin poder modificar ni alterar ningún dato.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
            Enlace Público Verificado
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={publicShareUrl}
              className="flex-1 px-3 py-2.5 bg-[#0a0a0a] border border-[#2c2c2c] rounded-xl text-cyan-300 font-mono text-[11px] focus:outline-none select-all"
            />
            <button
              type="button"
              onClick={onCopyLink}
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              {copiedLink ? (
                <>
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span className="text-emerald-300">Copiado</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 text-cyan-400" />
                  <span>Copiar</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
          <a
            href={publicShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="py-3 px-4 rounded-xl bg-[#1e1e1e] hover:bg-[#282828] text-slate-200 border border-[#2e2e2e] font-bold text-xs flex items-center justify-center gap-2 transition-all"
          >
            <ExternalLink className="w-4 h-4 text-cyan-400" />
            <span>Probar Link en Pestaña</span>
          </a>

          <button
            type="button"
            onClick={onPrintPdf}
            className="py-2.5 px-4 rounded-lg bg-white hover:bg-[#E4E4E7] text-[#0C0C0E] font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Generar PDF con Link</span>
          </button>
        </div>
      </div>
    </div>
  );
}

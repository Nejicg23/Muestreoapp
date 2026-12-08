'use client';

import React, { useMemo } from 'react';
import QRCode from 'qrcode';

interface QrCodeProps {
  value: string;
  alt?: string;
  className?: string;
}

/**
 * Generador local de código QR vectorial (SVG).
 * Garantiza privacidad total (no envía tokens ni enlaces a APIs externas)
 * y nitidez perfecta en impresión PDF y funcionamiento offline.
 */
export default function QrCode({ value, alt = 'Código QR', className = 'w-24 h-24' }: QrCodeProps) {
  const svgData = useMemo(() => {
    if (!value) return null;
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const modules = qr.modules;
      const moduleCount = modules.size;
      const margin = 2;
      const totalSize = moduleCount + margin * 2;

      const paths: string[] = [];
      for (let r = 0; r < moduleCount; r++) {
        for (let c = 0; c < moduleCount; c++) {
          if (modules.get(r, c)) {
            paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
          }
        }
      }

      return {
        viewBox: `0 0 ${totalSize} ${totalSize}`,
        d: paths.join(''),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!svgData) {
    return null;
  }

  return (
    <svg
      role="img"
      aria-label={alt}
      viewBox={svgData.viewBox}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={svgData.d} fill="#000000" />
    </svg>
  );
}

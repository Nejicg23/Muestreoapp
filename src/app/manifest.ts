import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'StockSync Pro — Control de Inventario y Auditoría',
    short_name: 'StockSync Pro',
    description:
      'Aplicación empresarial mobile-first para conteo físico, conciliación de inventarios, novedades y trazabilidad offline.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0C0C0E',
    theme_color: '#0C0C0E',
    lang: 'es',
    categories: ['business', 'productivity', 'utilities'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icons/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
      {
        src: '/icons/icon-maskable.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Conteo Rápido',
        short_name: 'Rápido',
        url: '/inventario-rapido',
        description: 'Iniciar conteo rápido o conteo inverso en piso',
      },
      {
        name: 'Faltantes y Sobrantes',
        short_name: 'Faltantes',
        url: '/faltantes-sobrantes',
        description: 'Gestionar sesiones persistentes de faltantes y sobrantes',
      },
      {
        name: 'Reportes',
        short_name: 'Reportes',
        url: '/reportes',
        description: 'Consultar reportes consolidados y actas PDF',
      },
    ],
  };
}

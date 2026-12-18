import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLikelyNetworkError } from '../src/lib/offline-utils';
import manifest from '../src/app/manifest';

describe('offline-utils', () => {
  it('detecta errores comunes de red / pérdida de conectividad', () => {
    assert.equal(isLikelyNetworkError(new TypeError('Failed to fetch')), true);
    assert.equal(isLikelyNetworkError(new Error('NetworkError when attempting to fetch resource.')), true);
    assert.equal(isLikelyNetworkError(new Error('Load failed')), true);
    assert.equal(isLikelyNetworkError(new Error('net::ERR_INTERNET_DISCONNECTED')), true);
    assert.equal(isLikelyNetworkError('fetch failed'), true);
  });

  it('no clasifica errores de validación o negocio como errores de red', () => {
    assert.equal(isLikelyNetworkError(new Error('La sesión está cerrada y sellada.')), false);
    assert.equal(isLikelyNetworkError(new Error('Permiso denegado')), false);
    assert.equal(isLikelyNetworkError(null), false);
  });

  it('incluye íconos PNG 192x192 y 512x512 en el manifest PWA para instalación en Android/iOS', () => {
    const m = manifest();
    const icons = m.icons || [];
    assert.ok(icons.some((i) => i.sizes === '192x192' && i.type === 'image/png'));
    assert.ok(icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));
    assert.equal(m.display, 'standalone');
  });
});

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseImageDataUrl,
  persistEvidenceImage,
  isSupabaseStorageConfigured,
} from '../src/lib/media-storage';
import manifest from '../src/app/manifest';

// 1x1 PNG transparente mínimo en Base64
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('media-storage helpers', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('parsea Data URLs de imagen válidos (PNG/JPEG/WebP)', () => {
    const parsed = parseImageDataUrl(SAMPLE_PNG_DATA_URL);
    assert.ok(parsed);
    assert.equal(parsed.mimeType, 'image/png');
    assert.equal(parsed.extension, 'png');
    assert.ok(parsed.buffer.byteLength > 0);
  });

  it('rechaza Data URLs no permitidos (ej. SVG/HTML/texto)', () => {
    assert.equal(parseImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), null);
    assert.equal(parseImageDataUrl('data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4='), null);
    assert.equal(parseImageDataUrl('not-an-image'), null);
  });

  it('conserva URLs HTTPS existentes sin modificar', async () => {
    const url = 'https://example.supabase.co/storage/v1/object/public/inventory-evidence/test.jpg';
    const result = await persistEvidenceImage(url, 'items', 'SKU-1');
    assert.equal(result, url);
  });

  it('hace fallback seguro a Base64 cuando SUPABASE_SERVICE_ROLE_KEY no está configurado', async () => {
    assert.equal(isSupabaseStorageConfigured(), false);
    const result = await persistEvidenceImage(SAMPLE_PNG_DATA_URL, 'novelties', 'SKU-2');
    assert.equal(result, SAMPLE_PNG_DATA_URL);
  });

  it('retorna null ante entrada inválida o vacía', async () => {
    assert.equal(await persistEvidenceImage('', 'items', 'SKU-3'), null);
    assert.equal(await persistEvidenceImage('javascript:alert(1)', 'items', 'SKU-3'), null);
  });
});

describe('PWA manifest', () => {
  it('expone metadatos válidos de PWA standalone e iconos SVG', () => {
    const m = manifest();
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, '/');
    assert.ok(Array.isArray(m.icons) && m.icons.length >= 2);
    assert.ok(Array.isArray(m.shortcuts) && m.shortcuts.length >= 2);
  });
});

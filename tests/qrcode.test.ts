import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';

describe('local QR code generation', () => {
  it('genera una matriz QR válida sin depender de APIs externas', () => {
    const shareUrl = 'https://stocksync.example.com/compartir/123e4567-e89b-12d3-a456-426614174000?key=0123456789abcdef01234567';
    const qr = QRCode.create(shareUrl, { errorCorrectionLevel: 'M' });

    assert.ok(qr.modules.size >= 21);
    let darkCount = 0;
    for (let r = 0; r < qr.modules.size; r++) {
      for (let c = 0; c < qr.modules.size; c++) {
        if (qr.modules.get(r, c)) darkCount++;
      }
    }
    assert.ok(darkCount > 100);
  });
});

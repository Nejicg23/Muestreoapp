import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  getSessionSecret,
  signSessionPayload,
  verifySessionToken,
  generatePublicReportToken,
  verifyPublicReportToken,
  hashPassword,
} from '../src/lib/auth';

describe('auth cryptographic helpers', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.SESSION_SECRET = 'unit_test_secret_key_with_32_chars_min';
    delete process.env.AUTH_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('firma y verifica tokens de sesión con expiración, tokenVersion y soporte UTF-8', () => {
    const token = signSessionPayload({
      id: 'user-1',
      username: 'operador',
      fullName: 'José Núñez Físico',
      role: 'operator',
      tv: 3,
    });

    const verified = verifySessionToken(token);
    assert.ok(verified);
    assert.equal(verified.id, 'user-1');
    assert.equal(verified.username, 'operador');
    assert.equal(verified.fullName, 'José Núñez Físico');
    assert.equal(verified.role, 'operator');
    assert.equal(verified.tv, 3);
    assert.equal(typeof verified.iat, 'number');
    assert.equal(typeof verified.exp, 'number');
    assert.ok(verified.exp! > Math.floor(Date.now() / 1000));
  });

  it('rechaza tokens manipulados, malformados o expirados', () => {
    const valid = signSessionPayload({
      id: 'u1',
      username: 'admin',
      fullName: 'Admin',
      role: 'admin',
    });
    const [data, sig] = valid.split('.');

    assert.equal(verifySessionToken(`${data}.${sig}tampered`), null);
    assert.equal(verifySessionToken('invalid-token-without-dot'), null);

    // Token con exp en el pasado firmado con el secreto correcto
    const expiredPayload = Buffer.from(
      JSON.stringify({
        id: 'u1',
        username: 'admin',
        fullName: 'Admin',
        role: 'admin',
        iat: 1000,
        exp: 1001,
      })
    ).toString('base64url');
    const expiredSig = crypto
      .createHmac('sha256', process.env.SESSION_SECRET!)
      .update(expiredPayload)
      .digest('base64url');
    assert.equal(verifySessionToken(`${expiredPayload}.${expiredSig}`), null);

    // Token antiguo sin campo exp
    const noExpPayload = Buffer.from(
      JSON.stringify({ id: 'u1', username: 'admin', fullName: 'Admin', role: 'admin' })
    ).toString('base64url');
    const noExpSig = crypto
      .createHmac('sha256', process.env.SESSION_SECRET!)
      .update(noExpPayload)
      .digest('base64url');
    assert.equal(verifySessionToken(`${noExpPayload}.${noExpSig}`), null);
  });

  it('genera y verifica tokens públicos de informes compartidos', () => {
    const key = generatePublicReportToken('session-abc');
    assert.equal(key.length, 24);
    assert.equal(verifyPublicReportToken('session-abc', key), true);
    assert.equal(verifyPublicReportToken('session-abc', `${key}0`), false);
    assert.equal(verifyPublicReportToken('session-xyz', key), false);
    assert.equal(verifyPublicReportToken('session-abc', null), false);
  });

  it('hashea contraseñas determinísticamente con PBKDF2-SHA512 y salt', () => {
    const h1 = hashPassword('MiClave#2026', 'salt-a');
    const h2 = hashPassword('MiClave#2026', 'salt-a');
    const h3 = hashPassword('MiClave#2026', 'salt-b');
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
    assert.equal(h1.length, 128);
  });

  it('falla cerrado (fail-closed) en producción si falta SESSION_SECRET/AUTH_SECRET', () => {
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    assert.throws(() => getSessionSecret(), /SEGURIDAD CRÍTICA/);
  });
});

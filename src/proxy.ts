import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// Edge-compatible HMAC SHA-256 using Web Crypto API (no Node.js crypto)
async function hmacSha256Base64Url(key: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(data));
  // Convert ArrayBuffer to base64url
  const bytes = new Uint8Array(sig);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

const COOKIE_NAME = 'stocksync_session';

function getSessionSecret(): string | null {
  const secret = process.env.SESSION_SECRET || process.env.AUTH_SECRET;
  if (!secret || secret.trim().length < 16) {
    if (process.env.NODE_ENV === 'production') {
      return null;
    }
    return 'dev_only_local_stocksync_secret_do_not_use_in_prod';
  }
  return secret.trim();
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyTokenInMiddleware(
  token: string
): Promise<{ id: string; username: string; role: string; exp?: number } | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [data, signature] = parts;
    if (!data || !signature) return null;

    const secret = getSessionSecret();
    if (!secret) return null;

    const expectedSig = await hmacSha256Base64Url(secret, data);
    if (!timingSafeEqualStrings(signature, expectedSig)) return null;

    const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binaryStr = atob(padded);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const json = new TextDecoder('utf-8').decode(bytes);
    const parsed = JSON.parse(json) as { id?: string; username?: string; role?: string; exp?: number };

    if (!parsed?.id || !parsed?.username || !parsed?.role) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || nowSec >= parsed.exp) return null;

    return { id: parsed.id, username: parsed.username, role: parsed.role, exp: parsed.exp };
  } catch {
    return null;
  }
}

async function verifyPublicShareInMiddleware(
  sessionId: string,
  key: string | null
): Promise<boolean> {
  if (!sessionId || !key) return false;
  const secret = getSessionSecret();
  if (!secret) return false;
  const full = await hmacSha256Base64Url(secret, `public_report_v1:${sessionId}`);
  const expected = full.slice(0, 24);
  return timingSafeEqualStrings(key, expected);
}

const STATIC_FILE_RE =
  /\.(?:svg|png|jpe?g|webp|gif|ico|css|js|map|woff2?|ttf|eot|webmanifest)$/i;

export async function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  // Archivos estáticos y recursos PWA públicos (lista blanca estricta de extensiones)
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/favicon.ico' ||
    STATIC_FILE_RE.test(pathname)
  ) {
    return NextResponse.next();
  }

  // Acceso público a informes compartidos con token criptográfico
  if (pathname.startsWith('/compartir/')) {
    const parts = pathname.split('/').filter(Boolean);
    const sessionId = parts[1] || '';
    const key = searchParams.get('key');
    if (await verifyPublicShareInMiddleware(sessionId, key)) {
      return NextResponse.next();
    }
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const token = request.cookies.get(COOKIE_NAME)?.value;
  const session = token ? await verifyTokenInMiddleware(token) : null;

  // Login: si viene de sesión revocada/expirada en BD, limpiar cookie para evitar bucles de redirección
  if (pathname.startsWith('/login')) {
    if (searchParams.get('expired') === '1') {
      const response = NextResponse.next();
      if (token) {
        response.cookies.delete(COOKIE_NAME);
      }
      return response;
    }
    if (session && request.method === 'GET') {
      return NextResponse.redirect(new URL(session.role === 'admin' ? '/admin' : '/', request.url));
    }
    return NextResponse.next();
  }

  // API routes: 401 si no hay sesión
  if (pathname.startsWith('/api/')) {
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'No autorizado. Se requiere sesión activa.' },
        { status: 401 }
      );
    }
    if (pathname.startsWith('/api/admin/') && session.role !== 'admin') {
      return NextResponse.json(
        { success: false, error: 'Acceso denegado. Se requiere rol de Administrador.' },
        { status: 403 }
      );
    }
    return NextResponse.next();
  }

  // Bloqueo total para rutas no autenticadas
  if (!session) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  // Rutas de Admin y Onboarding solo para admins
  if ((pathname.startsWith('/admin') || pathname.startsWith('/onboarding')) && session.role !== 'admin') {
    return NextResponse.redirect(new URL('/', request.url));
  }

  // Bandeja de Discrepancias y Diagnóstico de Servidores solo para Administradores y Auditores
  if (
    (pathname.startsWith('/discrepancias') || pathname.startsWith('/servidores')) &&
    session.role !== 'admin' &&
    session.role !== 'auditor'
  ) {
    return NextResponse.redirect(new URL('/', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

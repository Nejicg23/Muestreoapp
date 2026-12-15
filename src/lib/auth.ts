import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import crypto from 'crypto';
import { db } from '@/db';
import { appUsers } from '@/db/schema';
import { eq, desc, sql } from 'drizzle-orm';

export const COOKIE_NAME = 'stocksync_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 días

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET || process.env.AUTH_SECRET;
  if (!secret || secret.trim().length < 16) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[SEGURIDAD CRÍTICA] SESSION_SECRET o AUTH_SECRET no está configurado (mínimo 16 caracteres) en producción.'
      );
    }
    console.warn(
      '⚠️ [DEV] SESSION_SECRET no configurado. Usando secreto temporal exclusivo para desarrollo local.'
    );
    return 'dev_only_local_stocksync_secret_do_not_use_in_prod';
  }
  return secret.trim();
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Ejecutar comparación dummy para mantener tiempo constante
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutos de bloqueo

// Rate-limiter en memoria complementario para intentos con usuarios inexistentes (acotado para evitar fuga de memoria)
const MAX_UNKNOWN_USER_ENTRIES = 500;
const unknownUserAttempts = new Map<string, { count: number; lockedUntil: number; updatedAt: number }>();

function pruneUnknownUserAttempts(now: number) {
  if (unknownUserAttempts.size < MAX_UNKNOWN_USER_ENTRIES) return;
  for (const [key, entry] of unknownUserAttempts.entries()) {
    if (
      (entry.lockedUntil > 0 && entry.lockedUntil <= now) ||
      now - entry.updatedAt > LOCKOUT_DURATION_MS
    ) {
      unknownUserAttempts.delete(key);
    }
  }
  while (unknownUserAttempts.size >= MAX_UNKNOWN_USER_ENTRIES) {
    const oldestKey = unknownUserAttempts.keys().next().value;
    if (!oldestKey) break;
    unknownUserAttempts.delete(oldestKey);
  }
}

export interface UserSession {
  id: string;
  username: string;
  fullName: string;
  role: 'admin' | 'auditor' | 'operator';
  tv?: number;
  createdAt?: string;
  iat?: number;
  exp?: number;
}

// Genera un hash criptográfico seguro PBKDF2
export function hashPassword(password: string, salt: string): string {
  return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
}

// Token firmado con HMAC SHA-256 con expiración explícita
export function signSessionPayload(payload: UserSession): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const enriched: UserSession = {
    ...payload,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const data = Buffer.from(JSON.stringify(enriched)).toString('base64url');
  const secret = getSessionSecret();
  const signature = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${signature}`;
}

// Genera un token criptográfico público de solo lectura para compartir un informe en línea
export function generatePublicReportToken(sessionId: string): string {
  const secret = getSessionSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`public_report_v1:${sessionId}`)
    .digest('base64url')
    .slice(0, 24);
}

// Verifica el token público de un informe compartido en tiempo constante
export function verifyPublicReportToken(sessionId: string, token?: string | null): boolean {
  if (!sessionId || !token) return false;
  try {
    const expected = generatePublicReportToken(sessionId);
    return timingSafeEqualStr(token, expected);
  } catch {
    return false;
  }
}

export function verifySessionToken(token: string): UserSession | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [data, signature] = parts;
    if (!data || !signature) return null;

    const secret = getSessionSecret();
    const expectedSig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
    if (!timingSafeEqualStr(signature, expectedSig)) return null;

    const json = Buffer.from(data, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as UserSession;
    if (!parsed?.id || !parsed?.username || !parsed?.role) return null;

    // Validar expiración del token si viene presente (o exigirla para tokens firmados)
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || nowSec >= parsed.exp) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

// Inicializa tabla de usuarios y columnas de protección anti-fuerza bruta (deduplicado para cold starts concurrentes)
let usersInitPromise: Promise<void> | null = null;
export function ensureUsersTableInitialized(): Promise<void> {
  if (!usersInitPromise) {
    usersInitPromise = runUsersTableInit().catch((err) => {
      usersInitPromise = null;
      console.error('Error al inicializar tabla app_users:', err);
    });
  }
  return usersInitPromise;
}

async function runUsersTableInit(): Promise<void> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS app_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(50) NOT NULL UNIQUE,
        full_name VARCHAR(100) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        salt VARCHAR(64) NOT NULL,
        role VARCHAR(30) NOT NULL DEFAULT 'operator',
        is_active BOOLEAN NOT NULL DEFAULT true,
        token_version INTEGER NOT NULL DEFAULT 1,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        last_login TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Asegurar columnas de bloqueo y revocación en tablas ya existentes
    await db.execute(sql`
      ALTER TABLE app_users ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
    `);
    await db.execute(sql`
      ALTER TABLE app_users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
    `);
    await db.execute(sql`
      ALTER TABLE app_users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
    `);

    // Comprobar si ya existen usuarios; solo sembrar usuarios demo fuera de producción o si ALLOW_DEFAULT_SEED=true
    const existing = await db.select({ id: appUsers.id }).from(appUsers).limit(1);
    const allowDefaultSeed =
      process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEFAULT_SEED === 'true';

    if (existing.length === 0 && allowDefaultSeed) {
      const defaultUsers = [
        {
          username: 'admin',
          fullName: 'Administrador Principal',
          pass: 'admin123',
          role: 'admin' as const,
        },
        {
          username: 'auditor',
          fullName: 'Auditor de Calidad e Inventarios',
          pass: 'auditor123',
          role: 'auditor' as const,
        },
        {
          username: 'operador',
          fullName: 'Operador de Conteo Físico',
          pass: 'operador123',
          role: 'operator' as const,
        },
      ];

      for (const u of defaultUsers) {
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = hashPassword(u.pass, salt);
        await db.insert(appUsers).values({
          username: u.username,
          fullName: u.fullName,
          passwordHash: hash,
          salt,
          role: u.role,
          isActive: true,
          failedAttempts: 0,
        });
      }
    } else if (existing.length === 0) {
      console.warn(
        '⚠️ [SEGURIDAD] La tabla app_users está vacía en producción. Crea un administrador inicial o define temporalmente ALLOW_DEFAULT_SEED=true para inicializar.'
      );
    }
}

// Obtener usuario actualmente autenticado desde la cookie, validando vigencia y estado activo en BD
export async function getCurrentUser(): Promise<UserSession | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(COOKIE_NAME)?.value;
    if (!token) return null;

    const session = verifySessionToken(token);
    if (!session) return null;

    // Garantizar que columnas nuevas (ej. token_version) existan antes de consultar app_users
    await ensureUsersTableInitialized();

    // Revalidar en BD que el usuario siga activo, su versión de token coincida y obtener su rol/nombre vigente
    const [dbUser] = await db
      .select({
        id: appUsers.id,
        username: appUsers.username,
        fullName: appUsers.fullName,
        role: appUsers.role,
        isActive: appUsers.isActive,
        tokenVersion: appUsers.tokenVersion,
      })
      .from(appUsers)
      .where(eq(appUsers.id, session.id))
      .limit(1);

    if (!dbUser || !dbUser.isActive) {
      return null;
    }

    const expectedTv = dbUser.tokenVersion ?? 1;
    const tokenTv = typeof session.tv === 'number' ? session.tv : 1;
    if (tokenTv !== expectedTv) {
      return null;
    }

    return {
      id: dbUser.id,
      username: dbUser.username,
      fullName: dbUser.fullName,
      role: dbUser.role as 'admin' | 'auditor' | 'operator',
      tv: expectedTv,
      iat: session.iat,
      exp: session.exp,
    };
  } catch (err) {
    console.error('[auth] Error revalidando sesión actual:', err);
    return null;
  }
}

// Helper fail-closed para Server Actions: valida sesión y roles sin redirección
export async function requireServerAuth(
  allowedRoles?: Array<'admin' | 'auditor' | 'operator'>
): Promise<
  | { ok: true; user: UserSession }
  | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      error: 'No autorizado. Tu sesión expiró o no has iniciado sesión.',
    };
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return {
      ok: false,
      error: 'Permiso denegado. No cuentas con el rol necesario para realizar esta operación.',
    };
  }
  return { ok: true, user };
}

// Exigir usuario autenticado en páginas de servidor (redirige a /login?expired=1 para romper bucles si la cookie fue revocada)
export async function requireAuth(allowedRoles?: Array<'admin' | 'auditor' | 'operator'>): Promise<UserSession> {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login?expired=1');
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    redirect('/');
  }
  return user;
}

// Iniciar sesión con protección anti-fuerza bruta
export async function loginUser(username: string, pass: string) {
  await ensureUsersTableInitialized();

  const cleanUser = username.trim().toLowerCase();
  const now = Date.now();

  // Verificar rate-limit de memoria para evitar enumeración de usuarios
  const memRecord = unknownUserAttempts.get(cleanUser);
  if (memRecord && memRecord.lockedUntil > now) {
    const remainingMin = Math.ceil((memRecord.lockedUntil - now) / 60000);
    return {
      success: false,
      error: `Acceso bloqueado temporalmente por múltiples intentos fallidos. Intenta de nuevo en ${remainingMin} min.`,
    };
  }

  const [user] = await db
    .select()
    .from(appUsers)
    .where(eq(appUsers.username, cleanUser));

  if (!user) {
    pruneUnknownUserAttempts(now);
    const prevCount =
      memRecord && memRecord.lockedUntil > 0 && memRecord.lockedUntil <= now
        ? 0
        : memRecord?.count || 0;
    const currentCount = prevCount + 1;
    if (currentCount >= MAX_FAILED_ATTEMPTS) {
      unknownUserAttempts.set(cleanUser, {
        count: currentCount,
        lockedUntil: now + LOCKOUT_DURATION_MS,
        updatedAt: now,
      });
      return {
        success: false,
        error: `🔒 Acceso bloqueado temporalmente por seguridad tras ${MAX_FAILED_ATTEMPTS} intentos fallidos. Espera 15 min o contacta al Administrador.`,
      };
    }
    unknownUserAttempts.set(cleanUser, { count: currentCount, lockedUntil: 0, updatedAt: now });
    const remaining = MAX_FAILED_ATTEMPTS - currentCount;
    return {
      success: false,
      error: `Credenciales inválidas. Te ${remaining === 1 ? 'queda 1 intento' : `quedan ${remaining} intentos`} antes del bloqueo automático.`,
    };
  }

  // Verificar si la cuenta está bloqueada temporalmente en Base de Datos
  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > now) {
    const remainingMin = Math.max(
      1,
      Math.ceil((new Date(user.lockedUntil).getTime() - now) / 60000)
    );
    return {
      success: false,
      error: `🔒 Acceso bloqueado temporalmente por seguridad tras ${MAX_FAILED_ATTEMPTS} intentos fallidos. Espera ${remainingMin} min o contacta al Administrador.`,
    };
  }

  if (!user.isActive) {
    return {
      success: false,
      error: 'Credenciales inválidas o cuenta no disponible. Contacta al Administrador.',
    };
  }

  const calculatedHash = hashPassword(pass, user.salt);
  if (!timingSafeEqualStr(calculatedHash, user.passwordHash)) {
    // Si el bloqueo anterior ya expiró, reiniciar contador a 1; si no, incrementar
    const previousAttempts =
      user.lockedUntil && new Date(user.lockedUntil).getTime() <= now
        ? 0
        : user.failedAttempts || 0;
    const newAttempts = previousAttempts + 1;

    if (newAttempts >= MAX_FAILED_ATTEMPTS) {
      const lockTime = new Date(now + LOCKOUT_DURATION_MS);
      await db
        .update(appUsers)
        .set({
          failedAttempts: newAttempts,
          lockedUntil: lockTime,
        })
        .where(eq(appUsers.id, user.id));

      return {
        success: false,
        error: `🔒 Acceso bloqueado temporalmente por seguridad tras ${MAX_FAILED_ATTEMPTS} intentos fallidos. Espera 15 min o contacta al Administrador.`,
      };
    } else {
      await db
        .update(appUsers)
        .set({
          failedAttempts: newAttempts,
          lockedUntil: null,
        })
        .where(eq(appUsers.id, user.id));

      const remaining = MAX_FAILED_ATTEMPTS - newAttempts;
      return {
        success: false,
        error: `Credenciales inválidas. Te ${remaining === 1 ? 'queda 1 intento' : `quedan ${remaining} intentos`} antes del bloqueo automático.`,
      };
    }
  }

  // Login exitoso: limpiar contadores de intentos fallidos y actualizar último login
  unknownUserAttempts.delete(cleanUser);
  await db
    .update(appUsers)
    .set({
      failedAttempts: 0,
      lockedUntil: null,
      lastLogin: new Date(),
    })
    .where(eq(appUsers.id, user.id));

  const sessionData: UserSession = {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role as 'admin' | 'auditor' | 'operator',
    tv: user.tokenVersion ?? 1,
  };

  const token = signSessionPayload(sessionData);
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7, // 7 días
    path: '/',
  });

  return { success: true, user: sessionData };
}

// Cerrar sesión
export async function logoutUser() {
  try {
    const cookieStore = await cookies();
    cookieStore.delete(COOKIE_NAME);
  } catch {}
  return { success: true };
}

// Listar todos los usuarios para el panel de administración
export async function listAllUsers() {
  await ensureUsersTableInitialized();
  return await db
    .select({
      id: appUsers.id,
      username: appUsers.username,
      fullName: appUsers.fullName,
      role: appUsers.role,
      isActive: appUsers.isActive,
      failedAttempts: appUsers.failedAttempts,
      lockedUntil: appUsers.lockedUntil,
      lastLogin: appUsers.lastLogin,
      createdAt: appUsers.createdAt,
    })
    .from(appUsers)
    .orderBy(desc(appUsers.createdAt));
}

export type CreateUserResult =
  | { success: true; user: { id: string; username: string; fullName: string; role: string }; error?: never }
  | { success: false; error: string; user?: never };

export type ToggleUserResult =
  | { success: true; isActive: boolean; error?: never }
  | { success: false; error: string; isActive?: never };

// Crear un nuevo usuario desde el panel de administración
export async function createNewUser(payload: {
  username: string;
  fullName: string;
  password: string;
  role: 'admin' | 'auditor' | 'operator';
}): Promise<CreateUserResult> {
  await ensureUsersTableInitialized();

  const cleanUser = payload.username.trim().toLowerCase();
  if (cleanUser.length < 3) {
    return { success: false, error: 'El nombre de usuario debe tener al menos 3 caracteres.' };
  }
  if (payload.password.length < 6) {
    return { success: false, error: 'Por seguridad, la contraseña debe tener al menos 6 caracteres.' };
  }

  const existing = await db
    .select()
    .from(appUsers)
    .where(eq(appUsers.username, cleanUser));

  if (existing.length > 0) {
    return { success: false, error: 'El nombre de usuario ya está en uso.' };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(payload.password, salt);

  const [newUser] = await db
    .insert(appUsers)
    .values({
      username: cleanUser,
      fullName: payload.fullName.trim(),
      passwordHash,
      salt,
      role: payload.role,
      isActive: true,
      failedAttempts: 0,
    })
    .returning({
      id: appUsers.id,
      username: appUsers.username,
      fullName: appUsers.fullName,
      role: appUsers.role,
    });

  return { success: true, user: newUser };
}

// Cambiar estado activo/inactivo de un usuario
export async function toggleUserActive(userId: string): Promise<ToggleUserResult> {
  await ensureUsersTableInitialized();

  const [user] = await db
    .select()
    .from(appUsers)
    .where(eq(appUsers.id, userId));

  if (!user) {
    return { success: false, error: 'Usuario no encontrado' };
  }

  const newStatus = !user.isActive;
  await db
    .update(appUsers)
    .set({
      isActive: newStatus,
      tokenVersion: newStatus ? user.tokenVersion : (user.tokenVersion ?? 1) + 1,
      failedAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(appUsers.id, userId));

  return { success: true, isActive: newStatus };
}

// Cambiar contraseña y desbloquear cuenta desde el Panel de Administrador (revoca sesiones activas)
export async function updateUserPassword(
  userId: string,
  newPassword: string
): Promise<{ success: true; username: string } | { success: false; error: string }> {
  await ensureUsersTableInitialized();

  if (!newPassword || newPassword.trim().length < 6) {
    return {
      success: false,
      error: 'La nueva contraseña debe tener al menos 6 caracteres.',
    };
  }

  const [user] = await db
    .select()
    .from(appUsers)
    .where(eq(appUsers.id, userId));

  if (!user) {
    return { success: false, error: 'Usuario no encontrado.' };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(newPassword.trim(), salt);

  await db
    .update(appUsers)
    .set({
      passwordHash,
      salt,
      tokenVersion: (user.tokenVersion ?? 1) + 1,
      failedAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(appUsers.id, userId));

  unknownUserAttempts.delete(user.username);

  return { success: true, username: user.username };
}

// Desbloquear cuenta bloqueada por intentos fallidos
export async function unlockUserAccount(
  userId: string
): Promise<{ success: true; username: string } | { success: false; error: string }> {
  await ensureUsersTableInitialized();

  const [user] = await db
    .select()
    .from(appUsers)
    .where(eq(appUsers.id, userId));

  if (!user) {
    return { success: false, error: 'Usuario no encontrado.' };
  }

  await db
    .update(appUsers)
    .set({
      failedAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(appUsers.id, userId));

  unknownUserAttempts.delete(user.username);

  return { success: true, username: user.username };
}

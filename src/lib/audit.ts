import { db } from '@/db';
import { auditModifications } from '@/db/schema';
import { desc, eq, sql } from 'drizzle-orm';
import { headers } from 'next/headers';

async function resolveClientIp(): Promise<string> {
  try {
    const hdrs = await headers();
    const forwarded = hdrs.get('x-forwarded-for');
    if (forwarded) {
      const firstIp = forwarded.split(',')[0]?.trim();
      if (firstIp) return firstIp.slice(0, 45);
    }
    const realIp = hdrs.get('x-real-ip')?.trim();
    if (realIp) return realIp.slice(0, 45);
  } catch {
    // Fuera de contexto de request HTTP (ej. scripts CLI)
  }
  return 'unknown';
}

let isTableReady = false;

export async function ensureAuditModificationsTable() {
  if (isTableReady) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS audit_modifications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id UUID REFERENCES inventory_sessions(id) ON DELETE SET NULL,
        user_id VARCHAR(100) NOT NULL,
        user_role VARCHAR(30) NOT NULL,
        action_type VARCHAR(50) NOT NULL,
        entity_type VARCHAR(50) NOT NULL,
        entity_id VARCHAR(100) NOT NULL,
        item_sku VARCHAR(100),
        item_description TEXT,
        previous_value JSONB,
        new_value JSONB,
        reason TEXT NOT NULL,
        ip_address VARCHAR(45),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    isTableReady = true;
  } catch (err) {
    console.error('Error al inicializar tabla audit_modifications:', err);
  }
}

export interface LegalModificationPayload {
  sessionId?: string;
  userId: string;
  userRole: 'admin' | 'auditor' | 'operator';
  actionType:
    | 'recount_adjustment'
    | 'cost_updated'
    | 'factor_updated'
    | 'novelty_reported'
    | 'cross_check_requested'
    | 'session_closed'
    | 'session_duplicated'
    | 'system_wipe'
    | 'onboarding_database_initialization'
    | 'security_password_changed'
    | 'security_account_unlocked'
    | 'security_user_created'
    | 'security_user_status_changed'
    | 'discrepancy_approved'
    | 'discrepancy_rejected'
    | 'master_catalog_imported'
    | 'master_product_updated'
    | 'shortage_session_created'
    | 'shortage_item_added';
  entityType:
    | 'inventory_counts'
    | 'inventory_items'
    | 'inventory_novelties'
    | 'inventory_sessions'
    | 'inventory_discrepancies'
    | 'master_products'
    | 'system';
  entityId: string;
  itemSku?: string;
  itemDescription?: string;
  previousValue?: unknown;
  newValue?: unknown;
  reason: string;
  ipAddress?: string;
}

// Registro legal inmutable de modificaciones
export async function logLegalModification(payload: LegalModificationPayload) {
  try {
    await ensureAuditModificationsTable();
    const clientIp = payload.ipAddress || (await resolveClientIp());
    const [record] = await db
      .insert(auditModifications)
      .values({
        sessionId: payload.sessionId,
        userId: payload.userId,
        userRole: payload.userRole,
        actionType: payload.actionType,
        entityType: payload.entityType,
        entityId: payload.entityId,
        itemSku: payload.itemSku,
        itemDescription: payload.itemDescription,
        previousValue: payload.previousValue,
        newValue: payload.newValue,
        reason: payload.reason,
        ipAddress: clientIp,
      })
      .returning();
    return { success: true, record };
  } catch (err: unknown) {
    console.error('Error al asentar registro legal de modificación:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Error desconocido' };
  }
}

// Obtener bitácora legal de modificaciones
export async function getLegalModifications(limit: number = 50, sessionId?: string) {
  try {
    await ensureAuditModificationsTable();
    if (sessionId) {
      return await db
        .select()
        .from(auditModifications)
        .where(eq(auditModifications.sessionId, sessionId))
        .orderBy(desc(auditModifications.createdAt))
        .limit(limit);
    }
    return await db
      .select()
      .from(auditModifications)
      .orderBy(desc(auditModifications.createdAt))
      .limit(limit);
  } catch (err: unknown) {
    console.error('Error al obtener bitácora legal:', err);
    return [];
  }
}

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
} from '@/db/schema';
import { eq, desc } from 'drizzle-orm';
import { consolidateSessionData } from '@/lib/inventory-consolidator';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';

/**
 * Carga interna (solo servidor, NO exportada como Server Action) del detalle
 * completo y consolidado de una sesión.
 * Debe ser invocada únicamente después de validar autorización (sesión de
 * usuario o token criptográfico público verificado).
 */
export async function loadSessionDetailsInternal(sessionId: string) {
  await ensureSchemaUpToDate();

  const [session] = await db
    .select()
    .from(inventorySessions)
    .where(eq(inventorySessions.id, sessionId));

  if (!session) {
    return { success: false as const, error: 'Sesión no encontrada' };
  }

  const items = await db
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.sessionId, sessionId))
    .orderBy(inventoryItems.sku);

  const counts = await db
    .select()
    .from(inventoryCounts)
    .where(eq(inventoryCounts.sessionId, sessionId))
    .orderBy(desc(inventoryCounts.countedAt));

  const novelties = await db
    .select()
    .from(inventoryNovelties)
    .where(eq(inventoryNovelties.sessionId, sessionId))
    .orderBy(desc(inventoryNovelties.createdAt));

  const { consolidated, summary } = consolidateSessionData(
    items,
    counts,
    novelties
  );

  return {
    success: true as const,
    data: {
      session,
      items,
      counts,
      novelties,
      consolidated,
      summary,
    },
  };
}

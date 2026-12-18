'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
  auditSearchLogs,
} from '@/db/schema';
import { eq, desc, sql, and, ne } from 'drizzle-orm';
import crypto from 'crypto';
import { requireServerAuth } from '@/lib/auth';
import { loadSessionDetailsInternal } from '@/lib/session-data';
import { logLegalModification } from '@/lib/audit';
import { ensureSchemaUpToDate } from '@/db/ensure-schema';
import { persistEvidenceImage } from '@/lib/media-storage';

// ==========================================
// 1. SESIONES DE INVENTARIO
// ==========================================

export async function getInventorySessions() {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const sessions = await db
      .select({
        id: inventorySessions.id,
        title: inventorySessions.title,
        status: inventorySessions.status,
        createdBy: inventorySessions.createdBy,
        createdAt: inventorySessions.createdAt,
        closedAt: inventorySessions.closedAt,
        closedHash: inventorySessions.closedHash,
        itemsCount: sql<number>`(SELECT count(*) FROM inventory_items WHERE session_id = ${inventorySessions.id})::int`,
        countsCount: sql<number>`(SELECT count(*) FROM inventory_counts WHERE session_id = ${inventorySessions.id})::int`,
      })
      .from(inventorySessions)
      .orderBy(desc(inventorySessions.createdAt));

    return { success: true, data: sessions };
  } catch (error: any) {
    console.error('Error al obtener sesiones:', error);
    return { success: false, error: error.message || 'Error desconocido' };
  }
}

export async function createInventorySession(formData: {
  title: string;
  createdBy: string;
  seedDemoItems?: boolean;
}) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: 'No autorizado. Debe iniciar sesión para crear sesiones.' };
    }
    const user = auth.user;

    const [newSession] = await db
      .insert(inventorySessions)
      .values({
        title: formData.title.trim(),
        createdBy: user.fullName || formData.createdBy.trim() || 'Auditor',
        status: 'in_progress',
      })
      .returning();

    if (formData.seedDemoItems) {
      await seedSampleSessionData(newSession.id);
    }

    return { success: true, data: newSession };
  } catch (error: any) {
    console.error('Error al crear sesión:', error);
    return { success: false, error: error.message || 'Error al crear la sesión' };
  }
}

// ==========================================
// 2. SEEDER DE DATOS DE PRUEBA
// ==========================================

export async function seedSampleSessionData(sessionId: string) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: auth.error };
    }

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'No se pueden sembrar artículos en una sesión cerrada.' };
    }

    const sampleItems = [
      {
        sessionId,
        sku: 'MED-AMOX-500',
        barcode: '770123450001',
        description: 'Amoxicilina 500mg Cápsulas',
        systemStock: '120.00',
        packQuantity: 30, // 30 cápsulas por caja
        costBasis: 'unit',
        rawCost: '0.4500',
        unitCostCalculated: '0.4500',
        location: 'Pasillo A - Estante 1',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MED-IBUP-400',
        barcode: '770123450002',
        description: 'Ibuprofeno 400mg Tabletas',
        systemStock: '200.00',
        packQuantity: 20, // 20 tabletas por caja
        costBasis: 'pack',
        rawCost: '6.0000', // $6 por caja -> $0.30 unidad
        unitCostCalculated: '0.3000',
        location: 'Pasillo A - Estante 2',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MED-PARA-500',
        barcode: '770123450003',
        description: 'Paracetamol 500mg Comprimidos',
        systemStock: '500.00',
        packQuantity: 50,
        costBasis: 'pack',
        rawCost: '7.5000',
        unitCostCalculated: '0.1500',
        location: 'Pasillo A - Estante 3',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MED-LORAT-10',
        barcode: '770123450004',
        description: 'Loratadina 10mg Caja x 10',
        systemStock: '85.00',
        packQuantity: 10,
        costBasis: 'unit',
        rawCost: '0.6000',
        unitCostCalculated: '0.6000',
        location: 'Pasillo B - Estante 1',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MED-OMEP-20',
        barcode: '770123450005',
        description: 'Omeprazol 20mg Cápsulas',
        systemStock: '160.00',
        packQuantity: 28,
        costBasis: 'pack',
        rawCost: '14.0000',
        unitCostCalculated: '0.5000',
        location: 'Pasillo B - Estante 2',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'DES-ALCOHOL-70',
        barcode: '770123450006',
        description: 'Alcohol Antiséptico 70% 1000ml',
        systemStock: '45.00',
        packQuantity: 12,
        costBasis: 'unit',
        rawCost: '2.8000',
        unitCostCalculated: '2.8000',
        location: 'Zona Líquidos - Estante 4',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MAT-GUANTES-M',
        barcode: '770123450007',
        description: 'Guantes de Nitrilo Talla M (Caja x 100)',
        systemStock: '30.00',
        packQuantity: 100,
        costBasis: 'pack',
        rawCost: '8.5000',
        unitCostCalculated: '0.0850',
        location: 'Insumos Quirúrgicos - Gaveta 2',
        requiresRecount: false,
      },
      {
        sessionId,
        sku: 'MAT-JERINGA-5ML',
        barcode: '770123450008',
        description: 'Jeringa Desechable 5ml c/ Aguja',
        systemStock: '350.00',
        packQuantity: 50,
        costBasis: 'unit',
        rawCost: '0.2200',
        unitCostCalculated: '0.2200',
        location: 'Insumos Quirúrgicos - Gaveta 5',
        requiresRecount: false,
      },
    ];

    await db.insert(inventoryItems).values(sampleItems);
    return { success: true, count: sampleItems.length };
  } catch (error: any) {
    console.error('Error al insertar datos de prueba:', error);
    return { success: false, error: error.message };
  }
}

// ==========================================
// 3. OBTENER DETALLE COMPLETO DE SESIÓN
// ==========================================

export async function getSessionDetails(sessionId: string) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false as const, error: 'No autorizado. Debe iniciar sesión.' };
    }

    return await loadSessionDetailsInternal(sessionId);
  } catch (error: any) {
    console.error('Error al obtener detalle de sesión:', error);
    return { success: false as const, error: error.message };
  }
}

// ==========================================
// 4. SINCRONIZACIÓN BATCH (OFFLINE A SERVER)
// ==========================================

export interface SyncCountPayload {
  clientUuid: string;
  sessionId: string;
  itemId: string;
  inputQuantity: number;
  inputUnit: 'unit' | 'pack';
  countedPacks: number;
  countedLoose: number;
  countedQuantity: number;
  locationScanned?: string | null;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
  countedBy: string;
  inputMethod: 'scanner' | 'manual';
  isRecount: boolean;
  countedAt: string;
}

export interface SyncNoveltyPayload {
  clientUuid: string;
  sessionId: string;
  itemId: string;
  noveltyType: string;
  quantity: number;
  batchNumber?: string | null;
  expirationDate?: string | null;
  imageUrl?: string | null;
  notes?: string | null;
  reportedBy: string;
  createdAt: string;
}

export async function syncOfflineBatch(payload: {
  sessionId: string;
  counts: SyncCountPayload[];
  novelties: SyncNoveltyPayload[];
}) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false, error: 'No autorizado. Debe iniciar sesión para sincronizar datos.' };
    }
    await ensureSchemaUpToDate();
    const user = auth.user;

    const [session] = await db
      .select({ id: inventorySessions.id, status: inventorySessions.status })
      .from(inventorySessions)
      .where(eq(inventorySessions.id, payload.sessionId))
      .limit(1);

    if (!session) {
      return { success: false, error: 'Sesión de inventario no encontrada.' };
    }
    if (session.status === 'closed') {
      return { success: false, error: 'No se pueden sincronizar conteos hacia una sesión ya cerrada.' };
    }

    const effectiveUser = user.fullName || user.username;
    const canRecount = user.role === 'admin' || user.role === 'auditor';
    const chunkSize = 100;

    // Persistir imágenes adjuntas en Storage antes de abrir la transacción SQL
    const countImageUrls = await Promise.all(
      (payload.counts || []).map((c) =>
        persistEvidenceImage(c.imageUrl, 'counts', c.itemId || c.clientUuid)
      )
    );
    const noveltyImageUrls = await Promise.all(
      (payload.novelties || []).map((n) =>
        persistEvidenceImage(n.imageUrl, 'novelties', n.itemId || n.clientUuid)
      )
    );

    // Inserción transaccional por lotes con validación de pertenencia a la sesión e idempotencia por client_uuid
    const { syncedCountsCount, syncedNoveltiesCount } = await db.transaction(async (tx) => {
      let countsInserted = 0;
      let noveltiesInserted = 0;

      const sessionItems = await tx
        .select({ id: inventoryItems.id })
        .from(inventoryItems)
        .where(eq(inventoryItems.sessionId, payload.sessionId));
      const validItemIds = new Set(sessionItems.map((row) => row.id));

      if (payload.counts && payload.counts.length > 0) {
        const countRows = payload.counts
          .map((c, idx) => ({ c, storedImageUrl: countImageUrls[idx] }))
          .filter(
            ({ c }) =>
              validItemIds.has(c.itemId) &&
              typeof c.inputQuantity === 'number' &&
              !Number.isNaN(c.inputQuantity) &&
              c.inputQuantity >= 0 &&
              typeof c.countedQuantity === 'number' &&
              !Number.isNaN(c.countedQuantity) &&
              c.countedQuantity >= 0
          )
          .map(({ c, storedImageUrl }) => {
            const isRecountAllowed = Boolean(c.isRecount) && canRecount;
            return {
              sessionId: payload.sessionId,
              itemId: c.itemId,
              inputQuantity: c.inputQuantity.toString(),
              inputUnit: c.inputUnit,
              countedPacks: Math.max(0, Math.floor(Number(c.countedPacks) || 0)),
              countedLoose: Math.max(0, Number(c.countedLoose) || 0).toString(),
              countedQuantity: c.countedQuantity.toString(),
              locationScanned: c.locationScanned || null,
              batchNumber: c.batchNumber || null,
              expirationDate: c.expirationDate ? new Date(c.expirationDate) : null,
              imageUrl: storedImageUrl,
              countedBy: effectiveUser,
              inputMethod: c.inputMethod || 'scanner',
              isRecount: isRecountAllowed,
              recountAuthorizedBy: isRecountAllowed ? effectiveUser : null,
              clientUuid: c.clientUuid ? c.clientUuid.trim().slice(0, 64) : null,
              countedAt: new Date(c.countedAt || Date.now()),
            };
          });

        for (let i = 0; i < countRows.length; i += chunkSize) {
          const inserted = await tx
            .insert(inventoryCounts)
            .values(countRows.slice(i, i + chunkSize))
            .onConflictDoNothing({ target: inventoryCounts.clientUuid })
            .returning({ id: inventoryCounts.id });
          countsInserted += inserted.length;
        }
      }

      if (payload.novelties && payload.novelties.length > 0) {
        const noveltyRows = payload.novelties
          .map((n, idx) => ({ n, storedImageUrl: noveltyImageUrls[idx] }))
          .filter(
            ({ n }) =>
              validItemIds.has(n.itemId) &&
              typeof n.quantity === 'number' &&
              !Number.isNaN(n.quantity) &&
              n.quantity >= 0
          )
          .map(({ n, storedImageUrl }) => ({
            sessionId: payload.sessionId,
            itemId: n.itemId,
            noveltyType: n.noveltyType,
            quantity: n.quantity.toString(),
            batchNumber: n.batchNumber || null,
            expirationDate: n.expirationDate ? new Date(n.expirationDate) : null,
            imageUrl: storedImageUrl,
            notes: n.notes || null,
            reportedBy: effectiveUser,
            clientUuid: n.clientUuid ? n.clientUuid.trim().slice(0, 64) : null,
            createdAt: new Date(n.createdAt || Date.now()),
          }));

        for (let i = 0; i < noveltyRows.length; i += chunkSize) {
          const inserted = await tx
            .insert(inventoryNovelties)
            .values(noveltyRows.slice(i, i + chunkSize))
            .onConflictDoNothing({ target: inventoryNovelties.clientUuid })
            .returning({ id: inventoryNovelties.id });
          noveltiesInserted += inserted.length;
        }
      }

      return {
        syncedCountsCount: countsInserted,
        syncedNoveltiesCount: noveltiesInserted,
      };
    });

    return {
      success: true,
      syncedCountsCount,
      syncedNoveltiesCount,
    };
  } catch (error: any) {
    console.error('Error al sincronizar batch offline:', error);
    return { success: false, error: error.message };
  }
}

// ==========================================
// 5. REGISTRAR AUDITORÍA DE BÚSQUEDA
// ==========================================

export async function logSearchAudit(params: {
  sessionId: string;
  userId: string;
  searchQuery: string;
  searchType: 'barcode' | 'sku' | 'description';
  resultsCount: number;
}) {
  try {
    const auth = await requireServerAuth();
    if (!auth.ok) {
      return { success: false };
    }

    await db.insert(auditSearchLogs).values({
      sessionId: params.sessionId,
      userId: auth.user.username,
      searchQuery: params.searchQuery,
      searchType: params.searchType,
      resultsCount: params.resultsCount,
    });
    return { success: true };
  } catch (err) {
    // Audit logs shouldn't break UI flow
    console.warn('Advertencia al registrar auditoría de búsqueda:', err);
    return { success: false };
  }
}

// ==========================================
// 6. CIERRE DE SESIÓN CON HASH DE INTEGRIDAD
// ==========================================

export async function closeInventorySession(sessionId: string, _closedBy?: string) {
  try {
    const auth = await requireServerAuth(['admin', 'auditor']);
    if (!auth.ok) {
      return {
        success: false,
        error: 'Permiso denegado. Solo Administradores o Auditores pueden cerrar y sellar una sesión.',
      };
    }

    const details = await loadSessionDetailsInternal(sessionId);
    if (!details.success) {
      return { success: false, error: details.error };
    }

    if (details.data.session.status === 'closed') {
      return { success: false, error: 'Esta sesión de inventario ya se encuentra cerrada y sellada.' };
    }

    const closedAt = new Date();
    const effectiveClosedBy = `${auth.user.fullName} (@${auth.user.username})`;

    // Generar hash SHA-256 determinístico sobre los totales consolidados de cada ítem para integridad real
    const canonicalItems = details.data.consolidated
      .map((item) => ({
        id: item.id,
        sku: item.sku,
        systemStock: item.systemStock,
        totalCounted: item.totalCounted,
        difference: item.difference,
        costImpact: item.costImpact,
      }))
      .sort((a, b) => a.sku.localeCompare(b.sku));

    const rawData = JSON.stringify({
      sessionId,
      closedBy: effectiveClosedBy,
      countsCount: details.data.counts.length,
      noveltiesCount: details.data.novelties.length,
      summary: details.data.summary,
      items: canonicalItems,
      closedAt: closedAt.toISOString(),
    });

    const closedHash = crypto
      .createHash('sha256')
      .update(rawData)
      .digest('hex');

    const [updated] = await db
      .update(inventorySessions)
      .set({
        status: 'closed',
        closedAt,
        closedHash,
      })
      .where(and(eq(inventorySessions.id, sessionId), ne(inventorySessions.status, 'closed')))
      .returning();

    if (!updated) {
      return { success: false, error: 'Esta sesión de inventario ya fue cerrada y sellada concurrentemente.' };
    }

    await logLegalModification({
      sessionId,
      userId: auth.user.username,
      userRole: auth.user.role,
      actionType: 'session_closed',
      entityType: 'inventory_sessions',
      entityId: sessionId,
      previousValue: { status: details.data.session.status },
      newValue: {
        status: 'closed',
        closedHash,
        closedAt: closedAt.toISOString(),
        summary: details.data.summary,
      },
      reason: `Cierre y sellado criptográfico formal de sesión por ${effectiveClosedBy}`,
    });

    return { success: true, data: updated };
  } catch (error: any) {
    console.error('Error al cerrar sesión:', error);
    return { success: false, error: error.message };
  }
}

// ==========================================
// 7. PRUEBA DE CONECTIVIDAD CON SERVIDORES
// ==========================================

export async function runServerDiagnostics() {
  const auth = await requireServerAuth(['admin', 'auditor']);
  if (!auth.ok) {
    return {
      success: false,
      overallSuccess: false,
      checks: [
        {
          name: 'Permisos de Diagnóstico',
          status: 'error' as const,
          details: 'Acceso no autorizado. Se requieren permisos de Administrador o Auditor.',
        },
      ],
      totalLatencyMs: 0,
      timestamp: new Date().toISOString(),
    };
  }

  const startTime = performance.now();
  const checks: {
    name: string;
    status: 'ok' | 'error' | 'warning';
    details: string;
    latencyMs?: number;
  }[] = [];

  let overallSuccess = true;

  // 1. Latencia y Ping a PostgreSQL
  try {
    const pingStart = performance.now();
    const result = await db.execute(sql`SELECT NOW() as server_time, current_database() as db_name, version() as pg_version`);
    const pingLatency = Math.round(performance.now() - pingStart);

    const row = (result as any)[0];
    checks.push({
      name: 'Conexión a PostgreSQL (Supabase)',
      status: 'ok',
      details: `Base de datos: ${row.db_name}. Hora server: ${new Date(row.server_time).toLocaleTimeString()}. Versión: ${String(row.pg_version).slice(0, 30)}...`,
      latencyMs: pingLatency,
    });
  } catch (err: any) {
    overallSuccess = false;
    checks.push({
      name: 'Conexión a PostgreSQL',
      status: 'error',
      details: err.message || 'Fallo de conexión',
    });
  }

  // 2. Verificación de Tablas del Esquema
  const requiredTables = [
    'inventory_sessions',
    'inventory_items',
    'inventory_counts',
    'inventory_novelties',
    'audit_search_logs',
  ];

  for (const tableName of requiredTables) {
    try {
      const start = performance.now();
      const countRes = await db.execute(
        sql.raw(`SELECT count(*) as total FROM ${tableName}`)
      );
      const rowCount = (countRes as any)[0]?.total ?? 0;
      checks.push({
        name: `Tabla: ${tableName}`,
        status: 'ok',
        details: `Activa en public schema con ${rowCount} registros`,
        latencyMs: Math.round(performance.now() - start),
      });
    } catch (err: any) {
      overallSuccess = false;
      checks.push({
        name: `Tabla: ${tableName}`,
        status: 'error',
        details: `No se pudo consultar: ${err.message}`,
      });
    }
  }

  // 3. Prueba de Escritura y Limpieza
  try {
    const start = performance.now();
    // Insertamos y borramos una sesión de diagnóstico temporal
    const [testSession] = await db
      .insert(inventorySessions)
      .values({
        title: '__DIAGNOSTIC_TEST_SESSION__',
        createdBy: 'SYSTEM_DIAGNOSTIC',
        status: 'test',
      })
      .returning();

    await db
      .delete(inventorySessions)
      .where(eq(inventorySessions.id, testSession.id));

    checks.push({
      name: 'Prueba de Escritura y Eliminación (I/O)',
      status: 'ok',
      details: 'Inserción y eliminación de prueba completadas con éxito',
      latencyMs: Math.round(performance.now() - start),
    });
  } catch (err: any) {
    overallSuccess = false;
    checks.push({
      name: 'Prueba de Escritura y Eliminación (I/O)',
      status: 'error',
      details: err.message,
    });
  }

  const totalTime = Math.round(performance.now() - startTime);

  return {
    success: overallSuccess,
    overallSuccess,
    totalLatencyMs: totalTime,
    timestamp: new Date().toISOString(),
    checks,
  };
}

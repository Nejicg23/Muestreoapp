'use server';

import { db } from '@/db';
import {
  inventorySessions,
  inventoryItems,
  inventoryCounts,
  inventoryNovelties,
  auditSearchLogs,
  appUsers,
  auditModifications,
} from '@/db/schema';
import { requireServerAuth } from '@/lib/auth';
import { logLegalModification } from '@/lib/audit';
import { sql, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';

export interface SystemWipeResult {
  success: boolean;
  error?: string;
  sessionsDeleted?: number;
  message?: string;
}

/**
 * Ejecuta el borrado total del sistema (Wipe completo)
 * Requiere confirmación estricta y rol de Administrador.
 * Mantiene la cuenta del administrador actual y registra el evento en la bitácora legal.
 */
export async function executeTotalSystemWipeAction(payload: {
  confirmationText: string;
  reason: string;
}): Promise<SystemWipeResult> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return {
        success: false,
        error: 'Permiso denegado: Solo el Administrador principal puede ejecutar el borrado total del sistema.',
      };
    }
    const user = auth.user;

    const cleanConfirmation = payload.confirmationText?.trim().toUpperCase();
    if (cleanConfirmation !== 'BORRAR TODO') {
      return {
        success: false,
        error: 'Palabra de confirmación inválida. Debes escribir exactamente "BORRAR TODO".',
      };
    }

    if (!payload.reason || payload.reason.trim().length < 5) {
      return {
        success: false,
        error: 'Debes proporcionar una justificación legal detallada para el borrado total.',
      };
    }

    // 1 y 2. Contar sesiones existentes y ejecutar borrado completo dentro de una transacción atómica
    const totalSessionsBefore = await db.transaction(async (tx) => {
      const [countRow] = await tx.execute(sql`SELECT count(*) as total FROM inventory_sessions`);
      const total = Number((countRow as any)?.total || 0);

      await tx.delete(inventoryNovelties);
      await tx.delete(inventoryCounts);
      await tx.delete(inventoryItems);
      await tx.delete(inventorySessions);
      await tx.delete(auditSearchLogs);

      return total;
    });

    // 3. Registrar el evento en la Bitácora Legal Inmutable
    await logLegalModification({
      sessionId: undefined,
      userId: user.username,
      userRole: 'admin',
      actionType: 'system_wipe',
      entityType: 'system',
      entityId: 'global_database',
      itemSku: undefined,
      itemDescription: 'REINICIO TOTAL DE SISTEMA Y BASE DE DATOS',
      previousValue: {
        totalSessionsDeleted: totalSessionsBefore,
      },
      newValue: {
        status: 'system_cleared',
        wipedAt: new Date().toISOString(),
        initiatedBy: `${user.fullName} (${user.username})`,
      },
      reason: payload.reason.trim(),
    });

    revalidatePath('/');
    revalidatePath('/admin');
    revalidatePath('/reportes');
    revalidatePath('/inventario-rapido');

    return {
      success: true,
      sessionsDeleted: totalSessionsBefore,
      message: `Borrado total ejecutado con éxito. Se eliminaron ${totalSessionsBefore} sesiones de inventario y sus registros asociados.`,
    };
  } catch (error: any) {
    console.error('Error al ejecutar borrado total del sistema:', error);
    return {
      success: false,
      error: error.message || 'Error del servidor al ejecutar el borrado total.',
    };
  }
}

export interface OnboardingInitPayload {
  databaseType: 'master' | 'sample';
  sessionTitle: string;
  sessionType: 'formal' | 'quick';
  createdBy: string;
  items: Array<{
    sku: string;
    description: string;
    systemStock: number;
    packQuantity: number;
    boxCost: number;
    unitCostCalculated: number;
    location?: string;
  }>;
}

export interface OnboardingInitResult {
  success: boolean;
  sessionId?: string;
  redirectUrl?: string;
  error?: string;
}

/**
 * Inicializa la nueva base de datos desde el asistente de Onboarding
 */
export async function initializeOnboardingDatabaseAction(
  payload: OnboardingInitPayload
): Promise<OnboardingInitResult> {
  try {
    const auth = await requireServerAuth(['admin']);
    if (!auth.ok) {
      return {
        success: false,
        error: 'Permiso denegado: Solo un Administrador puede inicializar la base de datos de onboarding.',
      };
    }
    const user = auth.user;
    const effectiveUser = user.fullName || user.username;

    if (!payload.items || payload.items.length === 0) {
      return {
        success: false,
        error: 'No hay productos para inicializar la base de datos.',
      };
    }

    const title =
      payload.sessionTitle?.trim() ||
      (payload.databaseType === 'master'
        ? `Base Maestra General - ${new Date().toLocaleDateString('es-ES')}`
        : `Base Temporal de Muestreo - ${new Date().toLocaleDateString('es-ES')}`);

    // 1 y 2. Crear sesión inicial e insertar ítems en lotes dentro de una transacción atómica
    const newSession = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(inventorySessions)
        .values({
          title,
          status: 'in_progress',
          createdBy: effectiveUser,
        })
        .returning();

      const itemsToInsert = payload.items.map((i) => ({
        sessionId: created.id,
        sku: i.sku,
        barcode: null,
        description: i.description,
        systemStock: i.systemStock.toString(),
        packQuantity: Math.max(1, i.packQuantity || 1),
        costBasis: 'pack',
        rawCost: (i.boxCost || 0).toString(),
        unitCostCalculated: (i.unitCostCalculated || 0).toString(),
        location: i.location || (payload.databaseType === 'master' ? 'Almacén Central' : 'Zona Temporal'),
      }));

      const chunkSize = 100;
      for (let i = 0; i < itemsToInsert.length; i += chunkSize) {
        await tx.insert(inventoryItems).values(itemsToInsert.slice(i, i + chunkSize));
      }

      return created;
    });

    // 3. Registrar en bitácora legal
    await logLegalModification({
      sessionId: newSession.id,
      userId: user.username,
      userRole: user.role,
      actionType: 'onboarding_database_initialization',
      entityType: 'inventory_sessions',
      entityId: newSession.id,
      previousValue: null,
      newValue: {
        databaseType: payload.databaseType,
        sessionType: payload.sessionType,
        totalItems: payload.items.length,
        title,
      },
      reason: `Inicialización de Base de Datos (${payload.databaseType.toUpperCase()}) mediante Onboarding`,
    });

    revalidatePath('/');
    revalidatePath('/admin');
    revalidatePath('/inventario-rapido');

    const redirectUrl =
      payload.sessionType === 'quick'
        ? `/inventario-rapido?sessionId=${newSession.id}`
        : `/conteo/${newSession.id}`;

    return {
      success: true,
      sessionId: newSession.id,
      redirectUrl,
    };
  } catch (error: any) {
    console.error('Error al inicializar base de datos de onboarding:', error);
    return {
      success: false,
      error: error.message || 'Error al inicializar la base de datos',
    };
  }
}

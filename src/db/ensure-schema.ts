import { db } from '@/db';
import { sql } from 'drizzle-orm';

let schemaReadyPromise: Promise<void> | null = null;

/**
 * Asegura de forma idempotente (una sola vez por proceso/instancia) que las
 * columnas, índices y tablas introducidas en las Fases 1–4 existan en PostgreSQL,
 * evitando fallos si aún no se ejecutó `drizzle-kit push` contra Supabase.
 */
export function ensureSchemaUpToDate(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = runSchemaMigrations().catch((err) => {
      // Permitir reintento en la siguiente petición si falló por red temporal
      schemaReadyPromise = null;
      console.error('⚠️ [ensure-schema] Error sincronizando esquema en PostgreSQL:', err);
    });
  }
  return schemaReadyPromise;
}

async function runSchemaMigrations(): Promise<void> {
  // 1. Columnas e índices únicos client_uuid para sincronización offline idempotente
  await db.execute(sql`
    ALTER TABLE inventory_counts
    ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64);
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS counts_client_uuid_uq
    ON inventory_counts (client_uuid);
  `);

  await db.execute(sql`
    ALTER TABLE inventory_novelties
    ADD COLUMN IF NOT EXISTS client_uuid VARCHAR(64);
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS novelties_session_idx
    ON inventory_novelties (session_id);
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS novelties_client_uuid_uq
    ON inventory_novelties (client_uuid);
  `);

  // 2. Tabla de Productos Maestros (Base Madre)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS master_products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      sku VARCHAR(100) NOT NULL UNIQUE,
      barcode VARCHAR(100),
      description TEXT NOT NULL,
      box_cost NUMERIC(12, 2) NOT NULL DEFAULT 0,
      pack_quantity INTEGER NOT NULL DEFAULT 1,
      unit_cost_calculated NUMERIC(12, 4) NOT NULL DEFAULT 0,
      location VARCHAR(100),
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS master_sku_idx
    ON master_products (sku);
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS master_barcode_idx
    ON master_products (barcode);
  `);

  // 3. Tabla de discrepancias de inventario (Fase 4)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS inventory_discrepancies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id UUID NOT NULL REFERENCES inventory_sessions(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      system_quantity NUMERIC(12, 2) NOT NULL,
      physical_count NUMERIC(12, 2) NOT NULL,
      discrepancy NUMERIC(12, 2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      reported_by VARCHAR(100) NOT NULL,
      reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ,
      auditor_notes TEXT
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS discrepancy_session_item_idx
    ON inventory_discrepancies (session_id, item_id);
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS discrepancy_status_idx
    ON inventory_discrepancies (status);
  `);

  // 3b. Columna token_version en app_users para revocar sesiones al cambiar contraseña o desactivar cuenta
  await db.execute(sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'app_users'
      ) THEN
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
      END IF;
    END $$;
  `);

  // 4. Asegurar que audit_modifications.session_id use ON DELETE SET NULL (preservar bitácora legal)
  await db.execute(sql`
    DO $$
    DECLARE
      fk_name TEXT;
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'audit_modifications'
      ) THEN
        SELECT conname INTO fk_name
        FROM pg_constraint
        WHERE conrelid = 'public.audit_modifications'::regclass
          AND contype = 'f'
          AND confrelid = 'public.inventory_sessions'::regclass
          AND confdeltype = 'c'
        LIMIT 1;

        IF fk_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE public.audit_modifications DROP CONSTRAINT %I', fk_name);
          ALTER TABLE public.audit_modifications
            ADD CONSTRAINT audit_modifications_session_id_fkey
            FOREIGN KEY (session_id) REFERENCES public.inventory_sessions(id) ON DELETE SET NULL;
        END IF;
      END IF;
    END $$;
  `);
}

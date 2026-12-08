import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

export type EvidenceFolder = 'items' | 'counts' | 'novelties';

export interface ParsedImageDataUrl {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
  buffer: Buffer;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const MIME_TO_EXT: Record<string, { mimeType: ParsedImageDataUrl['mimeType']; extension: ParsedImageDataUrl['extension'] }> = {
  'image/jpeg': { mimeType: 'image/jpeg', extension: 'jpg' },
  'image/jpg': { mimeType: 'image/jpeg', extension: 'jpg' },
  'image/png': { mimeType: 'image/png', extension: 'png' },
  'image/webp': { mimeType: 'image/webp', extension: 'webp' },
};

/**
 * Parsea y valida un Data URL Base64 de imagen (JPEG, PNG o WebP, máximo 5 MB).
 */
export function parseImageDataUrl(input: string): ParsedImageDataUrl | null {
  const match = input.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;

  const mimeKey = match[1].toLowerCase();
  const mapped = MIME_TO_EXT[mimeKey];
  if (!mapped) return null;

  const cleanBase64 = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
    return null;
  }

  return {
    mimeType: mapped.mimeType,
    extension: mapped.extension,
    buffer,
  };
}

export function isSupabaseStorageConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

/**
 * Persiste una imagen de evidencia fotográfica:
 * - Si Supabase Storage está configurado (`NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`),
 *   sube el binario al bucket `SUPABASE_STORAGE_BUCKET` (default: `inventory-evidence`) y retorna la URL pública.
 * - Si ya es una URL HTTP(S), la conserva intacta.
 * - Si Storage no está configurado o falla temporalmente, hace fallback seguro al Data URL Base64
 *   para no perder evidencias de auditoría.
 */
export async function persistEvidenceImage(
  imageInput: string | null | undefined,
  folder: EvidenceFolder,
  entityHint: string
): Promise<string | null> {
  if (!imageInput) return null;
  const trimmed = imageInput.trim();
  if (!trimmed) return null;

  // Si ya es una URL remota almacenada previamente, devolver sin re-subir
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const parsed = parseImageDataUrl(trimmed);
  if (!parsed) {
    // No es una imagen Data URL válida: devolver nulo para evitar basura en BD
    return null;
  }

  if (!isSupabaseStorageConfigured()) {
    return trimmed;
  }

  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!.trim();
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!.trim();
    const bucket = (process.env.SUPABASE_STORAGE_BUCKET || 'inventory-evidence').trim();

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const now = new Date();
    const yearMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const safeHint = entityHint.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'evidence';
    const filePath = `${folder}/${yearMonth}/${safeHint}-${crypto.randomUUID()}.${parsed.extension}`;

    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(filePath, parsed.buffer, {
        contentType: parsed.mimeType,
        cacheControl: '31536000',
        upsert: false,
      });

    if (uploadError) {
      console.warn(
        `⚠️ [media-storage] No se pudo subir a Supabase Storage (${uploadError.message}); usando respaldo Base64.`
      );
      return trimmed;
    }

    const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(filePath);
    return urlData?.publicUrl || trimmed;
  } catch (err: unknown) {
    console.warn(
      '⚠️ [media-storage] Error inesperado subiendo evidencia; usando respaldo Base64:',
      err instanceof Error ? err.message : err
    );
    return trimmed;
  }
}

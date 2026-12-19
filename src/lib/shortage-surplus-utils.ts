export interface MatchableShortageItem {
  id: string;
  sku: string;
  barcode?: string | null;
  description: string;
}

export interface ShortageCandidateInput {
  sku?: string | null;
  barcode?: string | null;
  description: string;
}

function normalizeText(value?: string | null): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCode(value?: string | null): string {
  return (value || '').trim().toLowerCase();
}

/**
 * Busca si el ítem que el usuario está intentando ingresar ya existe en el listado
 * de la sesión activa (prioridad: SKU exacto -> código de barras exacto -> descripción normalizada).
 */
export function findDuplicateShortageItem<T extends MatchableShortageItem>(
  existingItems: T[],
  candidate: ShortageCandidateInput
): { item: T; matchedBy: 'sku' | 'barcode' | 'description' } | null {
  const candSku = normalizeCode(candidate.sku);
  const candBarcode = normalizeCode(candidate.barcode);
  const candDesc = normalizeText(candidate.description);

  if (candSku) {
    const bySku = existingItems.find((it) => normalizeCode(it.sku) === candSku);
    if (bySku) return { item: bySku, matchedBy: 'sku' };
  }

  if (candBarcode) {
    const byBarcode = existingItems.find(
      (it) => normalizeCode(it.barcode) === candBarcode || normalizeCode(it.sku) === candBarcode
    );
    if (byBarcode) return { item: byBarcode, matchedBy: 'barcode' };
  }

  if (candDesc) {
    const byDesc = existingItems.find((it) => normalizeText(it.description) === candDesc);
    if (byDesc) return { item: byDesc, matchedBy: 'description' };
  }

  return null;
}

export type ConsolidationEffect =
  | 'reconciled'
  | 'increased'
  | 'reduced'
  | 'flipped'
  | 'unchanged';

export interface ConsolidationCalculation {
  previousSystem: number;
  previousPhysical: number;
  previousDiff: number;
  incomingSystem: number;
  incomingPhysical: number;
  incomingDiff: number;
  combinedSystem: number;
  combinedPhysical: number;
  combinedDiff: number;
  resultStatus: 'shortage' | 'surplus' | 'matched';
  effect: ConsolidationEffect;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

/**
 * Calcula la consolidación algebraica al sumar una nueva entrada sobre un ítem ya ingresado:
 * - combinedSystem = previousSystem + incomingSystem
 * - combinedPhysical = previousPhysical + incomingPhysical
 * - combinedDiff = combinedPhysical - combinedSystem = previousDiff + incomingDiff
 * Determina automáticamente si la nueva entrada suma a la diferencia, resta/compensa, invierte el signo o concilia a 0.
 */
export function computeShortageConsolidation(
  existing: { systemStock: number; physicalCount: number },
  incoming: { systemTotal: number; physicalTotal: number }
): ConsolidationCalculation {
  const previousSystem = round2(Math.max(0, existing.systemStock || 0));
  const previousPhysical = round2(Math.max(0, existing.physicalCount || 0));
  const previousDiff = round2(previousPhysical - previousSystem);

  const incomingSystem = round2(Math.max(0, incoming.systemTotal || 0));
  const incomingPhysical = round2(Math.max(0, incoming.physicalTotal || 0));
  const incomingDiff = round2(incomingPhysical - incomingSystem);

  const combinedSystem = round2(previousSystem + incomingSystem);
  const combinedPhysical = round2(previousPhysical + incomingPhysical);
  const combinedDiff = round2(combinedPhysical - combinedSystem);

  const resultStatus: 'shortage' | 'surplus' | 'matched' =
    Math.abs(combinedDiff) < 0.0001
      ? 'matched'
      : combinedDiff < 0
      ? 'shortage'
      : 'surplus';

  let effect: ConsolidationEffect;
  if (Math.abs(incomingDiff) < 0.0001) {
    effect = 'unchanged';
  } else if (Math.abs(combinedDiff) < 0.0001) {
    effect = 'reconciled';
  } else if (
    previousDiff !== 0 &&
    Math.sign(previousDiff) !== Math.sign(combinedDiff)
  ) {
    effect = 'flipped';
  } else if (Math.abs(combinedDiff) > Math.abs(previousDiff)) {
    effect = 'increased';
  } else {
    effect = 'reduced';
  }

  return {
    previousSystem,
    previousPhysical,
    previousDiff,
    incomingSystem,
    incomingPhysical,
    incomingDiff,
    combinedSystem,
    combinedPhysical,
    combinedDiff,
    resultStatus,
    effect,
  };
}

/**
 * Normaliza una fecha seleccionada por el usuario (YYYY-MM-DD o ISO) conservando la hora actual si solo se eligió fecha.
 */
export function parseEntryDate(input?: string | null): Date {
  if (!input || !input.trim()) return new Date();
  const trimmed = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const parsed = new Date(`${trimmed}T${hh}:${mm}:${ss}`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? new Date() : fallback;
}

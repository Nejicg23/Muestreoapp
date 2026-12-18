/**
 * Determina si un error lanzado al invocar una Server Action o fetch corresponde
 * a pérdida de conectividad / fallo de red (candidato a respaldo automático offline).
 */
export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('load failed') ||
    message.includes('offline') ||
    message.includes('err_internet_disconnected') ||
    message.includes('err_network') ||
    message.includes('fetch failed')
  );
}

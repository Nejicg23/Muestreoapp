import { requireAuth } from '@/lib/auth';
import {
  listShortageSurplusSessionsAction,
  loadShortageSurplusSessionAction,
} from '@/app/actions/shortage-surplus';
import ShortageSurplusClient from './ShortageSurplusClient';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Reportes de Faltantes y Sobrantes | StockSync Pro',
  description:
    'Sesiones persistentes para digitar ítems con cantidades en físico y sistema, calcular diferencias y revisar/corregir faltantes con el tiempo.',
};

export default async function FaltantesSobrantesPage({
  searchParams,
}: {
  searchParams: Promise<{ sessionId?: string }>;
}) {
  const currentUser = await requireAuth();
  const params = await searchParams;

  const listRes = await listShortageSurplusSessionsAction();
  const sessions = listRes.sessions || [];

  const targetSessionId =
    params.sessionId ||
    sessions.find((s) => s.isShortageTracking && s.status !== 'closed')?.id ||
    sessions.find((s) => s.isShortageTracking)?.id ||
    undefined;

  const initialSessionData = targetSessionId
    ? await loadShortageSurplusSessionAction(targetSessionId)
    : null;

  return (
    <ShortageSurplusClient
      currentUser={currentUser}
      initialSessions={sessions}
      initialActiveSession={
        initialSessionData?.success && initialSessionData.session
          ? {
              session: initialSessionData.session,
              items: initialSessionData.items || [],
              summary: initialSessionData.summary!,
            }
          : null
      }
    />
  );
}

import { requireAuth } from '@/lib/auth';
import { listDiscrepanciesAction } from '@/app/actions/discrepancies';
import DiscrepanciesClient from './DiscrepanciesClient';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Aprobación de Discrepancias | StockSync Pro',
  description: 'Bandeja de auditoría para aprobar o rechazar faltantes y sobrantes de inventario.',
};

export default async function DiscrepanciesPage() {
  const currentUser = await requireAuth(['admin', 'auditor']);
  const result = await listDiscrepanciesAction('all');

  return (
    <DiscrepanciesClient
      currentUser={currentUser}
      initialDiscrepancies={result.discrepancies}
      sessions={result.sessions}
    />
  );
}

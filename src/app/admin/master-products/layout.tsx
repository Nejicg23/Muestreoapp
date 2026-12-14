import React from 'react';
import { requireAuth } from '@/lib/auth';

export default async function MasterProductsAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAuth(['admin']);
  return <>{children}</>;
}

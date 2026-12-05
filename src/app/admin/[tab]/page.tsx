import { redirect } from 'next/navigation';
import { adminLocationFromPathname } from '@/lib/admin-routing';

const ADMIN_TABS = new Set(['todo', 'content', 'users', 'system']);

export default async function AdminTabPage({
  params,
}: {
  params: Promise<{ tab: string }>;
}) {
  const { tab } = await params;
  if (tab === 'queue') redirect('/admin/todo');
  if (tab === 'people') redirect('/admin/users');
  // System-config deep links (ISSUE #609) live under /admin/<section>; the
  // client panel opens the matching block, the path itself stays the handle.
  if (adminLocationFromPathname(`/admin/${tab}`).section) return null;
  if (!ADMIN_TABS.has(tab)) redirect('/admin/todo');
  return null;
}

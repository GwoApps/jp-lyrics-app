/**
 * Shared source for the admin pending-queue badge in AppShell and AdminTabs.
 * A successful admin action re-reads the server count and broadcasts it on the
 * same window, so the topbar updates without leaving the admin console.
 */
export const ADMIN_TODO_COUNT_EVENT = 'jplrc-admin-todo-count-change';

export type AdminTodoCountDetail = {
  count: number;
  source: 'fetch' | 'action';
};

export function parseAdminTodoCount(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const count = (value as { count?: unknown }).count;
  return typeof count === 'number' ? count : null;
}

export function broadcastAdminTodoCount(count: number) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AdminTodoCountDetail>(ADMIN_TODO_COUNT_EVENT, {
    detail: { count, source: 'action' },
  }));
}

/** Refresh the authoritative queue count after a successful admin write. */
export function refreshAdminTodoCount(signal?: AbortSignal): Promise<number | null> {
  return fetch('/api/admin/todo-count', { signal })
    .then((res) => (res.ok ? res.json() as Promise<unknown> : null))
    .then((data) => {
      const count = parseAdminTodoCount(data);
      if (count !== null) broadcastAdminTodoCount(count);
      return count;
    })
    .catch(() => null);
}

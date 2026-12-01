export type AdminRouteView = 'queue' | 'content' | 'people' | 'system';

export const ADMIN_VIEW_SLUG: Record<AdminRouteView, string> = {
  queue: 'todo',
  content: 'content',
  people: 'users',
  system: 'system',
};

/**
 * Bookmarkable system-config entries (ISSUE #609). The 系统 tab still owns both
 * blocks; these slugs are the URL handle for each one, so a saved link lands on
 * the translation config / lyrics sources instead of 待办.
 */
export type AdminSystemSection = 'translation' | 'lyrics-providers';

export const ADMIN_SYSTEM_SLUG: Record<AdminSystemSection, string> = {
  translation: 'translation',
  'lyrics-providers': 'lyrics-providers',
};

/** Where a system section sits on the 系统 page (the card it points at). */
export const ADMIN_SYSTEM_SECTION_TARGET: Record<AdminSystemSection, string> = {
  translation: 'admin-system-translation',
  'lyrics-providers': 'admin-system-lyrics-providers',
};

/** Path slugs that address a system section directly (lowercased on lookup). */
export const ADMIN_SYSTEM_PATH_ALIASES: Record<string, AdminSystemSection> = {
  translation: 'translation',
  'lyrics-providers': 'lyrics-providers',
  'lyrics-provider': 'lyrics-providers',
  'lyrics-sources': 'lyrics-providers',
};

export interface AdminRouteLocation {
  view: AdminRouteView;
  section: AdminSystemSection | null;
}

/**
 * Resolve an admin path into the tab it activates plus the system section it
 * should focus. Unknown paths still fall back to the 待办 tab.
 */
export function adminLocationFromPathname(pathname: string): AdminRouteLocation {
  const raw = pathname.split('/').filter(Boolean)[1] ?? '';
  let slug = raw;
  try {
    slug = decodeURIComponent(raw);
  } catch {
    // Malformed escapes keep the raw segment; it simply will not match.
  }
  const section = ADMIN_SYSTEM_PATH_ALIASES[slug.toLowerCase()];
  if (section) return { view: 'system', section };
  return { view: viewFromAdminPathname(pathname), section: null };
}

export function viewFromAdminPathname(pathname: string): AdminRouteView {
  const value = pathname.split('/').filter(Boolean)[1];
  if (value === 'content') return 'content';
  if (value === 'users' || value === 'people') return 'people';
  if (value === 'system') return 'system';
  return 'queue';
}

export function buildAdminUrl(
  view: AdminRouteView,
  params = new URLSearchParams(),
  section: AdminSystemSection | null = null,
): string {
  const query = params.toString();
  const slug = section && view === 'system' ? ADMIN_SYSTEM_SLUG[section] : ADMIN_VIEW_SLUG[view];
  return `/admin/${slug}${query ? `?${query}` : ''}`;
}

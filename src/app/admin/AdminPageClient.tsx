/* eslint-disable react-hooks/set-state-in-effect */

'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Loader2 } from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import Toast from '@/components/Toast';
import AdminTabs from '@/components/admin/AdminTabs';
import AdminUserList, { type UserRoleFilter, type UserStatusFilter } from '@/components/admin/AdminUserList';
import AdminSongList, { type SongOrder, type SongReviewFilter, type SongSort, type SongStatusFilter } from '@/components/admin/AdminSongList';
import AdminQueueList from '@/components/admin/AdminQueueList';
import AdminQueueDetail from '@/components/admin/AdminQueueDetail';
import AdminSystemPanel from '@/components/admin/AdminSystemPanel';
import SongPreviewDialog from '@/components/admin/SongPreviewDialog';
import BlockUserDialog from '@/components/admin/BlockUserDialog';
import {
  adminErrorMessage,
  type AdminPage,
  type AdminSong,
  type AdminUser,
  type AdminView,
} from '@/components/admin/admin-types';
import { useI18n } from '@/lib/i18n';
import { useAuthSession } from '@/lib/auth-session';
import { canBackfillPublicFurigana, hasAnnotatedReading } from '@/lib/public-furigana-backfill';
import {
  ADMIN_VIEW_SLUG,
  adminLocationFromPathname,
  buildAdminUrl,
  type AdminSystemSection,
} from '@/lib/admin-routing';
import { ADMIN_TODO_COUNT_EVENT, type AdminTodoCountDetail, parseAdminTodoCount, refreshAdminTodoCount } from '@/lib/admin-todo-count';

const PAGE_LIMIT = 25;

function songFiltersFromParams(searchParams: URLSearchParams) {
  return {
    q: searchParams.get('q') ?? '',
    status: (searchParams.get('status') ?? 'all') as SongStatusFilter,
    review: (searchParams.get('review') ?? 'all') as SongReviewFilter,
    sort: (searchParams.get('sort') ?? 'updated') as SongSort,
    order: (searchParams.get('order') ?? 'desc') as SongOrder,
  };
}

function userFiltersFromParams(searchParams: URLSearchParams) {
  return {
    q: searchParams.get('q') ?? '',
    role: (searchParams.get('role') ?? 'all') as UserRoleFilter,
    status: (searchParams.get('status') ?? 'all') as UserStatusFilter,
  };
}

export default function AdminPage() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const routePathname = usePathname();
  const routeSearchParams = useSearchParams();
  const [view, setActiveView] = useState<AdminView>(() => adminLocationFromPathname(routePathname).view);
  // Bookmarkable system block from the path (/admin/translation, ISSUE #609).
  // Route state, not panel state: it is derived from the URL, consumed once by
  // AdminSystemPanel, and dropped from the URL when the matching UI closes.
  const [systemSection, setSystemSection] = useState<AdminSystemSection | null>(
    () => adminLocationFromPathname(routePathname).section,
  );
  const [queryString, setQueryString] = useState(() => {
    const params = new URLSearchParams(routeSearchParams.toString());
    params.delete('view');
    return params.toString();
  });
  const searchParams = useMemo(() => new URLSearchParams(queryString), [queryString]);

  // View is local state; the path mirrors it without invoking App Router.
  // Query parameters are reserved for filters/pagination, never tab identity.
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Pending queue (view=queue) — the default entry.
  const [queueSongs, setQueueSongs] = useState<AdminSong[]>([]);
  const [queueTotal, setQueueTotal] = useState(0);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const queueLoaded = useRef(false);
  // Whether queueTotal already holds an authoritative queue-wide count (the
  // 待办 badge source). State, not a ref: the 内容 footer hint renders from it.
  const [queueTotalLoaded, setQueueTotalLoaded] = useState(false);

  // Content library (view=content).
  const songFilters = useMemo(() => songFiltersFromParams(searchParams), [searchParams]);
  const songCursor = searchParams.get('cursor');
  const [songs, setSongs] = useState<AdminSong[]>([]);
  const [songsTotal, setSongsTotal] = useState<number | undefined>(undefined);
  const [songsLoading, setSongsLoading] = useState(true);
  const [songsError, setSongsError] = useState(false);
  const [songHasNext, setSongHasNext] = useState(false);
  const [songHasPrev, setSongHasPrev] = useState(false);
  const [songNextCursor, setSongNextCursor] = useState<string | null>(null);
  const songPrevStack = useRef<string[]>([]);
  const loadedSongQuery = useRef<string | null>(null);
  const [backfillSongId, setBackfillSongId] = useState<string | null>(null);
  const backfillPending = useRef(false);

  // People (view=people).
  const userFilters = useMemo(() => userFiltersFromParams(searchParams), [searchParams]);
  const userCursor = searchParams.get('cursor');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersTotal, setUsersTotal] = useState<number | undefined>(undefined);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState(false);
  const [userHasNext, setUserHasNext] = useState(false);
  const [userHasPrev, setUserHasPrev] = useState(false);
  const [userNextCursor, setUserNextCursor] = useState<string | null>(null);
  const userPrevStack = useRef<string[]>([]);
  const loadedUserQuery = useRef<string | null>(null);
  const [systemVisited, setSystemVisited] = useState(view === 'system');

  // Dialogs / confirmations.
  const [deleteUserTarget, setDeleteUserTarget] = useState<AdminUser | null>(null);
  const [deleteSongTarget, setDeleteSongTarget] = useState<AdminSong | null>(null);
  const [blockUserTarget, setBlockUserTarget] = useState<AdminUser | null>(null);
  const [blockReason, setBlockReason] = useState('');
  const [previewSong, setPreviewSong] = useState<AdminSong | null>(null);
  const previewScrollPosition = useRef({ x: 0, y: 0 });

  const { session } = useAuthSession();
  const isAdmin = session?.user?.isAdmin === true;
  const currentUserId = session?.user?.email || '';

  const showToast = useCallback((type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 3000);
  }, []);

  const handleOpenPreview = useCallback((song: AdminSong) => {
    previewScrollPosition.current = { x: window.scrollX, y: window.scrollY };
    setPreviewSong(song);
  }, []);

  const handleClosePreview = useCallback(() => {
    const { x, y } = previewScrollPosition.current;
    setPreviewSong(null);
    requestAnimationFrame(() => window.scrollTo(x, y));
  }, []);

  // Opening the fixed dialog must not move the content list underneath it.
  // This defensive restore happens before paint; AdminTabs separately avoids
  // vertically scrolling the page when unrelated parent state changes.
  useLayoutEffect(() => {
    if (!previewSong) return;
    const { x, y } = previewScrollPosition.current;
    window.scrollTo(x, y);
  }, [previewSong]);

  // --- URL helpers -----------------------------------------------------------

  const updateAdminLocation = useCallback((
    nextView: AdminView,
    params: URLSearchParams,
    mode: 'push' | 'replace' = 'replace',
    section: AdminSystemSection | null = null,
  ) => {
    const query = params.toString();
    setActiveView(nextView);
    setQueryString(query);
    setSystemSection(nextView === 'system' ? section : null);
    const method = mode === 'push' ? 'pushState' : 'replaceState';
    window.history[method](window.history.state, '', buildAdminUrl(nextView, params, section));
  }, []);

  const setParam = useCallback((updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value === null || value === '') params.delete(key);
      else params.set(key, value);
    }
    updateAdminLocation(view, params);
  }, [searchParams, updateAdminLocation, view]);

  const setView = useCallback((next: AdminView) => {
    // Each tab owns its filter namespace; a tab switch starts at that tab's
    // canonical path and never invokes Next Router navigation.
    updateAdminLocation(next, new URLSearchParams(), 'push');
  }, [updateAdminLocation]);

  // A deep link has been consumed (its dialog closed): the canonical /admin/system
  // path takes over so the next refresh opens the 系统 tab, not the dialog again.
  const handleSystemSectionHandled = useCallback((section: AdminSystemSection) => {
    setSystemSection((current) => {
      if (current !== section) return current;
      const canonicalPath = `/admin/${ADMIN_VIEW_SLUG.system}`;
      if (window.location.pathname !== canonicalPath) {
        const params = new URLSearchParams(window.location.search);
        window.history.replaceState(window.history.state, '', buildAdminUrl('system', params));
      }
      return null;
    });
  }, []);

  useEffect(() => {
    const syncFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      params.delete('view');
      const location = adminLocationFromPathname(window.location.pathname);
      setActiveView(location.view);
      setSystemSection(location.section);
      setQueryString(params.toString());
    };
    window.addEventListener('popstate', syncFromLocation);
    return () => window.removeEventListener('popstate', syncFromLocation);
  }, []);

  useEffect(() => {
    const location = adminLocationFromPathname(routePathname);
    const canonicalPath = location.section
      ? buildAdminUrl(location.view, new URLSearchParams(), location.section).split('?')[0]!
      : `/admin/${ADMIN_VIEW_SLUG[location.view]}`;
    const params = new URLSearchParams(window.location.search);
    params.delete('view');
    setActiveView(location.view);
    setSystemSection(location.section);
    if (routePathname !== canonicalPath || window.location.search.includes('view=')) {
      window.history.replaceState(
        window.history.state,
        '',
        buildAdminUrl(location.view, params, location.section),
      );
    }
  }, [routePathname]);

  // --- Pending queue ---------------------------------------------------------

  const loadQueue = useCallback(async (silent = false) => {
    if (!silent) setQueueLoading(true);
    setQueueError(false);
    try {
      const res = await fetch(`/api/admin/songs?mode=queue&limit=${PAGE_LIMIT}&total=1`);
      if (!res.ok) throw new Error('queue_load_failed');
      const data = (await res.json()) as AdminPage<AdminSong>;
      setQueueSongs(data.items);
      queueLoaded.current = true;
      if (typeof data.total === 'number') {
        setQueueTotal(data.total);
        setQueueTotalLoaded(true);
      }
      if (data.items.length > 0) {
        setSelectedSongId((prev) => prev ?? data.items[0]!.id);
      }
    } catch {
      setQueueError(true);
    } finally {
      setQueueLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session === null) return;
    if (!isAdmin) {
      router.replace('/');
      return;
    }
    if (view === 'queue' && !queueLoaded.current) void loadQueue();
  }, [session, isAdmin, router, view, loadQueue]);

  useEffect(() => {
    if (view === 'system') setSystemVisited(true);
  }, [view]);

  const advanceQueue = useCallback((doneSong: AdminSong, opts?: { keep?: boolean }) => {
    if (opts?.keep) {
      // Undo-approve: the song returns to the queue — reload to refresh state.
      void loadQueue(true);
      return;
    }
    setQueueSongs((prev) => {
      const next = prev.filter((s) => s.id !== doneSong.id);
      if (next.length > 0) {
        setSelectedSongId((sel) => (sel === doneSong.id ? next[0]!.id : sel));
      } else {
        setSelectedSongId(null);
      }
      setQueueTotal((n) => Math.max(0, n - 1));
      return next;
    });
  }, [loadQueue]);

  const runSongAction = useCallback(async (song: AdminSong, action: string): Promise<boolean> => {
    try {
      const body: Record<string, string> = { action };
      // Undo-approve is a short-time reversal by the same admin right after an
      // approve (whose server write changed updated_at); carrying the old
      // optimistic lock would reject the legitimate undo with a false 409.
      if (action !== 'undo_approve') body.expected_updated_at = song.updated_at;
      const res = await fetch(`/api/admin/songs/${encodeURIComponent(song.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const updated = data as AdminSong;
        // Update the content list in place with the merged summary so quality
        // fields never disappear; the queue advances via advanceQueue().
        setSongs((prev) => prev.map((s) => (s.id === song.id ? { ...s, ...updated } : s)));
        // Approving/rejecting clears a pending item, so both the in-page 待办
        // badge and the topbar 管理 badge must follow the authoritative count.
        if (action === 'approve_public' || action === 'reject_public') {
          void refreshAdminTodoCount();
        }
        if (action === 'approve_public') showToast('success', t('admin.approved'));
        else if (action === 'reject_public') showToast('success', t('admin.rejected'));
        else if (action === 'undo_approve') showToast('success', t('admin.undone'));
        return true;
      }
      if (res.status === 409) {
        showToast('error', t('admin.staleResource'));
        return false;
      }
      const fallback = action === 'approve_public' ? t('admin.approveFailed') : action === 'reject_public' ? t('admin.rejectFailed') : t('admin.updateSongFailed');
      showToast('error', adminErrorMessage(t, (data as { error?: string }).error, fallback));
      return false;
    } catch {
      showToast('error', action === 'approve_public' ? t('admin.approveFailed') : action === 'reject_public' ? t('admin.rejectFailed') : t('admin.updateSongFailed'));
      return false;
    }
  }, [showToast, t]);

  // --- Content library -------------------------------------------------------

  // The content list owns one request; failures used to be "retried" with
  // router.refresh(), which changes none of the deps below (AdminPageClient is
  // rendered without props and session is reference-stable). Retry now re-runs
  // this loader directly, the same contract loadQueue/AdminSystemPanel use.
  const loadSongs = useCallback(async () => {
    const params = new URLSearchParams({
      mode: 'content',
      limit: String(PAGE_LIMIT),
      total: '1',
      sort: songFilters.sort,
      order: songFilters.order,
    });
    if (songFilters.q) params.set('q', songFilters.q);
    if (songFilters.status !== 'all') params.set('status', songFilters.status);
    if (songFilters.review !== 'all') params.set('review', songFilters.review);
    if (songCursor) params.set('cursor', songCursor);
    const requestKey = params.toString();

    setSongsLoading(true);
    setSongsError(false);
    try {
      const res = await fetch(`/api/admin/songs?${requestKey}`);
      if (!res.ok) throw new Error('songs_load_failed');
      const data = (await res.json()) as AdminPage<AdminSong>;
      loadedSongQuery.current = requestKey;
      setSongs(data.items);
      setSongsTotal(data.total);
      setSongNextCursor(data.next_cursor);
      setSongHasNext(!!data.next_cursor);
      const stack = searchParams.getAll('prev');
      songPrevStack.current = stack;
      setSongHasPrev(stack.length > 0);
    } catch {
      setSongsError(true);
    } finally {
      setSongsLoading(false);
    }
  }, [searchParams, songFilters, songCursor]);

  // The guard is only written on success, so a manual retry must clear it first
  // or the loader would short-circuit on the same (never-loaded) requestKey.
  const retrySongs = useCallback(() => {
    loadedSongQuery.current = null;
    void loadSongs();
  }, [loadSongs]);

  useEffect(() => {
    if (session === null || !isAdmin || view !== 'content') return;
    const params = new URLSearchParams({
      mode: 'content',
      limit: String(PAGE_LIMIT),
      total: '1',
      sort: songFilters.sort,
      order: songFilters.order,
    });
    if (songFilters.q) params.set('q', songFilters.q);
    if (songFilters.status !== 'all') params.set('status', songFilters.status);
    if (songFilters.review !== 'all') params.set('review', songFilters.review);
    if (songCursor) params.set('cursor', songCursor);
    // Skip a query that is already on screen; manual retry bypasses this.
    if (loadedSongQuery.current === params.toString()) return;
    void loadSongs();
  }, [session, isAdmin, view, songFilters, songCursor, loadSongs]);

  // The 内容 footer hint shares the 待办 badge's count (ISSUE #319). Reuse the
  // light COUNT endpoint when the queue was never loaded, so entering 内容
  // directly still shows the queue-wide number instead of a per-page guess.
  useEffect(() => {
    if (session === null || !isAdmin || view !== 'content') return;
    if (queueTotalLoaded) return;
    let cancelled = false;
    fetch('/api/admin/todo-count')
      .then((res) => (res.ok ? res.json() as Promise<unknown> : null))
      .then((data) => {
        if (cancelled) return;
        const count = parseAdminTodoCount(data);
        if (count === null) return;
        setQueueTotalLoaded(true);
        setQueueTotal(count);
      })
      .catch(() => { /* keep the per-page fallback */ });
    return () => { cancelled = true; };
  }, [session, isAdmin, view, queueTotalLoaded]);

  // An action may be issued from 内容 while the queue is not mounted. Keep this
  // page's badge in step with the topbar without adding a caller-facing prop.
  useEffect(() => {
    if (session === null || !isAdmin) return;
    const onAdminCount = (event: Event) => {
      const count = (event as CustomEvent<AdminTodoCountDetail>).detail.count;
      setQueueTotalLoaded(true);
      setQueueTotal(count);
    };
    window.addEventListener(ADMIN_TODO_COUNT_EVENT, onAdminCount);
    return () => window.removeEventListener(ADMIN_TODO_COUNT_EVENT, onAdminCount);
  }, [session, isAdmin]);

  const applySongFilters = useCallback((updates: Record<string, string | null>) => {
    setParam({ ...updates, cursor: null, prev: null });
  }, [setParam]);

  // Debounce free-text search so each keystroke doesn't fire a server round trip.
  const songSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleSongSearch = useCallback((q: string) => {
    if (songSearchTimer.current) clearTimeout(songSearchTimer.current);
    songSearchTimer.current = setTimeout(() => applySongFilters({ q: q || null }), 300);
  }, [applySongFilters]);

  const songNext = useCallback(() => {
    if (!songNextCursor) return;
    const next = songNextCursor;
    // Record the current page's position ('' = page 1) so Previous works.
    const stack = [...songPrevStack.current, songCursor ?? ''];
    const params = new URLSearchParams(searchParams.toString());
    params.set('cursor', next);
    params.delete('prev');
    stack.forEach((c) => params.append('prev', c));
    updateAdminLocation(view, params);
  }, [songNextCursor, songCursor, searchParams, updateAdminLocation, view]);

  const songPrev = useCallback(() => {
    const stack = [...songPrevStack.current];
    const prevCursor = stack.pop();
    if (!prevCursor) return;
    const params = new URLSearchParams(searchParams.toString());
    if (prevCursor) params.set('cursor', prevCursor);
    else params.delete('cursor');
    params.delete('prev');
    stack.forEach((c) => params.append('prev', c));
    updateAdminLocation(view, params);
  }, [searchParams, updateAdminLocation, view]);

  // --- People ----------------------------------------------------------------

  // People list: same loader/retry contract as loadSongs.
  const loadUsers = useCallback(async () => {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT), total: '1' });
    if (userFilters.q) params.set('q', userFilters.q);
    if (userFilters.role !== 'all') params.set('role', userFilters.role);
    if (userFilters.status !== 'all') params.set('status', userFilters.status);
    if (userCursor) params.set('cursor', userCursor);
    const requestKey = params.toString();

    setUsersLoading(true);
    setUsersError(false);
    try {
      const res = await fetch(`/api/admin/users?${requestKey}`);
      if (!res.ok) throw new Error('users_load_failed');
      const data = (await res.json()) as AdminPage<AdminUser>;
      loadedUserQuery.current = requestKey;
      setUsers(data.items);
      setUsersTotal(data.total);
      setUserNextCursor(data.next_cursor);
      setUserHasNext(!!data.next_cursor);
      const stack = searchParams.getAll('prev');
      userPrevStack.current = stack;
      setUserHasPrev(stack.length > 0);
    } catch {
      setUsersError(true);
    } finally {
      setUsersLoading(false);
    }
  }, [searchParams, userFilters, userCursor]);

  const retryUsers = useCallback(() => {
    loadedUserQuery.current = null;
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    if (session === null || !isAdmin || view !== 'people') return;
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT), total: '1' });
    if (userFilters.q) params.set('q', userFilters.q);
    if (userFilters.role !== 'all') params.set('role', userFilters.role);
    if (userFilters.status !== 'all') params.set('status', userFilters.status);
    if (userCursor) params.set('cursor', userCursor);
    // Skip a query that is already on screen; manual retry bypasses this.
    if (loadedUserQuery.current === params.toString()) return;
    void loadUsers();
  }, [session, isAdmin, view, userFilters, userCursor, loadUsers]);

  const applyUserFilters = useCallback((updates: Record<string, string | null>) => {
    setParam({ ...updates, cursor: null, prev: null });
  }, [setParam]);

  const userSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleUserSearch = useCallback((q: string) => {
    if (userSearchTimer.current) clearTimeout(userSearchTimer.current);
    userSearchTimer.current = setTimeout(() => applyUserFilters({ q: q || null }), 300);
  }, [applyUserFilters]);

  const userNext = useCallback(() => {
    if (!userNextCursor) return;
    const cursor = userNextCursor;
    // Record the current page's position ('' = page 1) so Previous works.
    const stack = [...userPrevStack.current, userCursor ?? ''];
    const params = new URLSearchParams(searchParams.toString());
    params.set('cursor', cursor);
    params.delete('prev');
    stack.forEach((c) => params.append('prev', c));
    updateAdminLocation(view, params);
  }, [userNextCursor, userCursor, searchParams, updateAdminLocation, view]);

  const userPrev = useCallback(() => {
    const stack = [...userPrevStack.current];
    const prevCursor = stack.pop();
    if (!prevCursor) return;
    const params = new URLSearchParams(searchParams.toString());
    if (prevCursor) params.set('cursor', prevCursor);
    else params.delete('cursor');
    params.delete('prev');
    stack.forEach((c) => params.append('prev', c));
    updateAdminLocation(view, params);
  }, [searchParams, updateAdminLocation, view]);

  // --- User actions ----------------------------------------------------------

  const runUserAction = useCallback(async (user: AdminUser, action: string, reason = ''): Promise<boolean> => {
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason, expected_updated_at: user.updated_at }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const updated = data as AdminUser;
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, ...updated } : u)));
        return true;
      }
      if (res.status === 409) {
        showToast('error', t('admin.staleResource'));
        return false;
      }
      showToast('error', adminErrorMessage(t, (data as { error?: string }).error, t('admin.updateUserFailed')));
      return false;
    } catch {
      showToast('error', t('admin.updateUserFailed'));
      return false;
    }
  }, [showToast, t]);

  const handlePromote = useCallback(async (user: AdminUser) => {
    const ok = await runUserAction(user, 'promote');
    if (ok) showToast('success', t('admin.promoted'));
  }, [runUserAction, showToast, t]);

  const handleDemote = useCallback(async (user: AdminUser) => {
    if (user.id === currentUserId) return;
    const ok = await runUserAction(user, 'demote');
    if (ok) showToast('success', t('admin.demoted'));
  }, [runUserAction, currentUserId, showToast, t]);

  const handleBlockUser = useCallback(async () => {
    if (!blockUserTarget) return;
    if (blockUserTarget.id === currentUserId) return;
    const ok = await runUserAction(blockUserTarget, blockUserTarget.is_blocked === 1 ? 'unblock' : 'block', blockUserTarget.is_blocked === 1 ? '' : blockReason);
    if (ok) showToast('success', blockUserTarget.is_blocked === 1 ? t('admin.unblocked') : t('admin.blocked'));
    setBlockUserTarget(null);
    setBlockReason('');
  }, [blockUserTarget, blockReason, currentUserId, runUserAction, showToast, t]);

  const handleDeleteUser = useCallback(async () => {
    if (!deleteUserTarget) return;
    if (deleteUserTarget.id === currentUserId) return;
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(deleteUserTarget.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setUsers((prev) => prev.filter((u) => u.id !== deleteUserTarget.id));
        showToast('success', t('admin.userDeleted'));
      } else {
        const err = await res.json().catch(() => ({}));
        showToast('error', adminErrorMessage(t, (err as { error?: string }).error, t('admin.deleteUserFailed')));
      }
    } catch {
      showToast('error', t('admin.deleteUserFailed'));
    }
    setDeleteUserTarget(null);
  }, [deleteUserTarget, currentUserId, showToast, t]);

  // --- Song actions (content view) ------------------------------------------

  const handleBackfillFurigana = useCallback(async (song: AdminSong) => {
    if (backfillPending.current || !song.can_backfill_furigana) return;
    backfillPending.current = true;
    setBackfillSongId(song.id);
    const url = `/api/songs/${encodeURIComponent(song.id)}`;
    const stale = () => showToast('error', t('admin.staleResource'));
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (response.status === 404) { stale(); return; }
      if (!response.ok) throw new Error('furigana_source_unavailable');
      const fresh = await response.json();
      const raw = fresh.lyrics_raw;
      if (fresh.updated_at !== song.updated_at || typeof raw !== 'string' || !canBackfillPublicFurigana({
        isPublic: fresh.is_public, readingScheme: fresh.reading_scheme,
        readingSchemeConfirmed: fresh.reading_scheme_confirmed,
        lyricsFurigana: fresh.lyrics_furigana, lyricsRaw: raw,
      })) { stale(); return; }
      const { convertLyricsReading } = await import('@/lib/lyrics-reading');
      const lines = await convertLyricsReading(raw, 'ja-kana');
      if (!hasAnnotatedReading(lines)) throw new Error('missing_furigana');
      const saved = await fetch(`${url}/furigana`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          public_backfill: true, reading_scheme: 'ja-kana', source_lyrics: raw, lyrics_furigana: lines,
          expected_updated_at: song.updated_at,
        }),
      });
      if (saved.status === 409 || saved.status === 404) { stale(); return; }
      if (!saved.ok) throw new Error('furigana_save_failed');
      const { updated_at } = await saved.json();
      setSongs((prev) => prev.map((row) => row.id === song.id && row.updated_at === song.updated_at ? {
        ...row, has_furigana: true, can_backfill_furigana: false,
        updated_at: typeof updated_at === 'string' ? updated_at : row.updated_at,
      } : row));
      showToast('success', t('admin.backfillFuriganaSaved'));
    } catch {
      showToast('error', t('admin.backfillFuriganaFailed'));
    } finally {
      backfillPending.current = false;
      setBackfillSongId(null);
    }
  }, [showToast, t]);

  const handlePublish = useCallback(async (song: AdminSong) => {
    const ok = await runSongAction(song, 'publish');
    if (ok) showToast('success', t('admin.published'));
  }, [runSongAction, showToast, t]);

  const handleUnpublish = useCallback(async (song: AdminSong) => {
    const ok = await runSongAction(song, 'unpublish');
    if (ok) showToast('success', t('admin.unpublished'));
  }, [runSongAction, showToast, t]);

  const handleDeleteSong = useCallback(async () => {
    if (!deleteSongTarget) return;
    try {
      const res = await fetch(`/api/admin/songs/${encodeURIComponent(deleteSongTarget.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setSongs((prev) => prev.filter((s) => s.id !== deleteSongTarget.id));
        void refreshAdminTodoCount();
        showToast('success', t('admin.songDeleted'));
      } else {
        const err = await res.json().catch(() => ({}));
        showToast('error', adminErrorMessage(t, (err as { error?: string }).error, t('admin.deleteSongFailed')));
      }
    } catch {
      showToast('error', t('admin.deleteSongFailed'));
    }
    setDeleteSongTarget(null);
  }, [deleteSongTarget, showToast, t]);

  if (!isAdmin) return null;

  const selectedSong = queueSongs.find((s) => s.id === selectedSongId) ?? queueSongs[0] ?? null;

  return (
    <div className="fade-in">
      {/* Header */}
      <div className="mb-6">
        <Link href="/" className="inline-flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors mb-3">
          <ArrowLeft className="h-3.5 w-3.5" />
          {t('admin.backToHome')}
        </Link>
        <h1 className="text-lg font-semibold tracking-tight">{t('admin.title')}</h1>
      </div>

      <AdminTabs view={view} onViewChange={setView} pendingCount={queueTotal} />

      {/* Queue: list-detail workflow */}
      {view === 'queue' && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <div className="lg:max-h-[calc(100vh-12rem)] lg:overflow-y-auto pr-1">
            {queueLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-[var(--muted-foreground)]" />
              </div>
            ) : queueError ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <p className="text-sm text-[var(--destructive)]">{t('admin.queueLoadFailed')}</p>
                <button
                  type="button"
                  onClick={() => void loadQueue()}
                  className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors"
                >
                  {t('admin.retry')}
                </button>
              </div>
            ) : (
              <AdminQueueList
                songs={queueSongs}
                locale={locale}
                selectedId={selectedSongId}
                onSelect={(s) => setSelectedSongId(s.id)}
              />
            )}
          </div>
          <div>
            {selectedSong ? (
              <AdminQueueDetail
                key={selectedSong.id}
                song={selectedSong}
                locale={locale}
                onDone={advanceQueue}
                onApprove={(s) => runSongAction(s, 'approve_public')}
                onReject={(s) => runSongAction(s, 'reject_public')}
                onUndoApprove={(s) => runSongAction(s, 'undo_approve')}
              />
            ) : null}
          </div>
        </div>
      )}

      {/* Content library */}
      {view === 'content' && (
        songsLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--muted-foreground)]" />
          </div>
        ) : songsError ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <p className="text-sm text-[var(--destructive)]">{t('admin.songsLoadFailed')}</p>
            <button
              type="button"
              onClick={retrySongs}
              className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors"
            >
              {t('admin.retry')}
            </button>
          </div>
        ) : (
          <AdminSongList
            songs={songs}
            total={songsTotal}
            pendingTotal={queueTotalLoaded ? queueTotal : undefined}
            q={songFilters.q}
            status={songFilters.status}
            review={songFilters.review}
            sort={songFilters.sort}
            order={songFilters.order}
            hasNext={songHasNext}
            hasPrev={songHasPrev}
            onQChange={handleSongSearch}
            onStatusChange={(s) => applySongFilters({ status: s === 'all' ? null : s })}
            onReviewChange={(r) => applySongFilters({ review: r === 'all' ? null : r })}
            onSortChange={(s) => applySongFilters({ sort: s })}
            onOrderChange={(o) => applySongFilters({ order: o })}
            onNext={songNext}
            onPrev={songPrev}
            onPreview={handleOpenPreview}
            onPublish={handlePublish}
            onUnpublish={handleUnpublish}
            onBackfillFurigana={handleBackfillFurigana}
            backfillSongId={backfillSongId}
            onDelete={setDeleteSongTarget}
            locale={locale}
          />
        )
      )}

      {/* People */}
      {view === 'people' && (
        usersLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--muted-foreground)]" />
          </div>
        ) : usersError ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <p className="text-sm text-[var(--destructive)]">{t('admin.usersLoadFailed')}</p>
            <button
              type="button"
              onClick={retryUsers}
              className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors"
            >
              {t('admin.retry')}
            </button>
          </div>
        ) : (
          <AdminUserList
            users={users}
            total={usersTotal}
            q={userFilters.q}
            role={userFilters.role}
            status={userFilters.status}
            hasNext={userHasNext}
            hasPrev={userHasPrev}
            onQChange={handleUserSearch}
            onRoleChange={(r) => applyUserFilters({ role: r === 'all' ? null : r })}
            onStatusChange={(s) => applyUserFilters({ status: s === 'all' ? null : s })}
            onNext={userNext}
            onPrev={userPrev}
            currentUserId={currentUserId}
            locale={locale}
            onPromote={(u) => void handlePromote(u)}
            onDemote={(u) => void handleDemote(u)}
            onBlock={(u) => { setBlockUserTarget(u); setBlockReason(''); }}
            onUnblock={(u) => void runUserAction(u, 'unblock').then((ok) => { if (ok) showToast('success', t('admin.unblocked')); })}
            onDelete={setDeleteUserTarget}
          />
        )
      )}

      {/* System stays mounted after its first visit, so switching tabs preserves
          loaded status and an open configuration dialog without another request. */}
      {(view === 'system' || systemVisited) && (
        <div hidden={view !== 'system'}>
          <AdminSystemPanel openSection={systemSection} onSectionHandled={handleSystemSectionHandled} />
        </div>
      )}


      {/* Delete User Confirmation */}
      <ConfirmDialog
        open={!!deleteUserTarget}
        title={t('admin.confirmDeleteUser')}
        body={deleteUserTarget
          ? `${deleteUserTarget.display_name || deleteUserTarget.id}\n${t('admin.deleteUserImpact', {
              songs: String(deleteUserTarget.song_count ?? 0),
              favorites: String(deleteUserTarget.favorite_count ?? 0),
              collections: String(deleteUserTarget.collection_count ?? 0),
            })}`
          : undefined}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={handleDeleteUser}
        onCancel={() => setDeleteUserTarget(null)}
      />

      {/* Delete Song Confirmation */}
      <ConfirmDialog
        open={!!deleteSongTarget}
        title={t('admin.confirmDeleteSong')}
        body={deleteSongTarget?.title}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={handleDeleteSong}
        onCancel={() => setDeleteSongTarget(null)}
      />

      {/* Song content preview */}
      <SongPreviewDialog
        song={previewSong}
        locale={locale}
        onClose={handleClosePreview}
      />

      {/* Block/Unblock User Dialog */}
      <BlockUserDialog
        target={blockUserTarget}
        reason={blockReason}
        onReasonChange={setBlockReason}
        onConfirm={handleBlockUser}
        onCancel={() => setBlockUserTarget(null)}
      />

      {toast && <Toast type={toast.type} message={toast.msg} />}
    </div>
  );
}
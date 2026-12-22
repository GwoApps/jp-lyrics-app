/**
 * Maps the restore endpoint's `error` codes to i18n keys (ISSUE #702), so a
 * refused preview/restore says "backup is too large" instead of the generic
 * "invalid backup file or options".
 *
 * Client-safe by design: a static table only, so the admin panel and its
 * tests share it without pulling the restore planner into the browser bundle.
 * Unknown codes resolve to `null` and the caller keeps its own fallback.
 */

/** Every code `POST /api/admin/import` can answer with, keyed to its copy. */
export const LIBRARY_RESTORE_ERROR_KEYS: Record<string, string> = {
  // Same copy the picker shows, so both paths name the same limit.
  backup_too_large: 'admin.restoreFileTooLarge',
  backup_d1_cover_limit: 'admin.restoreD1CoverLimit',
  backup_has_no_covers: 'admin.restoreBackupHasNoCovers',
  backup_has_no_songs: 'admin.restoreBackupHasNoSongs',
  backup_required: 'admin.restoreBackupRequired',
  invalid_backup_json: 'admin.restoreInvalidBackupJson',
  unsupported_backup_format: 'admin.restoreUnsupportedBackupFormat',
  unsupported_backup_version: 'admin.restoreUnsupportedBackupVersion',
  duplicate_song_id: 'admin.restoreDuplicateSongId',
  invalid_song: 'admin.restoreInvalidSong',
  invalid_song_ids: 'admin.restoreInvalidSongIds',
  invalid_mode: 'admin.restoreInvalidMode',
  // Transport-level refusals: the body never reached the planner.
  forbidden: 'apiErrors.forbidden',
  invalid_origin: 'admin.restoreInvalidOrigin',
  invalid_fields: 'admin.restoreInvalidFields',
  invalid_action: 'admin.restoreInvalidAction',
  invalid_json: 'admin.restoreInvalidBackupJson',
};

/** Resolve an error code to its i18n key, or `null` for an unknown code. */
export function libraryRestoreErrorKey(code: string | undefined): string | null {
  return code && Object.hasOwn(LIBRARY_RESTORE_ERROR_KEYS, code)
    ? LIBRARY_RESTORE_ERROR_KEYS[code]!
    : null;
}

/**
 * Localized message for a failed preview/restore: the server's `error` code
 * when it is one we know, otherwise the caller's fallback key.
 */
export function backupRestoreErrorMsg(
  t: (key: string) => string,
  body: unknown,
  fallbackKey: string,
): string {
  const code = typeof body === 'object' && body !== null
    ? (body as { error?: unknown }).error
    : undefined;
  return t(libraryRestoreErrorKey(typeof code === 'string' ? code : undefined) ?? fallbackKey);
}

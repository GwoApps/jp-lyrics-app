/**
 * Size limit for a full-library backup, shared by the restore UI and the
 * import endpoint so the picker and the server never disagree (ISSUE #702).
 *
 * Client-safe on purpose: `library-import.ts` pulls in the whole restore
 * planner, so the panel reads the limit from this tiny module instead.
 */

/** Backups larger than this are refused before reading on the client. */
export const LIBRARY_BACKUP_MAX_BYTES = 50 * 1024 * 1024;

/** The same limit in MB, for the copy that mentions it. */
export const LIBRARY_BACKUP_MAX_MB = LIBRARY_BACKUP_MAX_BYTES / (1024 * 1024);

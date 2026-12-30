/** Server-only runtime switch. Song visibility is still checked on every read. */
export function guestPracticeEnabled() {
  return ['1', 'true'].includes(process.env.ALLOW_GUEST_PRACTICE?.trim().toLowerCase() ?? '');
}

/**
 * Module intent: single authoritative UUID v4 generator for local, non-sync
 * identifiers (threads, tasks, task runs). Cursor-safe sync IDs are ULIDs and
 * live in `utils/syncIds.ts`; the two schemes are not interchangeable.
 */

export function generateUuidV4(): string {
  // eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/*
  Author: Runor Ewhro
  description: returns a Durable Object to an earlier time with cloudflare's point-in-time recovery, which covers 30 days
               and does not run in local dev.
*/

// a time, or the bookmark an earlier restore returned for undoing it
export type RestoreTarget = { at: number } | { bookmark: string }

interface RestoreStorage {
  getBookmarkForTime(at: number): Promise<string>
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>
}

// sets the object to restore when it next starts; returns the bookmark that undoes it. the restore runs once the caller
// restarts the object (abort)
export async function restoreObject(storage: RestoreStorage, target: RestoreTarget): Promise<{ undo: string }> {
  const to = 'bookmark' in target ? target.bookmark : await storage.getBookmarkForTime(target.at)
  return { undo: await storage.onNextSessionRestoreBookmark(to) }
}

/*
  Author: Runor Ewhro
  description: json in this browser's localStorage: a blocked or failed read returns the fallback, and after a failed
               write the value lasts as long as the page.
*/

export function readLocal<T>(key: string, fallback: T): T {
  try { return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback } catch { return fallback }
}

// writes the value, or removes the key for null
export function writeLocal(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch { /* storage unavailable */ }
}

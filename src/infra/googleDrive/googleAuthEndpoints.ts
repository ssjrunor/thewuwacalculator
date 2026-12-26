/*
  Author: Runor Ewhro
  description: resolves the worker-backed oauth endpoint paths used by browser
               google drive auth helpers.
*/

export function getGglAuthNd(path: 'exchange-code' | 'refresh-token' | 'account/google/drive'): string {
  return `/api/${path}`
}

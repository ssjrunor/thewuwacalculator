/*
  Author: Runor Ewhro
  description: stores card images in the private CARDS bucket under their sha-256, so two links to one image share an
               object.
*/

export async function storeCardImage(bucket: R2Bucket, key: string, bytes: Uint8Array<ArrayBuffer>,
  contentType: string): Promise<void> {
  if (await bucket.head(key)) return
  await bucket.put(key, bytes, { httpMetadata: { contentType } })
}

export async function loadCardImage(bucket: R2Bucket, key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const object = await bucket.get(key)
  return object ? new Uint8Array(await object.arrayBuffer()) : null
}

export async function messagingKey(userId, publicKey, privateKey) {
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error('Encrypted messaging requires HTTPS and browser storage.');
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('blogdex-messaging', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', privateKey ? 'readwrite' : 'readonly');
      const store = tx.objectStore('keys');
      const key = [userId, publicKey];
      const request = privateKey ? store.put(privateKey, key) : store.get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

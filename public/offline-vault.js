(function (root) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const iterations = 600000;

  async function transact(mode, operation, indexedDatabase = root.indexedDB) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDatabase.open('wenura-trusted-device-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('vaults');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('vaults', mode);
        const request = operation(transaction.objectStore('vaults'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error || new Error('Trusted-device storage was interrupted.'));
      });
    } finally {
      db.close();
    }
  }

  const read = scope => transact('readonly', store => store.get(scope));
  const remove = scope => transact('readwrite', store => store.delete(scope));

  async function deriveKey(passphrase, salt) {
    const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  function cipherSettings(scope, iv) {
    return { name: 'AES-GCM', iv, additionalData: encoder.encode('wenura-v1:' + scope) };
  }

  async function open(scope, owner, passphrase, create = false) {
    if (!root.navigator.locks) throw new Error('Offline access needs a browser that supports Web Locks.');
    if (create && passphrase.length < 12) throw new Error('Use an offline passphrase of at least 12 characters.');
    let release;
    const holding = new Promise(resolve => { release = resolve; });
    return new Promise((resolve, reject) => {
      root.navigator.locks.request('wenura-vault:' + scope, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Close the other Wenura tab that has offline access unlocked.');
        const saved = await read(scope);
        if (create && saved) throw new Error('Unlock the existing offline workspace or sign out to remove it.');
        if (!create && !saved) throw new Error('Offline access has not been set up on this device.');
        const salt = saved?.salt || crypto.getRandomValues(new Uint8Array(16));
        const key = await deriveKey(passphrase, salt);
        let data = { owner, records: [], queue: [] };
        if (saved) {
          try {
            const clear = await crypto.subtle.decrypt(cipherSettings(scope, saved.iv), key, saved.encrypted);
            data = JSON.parse(decoder.decode(clear));
          } catch {
            throw new Error('Could not unlock the offline workspace. Check your offline passphrase.');
          }
          if (owner && data.owner !== owner) throw new Error('This offline workspace belongs to a different account.');
        }
        const write = async value => {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const encrypted = await crypto.subtle.encrypt(cipherSettings(scope, iv), key, encoder.encode(JSON.stringify(value)));
          await transact('readwrite', store => store.put({ salt, iv, encrypted }, scope));
        };
        if (create) await write(data);
        resolve({ data, write, remove: () => remove(scope), release });
        await holding;
      }).catch(reject);
    });
  }

  async function forget(scope) {
    if (!root.navigator.locks) throw new Error('Close other Wenura tabs before removing offline data.');
    await root.navigator.locks.request('wenura-vault:' + scope, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('Close the other Wenura tab that has offline access unlocked.');
      await remove(scope);
    });
  }

  async function encodeFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  }

  function decodeFile(base64, type) {
    return new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))], { type });
  }

  root.WenuraVault = { read, open, forget, encodeFile, decodeFile };
})(globalThis);

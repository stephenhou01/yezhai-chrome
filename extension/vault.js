const encoder = new TextEncoder();
const decoder = new TextDecoder();
let database;

function openDB() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('yezhaiv1', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('private');
      request.result.createObjectStore('clips', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function query(name, mode, perform) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const request = perform(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const getHeader = () => query('private', 'readonly', s => s.get('header'));
export const allRows = () => query('clips', 'readonly', s => s.getAll());

export function replaceIfCurrent(old, next) {
  return query('clips', 'readwrite', store => {
    const request = store.get(next.id);
    request.onsuccess = () => {
      if (request.result?.box.iv === old?.box.iv) store.put(next);
    };
  });
}

export function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}
function bytes(s) {
  const binary = atob(s);
  const result = new Uint8Array(binary.length);
  for (let i = 0; i < result.length; i++) result[i] = binary.charCodeAt(i);
  return result;
}

async function derive(master, salt) {
  if (typeof salt !== 'string' || salt.length !== 24 || bytes(salt).length !== 16) throw Error('收藏库格式不正确。');
  return crypto.subtle.deriveKey({ name:'PBKDF2', hash:'SHA-256', salt:bytes(salt), iterations:600000 }, master,
    { name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
}

export async function encrypt(key, label, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name:'AES-GCM', iv, additionalData:encoder.encode('yez-v1:' + label) }, key, encoder.encode(JSON.stringify(data)));
  return { v:1, iv:base64(iv), ct:base64(new Uint8Array(ciphertext)) };
}

export async function decrypt(key, label, box) {
  if (box?.v !== 1 || box.iv?.length !== 16 || typeof box.ct !== 'string') throw Error('加密数据格式不正确。');
  const plain = await crypto.subtle.decrypt({ name:'AES-GCM', iv:bytes(box.iv), additionalData:encoder.encode('yez-v1:' + label) }, key, bytes(box.ct));
  return JSON.parse(decoder.decode(plain));
}

export async function unlock(password, create) {
  const master = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  const header = await getHeader();
  if (!header && (!create || password.length < 10)) throw Error('请设置至少 10 位的主密码。');
  const salt = header ? header.salt : base64(crypto.getRandomValues(new Uint8Array(16)));
  const key = await derive(master, salt);
  if (header) {
    try { await decrypt(key, 'check', header.check); }
    catch { throw Error('主密码不正确或本地密钥校验失败。'); }
  } else {
    const check = await encrypt(key, 'check', '页摘');
    await query('private', 'readwrite', s => s.add({salt, check}, 'header'));
  }
  let remote;
  return {
    key,
    async cloudKey(marker) {
      if (marker.salt === salt) return key;
      if (remote?.salt !== marker.salt) remote = { salt:marker.salt, key:await derive(master, marker.salt) };
      return remote.key;
    },
    async read(name) {
      const box = await query('private', 'readonly', s => s.get(name));
      return box ? decrypt(key, name, box) : null;
    },
    async write(name, value) {
      const box = await encrypt(key, name, value);
      return query('private', 'readwrite', s => s.put(box, name));
    },
    async save(id, clip) {
      const box = await encrypt(key, id, clip);
      return query('clips', 'readwrite', s => s.put({id, box}));
    },
    async restore(clips) {
      const rows = [];
      for (const clip of clips) {
        // New IDs keep restored copies independent of Dropbox deletion records.
        const id = crypto.randomUUID();
        rows.push({id, box:await encrypt(key, id, clip)});
      }
      await query('clips', 'readwrite', store => {
        for (const row of rows) store.add(row);
      });
    },
    async clips() {
      const clips = [];
      for (const row of await allRows()) {
        const clip = await decrypt(key, row.id, row.box);
        if (!clip.deleted) clips.push({ ...clip, id:row.id });
      }
      return clips.sort((a,b) => b.time-a.time);
    }
  };
}

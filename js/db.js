// IndexedDB 存储封装（单库 all-tracker，对象仓库 patients、settings；含完整 onerror/onabort 与跨表原子恢复）
import { DB_NAME, DB_VERSION } from './constants.js';

let dbPromise = null;

export function requestPersistentStorage() {
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
    navigator.storage.persist().catch(() => {});
  }
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('patients')) {
        db.createObjectStore('patients', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('打开本地数据库失败'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('数据库升级被阻塞，请关闭其他标签页后重试'));
    };
  });
  return dbPromise;
}

function bindTxError(tx, reject) {
  tx.onerror = () => reject(tx.error || new Error('数据库操作失败'));
  tx.onabort = () => reject(tx.error || new Error('数据库事务已中止（可能存储空间不足）'));
}

export async function getAllPatients() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('patients', 'readonly');
    bindTxError(tx, reject);
    const req = tx.objectStore('patients').getAll();
    req.onsuccess = () => resolve(req.result || []);
  });
}

export async function getPatient(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('patients', 'readonly');
    bindTxError(tx, reject);
    const req = tx.objectStore('patients').get(id);
    req.onsuccess = () => resolve(req.result || null);
  });
}

export async function putPatient(patient) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('patients', 'readwrite');
    bindTxError(tx, reject);
    tx.objectStore('patients').put(patient);
    tx.oncomplete = () => resolve(patient);
  });
}

export async function replaceAllPatients(patients) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('patients', 'readwrite');
    bindTxError(tx, reject);
    const store = tx.objectStore('patients');
    store.clear();
    for (const p of patients) {
      store.put(p);
    }
    tx.oncomplete = () => resolve(patients.length);
  });
}

/**
 * 同一事务内原子恢复 patients 与 settings.protocolOverrides，任一步失败自动回滚不破坏原数据
 */
export async function restoreAllDataAtomically(patients, protocolOverrides) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['patients', 'settings'], 'readwrite');
    bindTxError(tx, reject);
    const pStore = tx.objectStore('patients');
    pStore.clear();
    for (const p of patients) {
      pStore.put(p);
    }
    if (protocolOverrides !== undefined) {
      const sStore = tx.objectStore('settings');
      if (protocolOverrides && typeof protocolOverrides === 'object' && Object.keys(protocolOverrides).length > 0) {
        sStore.put(protocolOverrides, 'protocolOverrides');
      } else {
        sStore.delete('protocolOverrides');
      }
    }
    tx.oncomplete = () => resolve(patients.length);
  });
}

export async function deletePatient(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('patients', 'readwrite');
    bindTxError(tx, reject);
    tx.objectStore('patients').delete(id);
    tx.oncomplete = () => resolve();
  });
}

export async function getSetting(key, fallback = null) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    bindTxError(tx, reject);
    const req = tx.objectStore('settings').get(key);
    req.onsuccess = () => resolve(req.result !== undefined ? req.result : fallback);
  });
}

export async function setSetting(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    bindTxError(tx, reject);
    tx.objectStore('settings').put(value, key);
    tx.oncomplete = () => resolve(value);
  });
}

export async function deleteSetting(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    bindTxError(tx, reject);
    tx.objectStore('settings').delete(key);
    tx.oncomplete = () => resolve();
  });
}

export async function clearAllAppData() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['patients', 'settings'], 'readwrite');
    bindTxError(tx, reject);
    tx.objectStore('patients').clear();
    const sStore = tx.objectStore('settings');
    sStore.delete('protocolOverrides');
    sStore.delete('lastBackupAt');
    tx.oncomplete = () => resolve();
  });
}

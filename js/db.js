// IndexedDB 存储封装 + 三套化疗方案并行加载与 v1–v4 → v5 幂等无损迁移入口（v5.0）
import {
  DB_NAME,
  DB_VERSION,
  PROTOCOL_VERSION,
  DEFAULT_PROTOCOL_ID,
  IHR_PROTOCOL_ID,
  PROTOCOL_REGISTRY,
  ALL_STANDARD_LAB_KEYS,
  V1_STAGE_MIGRATION_MAP,
  TODO_CATEGORIES,
  genId,
  nowISO
} from './constants.js';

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

/**
 * 并行加载三套化疗方案 JSON（protocol.json / protocol-lr.json / protocol-t.json），构建 rawProtocolsMap
 */
export async function loadAllRawProtocols() {
  const entries = await Promise.all(
    PROTOCOL_REGISTRY.map(async (meta) => {
      try {
        const res = await fetch(meta.url);
        if (!res.ok) {
          if (meta.id === IHR_PROTOCOL_ID) {
            throw new Error(`无法加载主方案配置 (${res.status})`);
          }
          return [meta.id, null];
        }
        const json = await res.json();
        return [json.id || meta.id, { ...meta, ...json }];
      } catch (err) {
        if (meta.id === IHR_PROTOCOL_ID) throw err;
        return [meta.id, null];
      }
    })
  );

  const map = {};
  for (const [id, proto] of entries) {
    if (proto) map[id] = proto;
  }
  return map;
}

export function emptyV5ProtocolOverrides() {
  return { protocolVersion: PROTOCOL_VERSION, byProtocol: {} };
}

export function isValidV5ProtocolOverrides(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    obj.protocolVersion === PROTOCOL_VERSION &&
    obj.byProtocol &&
    typeof obj.byProtocol === 'object' &&
    !Array.isArray(obj.byProtocol)
  );
}

/**
 * v5.0 settings.protocolOverrides 按 protocolId 分桶迁移（docs/02 §4）
 * 兼容旧版 v2–v4 扁平 { protocolVersion: 2|3|4, stages: {...} } → 自动迁入 'cccg-ihr-ball-2025-v1.2' 桶
 */
export function migrateProtocolOverridesToV5(savedOverrides) {
  const empty = emptyV5ProtocolOverrides();
  if (!savedOverrides || typeof savedOverrides !== 'object' || Array.isArray(savedOverrides)) {
    return { overrides: empty, migrated: false, discardedV1: false };
  }

  // 已是 v5 分桶格式
  if (isValidV5ProtocolOverrides(savedOverrides)) {
    return { overrides: savedOverrides, migrated: false, discardedV1: false };
  }

  // 旧 v2/v3/v4 扁平 stages 覆盖
  if (
    (savedOverrides.protocolVersion === 2 || savedOverrides.protocolVersion === 3 || savedOverrides.protocolVersion === 4) &&
    savedOverrides.stages &&
    typeof savedOverrides.stages === 'object'
  ) {
    const hasStages = Object.keys(savedOverrides.stages).length > 0;
    return {
      overrides: {
        protocolVersion: PROTOCOL_VERSION,
        byProtocol: hasStages ? { [IHR_PROTOCOL_ID]: { stages: { ...savedOverrides.stages } } } : {}
      },
      migrated: true,
      discardedV1: false
    };
  }

  const hadKeys = Object.keys(savedOverrides).length > 0;
  return { overrides: empty, migrated: hadKeys, discardedV1: hadKeys };
}

/**
 * 补齐单条患者记录的 v5 新增字段（幂等，配合 derive.js 中的 migratePatientToV4 完成 v1–v4 → v5 全链路无损升级）
 */
export function ensurePatientV5Fields(patient) {
  if (!patient || typeof patient !== 'object') return { patient, migrated: false };
  let migrated = false;
  const next = { ...patient };

  if (!next.protocolId || typeof next.protocolId !== 'string') {
    next.protocolId = DEFAULT_PROTOCOL_ID;
    migrated = true;
  }
  if (next.phone === undefined || next.phone === null) {
    next.phone = '';
    migrated = true;
  } else if (typeof next.phone !== 'string') {
    next.phone = String(next.phone);
    migrated = true;
  }

  const defOpts = { tSubtype: null, tNonEtpD46Branch: null, lrMaint2Mode: 'standard' };
  if (!next.protocolOptions || typeof next.protocolOptions !== 'object' || Array.isArray(next.protocolOptions)) {
    next.protocolOptions = defOpts;
    migrated = true;
  } else if (
    next.protocolOptions.tSubtype === undefined ||
    next.protocolOptions.tNonEtpD46Branch === undefined ||
    !next.protocolOptions.lrMaint2Mode
  ) {
    next.protocolOptions = {
      ...next.protocolOptions,
      tSubtype: next.protocolOptions.tSubtype ?? null,
      tNonEtpD46Branch: next.protocolOptions.tNonEtpD46Branch ?? null,
      lrMaint2Mode: next.protocolOptions.lrMaint2Mode || 'standard'
    };
    migrated = true;
  }

  if (!Array.isArray(next.protocolTransitions)) {
    next.protocolTransitions = [];
    migrated = true;
  }

  if (Array.isArray(next.stageHistory)) {
    let shChanged = false;
    const nextSh = next.stageHistory.map((sh) => {
      if (!sh || typeof sh !== 'object') return sh;
      let copy = sh;
      if (V1_STAGE_MIGRATION_MAP[copy.stageId]) {
        copy = { ...copy, stageId: V1_STAGE_MIGRATION_MAP[copy.stageId] };
        shChanged = true;
      }
      if (!Array.isArray(copy.stageNotes)) {
        const legacy = typeof copy.stageNote === 'string' ? copy.stageNote.trim() : '';
        copy = {
          ...copy,
          stageNotes: legacy ? [{ id: genId('sn'), date: copy.startDate || '', text: legacy, updatedAt: next.updatedAt || nowISO() }] : []
        };
        delete copy.stageNote;
        shChanged = true;
      }
      return copy;
    });
    if (shChanged) {
      next.stageHistory = nextSh;
      migrated = true;
    }
  }

  if (Array.isArray(next.todos)) {
    let tdChanged = false;
    const nextTd = next.todos.map((td) => {
      if (!td || typeof td !== 'object' || (td.category && TODO_CATEGORIES[td.category])) return td;
      tdChanged = true;
      return { ...td, category: 'check' };
    });
    if (tdChanged) {
      next.todos = nextTd;
      migrated = true;
    }
  }

  if (Array.isArray(next.labs)) {
    let labChanged = false;
    const nextLabs = next.labs.map((lab) => {
      if (!lab || typeof lab !== 'object') return lab;
      let needsPatch = !Array.isArray(lab.customItems);
      if (!needsPatch) {
        for (const k of ALL_STANDARD_LAB_KEYS) {
          if (lab[k] === undefined) {
            needsPatch = true;
            break;
          }
        }
      }
      if (!needsPatch) return lab;
      labChanged = true;
      const patched = { ...lab };
      for (const k of ALL_STANDARD_LAB_KEYS) {
        if (patched[k] === undefined) patched[k] = null;
      }
      if (!Array.isArray(patched.customItems)) patched.customItems = [];
      return patched;
    });
    if (labChanged) {
      next.labs = nextLabs;
      migrated = true;
    }
  }

  return { patient: migrated ? next : patient, migrated };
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
      const hasBuckets = protocolOverrides &&
        typeof protocolOverrides === 'object' &&
        protocolOverrides.byProtocol &&
        Object.keys(protocolOverrides.byProtocol).length > 0;
      if (hasBuckets) {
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

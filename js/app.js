// 应用主入口与状态路由控制器（v5.0 三方案全量临床升级版：支持 I/HR B-ALL + 低危 B-ALL + T-ALL 顶部切换栏、v1–v4→v5 无损自动迁移、14天备份红点与 SW 新版提示）
import {
  PROTOCOL_VERSION,
  PROTOCOL_REGISTRY,
  PROTOCOL_META_BY_ID,
  DEFAULT_PROTOCOL_ID,
  nowISO
} from './constants.js';
import {
  requestPersistentStorage,
  loadAllRawProtocols,
  emptyV5ProtocolOverrides,
  isValidV5ProtocolOverrides,
  migrateProtocolOverridesToV5,
  getAllPatients,
  putPatient,
  replaceAllPatients,
  restoreAllDataAtomically,
  deletePatient,
  getSetting,
  setSetting,
  deleteSetting,
  clearAllAppData
} from './db.js';
import {
  mergeAllProtocols,
  derivePatient,
  todayStr,
  migratePatientToV5,
  checkBackupStatus
} from './derive.js';
import { esc, confirmDialog, showToast } from './ui.js';
import { openNewPatientModal } from './views/patient-form.js';
import { openProtocolQuickRefModal } from './views/protocol-ref.js';
import { renderHomeView } from './views/home.js';
import { renderDetailView } from './views/detail.js';
import { renderPatientChemoView } from './views/patient-chemo.js';
import { renderPatientComplicationsView } from './views/patient-complications.js';
import { renderPatientProfileView } from './views/patient-profile.js';
import { renderCalendarView } from './views/calendar.js';
import { renderPatientsView } from './views/patients.js';
import { renderSettingsView } from './views/settings.js';

const SUBPAGE_TITLES = {
  chemo: '化疗临床执行矩阵',
  complications: '并发症与相关治疗',
  profile: '基本资料与全部记录'
};

const state = {
  rawProtocols: {},
  protocols: {},
  activeProtocolId: DEFAULT_PROTOCOL_ID,
  protocolOverrides: emptyV5ProtocolOverrides(),
  patients: [],
  derivedPatients: [],
  lastComputedDate: '',
  lastBackupAt: null,
  backupStatus: { needReminder: false, neverBackedUp: false, daysSince: 0, lastDate: null },
  theme: 'system',
  activeTab: 'home',
  detailPatientId: null,
  detailSubpage: null,
  swWaitingWorker: null,
  swUpdateAvailable: false,
  uiState: {
    homeFilter: 'inpatient',
    expandHomeReminders: false,
    patientsSeg: 'inpatient',
    patientsQuery: '',
    listProtocolFilter: 'all',
    collapsedSections: {}
  }
};

function applyThemeToDOM(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

function hasAnyCustomOverrides(v5Overrides) {
  if (!isValidV5ProtocolOverrides(v5Overrides)) return false;
  for (const bucket of Object.values(v5Overrides.byProtocol || {})) {
    if (bucket?.stages && Object.keys(bucket.stages).length > 0) {
      return true;
    }
  }
  return false;
}

function recomputeDerived() {
  if (!state.rawProtocols || Object.keys(state.rawProtocols).length === 0) return;
  state.protocols = mergeAllProtocols(state.rawProtocols, state.protocolOverrides);
  if (!state.protocols[state.activeProtocolId]) {
    state.activeProtocolId = DEFAULT_PROTOCOL_ID;
  }
  const today = todayStr();
  state.lastComputedDate = today;
  state.derivedPatients = state.patients.map((p) => derivePatient(p, state.protocols, today));
  state.backupStatus = checkBackupStatus(state.patients.length, state.lastBackupAt, today);
}

function buildProtocolSwitcherBarHTML() {
  const isListFilterTab = state.activeTab === 'patients' || state.activeTab === 'calendar';
  const activeCountByProto = {};
  let totalActive = 0;
  for (const reg of PROTOCOL_REGISTRY) {
    activeCountByProto[reg.id] = 0;
  }
  for (const dp of state.derivedPatients) {
    if (dp.status !== 'archived') {
      activeCountByProto[dp.protocolId] = (activeCountByProto[dp.protocolId] || 0) + 1;
      totalActive += 1;
    }
  }

  const pills = [];
  if (isListFilterTab) {
    const curFilter = state.uiState.listProtocolFilter || 'all';
    pills.push(`
      <button type="button" class="proto-pill ${curFilter === 'all' ? 'active' : ''}" data-list-proto="all">
        <span>全部</span>
        <span class="proto-pill-cnt">${totalActive}</span>
      </button>
    `);
    for (const reg of PROTOCOL_REGISTRY) {
      const proto = state.protocols[reg.id];
      const label = proto?.tabLabel || reg.tabLabel;
      const cnt = activeCountByProto[reg.id] || 0;
      const isAct = curFilter === reg.id;
      pills.push(`
        <button type="button" class="proto-pill ${isAct ? 'active' : ''}" data-list-proto="${esc(reg.id)}" data-accent="${esc(reg.key)}">
          <span class="proto-dot" style="background:${esc(proto?.accentColor || reg.accentColor)}"></span>
          <span>${esc(label)}</span>
          <span class="proto-pill-cnt">${cnt}</span>
        </button>
      `);
    }
  } else {
    for (const reg of PROTOCOL_REGISTRY) {
      const proto = state.protocols[reg.id];
      const label = proto?.tabLabel || reg.tabLabel;
      const cnt = activeCountByProto[reg.id] || 0;
      const isAct = state.activeProtocolId === reg.id;
      pills.push(`
        <button type="button" class="proto-pill ${isAct ? 'active' : ''}" data-switch-proto="${esc(reg.id)}" data-accent="${esc(reg.key)}">
          <span class="proto-dot" style="background:${esc(proto?.accentColor || reg.accentColor)}"></span>
          <span>${esc(label)}</span>
          <span class="proto-pill-cnt">${cnt}</span>
        </button>
      `);
    }
  }

  return `
    <div class="proto-switch-wrap">
      <div class="proto-switch-bar" role="tablist" aria-label="治疗方案切换">
        ${pills.join('')}
      </div>
    </div>
  `;
}

function renderHeader(ctx) {
  const headerEl = document.getElementById('app-header');
  const tabbarEl = document.getElementById('app-tabbar');
  const backupDotEl = document.getElementById('settings-backup-dot');

  if (backupDotEl) {
    backupDotEl.style.display = state.backupStatus?.needReminder ? 'block' : 'none';
  }

  const swBannerHTML = ctx.swUpdateAvailable
    ? `<div style="max-width:560px;margin:6px auto 0"><button type="button" class="sw-update-bar" id="global-sw-refresh-btn" style="margin-bottom:0">有新版本，点击刷新</button></div>`
    : '';

  if (state.detailPatientId && state.detailSubpage) {
    tabbarEl?.classList.add('hidden');
    const dp = state.derivedPatients.find((x) => x.id === state.detailPatientId);
    const subTitle = SUBPAGE_TITLES[state.detailSubpage] || '患者子页';
    headerEl.innerHTML = `
      <div class="nav-inner">
        <div class="nav-side">
          <button type="button" class="nav-btn" id="nav-sub-back-btn">‹ 治疗主页</button>
        </div>
        <h1 class="nav-title">${esc(subTitle)}</h1>
        <div class="nav-side right">
          <button type="button" class="nav-btn" id="nav-quick-ref-btn" style="font-size:13.5px;font-weight:600">方案速查</button>
        </div>
      </div>
      ${swBannerHTML}
    `;
    headerEl.querySelector('#nav-sub-back-btn')?.addEventListener('click', () => ctx.closePatientSubpage());
    headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => ctx.openQuickRef(dp?.protocolId));
    headerEl.querySelector('#global-sw-refresh-btn')?.addEventListener('click', () => ctx.applySwUpdate());
    return;
  }

  if (state.detailPatientId) {
    tabbarEl?.classList.add('hidden');
    const dp = state.derivedPatients.find((x) => x.id === state.detailPatientId);
    const title = dp ? `${dp.patient.initials} · 治疗主页` : '患者治疗主页';
    headerEl.innerHTML = `
      <div class="nav-inner">
        <div class="nav-side">
          <button type="button" class="nav-btn" id="nav-back-btn">‹ 返回</button>
        </div>
        <h1 class="nav-title">${esc(title)}</h1>
        <div class="nav-side right">
          <button type="button" class="nav-btn" id="nav-quick-ref-btn" style="font-size:13.5px;font-weight:600">方案速查</button>
        </div>
      </div>
      ${swBannerHTML}
    `;
    headerEl.querySelector('#nav-back-btn')?.addEventListener('click', () => ctx.goBack());
    headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => ctx.openQuickRef(dp?.protocolId));
    headerEl.querySelector('#global-sw-refresh-btn')?.addEventListener('click', () => ctx.applySwUpdate());
    return;
  }

  tabbarEl?.classList.remove('hidden');
  const activeProto = state.protocols[state.activeProtocolId];
  const titles = {
    home: activeProto?.name || 'CCCG-ALL-2025',
    calendar: '随访与治疗日历',
    patients: '患者查房与随访',
    settings: '设置与数据'
  };

  const showNewBtn = state.activeTab === 'home' || state.activeTab === 'patients';
  const protoBarHTML = buildProtocolSwitcherBarHTML();

  headerEl.innerHTML = `
    <div class="nav-inner">
      <div class="nav-side">
        <button type="button" class="nav-btn" id="nav-quick-ref-btn" style="font-size:13.5px;font-weight:600">方案速查</button>
      </div>
      <h1 class="nav-title">${esc(titles[state.activeTab] || 'ALL追踪')}</h1>
      <div class="nav-side right">
        ${showNewBtn ? `<button type="button" class="nav-btn" id="nav-new-patient-btn" style="font-weight:650">+ 新建</button>` : ''}
      </div>
    </div>
    ${protoBarHTML}
    ${swBannerHTML}
  `;
  headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => {
    const presetPid = (state.activeTab === 'patients' || state.activeTab === 'calendar') && state.uiState.listProtocolFilter !== 'all'
      ? state.uiState.listProtocolFilter
      : state.activeProtocolId;
    ctx.openQuickRef(presetPid);
  });
  headerEl.querySelector('#nav-new-patient-btn')?.addEventListener('click', () => {
    const presetPid = state.activeTab === 'patients' && state.uiState.listProtocolFilter !== 'all'
      ? state.uiState.listProtocolFilter
      : state.activeProtocolId;
    ctx.openNewPatient(presetPid);
  });
  headerEl.querySelector('#global-sw-refresh-btn')?.addEventListener('click', () => ctx.applySwUpdate());

  headerEl.querySelectorAll('[data-switch-proto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-switch-proto');
      if (pid) ctx.setActiveProtocol(pid);
    });
  });

  headerEl.querySelectorAll('[data-list-proto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-list-proto');
      if (val) ctx.setListProtocolFilter(val);
    });
  });

  document.querySelectorAll('#app-tabbar .tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === state.activeTab);
  });
}

function createContext() {
  return {
    get rawProtocols() { return state.rawProtocols; },
    get protocols() { return state.protocols; },
    get activeProtocolId() { return state.activeProtocolId; },
    get rawProtocol() { return state.rawProtocols[state.activeProtocolId] || state.rawProtocols[DEFAULT_PROTOCOL_ID] || null; },
    get protocolOverrides() { return state.protocolOverrides; },
    get protocol() { return state.protocols[state.activeProtocolId] || state.protocols[DEFAULT_PROTOCOL_ID] || null; },
    get derivedPatients() { return state.derivedPatients; },
    get backupStatus() { return state.backupStatus; },
    get uiState() { return state.uiState; },
    get theme() { return state.theme; },
    get swUpdateAvailable() { return state.swUpdateAvailable; },

    rerender() {
      renderApp();
    },

    async setActiveProtocol(protocolId) {
      if (!PROTOCOL_META_BY_ID[protocolId] || !state.protocols[protocolId]) return;
      state.activeProtocolId = protocolId;
      try {
        await setSetting('activeProtocolId', protocolId);
      } catch (_) {}
      renderApp();
    },

    setListProtocolFilter(filterVal) {
      state.uiState.listProtocolFilter = filterVal || 'all';
      if (filterVal && filterVal !== 'all' && PROTOCOL_META_BY_ID[filterVal] && state.protocols[filterVal]) {
        state.activeProtocolId = filterVal;
        setSetting('activeProtocolId', filterVal).catch(() => {});
      }
      renderApp();
    },

    openPatient(patientId) {
      state.detailPatientId = patientId;
      state.detailSubpage = null;
      state.uiState.chemoSel = null;
      window.scrollTo(0, 0);
      renderApp();
    },

    openPatientSubpage(subpage) {
      state.detailSubpage = subpage;
      window.scrollTo(0, 0);
      renderApp();
    },

    closePatientSubpage() {
      state.detailSubpage = null;
      window.scrollTo(0, 0);
      renderApp();
    },

    goBack() {
      state.detailPatientId = null;
      state.detailSubpage = null;
      renderApp();
    },

    openNewPatient(presetProtocolId = null) {
      openNewPatientModal(this, presetProtocolId || state.activeProtocolId);
    },

    openQuickRef(presetProtocolId = null) {
      const targetPid = (presetProtocolId && state.protocols[presetProtocolId])
        ? presetProtocolId
        : state.activeProtocolId;
      openProtocolQuickRefModal(state.protocols[targetPid], state.protocols, targetPid);
    },

    applySwUpdate() {
      if (state.swWaitingWorker) {
        state.swWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
      } else {
        window.location.reload();
      }
    },

    async markBackupExported() {
      try {
        const iso = nowISO();
        await setSetting('lastBackupAt', iso);
        state.lastBackupAt = iso;
        recomputeDerived();
        renderApp();
      } catch (_) {}
    },

    async savePatient(updatedPatient) {
      try {
        await putPatient(updatedPatient);
        const idx = state.patients.findIndex((p) => p.id === updatedPatient.id);
        if (idx !== -1) state.patients[idx] = updatedPatient;
        else state.patients.push(updatedPatient);
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`保存失败：${err?.message || '本地存储写入异常'}`, 3200);
        return false;
      }
    },

    async removePatient(patientId) {
      try {
        await deletePatient(patientId);
        state.patients = state.patients.filter((p) => p.id !== patientId);
        recomputeDerived();
        return true;
      } catch (err) {
        showToast(`删除失败：${err?.message || '本地存储异常'}`, 3200);
        return false;
      }
    },

    async loadDemoData() {
      if (state.patients.length > 0) {
        const ok = await confirmDialog({
          title: '载入三方案演示数据？',
          message: `将载入 100 例虚构演示患者（涵盖中高危 B-ALL、低危 B-ALL 及升级转入、T-ALL），会覆盖当前本地保存的 ${state.patients.length} 位患者数据。建议先备份个人数据。`,
          confirmText: '覆盖载入',
          cancelText: '取消'
        });
        if (!ok) return;
      }
      try {
        const res = await fetch('./data/demo-patients.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawList = await res.json();
        const demoList = (rawList || []).map((p) => migratePatientToV5(p, state.rawProtocols).patient);
        await replaceAllPatients(demoList);
        state.patients = demoList;
        state.uiState.homeFilter = 'inpatient';
        state.uiState.patientsSeg = 'inpatient';
        state.uiState.listProtocolFilter = 'all';
        state.detailPatientId = null;
        state.detailSubpage = null;
        recomputeDerived();
        renderApp();
        showToast(`已载入 ${demoList.length} 例三方案演示数据`);
      } catch (err) {
        showToast(`载入演示数据失败：${err?.message || ''}`);
      }
    },

    async saveStageOverride(stageId, overrideObj, protocolId = state.activeProtocolId) {
      try {
        const base = isValidV5ProtocolOverrides(state.protocolOverrides)
          ? state.protocolOverrides
          : emptyV5ProtocolOverrides();
        const nextByProto = {};
        for (const reg of PROTOCOL_REGISTRY) {
          nextByProto[reg.id] = {
            stages: { ...(base.byProtocol?.[reg.id]?.stages || {}) }
          };
        }
        if (!nextByProto[protocolId]) {
          nextByProto[protocolId] = { stages: {} };
        }
        nextByProto[protocolId].stages[stageId] = overrideObj;
        const nextOverrides = {
          protocolVersion: PROTOCOL_VERSION,
          byProtocol: nextByProto
        };
        await setSetting('protocolOverrides', nextOverrides);
        state.protocolOverrides = nextOverrides;
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`保存参数失败：${err?.message || ''}`);
        return false;
      }
    },

    async resetSingleStageOverride(stageId, protocolId = state.activeProtocolId) {
      try {
        const base = isValidV5ProtocolOverrides(state.protocolOverrides)
          ? state.protocolOverrides
          : emptyV5ProtocolOverrides();
        const nextByProto = {};
        for (const reg of PROTOCOL_REGISTRY) {
          nextByProto[reg.id] = {
            stages: { ...(base.byProtocol?.[reg.id]?.stages || {}) }
          };
        }
        if (nextByProto[protocolId]?.stages) {
          delete nextByProto[protocolId].stages[stageId];
        }
        const nextOverrides = {
          protocolVersion: PROTOCOL_VERSION,
          byProtocol: nextByProto
        };
        if (!hasAnyCustomOverrides(nextOverrides)) {
          await deleteSetting('protocolOverrides');
          state.protocolOverrides = emptyV5ProtocolOverrides();
        } else {
          await setSetting('protocolOverrides', nextOverrides);
          state.protocolOverrides = nextOverrides;
        }
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`重置参数失败：${err?.message || ''}`);
        return false;
      }
    },

    async resetProtocolOverrides(targetProtocolId = state.activeProtocolId) {
      try {
        if (!targetProtocolId || targetProtocolId === 'all') {
          await deleteSetting('protocolOverrides');
          state.protocolOverrides = emptyV5ProtocolOverrides();
        } else {
          const base = isValidV5ProtocolOverrides(state.protocolOverrides)
            ? state.protocolOverrides
            : emptyV5ProtocolOverrides();
          const nextByProto = {};
          for (const reg of PROTOCOL_REGISTRY) {
            nextByProto[reg.id] = {
              stages: reg.id === targetProtocolId ? {} : { ...(base.byProtocol?.[reg.id]?.stages || {}) }
            };
          }
          const nextOverrides = {
            protocolVersion: PROTOCOL_VERSION,
            byProtocol: nextByProto
          };
          if (!hasAnyCustomOverrides(nextOverrides)) {
            await deleteSetting('protocolOverrides');
            state.protocolOverrides = emptyV5ProtocolOverrides();
          } else {
            await setSetting('protocolOverrides', nextOverrides);
            state.protocolOverrides = nextOverrides;
          }
        }
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`恢复默认失败：${err?.message || ''}`);
        return false;
      }
    },

    async setTheme(nextTheme) {
      try {
        state.theme = nextTheme;
        applyThemeToDOM(nextTheme);
        await setSetting('theme', nextTheme);
        renderApp();
      } catch (_) {
        showToast('外观设置保存失败');
      }
    },

    async buildBackupPayload() {
      return {
        app: 'all-tracker',
        version: PROTOCOL_VERSION,
        exportedAt: nowISO(),
        protocolOverrides: isValidV5ProtocolOverrides(state.protocolOverrides)
          ? state.protocolOverrides
          : emptyV5ProtocolOverrides(),
        patients: state.patients
      };
    },

    async restoreBackupPayload({ patients, protocolOverrides }) {
      try {
        const normalizedOverrides = protocolOverrides && hasAnyCustomOverrides(protocolOverrides)
          ? protocolOverrides
          : null;
        const dbOverridesArg = protocolOverrides === undefined
          ? undefined
          : normalizedOverrides;
        await restoreAllDataAtomically(patients, dbOverridesArg);
        state.patients = patients;
        if (protocolOverrides !== undefined) {
          state.protocolOverrides = normalizedOverrides || emptyV5ProtocolOverrides();
        }
        state.detailPatientId = null;
        state.detailSubpage = null;
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`恢复备份失败（原数据未改动）：${err?.message || ''}`, 3600);
        return false;
      }
    },

    async clearAll() {
      try {
        await clearAllAppData();
        state.patients = [];
        state.protocolOverrides = emptyV5ProtocolOverrides();
        state.lastBackupAt = null;
        state.detailPatientId = null;
        state.detailSubpage = null;
        recomputeDerived();
        renderApp();
        return true;
      } catch (err) {
        showToast(`清空失败：${err?.message || ''}`);
        return false;
      }
    }
  };
}

function renderApp() {
  const ctx = createContext();
  renderHeader(ctx);
  const mainEl = document.getElementById('app-main');
  if (!mainEl) return;

  if (state.detailPatientId) {
    const dp = state.derivedPatients.find((x) => x.id === state.detailPatientId) || null;
    if (dp && state.detailSubpage === 'chemo') {
      renderPatientChemoView(mainEl, dp, ctx);
      return;
    }
    if (dp && state.detailSubpage === 'complications') {
      renderPatientComplicationsView(mainEl, dp, ctx);
      return;
    }
    if (dp && state.detailSubpage === 'profile') {
      renderPatientProfileView(mainEl, dp, ctx);
      return;
    }
    renderDetailView(mainEl, dp, ctx);
    return;
  }

  switch (state.activeTab) {
    case 'calendar':
      renderCalendarView(mainEl, ctx);
      break;
    case 'patients':
      renderPatientsView(mainEl, ctx);
      break;
    case 'settings':
      renderSettingsView(mainEl, ctx);
      break;
    case 'home':
    default:
      renderHomeView(mainEl, ctx);
      break;
  }
}

function bindTabBar() {
  document.querySelectorAll('#app-tabbar .tab-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      if (!tab) return;
      state.activeTab = tab;
      state.detailPatientId = null;
      state.detailSubpage = null;
      window.scrollTo(0, 0);
      renderApp();
    });
  });
}

function bindDayRolloverRefresh() {
  const checkRollover = () => {
    if (document.visibilityState === 'hidden') return;
    if (Object.keys(state.rawProtocols).length > 0 && todayStr() !== state.lastComputedDate) {
      recomputeDerived();
      renderApp();
    }
  };
  document.addEventListener('visibilitychange', checkRollover);
  window.addEventListener('focus', checkRollover);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    return;
  }

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    if (state.swUpdateAvailable) {
      refreshing = true;
      window.location.reload();
    }
  });

  const notifyUpdate = (worker) => {
    if (!worker) return;
    const alreadyShown = state.swUpdateAvailable;
    state.swWaitingWorker = worker;
    state.swUpdateAvailable = true;
    renderApp();
    if (!alreadyShown) {
      showToast('有新版本，点击顶栏横幅即可刷新', 3500);
    }
  };

  const checkWaitingAndProbeUpdate = (reg) => {
    if (reg.waiting) {
      notifyUpdate(reg.waiting);
    }
    reg.update()
      .then(() => {
        if (reg.waiting) notifyUpdate(reg.waiting);
      })
      .catch(() => {});
  };

  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      if (reg.waiting) {
        notifyUpdate(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            notifyUpdate(reg.waiting || newWorker);
          }
        });
      });

      checkWaitingAndProbeUpdate(reg);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkWaitingAndProbeUpdate(reg);
        }
      });
    })
    .catch(() => {});
}

async function bootstrap() {
  requestPersistentStorage();
  bindTabBar();
  bindDayRolloverRefresh();

  try {
    const [rawProtocols, savedPatients, savedOverrides, savedTheme, savedLastBackupAt, savedActiveProtoId] = await Promise.all([
      loadAllRawProtocols(),
      getAllPatients(),
      getSetting('protocolOverrides', null),
      getSetting('theme', 'system'),
      getSetting('lastBackupAt', null),
      getSetting('activeProtocolId', DEFAULT_PROTOCOL_ID)
    ]);

    state.rawProtocols = rawProtocols;
    state.activeProtocolId = (savedActiveProtoId && PROTOCOL_META_BY_ID[savedActiveProtoId] && rawProtocols[savedActiveProtoId])
      ? savedActiveProtoId
      : DEFAULT_PROTOCOL_ID;

    // v1/v2/v3/v4 → v5 protocolOverrides 无损自动分桶迁移
    const ovMigration = migrateProtocolOverridesToV5(savedOverrides);
    state.protocolOverrides = ovMigration.overrides;
    if (ovMigration.discardedV1) {
      await deleteSetting('protocolOverrides').catch(() => {});
    } else if (ovMigration.migrated) {
      await setSetting('protocolOverrides', ovMigration.overrides).catch(() => {});
    }

    // v1/v2/v3/v4 → v5 患者无损自动迁移（保留既有全部历史，自动绑定 I/HR 方案并补齐 v5 化验/手机/转方案字段）
    let anyPatientMigrated = false;
    const migratedPatients = (savedPatients || []).map((p) => {
      const res = migratePatientToV5(p, state.rawProtocols);
      if (res.migrated) anyPatientMigrated = true;
      return res.patient;
    });
    if (anyPatientMigrated) {
      await replaceAllPatients(migratedPatients).catch(() => {});
    }
    state.patients = migratedPatients;
    state.theme = savedTheme || 'system';
    state.lastBackupAt = savedLastBackupAt || null;

    applyThemeToDOM(state.theme);
    recomputeDerived();
    renderApp();
    if (anyPatientMigrated) {
      showToast('已无损升级至 CCCG-2025 v5.0 三方案临床工作台');
    }
    registerServiceWorker();
  } catch (err) {
    const mainEl = document.getElementById('app-main');
    if (mainEl) {
      mainEl.innerHTML = `
        <div class="empty-card">
          <div class="empty-title">应用初始化失败</div>
          <div class="empty-desc">${esc(err.message || String(err))}</div>
        </div>
      `;
    }
  }
}

bootstrap();

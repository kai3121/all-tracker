// 应用主入口与状态路由控制器（v4.0 临床查房深度升级版：含 v1/v2/v3→v4 无损自动迁移、14天备份红点、治疗主页+三子页路由、跨午夜自动重算与 SW 新版提示）
import { PROTOCOL_VERSION, nowISO } from './constants.js';
import {
  requestPersistentStorage,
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
  mergeProtocol,
  derivePatient,
  todayStr,
  migratePatientToV4,
  migrateProtocolOverridesToV4,
  isValidCompatibleProtocolOverrides,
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

function emptyProtocolOverrides() {
  return { protocolVersion: PROTOCOL_VERSION, stages: {} };
}

const SUBPAGE_TITLES = {
  chemo: '化疗临床执行矩阵',
  complications: '并发症与相关治疗',
  profile: '基本资料与全部记录'
};

const state = {
  rawProtocol: null,
  protocolOverrides: emptyProtocolOverrides(),
  protocol: null,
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

function recomputeDerived() {
  if (!state.rawProtocol) return;
  state.protocol = mergeProtocol(state.rawProtocol, state.protocolOverrides);
  const today = todayStr();
  state.lastComputedDate = today;
  state.derivedPatients = state.patients.map((p) => derivePatient(p, state.protocol, today));
  state.backupStatus = checkBackupStatus(state.patients.length, state.lastBackupAt, today);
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
    headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => ctx.openQuickRef());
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
    headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => ctx.openQuickRef());
    headerEl.querySelector('#global-sw-refresh-btn')?.addEventListener('click', () => ctx.applySwUpdate());
    return;
  }

  tabbarEl?.classList.remove('hidden');
  const titles = {
    home: state.protocol?.name || 'CCCG-I/HR-B-ALL-2025',
    calendar: '随访与治疗日历',
    patients: '患者查房与随访',
    settings: '设置与数据'
  };

  const showNewBtn = state.activeTab === 'home' || state.activeTab === 'patients';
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
    ${swBannerHTML}
  `;
  headerEl.querySelector('#nav-quick-ref-btn')?.addEventListener('click', () => ctx.openQuickRef());
  headerEl.querySelector('#nav-new-patient-btn')?.addEventListener('click', () => ctx.openNewPatient());
  headerEl.querySelector('#global-sw-refresh-btn')?.addEventListener('click', () => ctx.applySwUpdate());

  document.querySelectorAll('#app-tabbar .tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === state.activeTab);
  });
}

function createContext() {
  return {
    get rawProtocol() { return state.rawProtocol; },
    get protocolOverrides() { return state.protocolOverrides; },
    get protocol() { return state.protocol; },
    get derivedPatients() { return state.derivedPatients; },
    get backupStatus() { return state.backupStatus; },
    get uiState() { return state.uiState; },
    get theme() { return state.theme; },
    get swUpdateAvailable() { return state.swUpdateAvailable; },

    rerender() {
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

    openNewPatient() {
      openNewPatientModal(this);
    },

    openQuickRef() {
      openProtocolQuickRefModal(state.protocol);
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
          title: '载入演示数据？',
          message: `将载入 100 例虚构演示患者，会覆盖当前本地保存的 ${state.patients.length} 位患者数据。建议先备份个人数据。`,
          confirmText: '覆盖载入',
          cancelText: '取消'
        });
        if (!ok) return;
      }
      try {
        const res = await fetch('./data/demo-patients.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawList = await res.json();
        const demoList = (rawList || []).map((p) => migratePatientToV4(p, state.rawProtocol).patient);
        await replaceAllPatients(demoList);
        state.patients = demoList;
        state.uiState.homeFilter = 'inpatient';
        state.uiState.patientsSeg = 'inpatient';
        state.detailPatientId = null;
        state.detailSubpage = null;
        recomputeDerived();
        renderApp();
        showToast(`已载入 ${demoList.length} 例演示数据`);
      } catch (err) {
        showToast(`载入演示数据失败：${err?.message || ''}`);
      }
    },

    async saveStageOverride(stageId, overrideObj) {
      try {
        const baseStages = isValidCompatibleProtocolOverrides(state.protocolOverrides)
          ? { ...state.protocolOverrides.stages }
          : {};
        const nextOverrides = {
          protocolVersion: PROTOCOL_VERSION,
          stages: {
            ...baseStages,
            [stageId]: overrideObj
          }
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

    async resetSingleStageOverride(stageId) {
      try {
        const baseStages = isValidCompatibleProtocolOverrides(state.protocolOverrides)
          ? { ...state.protocolOverrides.stages }
          : {};
        delete baseStages[stageId];
        if (Object.keys(baseStages).length === 0) {
          await deleteSetting('protocolOverrides');
          state.protocolOverrides = emptyProtocolOverrides();
        } else {
          const nextOverrides = {
            protocolVersion: PROTOCOL_VERSION,
            stages: baseStages
          };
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

    async resetProtocolOverrides() {
      try {
        await deleteSetting('protocolOverrides');
        state.protocolOverrides = emptyProtocolOverrides();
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
      } catch (err) {
        showToast('外观设置保存失败');
      }
    },

    async buildBackupPayload() {
      return {
        app: 'all-tracker',
        version: PROTOCOL_VERSION,
        exportedAt: nowISO(),
        protocolOverrides: isValidCompatibleProtocolOverrides(state.protocolOverrides)
          ? { protocolVersion: PROTOCOL_VERSION, stages: { ...state.protocolOverrides.stages } }
          : emptyProtocolOverrides(),
        patients: state.patients
      };
    },

    async restoreBackupPayload({ patients, protocolOverrides }) {
      try {
        const hasCustomStages = isValidCompatibleProtocolOverrides(protocolOverrides)
          && Object.keys(protocolOverrides.stages).length > 0;
        const normalizedOverrides = hasCustomStages
          ? { protocolVersion: PROTOCOL_VERSION, stages: { ...protocolOverrides.stages } }
          : null;
        const dbOverridesArg = protocolOverrides === undefined
          ? undefined
          : normalizedOverrides;
        await restoreAllDataAtomically(patients, dbOverridesArg);
        state.patients = patients;
        if (protocolOverrides !== undefined) {
          state.protocolOverrides = normalizedOverrides || emptyProtocolOverrides();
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
        state.protocolOverrides = emptyProtocolOverrides();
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

// 跨午夜或切回前台时自动重算天数与提醒
function bindDayRolloverRefresh() {
  const checkRollover = () => {
    if (document.visibilityState === 'hidden') return;
    if (state.rawProtocol && todayStr() !== state.lastComputedDate) {
      recomputeDerived();
      renderApp();
    }
  };
  document.addEventListener('visibilitychange', checkRollover);
  window.addEventListener('focus', checkRollover);
}

// 注册 Service Worker 并监听新版本等待态，提示“有新版本，点击刷新”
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
    const [protoRes, savedPatients, savedOverrides, savedTheme, savedLastBackupAt] = await Promise.all([
      fetch('./data/protocol.json'),
      getAllPatients(),
      getSetting('protocolOverrides', null),
      getSetting('theme', 'system'),
      getSetting('lastBackupAt', null)
    ]);

    if (!protoRes.ok) {
      throw new Error(`无法加载方案配置 (${protoRes.status})`);
    }
    state.rawProtocol = await protoRes.json();

    // S4 v1/v2/v3 → v4 启动自动升级：保留 v2/v3 合法阶段覆盖并升级为 protocolVersion: 4，丢弃 v1 占位覆盖
    const ovMigration = migrateProtocolOverridesToV4(savedOverrides);
    state.protocolOverrides = ovMigration.overrides;
    if (ovMigration.discardedV1) {
      await deleteSetting('protocolOverrides').catch(() => {});
    } else if (ovMigration.migrated) {
      await setSetting('protocolOverrides', ovMigration.overrides).catch(() => {});
    }

    // S4 v1/v2/v3 → v4 患者无损自动迁移（含旧 stageId 映射 + stageNotes 按日数组 + chemoPlans 矩阵化 + evalResults/labs.stageId/mrd.method）
    let anyPatientMigrated = false;
    const migratedPatients = (savedPatients || []).map((p) => {
      const res = migratePatientToV4(p, state.rawProtocol);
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
      showToast('已无损升级至 CCCG-2025 v4.0 临床查房深度升级版');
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

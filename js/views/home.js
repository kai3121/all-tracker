// 首页：21 阶段竖向流程图视图（满足验收标准 v2.0 H1–H6）
import { collectHomeReminders, groupStageEvaluationsByDay } from '../derive.js';
import { esc, openSheet, closeOverlay } from '../ui.js';
import { renderStageKeyPointsHTML } from './protocol-ref.js';

/**
 * 三列紧凑阶段名格式化：使用 short 名称，仅允许在“+”号后断行，杜绝单字符孤行与连字符中间截断
 */
function formatCompactStageNameHTML(stage) {
  const raw = String(stage.short || stage.name || '');
  const parts = raw.split('+').filter(Boolean);
  if (parts.length <= 1) {
    return `<span class="stage-tok">${esc(raw)}</span>`;
  }
  const merged = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (i === parts.length - 1 && (/^\d+$/.test(seg) || seg.length <= 1) && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}+${seg}`;
    } else {
      merged.push(seg);
    }
  }
  return merged
    .map((seg, idx) => `<span class="stage-tok">${esc(idx < merged.length - 1 ? `${seg}+` : seg)}</span>`)
    .join('<wbr>');
}

function buildChipLabel(dp, extraSuffix = '') {
  const isInp = dp.status === 'inpatient';
  const base = isInp
    ? `${dp.patient.initials}·${dp.currentBed || '待分床'}`
    : `${dp.patient.initials}`;
  return extraSuffix ? `${base} ${extraSuffix}` : base;
}

function renderPatientChipsHTML(patientsInGroup, stageId, suffixBuilder = null, limit = 4) {
  const count = patientsInGroup.length;
  if (count === 0) return '';
  const visible = patientsInGroup.slice(0, limit);
  const moreCount = count > limit ? count - limit : 0;

  const chips = visible
    .map((dp) => {
      const isInp = dp.status === 'inpatient';
      const suffix = suffixBuilder ? suffixBuilder(dp) : '';
      const label = buildChipLabel(dp, suffix);
      return `<button type="button" class="patient-chip ${isInp ? '' : 'outpatient'}" data-patient-chip="${esc(dp.id)}" title="${esc(label)}">${esc(label)}</button>`;
    })
    .join('');

  const more = moreCount > 0
    ? `<span class="patient-chip more-chip" data-stage-more="${esc(stageId)}">+${moreCount}</span>`
    : '';

  return `<div class="patient-chips">${chips}${more}</div>`;
}

function renderStageNodeHTML(stage, patientsInStage, compact = false, chipSuffixFn = null) {
  if (!stage) return '';
  const evalGroups = groupStageEvaluationsByDay(stage.evaluations || []);
  const evalCount = evalGroups.length;
  const count = patientsInStage.length;

  const evalFlagHTML = evalCount > 0
    ? `<span class="eval-flag" title="含 ${evalCount} 个评估时间点">⚑${evalCount}</span>`
    : '';

  const titleHTML = compact ? formatCompactStageNameHTML(stage) : esc(stage.name);

  return `
    <div class="stage-node ${compact ? 'compact' : ''} ${count > 0 ? 'has-patients' : ''}" data-stage-node="${esc(stage.id)}" title="${esc(stage.name)}" role="button" tabindex="0">
      <div class="stage-head">
        <div class="stage-title-wrap">
          <div class="stage-name">${titleHTML}</div>
        </div>
        <div class="stage-badges">
          ${evalFlagHTML}
          <span class="stage-count ${count > 0 ? 'non-zero' : ''}">${count}</span>
        </div>
      </div>
      ${renderPatientChipsHTML(patientsInStage, stage.id, chipSuffixFn, 4)}
    </div>
  `;
}

/**
 * H3 专用卡片：间期治疗（W1–W18，按 6 个周期分栏展示）与再诱导治疗（W19–W21，按 3 周分栏展示）
 */
function renderSubCycleStageNodeHTML(stage, patientsInStage, fallbackCycles) {
  if (!stage) return '';
  const evalGroups = groupStageEvaluationsByDay(stage.evaluations || []);
  const evalCount = evalGroups.length;
  const count = patientsInStage.length;
  const evalFlagHTML = evalCount > 0
    ? `<span class="eval-flag" title="含 ${evalCount} 个评估时间点">⚑${evalCount}</span>`
    : '';

  const subCycles = Array.isArray(stage.subCycles) && stage.subCycles.length > 0
    ? stage.subCycles
    : fallbackCycles;

  // 将患者归入对应的 subCycle 桶中
  const buckets = {};
  for (const sc of subCycles) {
    buckets[sc.id] = [];
  }
  for (const dp of patientsInStage) {
    const cid = dp.stageProgress?.cycle?.id;
    if (cid && buckets[cid]) {
      buckets[cid].push(dp);
    } else if (subCycles.length > 0) {
      buckets[subCycles[0].id].push(dp);
    }
  }

  // H2/H3 每个子周期行独立标签配额（每子行在院优先，最多直显 2 个芯片 + 本行 +N，确保任意周期/周的在院患儿绝不被前序周期挤入 +N）
  const MAX_ROW_CHIPS = 2;

  const rowsHTML = subCycles.map((sc) => {
    const list = [...(buckets[sc.id] || [])].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'inpatient' ? -1 : 1;
      if (a.currentBed && b.currentBed) {
        return a.currentBed.localeCompare(b.currentBed, 'zh-CN', { numeric: true });
      }
      return String(a.patient.initials).localeCompare(String(b.patient.initials));
    });
    const weekSpan = sc.weekStart === sc.weekEnd
      ? `W${sc.weekStart}`
      : `W${sc.weekStart}–${sc.weekEnd}`;
    const drug = sc.drugTag || '';
    const isDnr = /DNR|Ara-C/i.test(drug);
    const isVen = /VEN/i.test(drug);
    const pillCls = isDnr ? 'drug-dnr' : (isVen ? 'drug-ven' : 'drug-other');

    const visible = list.slice(0, MAX_ROW_CHIPS);
    const hiddenCount = Math.max(0, list.length - visible.length);

    const chipsHTML = list.length === 0
      ? `<span class="subcycle-empty">0</span>`
      : `<div class="patient-chips" style="justify-content:flex-end">
          ${visible.map((dp) => {
            const isInp = dp.status === 'inpatient';
            const wLabel = dp.stageProgress?.shortLabel || `W${sc.weekStart}`;
            const label = buildChipLabel(dp, wLabel);
            return `<button type="button" class="patient-chip ${isInp ? '' : 'outpatient'}" data-patient-chip="${esc(dp.id)}" title="${esc(label)}">${esc(label)}</button>`;
          }).join('')}
          ${hiddenCount > 0 ? `<span class="patient-chip more-chip">+${hiddenCount}</span>` : ''}
        </div>`;

    return `
      <div class="subcycle-row ${list.length > 0 ? 'active-row' : ''}">
        <div class="subcycle-meta">
          <span class="subcycle-weeks">${esc(weekSpan)}</span>
          ${drug ? `<span class="subcycle-drug ${pillCls}">${esc(drug)}</span>` : ''}
        </div>
        <div class="subcycle-patients">${chipsHTML}</div>
      </div>
    `;
  }).join('');

  return `
    <div class="stage-node ${count > 0 ? 'has-patients' : ''}" data-stage-node="${esc(stage.id)}" role="button" tabindex="0">
      <div class="stage-head">
        <div class="stage-title-wrap">
          <div class="stage-name">${esc(stage.name)}</div>
        </div>
        <div class="stage-badges">
          ${evalFlagHTML}
          <span class="stage-count ${count > 0 ? 'non-zero' : ''}">${count}</span>
        </div>
      </div>
      <div class="subcycle-list">
        ${rowsHTML}
      </div>
    </div>
  `;
}

/**
 * H4 点击阶段节点弹出不透明底部抽屉：含「阶段患者」与「本阶段要点」双标签切换
 */
function openStagePatientsSheet(stage, patientsInStage, ctx) {
  let activeTab = 'patients';

  const renderDrawer = (container) => {
    const patientsHTML = patientsInStage.length === 0
      ? `
        <div class="empty-card" style="margin-top:8px;box-shadow:none;background:var(--bg-grouped)">
          <div class="empty-title" style="font-size:14.5px">该阶段暂无患者</div>
          <div class="empty-desc" style="margin-bottom:10px">当前筛选条件下没有处于此阶段的患者。可点击上方「本阶段要点」查阅给药方案与注意事项。</div>
          <button type="button" class="btn btn-soft btn-xs" id="jump-stage-kp-btn">查看本阶段临床要点</button>
        </div>
      `
      : `
        <div class="record-list" style="margin-top:8px">
          ${patientsInStage.map((dp) => {
            const bedOrStatus = dp.status === 'inpatient'
              ? `<span class="badge badge-inpatient">${esc(dp.currentBed ? `${dp.currentBed}床 · 在院` : '在院')}</span>`
              : `<span class="badge badge-outpatient">出院</span>`;
            const progBadge = dp.stageProgress
              ? `<span class="badge badge-placeholder">${esc(dp.stageProgress.shortLabel)}</span>`
              : '';
            const ms = dp.nextMilestone;
            const msHTML = ms
              ? `<span style="color:${ms.overdue ? 'var(--red)' : 'var(--text-secondary)'};font-weight:${ms.overdue ? '650' : '400'}">下一节点：${esc(ms.name)} · ${esc(ms.date)}（${esc(ms.relativeText)}）</span>`
              : '';
            return `
              <button type="button" class="record-item" data-sheet-patient="${esc(dp.id)}" style="width:100%;text-align:left;align-items:center">
                <div class="record-main">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span style="font-size:15px;font-weight:700">${esc(dp.patient.initials)}</span>
                    ${bedOrStatus}
                    ${progBadge}
                    <span style="font-size:12.5px;font-weight:600;color:var(--accent)">第 ${dp.stageDay ?? '—'} 天（D${dp.stageDay ?? '—'}）</span>
                  </div>
                  <div class="record-meta">${msHTML}</div>
                </div>
                <span style="color:var(--text-tertiary);font-size:16px">›</span>
              </button>
            `;
          }).join('')}
        </div>
      `;

    const kpHTML = renderStageKeyPointsHTML(stage, ctx.protocol);

    container.innerHTML = `
      <div style="font-size:12.5px;color:var(--text-secondary);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px">
        <span>阶段全称：<strong>${esc(stage.name)}</strong></span>
        <span>标准时长：<strong>${stage.durationDays} 天</strong> ${stage.placeholder ? '<span class="badge badge-placeholder">待确认</span>' : ''}</span>
      </div>
      <div class="segmented-control" style="grid-template-columns: 1fr 1fr;margin-bottom:10px">
        <button type="button" class="seg-btn ${activeTab === 'patients' ? 'active' : ''}" data-st-tab="patients">阶段患者 (${patientsInStage.length})</button>
        <button type="button" class="seg-btn ${activeTab === 'keypoints' ? 'active' : ''}" data-st-tab="keypoints">本阶段要点</button>
      </div>
      <div>
        ${activeTab === 'patients' ? patientsHTML : kpHTML}
      </div>
    `;

    container.querySelectorAll('[data-st-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-st-tab');
        renderDrawer(container);
      });
    });

    container.querySelector('#jump-stage-kp-btn')?.addEventListener('click', () => {
      activeTab = 'keypoints';
      renderDrawer(container);
    });

    container.querySelectorAll('[data-sheet-patient]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-sheet-patient');
        closeOverlay();
        ctx.openPatient(pid);
      });
    });
  };

  openSheet({
    title: `${stage.name}（${patientsInStage.length}人）`,
    bodyHTML: '<div id="stage-drawer-inner"></div>',
    onMount: (c) => renderDrawer(c.querySelector('#stage-drawer-inner'))
  });
}

function renderStageStackHTML(stages, stageBuckets, compact = true) {
  return stages
    .filter(Boolean)
    .map((st, idx) => `
      ${idx > 0 ? '<div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>' : ''}
      ${renderStageNodeHTML(st, stageBuckets[st.id] || [], compact)}
    `)
    .join('');
}

export function renderHomeView(container, ctx) {
  const { derivedPatients, protocol, uiState } = ctx;
  const filter = uiState.homeFilter || 'inpatient';

  const activePatients = derivedPatients.filter((dp) => dp.status !== 'archived');
  const inpatientList = activePatients.filter((dp) => dp.status === 'inpatient');
  const outpatientList = activePatients.filter((dp) => dp.status === 'outpatient');

  let filteredPatients = activePatients;
  if (filter === 'inpatient') filteredPatients = inpatientList;
  else if (filter === 'outpatient') filteredPatients = outpatientList;

  const stageBuckets = {};
  for (const st of protocol.stages) {
    stageBuckets[st.id] = [];
  }

  const anomalyPatients = [];
  for (const dp of filteredPatients) {
    const sid = dp.currentStageEntry?.stageId;
    if (!dp.stageAnomaly && sid && stageBuckets[sid]) {
      stageBuckets[sid].push(dp);
    } else {
      anomalyPatients.push(dp);
    }
  }

  for (const sid of Object.keys(stageBuckets)) {
    stageBuckets[sid].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'inpatient' ? -1 : 1;
      if (a.currentBed && b.currentBed) {
        return a.currentBed.localeCompare(b.currentBed, 'zh-CN', { numeric: true });
      }
      return String(a.patient.initials).localeCompare(String(b.patient.initials));
    });
  }

  const reminders = collectHomeReminders(filteredPatients, protocol);
  const showAllReminders = Boolean(uiState.expandHomeReminders);
  const visibleReminders = showAllReminders ? reminders : reminders.slice(0, 4);

  const reminderHTML = `
    <section class="reminder-banner" aria-label="近期提醒">
      <div class="reminder-header">
        <span>近期提醒（今日 / 3天内）· ${reminders.length} 项</span>
        ${reminders.length > 4
          ? `<button type="button" id="toggle-reminders-btn" style="color:var(--accent);font-size:12px;font-weight:600">${showAllReminders ? '收起' : `展开全部 ${reminders.length} 项`}</button>`
          : ''
        }
      </div>
      ${reminders.length === 0
        ? `<div style="font-size:12.5px;color:var(--text-tertiary);padding:2px 0">未来 3 天无待办或到期评估</div>`
        : `<div class="reminder-list">
            ${visibleReminders.map((rm) => {
              const pTag = rm.status === 'inpatient' && rm.currentBed
                ? `${rm.initials}·${rm.currentBed}`
                : rm.initials;
              return `
                <button type="button" class="reminder-item ${rm.overdue ? 'overdue' : ''}" data-reminder-patient="${esc(rm.patientId)}">
                  <div class="reminder-left">
                    <span class="reminder-patient">${esc(pTag)}</span>
                    <span class="reminder-text">${esc(rm.title)}</span>
                  </div>
                  <span class="reminder-due">${esc(rm.relativeText)}</span>
                </button>
              `;
            }).join('')}
          </div>`
      }
    </section>
  `;

  let emptyStateHTML = '';
  if (derivedPatients.length === 0) {
    emptyStateHTML = `
      <div class="empty-card">
        <div class="empty-title">暂无患者记录</div>
        <div class="empty-desc">点击下方按钮添加第一位患者，或先载入 100 例演示数据体验 21 阶段流程图与临床速查视图。</div>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary btn-sm" id="home-add-first-btn">+ 添加第一位患者</button>
          <button type="button" class="btn btn-soft btn-sm" id="home-load-demo-btn">载入演示数据</button>
        </div>
      </div>
    `;
  } else if (filter === 'inpatient' && inpatientList.length === 0) {
    emptyStateHTML = `
      <div class="empty-card" style="padding:12px 14px">
        <div class="empty-title" style="font-size:14px;margin-bottom:3px">当前无在院患者</div>
        <div class="empty-desc" style="margin-bottom:0;font-size:12.5px">可切换至“出院”或“全部”查看随访患者，或在患者详情中办理入院。</div>
      </div>
    `;
  }

  const anomalyHTML = anomalyPatients.length > 0 ? `
    <section class="group-card" style="margin-top:12px;padding:10px 12px;border-color:var(--red)">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <span style="font-size:13.5px;font-weight:700;color:var(--red)">阶段异常（${anomalyPatients.length}人）</span>
        <span style="font-size:11.5px;color:var(--text-secondary)">缺少进行中阶段，点击进入详情修复</span>
      </div>
      <div class="patient-chips">
        ${anomalyPatients.map((dp) => {
          const isInp = dp.status === 'inpatient';
          const lbl = isInp ? `${dp.patient.initials}·${dp.currentBed || '待分床'}` : dp.patient.initials;
          return `<button type="button" class="patient-chip" style="background:var(--red-soft);color:var(--red);border-color:var(--red)" data-patient-chip="${esc(dp.id)}">${esc(lbl)}</button>`;
        }).join('')}
      </div>
    </section>
  ` : '';

  const s = protocol.stagesById;
  const decisionName = protocol.decision?.name || '是否随机';

  const armAStages = [s.a_blina28, s.a_hdmtx1, s.a_hdmtx2, s.a_hdmtx3];
  const armBStages = [s.b_blina14_1, s.b_hdmtx1, s.b_hdmtx2, s.b_hdmtx3, s.b_blina14_2];
  const nonRandomStages = [s.minicvd, s.cat_early, s.nr_hdmtx1, s.nr_hdmtx2, s.nr_hdmtx3, s.nr_hdmtx4];

  const defaultInterimCycles = [
    { id: 'c1', weekStart: 1, weekEnd: 3, drugTag: 'DNR' },
    { id: 'c2', weekStart: 4, weekEnd: 6, drugTag: 'VEN' },
    { id: 'c3', weekStart: 7, weekEnd: 9, drugTag: 'DNR' },
    { id: 'c4', weekStart: 10, weekEnd: 12, drugTag: 'VEN' },
    { id: 'c5', weekStart: 13, weekEnd: 15, drugTag: 'DNR' },
    { id: 'c6', weekStart: 16, weekEnd: 18, drugTag: 'VEN' }
  ];

  const defaultReindWeeks = [
    { id: 'w19', weekStart: 19, weekEnd: 19, drugTag: 'HD-Ara-C' },
    { id: 'w20', weekStart: 20, weekEnd: 20, drugTag: 'VCR' },
    { id: 'w21', weekStart: 21, weekEnd: 21, drugTag: 'DEX+VCR' }
  ];

  const cycleSuffixFn = (dp) => dp.stageProgress?.shortLabel || '';

  container.innerHTML = `
    <!-- H1 顶部分段控件：在院 / 出院 / 全部 -->
    <div class="segmented-control" role="tablist" aria-label="患者状态筛选">
      <button type="button" class="seg-btn ${filter === 'inpatient' ? 'active' : ''}" data-home-filter="inpatient">在院 (${inpatientList.length})</button>
      <button type="button" class="seg-btn ${filter === 'outpatient' ? 'active' : ''}" data-home-filter="outpatient">出院 (${outpatientList.length})</button>
      <button type="button" class="seg-btn ${filter === 'all' ? 'active' : ''}" data-home-filter="all">全部 (${activePatients.length})</button>
    </div>

    ${emptyStateHTML}
    ${derivedPatients.length > 0 ? reminderHTML : ''}

    <!-- H2 竖向流程图：21 个正式阶段 + 是否随机决策 + 三列分支区 -->
    <div class="flowchart-wrap">
      <!-- 1. PVDL诱导缓解（含窗口期） -->
      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.pvdl, stageBuckets.pvdl || [], false)}
      </div>

      <div class="flow-arrow-down" aria-hidden="true"></div>

      <!-- 决策节点：是否随机 -->
      <div class="decision-section">
        <div class="decision-diamond-wrap">
          <div class="decision-diamond">
            <span class="diamond-icon">❖</span>
            <span>${esc(decisionName)}</span>
          </div>
        </div>
        <svg class="branch-split-svg" viewBox="0 0 360 22" preserveAspectRatio="none" aria-hidden="true">
          <path d="M180,0 L180,7 L118,7 L118,21 M180,7 L300,7 L300,21" fill="none" stroke="var(--connector-color)" stroke-width="1.5"/>
          <polygon points="118,22 114.5,16.5 121.5,16.5" fill="var(--connector-color)"/>
          <polygon points="300,22 296.5,16.5 303.5,16.5" fill="var(--connector-color)"/>
        </svg>
      </div>

      <!-- 三列分支区：随机 A组(4阶段) / 随机 B组(5阶段) / 非随机(6阶段) -->
      <div class="branch-grid">
        <div class="branch-col-random">
          <div class="branch-lane-header yes">YES · 随机分支</div>
          ${renderStageNodeHTML(s.cat_ind, stageBuckets.cat_ind || [], false)}

          <svg class="branch-split-svg" style="height:18px" viewBox="0 0 240 18" preserveAspectRatio="none" aria-hidden="true">
            <path d="M120,0 L120,6 L60,6 L60,17 M120,6 L180,6 L180,17" fill="none" stroke="var(--connector-color)" stroke-width="1.4"/>
            <polygon points="60,18 57,13 63,13" fill="var(--connector-color)"/>
            <polygon points="180,18 177,13 183,13" fill="var(--connector-color)"/>
          </svg>

          <div class="ab-subgrid">
            <div class="ab-arm-col">
              <div class="arm-tag">A组 (120W)</div>
              ${renderStageStackHTML(armAStages, stageBuckets, true)}
            </div>
            <div class="ab-arm-col">
              <div class="arm-tag">B组 (120W)</div>
              ${renderStageStackHTML(armBStages, stageBuckets, true)}
            </div>
          </div>
        </div>

        <div class="branch-col-nonrandom">
          <div class="branch-lane-header no">NO · 非随机 (121W)</div>
          ${renderStageStackHTML(nonRandomStages, stageBuckets, true)}
        </div>
      </div>

      <!-- 汇合连接线 -->
      <svg class="branch-merge-svg" viewBox="0 0 360 22" preserveAspectRatio="none" aria-hidden="true">
        <path d="M118,0 L118,10 L300,10 L300,0 M180,10 L180,21" fill="none" stroke="var(--connector-color)" stroke-width="1.5"/>
        <polygon points="180,22 176.5,16.5 183.5,16.5" fill="var(--connector-color)"/>
      </svg>

      <!-- H3 间期治疗（W1–W18，按 6 周期分栏） -->
      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.interim, stageBuckets.interim || [], defaultInterimCycles)}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <!-- H3 再诱导治疗（W19–W21，按 3 周分栏） -->
      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.reind, stageBuckets.reind || [], defaultReindWeeks)}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <!-- H3 维持治疗 1（5 周期） -->
      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.maint1, stageBuckets.maint1 || [], false, cycleSuffixFn)}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <!-- H3 维持治疗 2（8 周期） -->
      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.maint2, stageBuckets.maint2 || [], false, cycleSuffixFn)}
      </div>
    </div>

    ${anomalyHTML}
  `;

  container.querySelectorAll('[data-home-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.uiState.homeFilter = btn.getAttribute('data-home-filter');
      ctx.rerender();
    });
  });

  container.querySelector('#toggle-reminders-btn')?.addEventListener('click', () => {
    ctx.uiState.expandHomeReminders = !ctx.uiState.expandHomeReminders;
    ctx.rerender();
  });

  container.querySelectorAll('[data-reminder-patient]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.openPatient(btn.getAttribute('data-reminder-patient'));
    });
  });

  container.querySelector('#home-add-first-btn')?.addEventListener('click', () => ctx.openNewPatient());
  container.querySelector('#home-load-demo-btn')?.addEventListener('click', () => ctx.loadDemoData());

  container.querySelectorAll('[data-patient-chip]').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.openPatient(chip.getAttribute('data-patient-chip'));
    });
  });

  container.querySelectorAll('[data-stage-node]').forEach((nodeEl) => {
    nodeEl.addEventListener('click', () => {
      const stageId = nodeEl.getAttribute('data-stage-node');
      const stage = protocol.stagesById[stageId];
      if (stage) {
        openStagePatientsSheet(stage, stageBuckets[stageId] || [], ctx);
      }
    });
  });
}

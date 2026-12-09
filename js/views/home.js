// 首页：三方案自适应竖向流程图视图（中高危 B-ALL 21 阶段 + 低危 B-ALL 11 阶段 + T-ALL 22 阶段双主线/三分流，满足 M1–M3 及 H1–H6）
import {
  LR_PROTOCOL_ID,
  TALL_PROTOCOL_ID
} from '../constants.js';
import { collectHomeReminders, groupStageEvaluationsByDay } from '../derive.js';
import { esc, openSheet, closeOverlay } from '../ui.js';
import { renderStageKeyPointsHTML } from './protocol-ref.js';

/**
 * 紧凑阶段名格式化：使用 short 名称，仅允许在“+”或“·”后优雅断行，杜绝单字符孤行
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
  const upg = dp.hasUpgradedFromLr ? '↑' : '';
  const base = isInp
    ? `${upg}${dp.patient.initials}·${dp.currentBed || '待分床'}`
    : `${upg}${dp.patient.initials}`;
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
      const titleSuffix = dp.hasUpgradedFromLr ? '（低危升级转入）' : '';
      return `<button type="button" class="patient-chip ${isInp ? '' : 'outpatient'}" data-patient-chip="${esc(dp.id)}" title="${esc(label + titleSuffix)}">${esc(label)}</button>`;
    })
    .join('');

  const more = moreCount > 0
    ? `<span class="patient-chip more-chip" data-stage-more="${esc(stageId)}">+${moreCount}</span>`
    : '';

  return `<div class="patient-chips">${chips}${more}</div>`;
}

function renderStageNodeHTML(stage, patientsInStage, compact = false, chipSuffixFn = null, subtitleBadge = '') {
  if (!stage) return '';
  const evalGroups = groupStageEvaluationsByDay(stage.evaluations || []);
  const evalCount = evalGroups.length;
  const count = patientsInStage.length;

  const evalFlagHTML = evalCount > 0
    ? `<span class="eval-flag" title="含 ${evalCount} 个评估时间点">⚑${evalCount}</span>`
    : '';

  const titleHTML = compact ? formatCompactStageNameHTML(stage) : esc(stage.name);
  const subBadgeHTML = subtitleBadge
    ? `<div class="stage-sub-tag">${esc(subtitleBadge)}</div>`
    : '';

  return `
    <div class="stage-node ${compact ? 'compact' : ''} ${count > 0 ? 'has-patients' : ''}" data-stage-node="${esc(stage.id)}" title="${esc(stage.name)}" role="button" tabindex="0">
      <div class="stage-head">
        <div class="stage-title-wrap">
          <div class="stage-name">${titleHTML}</div>
          ${subBadgeHTML}
        </div>
        <div class="stage-badges">
          ${evalFlagHTML}
          <span class="stage-count ${count > 0 ? 'non-zero' : ''}">${count}</span>
        </div>
      </div>
      ${renderPatientChipsHTML(patientsInStage, stage.id, chipSuffixFn, compact ? 3 : 4)}
    </div>
  `;
}

function normalizeSubCycleDrugBadge(rawDrug) {
  const s = String(rawDrug || '').trim();
  if (!s) return { label: '', cls: 'drug-other' };
  if (s === 'ORAL') return { label: 'MTX+6MP', cls: 'drug-other' };
  if (s === 'PULSE') return { label: 'DEX+VCR+IT', cls: 'drug-ven' };
  if (/DNR|Ara-C/i.test(s)) return { label: s, cls: 'drug-dnr' };
  if (/VEN/i.test(s)) return { label: s, cls: 'drug-ven' };
  return { label: s, cls: 'drug-other' };
}

/**
 * 含子周期阶段分栏卡片（I/HR 间期 W1–18 / 再诱导 W19–21；低危 再诱导1 W1–3 / 间期 W4–13 / 再诱导2 W14–16；T-ALL non-ETP 间期 W1–15）
 */
function renderSubCycleStageNodeHTML(stage, patientsInStage, fallbackCycles = []) {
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
    const drugMeta = normalizeSubCycleDrugBadge(sc.drugTag || sc.drug || '');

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
          ${drugMeta.label ? `<span class="subcycle-drug ${drugMeta.cls}">${esc(drugMeta.label)}</span>` : ''}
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
 * 点击阶段节点弹出底部抽屉：「阶段患者」与「本阶段要点」双标签切换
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
            const upgBadge = dp.hasUpgradedFromLr
              ? `<span class="badge badge-placeholder" style="background:var(--amber-soft);color:var(--amber)">低危转入</span>`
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
                    ${upgBadge}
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

function renderStageStackHTML(stages, stageBuckets, compact = true, chipSuffixFn = null) {
  return stages
    .filter(Boolean)
    .map((st, idx) => `
      ${idx > 0 ? '<div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>' : ''}
      ${renderStageNodeHTML(st, stageBuckets[st.id] || [], compact, chipSuffixFn)}
    `)
    .join('');
}

/**
 * 方案 1：中高危 B-ALL（21 阶段：主干 PVDL → 是否随机三列分支 → 间期6周期 → 再诱导3周 → 维持1/2）
 */
function renderIhrFlowchartHTML(protocol, stageBuckets) {
  const s = protocol.stagesById;
  const decisionName = protocol.decision?.name || '是否随机';
  const armAStages = [s.a_blina28, s.a_hdmtx1, s.a_hdmtx2, s.a_hdmtx3];
  const armBStages = [s.b_blina14_1, s.b_hdmtx1, s.b_hdmtx2, s.b_hdmtx3, s.b_blina14_2];
  const nonRandomStages = [s.minicvd, s.cat_early, s.nr_hdmtx1, s.nr_hdmtx2, s.nr_hdmtx3, s.nr_hdmtx4];
  const cycleSuffixFn = (dp) => dp.stageProgress?.shortLabel || '';

  return `
    <div class="flowchart-wrap">
      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.pvdl, stageBuckets.pvdl || [], false, null, 'Pred 60 mg/m²/d · D19/D28 骨穿MRD')}
      </div>

      <div class="flow-arrow-down" aria-hidden="true"></div>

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

      <svg class="branch-merge-svg" viewBox="0 0 360 22" preserveAspectRatio="none" aria-hidden="true">
        <path d="M118,0 L118,10 L300,10 L300,0 M180,10 L180,21" fill="none" stroke="var(--connector-color)" stroke-width="1.5"/>
        <polygon points="180,22 176.5,16.5 183.5,16.5" fill="var(--connector-color)"/>
      </svg>

      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.interim, stageBuckets.interim || [])}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.reind, stageBuckets.reind || [])}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.maint1, stageBuckets.maint1 || [], false, cycleSuffixFn)}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.maint2, stageBuckets.maint2 || [], false, cycleSuffixFn)}
      </div>
    </div>
  `;
}

/**
 * 方案 2：低危 B-ALL（11 阶段：线性主干 + D19/D46/D60 升级中高危节点标识 + 可选第2次Blina14 + 条件可省再诱导2 + 标准9周期/减强4周期维持2，满足 M2）
 */
function renderLrFlowchartHTML(protocol, stageBuckets, activePatients) {
  const s = protocol.stagesById;
  const cycleSuffixFn = (dp) => dp.stageProgress?.shortLabel || '';
  const upgradeAlertPatients = activePatients.filter((dp) => Boolean(dp.lrUpgradeAlert));

  const alertStripHTML = upgradeAlertPatients.length > 0 ? `
    <div class="lr-upgrade-banner" style="margin-bottom:10px">
      <div style="font-size:12.5px;font-weight:700;color:var(--amber);margin-bottom:4px">
        ⚠️ 发现 ${upgradeAlertPatients.length} 例低危患儿 MRD 达到升级中高危阈值
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${upgradeAlertPatients.map((dp) => `
          <button type="button" class="patient-chip" style="background:var(--amber-soft);color:var(--text-primary);border-color:var(--amber)" data-patient-chip="${esc(dp.id)}">
            ${esc(dp.patient.initials)} · ${esc(dp.lrUpgradeAlert.timepoint)} ${esc(dp.lrUpgradeAlert.mrdValue)} → 点击办理升级
          </button>
        `).join('')}
      </div>
    </div>
  ` : '';

  return `
    ${alertStripHTML}
    <div class="flowchart-wrap lr-flowchart">
      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.lr_vdlp, stageBuckets.lr_vdlp || [], false, null, 'Pred 45 mg/m²/d · D19 MRD≥1% 转中高危')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.lr_cat, stageBuckets.lr_cat || [], false, null, 'D46 MRD≥0.01% 转中高危巩固')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.lr_blina14_1, stageBuckets.lr_blina14_1 || [], false, null, '无爬坡 14 天 · D60 MRD≥0.01% 转中高危 B 组')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="lr-hdmtx-pair">
        ${renderStageNodeHTML(s.lr_hdmtx1, stageBuckets.lr_hdmtx1 || [], false, null, '3 g/m² · 稳态目标 33 μM · CF 10')}
        <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
        ${renderStageNodeHTML(s.lr_hdmtx2, stageBuckets.lr_hdmtx2 || [], false, null, '3 g/m² · 第2次完成后评估是否做第2轮Blina')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-optional-box">
        <div class="flow-optional-tag">可选阶段（开展第 2 次 Blina-14 或直接进入再诱导 1）</div>
        ${renderStageNodeHTML(s.lr_blina14_2, stageBuckets.lr_blina14_2 || [], false, null, '未开展第 2 次 Blina-14 者后续不可省略再诱导 2')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.lr_reind1, stageBuckets.lr_reind1 || [])}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderSubCycleStageNodeHTML(s.lr_interim, stageBuckets.lr_interim || [])}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-optional-box">
        <div class="flow-optional-tag">条件可省（已完成 2×Blina-14 且符合指征者可省略直入维持 1）</div>
        ${renderSubCycleStageNodeHTML(s.lr_reind2, stageBuckets.lr_reind2 || [])}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.lr_maint1, stageBuckets.lr_maint1 || [], false, cycleSuffixFn, '4 周期 × 5 周（140 天）')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.lr_maint2, stageBuckets.lr_maint2 || [], false, cycleSuffixFn, '标准 9 周期(72W) / FCM19<0.01%且NGS46<10⁻⁶ 减强 4 周期(32W)')}
      </div>
    </div>
  `;
}

/**
 * 方案 3：T-ALL（22 阶段：窗口期分流 ETP/near-ETP vs non-ETP 双主线 + non-ETP D46 MRD 三分流 CAT+Das / HHT A 1mg / HHT B 2mg + 末段汇合维持1/2，满足 M3）
 */
function renderTallFlowchartHTML(protocol, stageBuckets) {
  const s = protocol.stagesById;
  const progSuffixFn = (dp) => dp.stageProgress?.shortLabel || '';

  const etpStages = [
    s.t_etp_ind,
    s.t_etp_cat_ind,
    s.t_etp_cat_early,
    s.t_etp_hdmtx1,
    s.t_etp_hdmtx2,
    s.t_etp_hdmtx3,
    s.t_etp_hdmtx4,
    s.t_etp_interim,
    s.t_etp_reind
  ];

  const nonEtpHdMtxStages = [
    s.t_nonetp_hdmtx1,
    s.t_nonetp_hdmtx2,
    s.t_nonetp_hdmtx3,
    s.t_nonetp_hdmtx4
  ];

  return `
    <div class="flowchart-wrap tall-flowchart">
      <div class="decision-section">
        <div class="decision-diamond-wrap">
          <div class="decision-diamond tall-diamond">
            <span class="diamond-icon">❖</span>
            <span>免疫分型：ETP/near-ETP vs non-ETP</span>
          </div>
        </div>
        <svg class="branch-split-svg" viewBox="0 0 360 22" preserveAspectRatio="none" aria-hidden="true">
          <path d="M180,0 L180,7 L60,7 L60,21 M180,7 L242,7 L242,21" fill="none" stroke="var(--connector-color)" stroke-width="1.5"/>
          <polygon points="60,22 56.5,16.5 63.5,16.5" fill="var(--connector-color)"/>
          <polygon points="242,22 238.5,16.5 245.5,16.5" fill="var(--connector-color)"/>
        </svg>
      </div>

      <div class="tall-dual-grid">
        <!-- 左主线：ETP / near-ETP（9阶段） -->
        <div class="tall-col-etp">
          <div class="branch-lane-header etp">ETP / near-ETP</div>
          ${renderStageStackHTML(etpStages, stageBuckets, true, progSuffixFn)}
        </div>

        <!-- 右主线：non-ETP（含 D46 MRD 三分流，共 11 阶段） -->
        <div class="tall-col-nonetp">
          <div class="branch-lane-header nonetp">non-ETP 主线（联用达沙替尼 / HHT 分流）</div>
          ${renderStageNodeHTML(s.t_nonetp_ind, stageBuckets.t_nonetp_ind || [], false, null, 'DVDL + 达沙替尼 80 mg/m²/d')}
          <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
          ${renderStageNodeHTML(s.t_nonetp_cat_ind, stageBuckets.t_nonetp_cat_ind || [], false, null, 'CAT + Das · D46 MRD 决定早期强化分流')}

          <div class="tall-d46-banner">❖ D46 MRD 分流（&lt;0.01% vs ≥0.01% 随机）</div>

          <div class="ab-subgrid tall-d46-grid">
            <div class="ab-arm-col">
              <div class="arm-tag">&lt;0.01% 续Das</div>
              ${renderStageNodeHTML(s.t_nonetp_cat_das, stageBuckets.t_nonetp_cat_das || [], true)}
            </div>
            <div class="ab-arm-col">
              <div class="arm-tag hht-tag">≥0.01% HHT随机(二选一)</div>
              ${renderStageNodeHTML(s.t_nonetp_hht_a, stageBuckets.t_nonetp_hht_a || [], true)}
              <div class="tall-parallel-sep">∥ 随机并列 B 组</div>
              ${renderStageNodeHTML(s.t_nonetp_hht_b, stageBuckets.t_nonetp_hht_b || [], true)}
            </div>
          </div>

          <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>

          <div class="tall-hdmtx-box">
            <div class="arm-tag" style="margin-bottom:4px">4×HD-MTX 5 g/m²（期间暂停达沙替尼）</div>
            <div class="ab-subgrid">
              <div class="ab-arm-col">
                ${renderStageNodeHTML(nonEtpHdMtxStages[0], stageBuckets.t_nonetp_hdmtx1 || [], true)}
                <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
                ${renderStageNodeHTML(nonEtpHdMtxStages[1], stageBuckets.t_nonetp_hdmtx2 || [], true)}
              </div>
              <div class="ab-arm-col">
                ${renderStageNodeHTML(nonEtpHdMtxStages[2], stageBuckets.t_nonetp_hdmtx3 || [], true)}
                <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
                ${renderStageNodeHTML(nonEtpHdMtxStages[3], stageBuckets.t_nonetp_hdmtx4 || [], true)}
              </div>
            </div>
          </div>

          <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
          ${renderSubCycleStageNodeHTML(s.t_nonetp_interim, stageBuckets.t_nonetp_interim || [])}

          <div class="flow-arrow-down compact-arrow" aria-hidden="true"></div>
          ${renderStageNodeHTML(s.t_nonetp_reind, stageBuckets.t_nonetp_reind || [], false, progSuffixFn, 'W16–18 · Ara-C 1 g/m² q12h×4（W16停Das）')}
        </div>
      </div>

      <!-- ETP 与 non-ETP 汇合进入维持治疗 1 / 2 -->
      <svg class="branch-merge-svg" viewBox="0 0 360 22" preserveAspectRatio="none" aria-hidden="true">
        <path d="M60,0 L60,10 L242,10 L242,0 M180,10 L180,21" fill="none" stroke="var(--connector-color)" stroke-width="1.5"/>
        <polygon points="180,22 176.5,16.5 183.5,16.5" fill="var(--connector-color)"/>
      </svg>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.t_maint1, stageBuckets.t_maint1 || [], false, progSuffixFn, '5 周期 × 4 周（non-ETP D46<0.01% 继续联用达沙替尼）')}
      </div>
      <div class="flow-arrow-down" aria-hidden="true"></div>

      <div class="flow-trunk-node">
        ${renderStageNodeHTML(s.t_maint2, stageBuckets.t_maint2 || [], false, progSuffixFn, '共 9 周期(68W)：第 1–5 周期 8W 含 D43 IV，第 6–9 周期 7W 纯口服')}
      </div>
    </div>
  `;
}

export function renderHomeView(container, ctx) {
  const { derivedPatients, protocol, activeProtocolId, uiState } = ctx;
  const filter = uiState.homeFilter || 'inpatient';

  // 仅筛选当前激活方案下的患者渲染在对应流程图上
  const protocolPatients = derivedPatients.filter((dp) => dp.protocolId === activeProtocolId);
  const activePatients = protocolPatients.filter((dp) => dp.status !== 'archived');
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
        <span>近期提醒（${esc(protocol.shortName || '本方案')} · 今日/3天内）· ${reminders.length} 项</span>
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
        <div class="empty-desc">点击下方按钮添加第一位患者，或载入 100 例三方案演示数据体验中高危 B-ALL、低危 B-ALL（含转方案）与 T-ALL 全套查房视图。</div>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary btn-sm" id="home-add-first-btn">+ 添加第一位患者</button>
          <button type="button" class="btn btn-soft btn-sm" id="home-load-demo-btn">载入演示数据</button>
        </div>
      </div>
    `;
  } else if (protocolPatients.length === 0) {
    emptyStateHTML = `
      <div class="empty-card" style="padding:12px 14px">
        <div class="empty-title" style="font-size:14px;margin-bottom:4px">当前方案（${esc(protocol.shortName)}）暂无患者</div>
        <div class="empty-desc" style="margin-bottom:8px;font-size:12.5px">可点击右上角「+ 新建」录入本方案患儿，或在顶部切换查看其他方案。</div>
      </div>
    `;
  } else if (filter === 'inpatient' && inpatientList.length === 0) {
    emptyStateHTML = `
      <div class="empty-card" style="padding:12px 14px">
        <div class="empty-title" style="font-size:14px;margin-bottom:3px">${esc(protocol.shortName)}当前无在院患者</div>
        <div class="empty-desc" style="margin-bottom:0;font-size:12.5px">可切换至“出院”或“全部”查看院外随访患者（共 ${outpatientList.length} 人）。</div>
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

  let flowchartHTML;
  if (activeProtocolId === LR_PROTOCOL_ID) {
    flowchartHTML = renderLrFlowchartHTML(protocol, stageBuckets, activePatients);
  } else if (activeProtocolId === TALL_PROTOCOL_ID) {
    flowchartHTML = renderTallFlowchartHTML(protocol, stageBuckets);
  } else {
    flowchartHTML = renderIhrFlowchartHTML(protocol, stageBuckets);
  }

  container.innerHTML = `
    <div class="segmented-control" role="tablist" aria-label="患者状态筛选">
      <button type="button" class="seg-btn ${filter === 'inpatient' ? 'active' : ''}" data-home-filter="inpatient">在院 (${inpatientList.length})</button>
      <button type="button" class="seg-btn ${filter === 'outpatient' ? 'active' : ''}" data-home-filter="outpatient">出院 (${outpatientList.length})</button>
      <button type="button" class="seg-btn ${filter === 'all' ? 'active' : ''}" data-home-filter="all">全部 (${activePatients.length})</button>
    </div>

    ${emptyStateHTML}
    ${protocolPatients.length > 0 ? reminderHTML : ''}
    ${flowchartHTML}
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

  container.querySelector('#home-add-first-btn')?.addEventListener('click', () => ctx.openNewPatient(activeProtocolId));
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

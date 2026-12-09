// 方案临床要点渲染器与全局「方案速查」三方案手册抽屉（v5.0：支持三方案切换 + 默认「主体用药与监测总览」+ 临床速查表 + 全程通用注意，满足 R1、H4、D2、E2）
import {
  PROTOCOL_REGISTRY,
  LANE_LABELS,
  IT_DOSE_TIERS
} from '../constants.js';
import { computeGroupedStageEvaluations, groupStageEvaluationsByDay } from '../derive.js';
import { esc, openSheet } from '../ui.js';

function precautionLevelMeta(level) {
  if (level === 'danger') return { cls: 'prec-danger', tag: '重点警示' };
  if (level === 'warn' || level === 'warning') return { cls: 'prec-warn', tag: '注意' };
  return { cls: 'prec-info', tag: '提示' };
}

export function stageHasIntrathecal(stage) {
  if (!stage) return false;
  if ((stage.evaluations || []).some((e) => e.type === 'LP')) return true;
  return (stage.regimen || []).some((line) => /鞘注|\bIT\b/i.test(String(line)));
}

/**
 * 渲染三联鞘注剂量表，若传入 patientItTier 则自动高亮患儿当前月龄对应档位
 */
export function renderIntrathecalTableHTML(protocol, patientItTier = null) {
  const refTbl = (protocol?.referenceTables || []).find(
    (t) => t.id === 'tbl_it' || String(t.title || '').includes('鞘注')
  );

  const headers = refTbl?.headers || ['年龄', 'MTX', 'Ara-C', 'DEX', 'NS'];
  const rows = refTbl?.rows || IT_DOSE_TIERS.map((t) => [t.band, t.mtx, t.arac, t.dex, t.ns]);

  const matchRowIndex = (row, idx) => {
    if (!patientItTier) return false;
    const firstCol = String(row?.[0] || '');
    if (patientItTier.index === 0 && (firstCol.includes('<12') || firstCol.includes('＜12') || firstCol.includes('<1岁'))) return true;
    if (patientItTier.index === 1 && (firstCol.includes('12') && firstCol.includes('36'))) return true;
    if (patientItTier.index === 2 && (firstCol.includes('≥36') || firstCol.includes('>=36') || firstCol.includes('≧36') || firstCol.includes('≥3岁'))) return true;
    return idx === patientItTier.index && rows.length === 3;
  };

  return `
    <div style="margin-top:10px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-bottom:5px">
        <span style="font-size:12.5px;font-weight:650;color:var(--text-secondary)">
          ${esc(refTbl?.title || '三联鞘注剂量表')}
        </span>
        ${patientItTier
          ? `<span class="badge badge-inpatient">患儿 ${patientItTier.ageMonths} 月龄 → 适用「${esc(patientItTier.band)}」档</span>`
          : ''
        }
      </div>
      <div class="lab-table-wrap">
        <table class="lab-table">
          <thead>
            <tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${rows.map((r, idx) => {
              const hit = matchRowIndex(r, idx);
              return `
                <tr class="${hit ? 'it-highlight-row' : ''}">
                  ${(r || []).map((cell, ci) => `
                    <td>
                      ${esc(cell)}${hit && ci === 0 ? ' <span class="badge badge-inpatient" style="font-size:10px;padding:1px 5px">当前档</span>' : ''}
                    </td>
                  `).join('')}
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
      ${refTbl?.note ? `<div style="font-size:11px;color:var(--text-tertiary);margin-top:4px">${esc(refTbl.note)}</div>` : ''}
    </div>
  `;
}

/**
 * 渲染单个阶段的完整临床要点（用药计划、启动/推迟门槛、注意事项、评估点、鞘注表）
 */
export function renderStageKeyPointsHTML(stage, protocol, options = {}) {
  if (!stage) return '';
  const {
    patientItTier = null,
    stageProgress = null,
    stageEntry = null,
    patient = null,
    excludeDangerInList = false
  } = options;

  const regimen = stage.regimen || [];
  const criteria = stage.startCriteria || [];
  const precautions = (stage.precautions || []).filter(
    (p) => !(excludeDangerInList && p.level === 'danger')
  );
  const hasPatientDates = Boolean(stageEntry && stageEntry.startDate);
  const evalGroups = hasPatientDates
    ? computeGroupedStageEvaluations(stageEntry, stage, patient)
    : groupStageEvaluationsByDay(stage.evaluations || []);

  const weekInfo = stageProgress?.kind === 'week' ? stageProgress.weekInfo : null;
  const currentWeekBoxHTML = weekInfo ? `
    <div class="week-focus-box">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px">
        <span style="font-weight:700;font-size:13.5px;color:var(--accent)">
          当前周次：第 ${esc(weekInfo.week)} 周${weekInfo.title ? ` · ${esc(weekInfo.title)}` : ''}
        </span>
        ${weekInfo.drugTag ? `<span class="badge badge-inpatient">${esc(weekInfo.drugTag)}</span>` : ''}
      </div>
      ${Array.isArray(weekInfo.regimen) && weekInfo.regimen.length > 0
        ? `<div style="font-size:12.5px;margin-bottom:4px"><strong>本周用药：</strong>${weekInfo.regimen.map((x) => esc(x)).join('；')}</div>`
        : (typeof weekInfo.regimen === 'string' && weekInfo.regimen
            ? `<div style="font-size:12.5px;margin-bottom:4px"><strong>本周用药：</strong>${esc(weekInfo.regimen)}</div>`
            : '')
      }
      ${Array.isArray(weekInfo.checks) && weekInfo.checks.length > 0
        ? `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:4px">
            <span style="font-size:12px;font-weight:650;color:var(--amber)">本周必查：</span>
            ${weekInfo.checks.map((ck) => `<span class="badge badge-placeholder">${esc(ck)}</span>`).join('')}
          </div>`
        : ''
      }
    </div>
  ` : '';

  const cycleNoteHTML = stageProgress?.kind === 'cycle' && stageProgress.lastCycleNote
    ? `<div class="precaution-item prec-warn" style="margin-bottom:8px"><strong>周期提示：</strong>${esc(stageProgress.lastCycleNote)}</div>`
    : '';

  return `
    ${currentWeekBoxHTML}
    ${cycleNoteHTML}

    ${regimen.length > 0 ? `
      <div class="kp-block">
        <div class="kp-title">给药方案与日程</div>
        <ul class="kp-list">
          ${regimen.map((line) => `<li>${esc(line)}</li>`).join('')}
        </ul>
      </div>
    ` : ''}

    ${criteria.length > 0 ? `
      <div class="kp-block">
        <div class="kp-title">启动条件与延迟门槛</div>
        <ul class="kp-list">
          ${criteria.map((line) => `<li>${esc(line)}</li>`).join('')}
        </ul>
      </div>
    ` : ''}

    ${precautions.length > 0 ? `
      <div class="kp-block">
        <div class="kp-title">临床注意事项</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${precautions.map((pr) => {
            const meta = precautionLevelMeta(pr.level);
            return `
              <div class="precaution-item ${meta.cls}">
                <div style="font-weight:650;font-size:13px;margin-bottom:2px">
                  <span class="prec-tag">${meta.tag}</span> ${esc(pr.title || '')}
                </div>
                <div style="font-size:12.5px;line-height:1.4">${esc(pr.detail || '')}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : ''}

    ${stageHasIntrathecal(stage) ? renderIntrathecalTableHTML(protocol, patientItTier) : ''}

    ${evalGroups.length > 0 ? `
      <div class="kp-block" style="margin-top:10px">
        <div class="kp-title">阶段评估与监测节点（共 ${evalGroups.length} 处${hasPatientDates ? ' · 含预计日期' : ''}）</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px">
          ${evalGroups.map((g) => `<span class="badge badge-outpatient">${esc(g.name)}${hasPatientDates && g.date ? ` · ${esc(g.date)}` : ''}</span>`).join('')}
        </div>
      </div>
    ` : ''}
  `;
}

function formatTemplateDaysShort(tpl) {
  if (!tpl) return '';
  if (tpl.scheduleMode === 'range') {
    const s = Number(tpl.startDay) || 1;
    const e = Number(tpl.endDay) || s;
    return s === e ? `D${s}` : `D${s}–${e}`;
  }
  if (Array.isArray(tpl.days) && tpl.days.length > 0) {
    if (tpl.days.length > 6) {
      return `D${tpl.days[0]}..D${tpl.days[tpl.days.length - 1]}(${tpl.days.length}次)`;
    }
    return `D${tpl.days.join(',')}`;
  }
  return '';
}

function collectStageDrugOverviewRows(stage) {
  const rows = [];
  if (Array.isArray(stage.chemoTemplates) && stage.chemoTemplates.length > 0) {
    for (const tpl of stage.chemoTemplates) {
      rows.push({
        variantLabel: '',
        drug: tpl.drug,
        dose: tpl.perUnit || (tpl.unitDose != null ? `${tpl.unitDose} ${tpl.unit || ''}` : '按分档'),
        maxNote: tpl.maxDose != null ? `极量 ${tpl.maxDose}${tpl.unit || ''}` : '',
        route: tpl.route || '',
        schedule: formatTemplateDaysShort(tpl)
      });
    }
  } else if (stage.chemoTemplatesByVariant && typeof stage.chemoTemplatesByVariant === 'object') {
    const variantTitleMap = {
      dnr: 'DNR周期',
      ven: 'VEN周期',
      oral: '口服周期(W4/8/12)',
      pulse: '脉冲周期(W6/10)',
      c1_7: '第1–7周期',
      c8: '第8周期(无IV)',
      das: '联用Das支线',
      no_das: '无Das支线',
      hht: 'HHT支线',
      c1_5: '第1–5周期(含IV)',
      c1_5_das: '第1–5周期(+Das)',
      c6_9: '第6–9周期(纯口服)',
      c6_9_das: '第6–9周期(+Das)'
    };
    const seenSig = new Set();
    for (const [vKey, tpls] of Object.entries(stage.chemoTemplatesByVariant)) {
      const vLabel = variantTitleMap[vKey] || vKey;
      for (const tpl of tpls || []) {
        const sig = `${tpl.drug}|${tpl.perUnit}|${formatTemplateDaysShort(tpl)}`;
        if (seenSig.has(sig)) continue;
        seenSig.add(sig);
        rows.push({
          variantLabel: vLabel,
          drug: tpl.drug,
          dose: tpl.perUnit || (tpl.unitDose != null ? `${tpl.unitDose} ${tpl.unit || ''}` : '按分档'),
          maxNote: tpl.maxDose != null ? `极量 ${tpl.maxDose}${tpl.unit || ''}` : '',
          route: tpl.route || '',
          schedule: formatTemplateDaysShort(tpl)
        });
      }
    }
  }
  return rows;
}

function renderProtocolOverviewTabHTML(protocol, laneFilter = 'all') {
  const summary = protocol?.protocolSummary || null;
  const stages = Array.isArray(protocol?.stages) ? protocol.stages : [];

  const uniqueLanes = [];
  for (const st of stages) {
    const lk = st.lane || 'common';
    if (!uniqueLanes.includes(lk)) uniqueLanes.push(lk);
  }

  const visibleStages = laneFilter === 'all'
    ? stages
    : stages.filter((st) => (st.lane || 'common') === laneFilter);

  const summaryCardHTML = summary ? `
    <div class="qref-summary-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
        <span style="font-size:13.5px;font-weight:750;color:var(--text-primary)">方案全景与核心特征</span>
        ${summary.totalDuration ? `<span class="badge badge-inpatient">${esc(summary.totalDuration)}</span>` : ''}
      </div>
      ${summary.overview ? `<div style="font-size:12.5px;color:var(--text-secondary);line-height:1.48;margin-bottom:8px">${esc(summary.overview)}</div>` : ''}
      ${Array.isArray(summary.coreHighlights) && summary.coreHighlights.length > 0 ? `
        <ul class="qref-highlight-list">
          ${summary.coreHighlights.map((hl) => `<li>${esc(hl)}</li>`).join('')}
        </ul>
      ` : ''}
    </div>
  ` : '';

  const laneFilterHTML = uniqueLanes.length > 1 ? `
    <div class="qref-lane-pills">
      <button type="button" class="chip-filter-btn ${laneFilter === 'all' ? 'active' : ''}" data-qref-lane="all">全部阶段 (${stages.length})</button>
      ${uniqueLanes.map((lk) => {
        const cnt = stages.filter((s) => (s.lane || 'common') === lk).length;
        return `<button type="button" class="chip-filter-btn ${laneFilter === lk ? 'active' : ''}" data-qref-lane="${esc(lk)}">${esc(LANE_LABELS[lk] || lk)} (${cnt})</button>`;
      }).join('')}
    </div>
  ` : '';

  const stagesHTML = visibleStages.map((st, idx) => {
    const laneText = LANE_LABELS[st.lane] || st.lane || '主干';
    let spanText = `${st.durationDays} 天`;
    if (Array.isArray(st.weekRange) && st.weekRange.length === 2) {
      spanText = `W${st.weekRange[0]}–W${st.weekRange[1]}（${st.durationDays}天）`;
    } else if (st.cycleConfig) {
      spanText = `共 ${st.cycleConfig.totalCycles} 周期（${st.durationDays}天）`;
    }

    const drugRows = collectStageDrugOverviewRows(st);
    const evalGroups = groupStageEvaluationsByDay(st.evaluations || []);
    const criteria = Array.isArray(st.startCriteria) ? st.startCriteria : [];
    const keyPrecs = (st.precautions || []).filter((p) => p.level === 'danger' || p.level === 'warn');

    const drugsBlockHTML = drugRows.length > 0
      ? `
        <div class="qref-stage-sec">
          <div class="qref-sec-label">💊 主体药物、标准剂量与给药日程</div>
          <div class="qref-drug-grid">
            ${drugRows.map((dr) => `
              <div class="qref-drug-row">
                <div class="qref-drug-name">
                  ${dr.variantLabel ? `<span class="qref-var-tag">${esc(dr.variantLabel)}</span>` : ''}
                  <strong>${esc(dr.drug)}</strong>
                </div>
                <div class="qref-drug-meta">
                  <span class="qref-dose-pill">${esc(dr.dose)}</span>
                  ${dr.maxNote ? `<span class="qref-cap-pill">${esc(dr.maxNote)}</span>` : ''}
                  ${dr.schedule ? `<span class="qref-day-pill">${esc(dr.schedule)}</span>` : ''}
                  ${dr.route ? `<span class="qref-route-txt">${esc(dr.route)}</span>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `
      : ((st.regimen || []).length > 0
        ? `
          <div class="qref-stage-sec">
            <div class="qref-sec-label">💊 给药方案</div>
            <ul class="kp-list" style="margin:0">${st.regimen.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
          </div>
        `
        : '');

    const evalsBlockHTML = evalGroups.length > 0 ? `
      <div class="qref-stage-sec">
        <div class="qref-sec-label">🎯 核心骨穿 / MRD / 腰穿与监测节点（${evalGroups.length}）</div>
        <div style="display:flex;flex-wrap:wrap;gap:5px">
          ${evalGroups.map((g) => {
            const isBmMrd = g.evalType === 'MRD' || g.evalType === 'BM' || /骨穿|MRD/i.test(g.name);
            const isLp = g.evalType === 'LP' || /腰穿|鞘注/i.test(g.name);
            const cls = isBmMrd ? 'qref-ev-mrd' : (isLp ? 'qref-ev-lp' : 'qref-ev-other');
            return `<span class="qref-ev-chip ${cls}">${esc(g.name)}</span>`;
          }).join('')}
        </div>
      </div>
    ` : '';

    const criteriaBlockHTML = criteria.length > 0 ? `
      <div class="qref-stage-sec">
        <div class="qref-sec-label">🚦 启动门槛</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.45">${criteria.map((c) => esc(c)).join('；')}</div>
      </div>
    ` : '';

    const warnBlockHTML = keyPrecs.length > 0 ? `
      <div class="qref-stage-sec" style="margin-bottom:0">
        <div style="display:flex;flex-direction:column;gap:4px">
          ${keyPrecs.slice(0, 2).map((pr) => `
            <div style="font-size:11.5px;line-height:1.4;padding:4px 7px;border-radius:6px;background:${pr.level === 'danger' ? 'var(--red-soft)' : 'var(--amber-soft)'};color:${pr.level === 'danger' ? 'var(--red)' : 'var(--text-primary)'}">
              <strong>${pr.level === 'danger' ? '警示' : '注意'} · ${esc(pr.title || '')}：</strong>${esc(pr.detail || '')}
            </div>
          `).join('')}
        </div>
      </div>
    ` : '';

    return `
      <div class="qref-stage-card">
        <div class="qref-stage-head">
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="qref-stage-idx">${idx + 1}</span>
              <span style="font-size:14px;font-weight:750;color:var(--text-primary)">${esc(st.name)}</span>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            <span class="badge badge-outpatient" style="font-size:10.5px">${esc(laneText)}</span>
            <span class="badge badge-inpatient" style="font-size:10.5px">${esc(spanText)}</span>
          </div>
        </div>
        ${drugsBlockHTML}
        ${evalsBlockHTML}
        ${criteriaBlockHTML}
        ${warnBlockHTML}
      </div>
    `;
  }).join('');

  return `
    ${summaryCardHTML}
    ${laneFilterHTML}
    <div style="display:flex;flex-direction:column;gap:10px">
      ${stagesHTML}
    </div>
  `;
}

/**
 * 打开全局「方案速查」底部抽屉（v5.0：顶部三方案切换 + 默认 Tab 1「主体用药与监测」+ Tab 2「临床速查表」+ Tab 3「全程通用注意」，满足 R1 & E2）
 */
export function openProtocolQuickRefModal(initialProtocol, protocolsMap = null, initialProtocolId = null) {
  let currentPid = initialProtocolId || initialProtocol?.id || PROTOCOL_REGISTRY[0].id;
  let activeTab = 'overview'; // R1 默认展示「主体用药与监测总览」
  let laneFilter = 'all';

  const getActiveProtocol = () => {
    if (protocolsMap && protocolsMap[currentPid]) {
      return protocolsMap[currentPid];
    }
    return initialProtocol;
  };

  const renderInner = (container) => {
    const protocol = getActiveProtocol();
    const globalPrecs = protocol?.globalPrecautions || [];
    const refTables = protocol?.referenceTables || [];
    const stagesCount = (protocol?.stages || []).length;

    const hasMultiProtocols = Boolean(protocolsMap && Object.keys(protocolsMap).length > 1);
    const protoSwitchHTML = hasMultiProtocols ? `
      <div class="proto-switch-bar qref-proto-bar" role="tablist" aria-label="速查方案切换" style="margin-bottom:8px">
        ${PROTOCOL_REGISTRY.map((reg) => {
          const pObj = protocolsMap[reg.id];
          if (!pObj) return '';
          const isAct = currentPid === reg.id;
          return `
            <button type="button" class="proto-pill ${isAct ? 'active' : ''}" data-qref-proto="${esc(reg.id)}">
              <span class="proto-dot" style="background:${esc(pObj.accentColor || reg.accentColor)}"></span>
              <span>${esc(pObj.shortName || reg.shortName)}</span>
            </button>
          `;
        }).join('')}
      </div>
    ` : '';

    const tablesHTML = refTables.length === 0
      ? `<div style="font-size:13px;color:var(--text-tertiary);text-align:center;padding:20px 0">暂无内置速查表数据</div>`
      : refTables.map((tbl) => `
          <div class="ref-table-card">
            <div class="ref-table-title">${esc(tbl.title || '')}</div>
            <div class="lab-table-wrap">
              <table class="lab-table ref-data-table">
                <thead>
                  <tr>${(tbl.headers || []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
                </thead>
                <tbody>
                  ${(tbl.rows || []).map((row) => `
                    <tr>
                      ${(row || []).map((cell) => `<td>${esc(cell)}</td>`).join('')}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            ${tbl.note ? `<div class="ref-table-note">${esc(tbl.note)}</div>` : ''}
          </div>
        `).join('');

    const precsHTML = globalPrecs.length === 0
      ? `<div style="font-size:13px;color:var(--text-tertiary);text-align:center;padding:20px 0">暂无全程通用注意事项</div>`
      : `<div style="display:flex;flex-direction:column;gap:8px">
          ${globalPrecs.map((gp) => {
            const meta = precautionLevelMeta(gp.level);
            return `
              <div class="precaution-item ${meta.cls}">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px">
                  <span class="prec-tag">${esc(gp.category || meta.tag)}</span>
                  <strong style="font-size:13.5px">${esc(gp.title || '')}</strong>
                </div>
                <div style="font-size:12.5px;line-height:1.44">${esc(gp.detail || '')}</div>
              </div>
            `;
          }).join('')}
        </div>`;

    const tabContentHTML = activeTab === 'overview'
      ? renderProtocolOverviewTabHTML(protocol, laneFilter)
      : (activeTab === 'tables' ? tablesHTML : precsHTML);

    container.innerHTML = `
      ${protoSwitchHTML}
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;text-align:center">
        依据：<strong>${esc(protocol?.name || 'CCCG-ALL-2025')}</strong> ${esc(protocol?.protocolVersion || '')}
      </div>
      <div class="segmented-control" style="grid-template-columns: 1.25fr 1fr 1fr;margin-bottom:12px">
        <button type="button" class="seg-btn ${activeTab === 'overview' ? 'active' : ''}" data-qref-tab="overview">用药与监测 (${stagesCount})</button>
        <button type="button" class="seg-btn ${activeTab === 'tables' ? 'active' : ''}" data-qref-tab="tables">速查表 (${refTables.length})</button>
        <button type="button" class="seg-btn ${activeTab === 'precautions' ? 'active' : ''}" data-qref-tab="precautions">通用注意 (${globalPrecs.length})</button>
      </div>
      <div>
        ${tabContentHTML}
      </div>
    `;

    container.querySelectorAll('[data-qref-proto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPid = btn.getAttribute('data-qref-proto');
        if (nextPid && nextPid !== currentPid) {
          currentPid = nextPid;
          laneFilter = 'all';
          renderInner(container);
        }
      });
    });

    container.querySelectorAll('[data-qref-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-qref-tab');
        renderInner(container);
      });
    });

    container.querySelectorAll('[data-qref-lane]').forEach((btn) => {
      btn.addEventListener('click', () => {
        laneFilter = btn.getAttribute('data-qref-lane') || 'all';
        renderInner(container);
      });
    });
  };

  openSheet({
    title: '方案速查手册（三方案）',
    bodyHTML: '<div id="qref-sheet-inner"></div>',
    onMount: (c) => renderInner(c.querySelector('#qref-sheet-inner'))
  });
}

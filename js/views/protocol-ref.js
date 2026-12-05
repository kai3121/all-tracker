// 方案临床要点渲染器与全局「方案速查」抽屉（满足验收标准 H1、H4、D2、E2）
import { IT_DOSE_TIERS } from '../constants.js';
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
 * 渲染三联鞘注剂量表（表5.6.4），若传入 patientItTier 则自动高亮患儿当前月龄对应档位（D2）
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
          三联鞘注剂量（表5.6.4）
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
    excludeDangerInList = false
  } = options;

  const regimen = stage.regimen || [];
  const criteria = stage.startCriteria || [];
  const precautions = (stage.precautions || []).filter(
    (p) => !(excludeDangerInList && p.level === 'danger')
  );
  const hasPatientDates = Boolean(stageEntry && stageEntry.startDate);
  const evalGroups = hasPatientDates
    ? computeGroupedStageEvaluations(stageEntry, stage)
    : groupStageEvaluationsByDay(stage.evaluations || []);

  // 若处于间期或再诱导且有当前周次信息，展示本周专属给药与必查项（D2）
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
    ? `<div class="precaution-item prec-warn" style="margin-bottom:8px"><strong>末周期提示：</strong>${esc(stageProgress.lastCycleNote)}</div>`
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

/**
 * 打开全局「方案速查」底部抽屉（满足 E2：全程通用注意事项 + 6 张临床参考速查表）
 */
export function openProtocolQuickRefModal(protocol) {
  const globalPrecs = protocol?.globalPrecautions || [];
  const refTables = protocol?.referenceTables || [];
  let activeTab = 'tables'; // 默认展示速查表，或可一键切换通用注意

  const renderInner = (container) => {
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

    container.innerHTML = `
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;text-align:center">
        依据：${esc(protocol?.name || 'CCCG-I/HR-B-ALL-2025')} ${esc(protocol?.protocolVersion || 'V1.2')}
      </div>
      <div class="segmented-control" style="grid-template-columns: 1fr 1fr;margin-bottom:12px">
        <button type="button" class="seg-btn ${activeTab === 'tables' ? 'active' : ''}" data-qref-tab="tables">临床速查表 (${refTables.length})</button>
        <button type="button" class="seg-btn ${activeTab === 'precautions' ? 'active' : ''}" data-qref-tab="precautions">全程通用注意 (${globalPrecs.length})</button>
      </div>
      <div>
        ${activeTab === 'tables' ? tablesHTML : precsHTML}
      </div>
    `;

    container.querySelectorAll('[data-qref-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-qref-tab');
        renderInner(container);
      });
    });
  };

  openSheet({
    title: '方案速查手册',
    bodyHTML: '<div id="qref-sheet-inner"></div>',
    onMount: (c) => renderInner(c.querySelector('#qref-sheet-inner'))
  });
}

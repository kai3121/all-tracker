// 「患者」查房与随访列表页（v5.0：支持顶部「全部 / 中高危B / 低危B / T-ALL」跨方案过滤、方案徽章、低危升级提示标识、出院回院紧迫度排序与中文输入法无抖动搜索）
import { checkLabAbnormal, COMPLICATION_STATUS_META } from '../constants.js';
import { diffDays, todayStr, getOutpatientUrgency, sortOutpatientsByUrgency } from '../derive.js';
import { esc } from '../ui.js';

function renderLabPillHTML(label, key, val) {
  if (val === null || val === undefined || val === '') {
    return `<span class="ward-lab-pill">${esc(label)} —</span>`;
  }
  const chk = checkLabAbnormal(key, val);
  const cls = chk.level === 'critical'
    ? 'is-critical'
    : (chk.level === 'warn' ? 'is-warn' : '');
  return `<span class="ward-lab-pill ${cls}">${esc(label)} <strong>${esc(val)}${esc(chk.arrow)}</strong></span>`;
}

function renderProtoBadgeHTML(dp) {
  return `<span class="proto-tag-pill" style="border-color:${esc(dp.protocolAccentColor)};color:${esc(dp.protocolAccentColor)}">${esc(dp.protocolTabLabel)}</span>`;
}

function renderInpatientWardCardHTML(dp, today) {
  const p = dp.patient;
  const bed = dp.currentBed || '待分';
  const stageText = dp.currentStage
    ? `${dp.currentStage.short || dp.currentStage.name}${dp.stageProgress ? ` · ${dp.stageProgress.detailLabel}` : ''} · D${dp.stageDay ?? '—'}`
    : '阶段异常';

  const lab = dp.latestLab;
  const labHTML = lab
    ? `
      <div class="ward-labs-row">
        ${renderLabPillHTML('ANC', 'anc', lab.anc)}
        ${renderLabPillHTML('PLT', 'plt', lab.plt)}
        ${renderLabPillHTML('Hb', 'hb', lab.hb)}
        ${lab.crp != null ? renderLabPillHTML('CRP', 'crp', lab.crp) : ''}
        <span style="font-size:11px;color:var(--text-tertiary);margin-left:auto" class="nowrap-date">${esc(lab.date.slice(5))}</span>
      </div>
    `
    : `<div class="ward-labs-row"><span style="font-size:12px;color:var(--text-tertiary)">暂无近期血象记录</span></div>`;

  const activeComps = dp.activeComplications || [];
  const compBadgesHTML = activeComps.length > 0
    ? activeComps.map((c) => {
        const stMeta = COMPLICATION_STATUS_META[c.status] || COMPLICATION_STATUS_META.active;
        const cls = c.status === 'active' ? 'badge-overdue' : 'badge-placeholder';
        return `<span class="badge ${cls}">⚠ ${esc(c.title || c.category)}${c.grade ? ` G${esc(c.grade)}` : ''} · ${esc(stMeta.label)}</span>`;
      }).join('')
    : `<span class="badge badge-archived" style="opacity:0.85">平稳 · 无活动并发症</span>`;

  const lrUpgradeChip = dp.lrUpgradeAlert
    ? `<span class="badge badge-placeholder" style="background:var(--amber-soft);color:var(--amber)">⚠️ ${esc(dp.lrUpgradeAlert.timepoint)} MRD达转方案阈值</span>`
    : '';

  const dueItems = [];
  for (const td of dp.dueOrOverdueTodos || []) {
    const d = diffDays(today, td.date);
    const isOver = d !== null && d < 0;
    dueItems.push({
      overdue: isOver,
      prefix: isOver ? `超期${Math.abs(d)}d` : '今日',
      text: td.text
    });
  }
  if (dp.nextMilestone && (dp.nextMilestone.daysAway === 0 || dp.nextMilestone.overdue)) {
    dueItems.push({
      overdue: Boolean(dp.nextMilestone.overdue),
      prefix: dp.nextMilestone.overdue ? '节点超期' : '今日节点',
      text: dp.nextMilestone.name
    });
  }

  const todosHTML = dueItems.length > 0
    ? `
      <div class="ward-todos-box">
        ${dueItems.slice(0, 3).map((it) => `
          <div class="ward-todo-line ${it.overdue ? 'is-overdue' : ''}">
            <span class="ward-todo-tag">${esc(it.prefix)}</span>
            <span class="ward-todo-text">${esc(it.text)}</span>
          </div>
        `).join('')}
        ${dueItems.length > 3 ? `<div style="font-size:11px;color:var(--text-tertiary)">还有 ${dueItems.length - 3} 项待处理…</div>` : ''}
      </div>
    `
    : `<div style="font-size:11.5px;color:var(--text-tertiary);margin-top:4px">今日无待办或超期事项</div>`;

  return `
    <button type="button" class="ward-round-card" data-open-pt="${esc(p.id)}">
      <div class="ward-card-top">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
          <span class="ward-bed-pill">${esc(bed)}床</span>
          <span class="ward-initials">${esc(p.initials)}</span>
          ${renderProtoBadgeHTML(dp)}
          <span class="badge badge-outpatient">${esc(dp.branchLabel)}</span>
          ${p.diagnosis?.riskGroup ? `<span class="badge ${p.diagnosis.riskGroup === 'HR' ? 'badge-overdue' : 'badge-inpatient'}">${esc(p.diagnosis.riskGroup)}</span>` : ''}
        </div>
        <span style="font-size:11.5px;color:var(--text-tertiary);flex-shrink:0">${esc(dp.ageText)} ›</span>
      </div>

      <div class="ward-stage-line ${dp.stageAnomaly || (dp.stageProgress?.overdueDays > 0) ? 'is-overdue' : ''}">
        ${esc(stageText)}
      </div>

      ${labHTML}

      <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px">
        ${lrUpgradeChip}
        ${compBadgesHTML}
      </div>

      ${todosHTML}
    </button>
  `;
}

function renderOutpatientRowHTML(dp, today) {
  const p = dp.patient;
  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const stageText = dp.currentStage
    ? `${dp.currentStage.short || dp.currentStage.name}${dp.stageProgress ? ` · ${dp.stageProgress.shortLabel}` : ''} · D${dp.stageDay ?? '—'}`
    : '阶段异常';
  const activeCount = (dp.activeComplications || []).length;
  const urgency = getOutpatientUrgency(dp, today);

  return `
    <button type="button" class="list-row ${urgency.isOverdue ? 'outpatient-overdue-row' : ''}" data-open-pt="${esc(p.id)}">
      <div style="min-width:0;flex:1">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span style="font-size:15.5px;font-weight:750">${esc(p.initials)}</span>
          ${renderProtoBadgeHTML(dp)}
          ${urgency.isOverdue ? `<span class="badge badge-overdue">⚠ 超期 ${urgency.overdueDays} 天 · 待回院</span>` : ''}
          ${dp.lrUpgradeAlert ? `<span class="badge badge-placeholder" style="background:var(--amber-soft);color:var(--amber)">⚠️ 达转方案阈值</span>` : ''}
          <span class="badge badge-outpatient">${esc(dp.branchLabel)}</span>
          <span style="font-size:12.5px;font-weight:650;color:var(--accent)">${esc(stageText)}</span>
          ${activeCount > 0 ? `<span class="badge badge-placeholder">并发症 ${activeCount}</span>` : ''}
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:3px">
          住院号 ${esc(p.mrn)} · ${sexLabel} · ${esc(dp.ageText)}
        </div>
        ${urgency.hasNext ? `
          <div style="font-size:12px;margin-top:2px;color:${urgency.isOverdue ? 'var(--red)' : 'var(--text-tertiary)'};font-weight:${urgency.isOverdue ? '650' : '400'}">
            下一节点：${esc(urgency.reason)}${urgency.date ? ` · <span class="nowrap-date">${esc(urgency.date)}</span>` : ''}（${esc(urgency.relativeText)}）
          </div>
        ` : ''}
      </div>
      <span style="color:var(--text-tertiary);font-size:18px;flex-shrink:0">›</span>
    </button>
  `;
}

function renderArchivedRowHTML(dp) {
  const p = dp.patient;
  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const finishDate = dp.lastStageEntry?.endDate || '—';
  const rawSpan = p.enrollDate && dp.lastStageEntry?.endDate
    ? diffDays(p.enrollDate, dp.lastStageEntry.endDate)
    : null;
  const totalDays = rawSpan !== null ? rawSpan + 1 : null;

  return `
    <button type="button" class="list-row" data-open-pt="${esc(p.id)}">
      <div style="min-width:0;flex:1">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span style="font-size:15.5px;font-weight:750">${esc(p.initials)}</span>
          ${renderProtoBadgeHTML(dp)}
          <span class="badge badge-archived">已结疗</span>
          <span class="badge badge-outpatient">${esc(dp.branchLabel)}</span>
        </div>
        <div style="font-size:12.5px;color:var(--text-secondary);margin-top:3px">
          住院号 ${esc(p.mrn)} · ${sexLabel} · ${esc(dp.ageText)}
        </div>
        <div style="font-size:12px;color:var(--text-tertiary);margin-top:2px">
          <span class="nowrap-date">入组 ${esc(p.enrollDate)}</span> → <span class="nowrap-date">结疗 ${esc(finishDate)}</span>${totalDays !== null ? `（总疗程 ${totalDays} 天）` : ''}
        </div>
      </div>
      <span style="color:var(--text-tertiary);font-size:18px;flex-shrink:0">›</span>
    </button>
  `;
}

function buildFilteredListHTML(seg, queryRaw, lists, today) {
  const q = String(queryRaw || '').trim().toUpperCase();
  let activeList = lists.inpatient;
  if (seg === 'outpatient') activeList = lists.outpatient;
  else if (seg === 'archived') activeList = lists.archived;

  const filtered = activeList.filter((dp) => {
    if (!q) return true;
    const initHit = String(dp.patient.initials || '').toUpperCase().includes(q);
    const mrnHit = String(dp.patient.mrn || '').toUpperCase().includes(q);
    const bedHit = dp.currentBed && String(dp.currentBed).toUpperCase().includes(q);
    const phoneHit = dp.patient.phone && String(dp.patient.phone).includes(q);
    const protoHit = String(dp.protocolShortName || '').toUpperCase().includes(q);
    return Boolean(initHit || mrnHit || bedHit || phoneHit || protoHit);
  });

  if (filtered.length === 0) {
    const emptyTexts = {
      inpatient: q ? '未匹配到符合条件的在院患者' : '当前筛选方案无在院患者',
      outpatient: q ? '未匹配到符合条件的出院随访患者' : '当前筛选方案无出院随访患者',
      archived: q ? '未匹配到符合条件的已结疗患者' : '暂无已结疗归档患者'
    };
    return `
      <div class="empty-card" style="margin-top:8px">
        <div class="empty-title" style="font-size:15px">${esc(emptyTexts[seg] || '暂无记录')}</div>
        <div class="empty-desc" style="margin-bottom:0">
          ${q ? '请尝试修改或清空上方缩写/住院号过滤词。' : '可在顶部切换「全部 / 中高危B / 低危B / T-ALL」，或点击右上角「+ 新建」。'}
        </div>
      </div>
    `;
  }

  if (seg === 'inpatient') {
    return `
      <div class="ward-cards-stack">
        ${filtered.map((dp) => renderInpatientWardCardHTML(dp, today)).join('')}
      </div>
    `;
  }

  if (seg === 'outpatient') {
    return `
      <div class="group-card">
        ${filtered.map((dp) => renderOutpatientRowHTML(dp, today)).join('')}
      </div>
    `;
  }

  return `
    <div class="group-card">
      ${filtered.map((dp) => renderArchivedRowHTML(dp)).join('')}
    </div>
  `;
}

function bindOpenPatientButtons(regionEl, ctx) {
  regionEl?.querySelectorAll('[data-open-pt]').forEach((card) => {
    card.addEventListener('click', () => {
      ctx.openPatient(card.getAttribute('data-open-pt'));
    });
  });
}

export function renderPatientsView(container, ctx) {
  const today = todayStr();
  if (!ctx.uiState.patientsSeg) ctx.uiState.patientsSeg = 'inpatient';
  if (ctx.uiState.patientsQuery === undefined) ctx.uiState.patientsQuery = '';

  const seg = ctx.uiState.patientsSeg;
  const queryRaw = ctx.uiState.patientsQuery || '';
  const protoFilter = ctx.uiState.listProtocolFilter || 'all';

  const basePatients = protoFilter === 'all'
    ? ctx.derivedPatients
    : ctx.derivedPatients.filter((dp) => dp.protocolId === protoFilter);

  const lists = {
    inpatient: basePatients
      .filter((dp) => dp.status === 'inpatient')
      .sort((a, b) => String(a.currentBed || '999').localeCompare(String(b.currentBed || '999'), 'zh-CN', { numeric: true })),
    outpatient: sortOutpatientsByUrgency(
      basePatients.filter((dp) => dp.status === 'outpatient'),
      today
    ),
    archived: basePatients
      .filter((dp) => dp.status === 'archived')
      .sort((a, b) => {
        const endA = a.lastStageEntry?.endDate || a.patient.updatedAt || '';
        const endB = b.lastStageEntry?.endDate || b.patient.updatedAt || '';
        return String(endB).localeCompare(String(endA));
      })
  };

  container.innerHTML = `
    <div class="segmented-control" role="tablist" aria-label="患者分类">
      <button type="button" class="seg-btn ${seg === 'inpatient' ? 'active' : ''}" data-pt-seg="inpatient">在院 (${lists.inpatient.length})</button>
      <button type="button" class="seg-btn ${seg === 'outpatient' ? 'active' : ''}" data-pt-seg="outpatient">出院 (${lists.outpatient.length})</button>
      <button type="button" class="seg-btn ${seg === 'archived' ? 'active' : ''}" data-pt-seg="archived">已结疗 (${lists.archived.length})</button>
    </div>

    <div class="patient-filter-bar">
      <input
        id="pt-search-input"
        class="patient-filter-input"
        type="search"
        placeholder="按姓名缩写 / 住院号 / 床号 / 电话过滤…"
        value="${esc(queryRaw)}"
        autocomplete="off"
      >
      <button type="button" class="patient-filter-clear" id="pt-search-clear-btn" style="display:${queryRaw ? 'block' : 'none'}">清除</button>
    </div>

    <div id="pt-list-region">
      ${buildFilteredListHTML(seg, queryRaw, lists, today)}
    </div>
  `;

  const listRegionEl = container.querySelector('#pt-list-region');
  const searchInput = container.querySelector('#pt-search-input');
  const clearBtn = container.querySelector('#pt-search-clear-btn');
  bindOpenPatientButtons(listRegionEl, ctx);

  container.querySelectorAll('[data-pt-seg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.uiState.patientsSeg = btn.getAttribute('data-pt-seg');
      ctx.rerender();
    });
  });

  let isComposing = false;
  const applyLiveFilter = () => {
    if (!listRegionEl) return;
    listRegionEl.innerHTML = buildFilteredListHTML(ctx.uiState.patientsSeg, ctx.uiState.patientsQuery, lists, today);
    bindOpenPatientButtons(listRegionEl, ctx);
  };

  searchInput?.addEventListener('compositionstart', () => {
    isComposing = true;
  });

  searchInput?.addEventListener('compositionend', () => {
    isComposing = false;
    ctx.uiState.patientsQuery = searchInput.value;
    if (clearBtn) clearBtn.style.display = searchInput.value ? 'block' : 'none';
    applyLiveFilter();
  });

  searchInput?.addEventListener('input', () => {
    ctx.uiState.patientsQuery = searchInput.value;
    if (clearBtn) clearBtn.style.display = searchInput.value ? 'block' : 'none';
    if (!isComposing) {
      applyLiveFilter();
    }
  });

  clearBtn?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    ctx.uiState.patientsQuery = '';
    clearBtn.style.display = 'none';
    applyLiveFilter();
    searchInput?.focus();
  });
}

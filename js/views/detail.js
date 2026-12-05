// 患者治疗主页（满足 v4.0 验收标准 T1–T5 及 P1–P5）
// 顶部摘要（含更改阶段 + 复制脱敏摘要）→ 临床操作栏 → 本阶段按日笔记与往期阶段档案 → 本阶段评估点闭环与小日历 → 本阶段血象 SVG 趋势与化验 → 三大子页入口 → 折叠方案要点
import { checkLabAbnormal, nowISO } from '../constants.js';
import {
  todayStr,
  addDays,
  diffDays,
  isOpenDate,
  sortStageHistory,
  resolveSubCycleSchedule,
  collectSinglePatientSchedule,
  getDefaultCycleKeyForStage,
  findEvalResultForItem,
  getStageLabs,
  stageHasVenOrVcr,
  applyArchivePatient,
  applyUnarchivePatient,
  formatPatientSummaryText,
  formatRelativeDays
} from '../derive.js';
import { openICSFile } from '../ics.js';
import {
  esc,
  confirmDialog,
  showToast,
  copyTextToClipboard,
  renderAncPltTrendSvgHTML
} from '../ui.js';
import { renderStageKeyPointsHTML } from './protocol-ref.js';
import {
  openAdmissionModal,
  openAdvanceStageModal,
  openChangeStageModal,
  openStageNoteModal,
  openEvalResultModal,
  openStageArchiveModal,
  openLabModal,
  openTodoModal
} from './detail-modals.js';

function clonePatient(p) {
  return structuredClone ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function formatUTCYMD(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildMiniMonthGrid(year, month) {
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const startDow = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prevMonthDays = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();

  const cells = [];
  for (let i = startDow - 1; i >= 0; i--) {
    const d = prevMonthDays - i;
    const dt = new Date(Date.UTC(year, month - 2, d));
    cells.push({ dateStr: formatUTCYMD(dt), dayNum: d, inMonth: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(Date.UTC(year, month - 1, d));
    cells.push({ dateStr: formatUTCYMD(dt), dayNum: d, inMonth: true });
  }
  while (cells.length % 7 !== 0) {
    const nextDay = cells.length - (startDow + daysInMonth) + 1;
    const dt = new Date(Date.UTC(year, month, nextDay));
    cells.push({ dateStr: formatUTCYMD(dt), dayNum: dt.getUTCDate(), inMonth: false });
  }
  return cells;
}

function computeEvalScheduledMeta(stageEntry, stage, ev) {
  const schedule = resolveSubCycleSchedule(stageEntry, stage);
  const rawOffset = Number(ev.dayOffset);
  const calendarSpan = rawOffset <= 1 ? 0 : rawOffset - 1;
  let cycleKey = null;
  if (schedule.length > 0) {
    for (const sc of schedule) {
      const checkOff = rawOffset <= 0 ? 1 : rawOffset;
      if (checkOff >= sc.stdStartOffset && checkOff <= sc.stdEndOffset) {
        if (stage.id === 'interim' || stage.id === 'maint1' || stage.id === 'maint2') {
          cycleKey = sc.id;
        }
        if (rawOffset > 0) {
          return {
            date: addDays(sc.effectiveStartDate, rawOffset - sc.stdStartOffset),
            cycleKey
          };
        }
      }
    }
  }
  return {
    date: addDays(stageEntry.startDate, calendarSpan),
    cycleKey
  };
}

export function renderDetailView(container, dp, ctx) {
  if (!dp) {
    container.innerHTML = `
      <div class="empty-card">
        <div class="empty-title">未找到该患者</div>
        <div class="empty-desc">该患者可能已被删除。</div>
        <button type="button" class="btn btn-primary btn-sm" id="back-home-btn">返回</button>
      </div>
    `;
    container.querySelector('#back-home-btn')?.addEventListener('click', () => ctx.goBack());
    return;
  }

  const p = dp.patient;
  const today = todayStr();
  const [ty, tm] = today.split('-').map(Number);

  if (!ctx.uiState.ptCal || ctx.uiState.ptCal.patientId !== p.id) {
    ctx.uiState.ptCal = {
      patientId: p.id,
      showGrid: false,
      year: ty,
      month: tm,
      selectedDate: null
    };
  }
  const ptCal = ctx.uiState.ptCal;

  if (ctx.uiState.collapsedSections.hub_stage_guide === undefined) {
    ctx.uiState.collapsedSections.hub_stage_guide = true;
  }
  const guideCollapsed = Boolean(ctx.uiState.collapsedSections.hub_stage_guide);

  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const bedDisplay = dp.status === 'inpatient' ? `${dp.currentBed || '待分'}床` : '院外随访';

  let stageDisplay = '';
  if (dp.status === 'archived') {
    stageDisplay = `已完成全部疗程（${dp.lastStage?.name || '维持治疗2'}）`;
  } else if (dp.currentStage) {
    const progSuffix = dp.stageProgress ? ` · ${dp.stageProgress.detailLabel}` : '';
    stageDisplay = `${dp.currentStage.name} · 第 ${dp.stageDay ?? '—'} 天（D${dp.stageDay ?? '—'}）${progSuffix}`;
  } else {
    stageDisplay = '阶段异常（请点击右上角「更改阶段」修复）';
  }

  const ms = dp.nextMilestone;
  const msHTML = ms
    ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span class="hero-stat-val ${ms.overdue ? 'overdue' : ''}">
          ${esc(ms.name)} · <span class="nowrap-date">${esc(ms.date)}</span>（${esc(ms.relativeText)}）
        </span>
        <button type="button" class="btn btn-soft btn-xs" id="hero-ics-btn">加入 iPhone 日历</button>
      </div>
    `
    : `<div class="hero-stat-val" style="color:var(--text-tertiary)">${dp.status === 'archived' ? '已结疗归档，无待随访节点' : '本阶段评估点已全部完成'}</div>`;

  const admitDisabled = dp.status === 'inpatient' || dp.status === 'archived';
  const dischargeDisabled = dp.status !== 'inpatient';
  const advanceDisabled = dp.status === 'archived' || !dp.currentStageEntry;
  const isProgressOverdue = Boolean(dp.stageProgress?.overdueDays > 0);

  // ---------------- T2 本阶段按日笔记 + 已完成历史阶段打包档案入口 ----------------
  const sortedSh = sortStageHistory(p.stageHistory || []);
  let targetShIdx = sortedSh.findIndex((s) => s && isOpenDate(s.endDate));
  if (targetShIdx === -1 && sortedSh.length > 0) targetShIdx = sortedSh.length - 1;
  const targetNoteEntry = targetShIdx !== -1 ? sortedSh[targetShIdx] : null;
  const targetNoteStage = targetNoteEntry ? ctx.protocol.stagesById[targetNoteEntry.stageId] : null;
  const targetNoteStageName = targetNoteStage?.name || targetNoteEntry?.stageId || '当前阶段';

  const currentStageNotes = [...(targetNoteEntry?.stageNotes || [])]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const completedStages = sortedSh
    .map((sh, idx) => ({ sh, idx, st: ctx.protocol.stagesById[sh.stageId] }))
    .filter(({ sh }) => !isOpenDate(sh.endDate));

  const stageNoteCardHTML = targetNoteEntry ? `
    <section class="hub-card" aria-label="本阶段按日笔记与历史阶段档案">
      <div class="hub-card-header">
        <div style="min-width:0">
          <span class="hub-card-title">📝 本阶段笔记</span>
          <span style="font-size:11.5px;color:var(--text-tertiary);margin-left:4px">${esc(targetNoteStage?.short || targetNoteStageName)}</span>
        </div>
        <button type="button" class="btn btn-primary btn-xs" id="add-stage-note-btn">+ 记一笔</button>
      </div>

      ${currentStageNotes.length === 0 ? `
        <div style="font-size:12.5px;color:var(--text-tertiary);padding:4px 2px">
          暂无本阶段按日笔记，点击右上角「+ 记一笔」记录查房要点、调量原因或家属沟通。
        </div>
      ` : `
        <div class="stage-notes-feed">
          ${currentStageNotes.map((sn) => `
            <div class="stage-note-row">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <span class="nowrap-date stage-note-date">${esc(sn.date)}</span>
                <div style="display:flex;gap:8px;font-size:11.5px">
                  <button type="button" style="color:var(--accent);font-weight:600" data-edit-sn="${esc(sn.id)}">编辑</button>
                  <button type="button" style="color:var(--red);font-weight:600" data-del-sn="${esc(sn.id)}">删除</button>
                </div>
              </div>
              <div class="stage-note-text">${esc(sn.text)}</div>
            </div>
          `).join('')}
        </div>
      `}

      ${completedStages.length > 0 ? `
        <div class="completed-archives-bar">
          <div style="font-size:11.5px;font-weight:700;color:var(--text-secondary);margin-bottom:5px">
            📦 往期已完成阶段档案（点击查阅该阶段笔记、矩阵、评估、血象与阶段小结）：
          </div>
          <div class="archive-stage-chips">
            ${completedStages.map(({ sh, idx, st }) => `
              <button type="button" class="archive-stage-chip" data-open-stage-arch="${idx}">
                <span>✓ ${esc(st?.short || st?.name || sh.stageId)}</span>
                <span class="nowrap-date" style="font-size:10.5px;opacity:0.8">${esc(sh.startDate.slice(5))}</span>
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </section>
  ` : '';

  // ---------------- T4 本阶段关键评估点闭环（录入结果 → 绿钩完成并推进下一节点） ----------------
  const evalItemsForHub = [];
  if (dp.status !== 'archived' && dp.currentStageEntry && dp.currentStage) {
    for (const ev of dp.currentStage.evaluations || []) {
      const { date: schedDate, cycleKey: evCycleKey } = computeEvalScheduledMeta(dp.currentStageEntry, dp.currentStage, ev);
      const er = findEvalResultForItem(p, dp.currentStage.id, ev, evCycleKey);
      const daysAway = schedDate ? diffDays(today, schedDate) : null;
      evalItemsForHub.push({
        ...ev,
        cycleKey: evCycleKey,
        date: schedDate,
        daysAway,
        overdue: !er && daysAway !== null && daysAway < 0,
        relativeText: er ? '已完成' : formatRelativeDays(daysAway),
        result: er || null
      });
    }
  }

  const evalTypeBadgeMap = {
    MRD: { label: 'MRD', cls: 'badge-inpatient' },
    BM: { label: '骨穿', cls: 'badge-inpatient' },
    LP: { label: '鞘注/腰穿', cls: 'badge-placeholder' },
    OTHER: { label: '评估', cls: 'badge-outpatient' }
  };

  const stageEvalsCardHTML = evalItemsForHub.length > 0 ? `
    <section class="hub-card" aria-label="本阶段评估节点与结果录入">
      <div class="hub-card-header">
        <div>
          <span class="hub-card-title">🎯 本阶段评估节点</span>
          <span style="font-size:11.5px;color:var(--text-tertiary);margin-left:4px">
            已完成 ${evalItemsForHub.filter((x) => x.result).length}/${evalItemsForHub.length}
          </span>
        </div>
      </div>
      <div class="record-list">
        ${evalItemsForHub.map((evItem, idx) => {
          const tMeta = evalTypeBadgeMap[evItem.type] || evalTypeBadgeMap.OTHER;
          const isDone = Boolean(evItem.result);
          return `
            <div class="record-item ${isDone ? 'eval-row-done' : ''}">
              <div class="record-main">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                  <span class="badge ${isDone ? 'badge-archived' : tMeta.cls}">${isDone ? '✓ 已完成' : esc(tMeta.label)}</span>
                  <span class="record-title" style="font-size:13.5px">${esc(evItem.name)}</span>
                  ${evItem.overdue ? '<span class="badge badge-overdue">待补录结果</span>' : ''}
                </div>
                ${isDone ? `
                  <div style="font-size:12px;color:var(--green);font-weight:650;margin-top:2px">
                    ${esc(evItem.result.summary)} <span class="nowrap-date" style="color:var(--text-tertiary);font-weight:400">（完成于 ${esc(evItem.result.doneDate)}）</span>
                  </div>
                ` : `
                  <div class="record-meta">
                    预计 <span class="nowrap-date">${esc(evItem.date)}</span>（D${esc(evItem.dayOffset)} · ${esc(evItem.relativeText)}）
                  </div>
                `}
              </div>
              <div class="record-actions">
                <button type="button" class="btn ${isDone ? 'btn-secondary' : 'btn-soft'} btn-xs" data-hub-eval-idx="${idx}">
                  ${isDone ? '改结果' : '录入结果'}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </section>
  ` : '';

  // ---------------- T3 本阶段常规化验与血象趋势图（ANC 0.5 / PLT 20 警戒线） ----------------
  const stageLabs = targetNoteEntry ? getStageLabs(p, targetNoteEntry) : [];
  const hubTrendSvgHTML = renderAncPltTrendSvgHTML(stageLabs, { maxPoints: 7 });

  const stageLabsCardHTML = targetNoteEntry ? `
    <section class="hub-card" aria-label="本阶段化验与血象趋势">
      <div class="hub-card-header">
        <div>
          <span class="hub-card-title">🩸 本阶段血象趋势与化验</span>
          <span style="font-size:11.5px;color:var(--text-tertiary);margin-left:4px">共 ${stageLabs.length} 次</span>
        </div>
        <button type="button" class="btn btn-soft btn-xs" id="hub-add-lab-btn">+ 记录化验</button>
      </div>

      ${hubTrendSvgHTML}

      ${stageLabs.length === 0 ? `
        <div style="font-size:12.5px;color:var(--text-tertiary);padding:4px 2px">
          本阶段暂无血常规或生化记录，点击右上角「+ 记录化验」录入后自动绘制 ANC / PLT 趋势折线。
        </div>
      ` : `
        <div class="lab-table-wrap" style="margin-top:${hubTrendSvgHTML ? '8px' : '2px'}">
          <table class="lab-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>WBC</th><th>ANC</th><th>Hb</th><th>PLT</th><th>ALT</th><th>TBil</th><th>Cr</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${stageLabs.slice(0, 6).map((l) => `
                <tr>
                  <td style="font-weight:600" class="nowrap-date">${esc(l.date.slice(5))}</td>
                  ${['wbc', 'anc', 'hb', 'plt', 'alt', 'tbil', 'cr'].map((k) => {
                    const val = l[k];
                    const chk = checkLabAbnormal(k, val);
                    const cls = chk.level === 'critical' ? 'lab-abnormal' : (chk.level === 'warn' ? 'lab-warn' : '');
                    const text = val === null || val === undefined || val === '' ? '—' : `${val}${chk.arrow}`;
                    return `<td class="${cls}">${esc(text)}</td>`;
                  }).join('')}
                  <td>
                    <button type="button" style="color:var(--accent);font-weight:600" data-hub-edit-lab="${esc(l.id)}">改</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </section>
  ` : '';

  // ---------------- P3 后续检查与治疗日程（患者小日历） ----------------
  const { byDate, upcoming } = collectSinglePatientSchedule(dp, today);
  const miniCells = ptCal.showGrid ? buildMiniMonthGrid(ptCal.year, ptCal.month) : [];
  const displayedEvents = ptCal.selectedDate
    ? (byDate[ptCal.selectedDate] || [])
    : upcoming.slice(0, 6);

  const miniCalGridHTML = ptCal.showGrid ? `
    <div class="mini-cal-box">
      <div class="cal-toolbar" style="margin-bottom:6px">
        <div style="display:flex;gap:4px">
          <button type="button" class="btn btn-secondary btn-xs" id="pt-cal-prev">‹</button>
          <button type="button" class="btn btn-secondary btn-xs" id="pt-cal-next">›</button>
        </div>
        <span style="font-size:13.5px;font-weight:700">${ptCal.year}年${ptCal.month}月</span>
        <button type="button" class="btn btn-soft btn-xs" id="pt-cal-all-btn">${ptCal.selectedDate ? '看近期全部' : '今日'}</button>
      </div>
      <div class="cal-weekdays" style="font-size:10.5px">
        <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
      </div>
      <div class="cal-days mini-cal-days">
        ${miniCells.map((cell) => {
          const evs = byDate[cell.dateStr] || [];
          const hasOverdue = evs.some((e) => e.overdue);
          const hasTodo = evs.some((e) => e.kind === 'todo' && !e.overdue && !e.done);
          const hasEval = evs.some((e) => (e.kind === 'evaluation' && !e.done) || e.kind === 'stage_end');
          const isToday = cell.dateStr === today;
          const isSel = cell.dateStr === ptCal.selectedDate;
          return `
            <button type="button" class="cal-day mini-cal-day ${cell.inMonth ? '' : 'other-month'} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}" data-pt-cal-date="${cell.dateStr}">
              <span class="cal-day-num">${cell.dayNum}</span>
              <span class="cal-dots">
                ${hasOverdue ? '<span class="cal-dot overdue"></span>' : ''}
                ${hasTodo ? '<span class="cal-dot todo"></span>' : ''}
                ${hasEval ? '<span class="cal-dot evaluation"></span>' : ''}
              </span>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  ` : '';

  const scheduleCardHTML = `
    <section class="hub-card" aria-label="后续检查与治疗日程">
      <div class="hub-card-header">
        <div>
          <span class="hub-card-title">📅 自定义待办与患者小日历</span>
          ${ptCal.selectedDate ? `<span class="badge badge-inpatient nowrap-date" style="margin-left:4px">${esc(ptCal.selectedDate)}</span>` : ''}
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="btn btn-secondary btn-xs" id="toggle-mini-cal-btn">${ptCal.showGrid ? '收起月历' : '小月历'}</button>
          <button type="button" class="btn btn-soft btn-xs" id="hub-add-todo-btn">+ 添加待办</button>
        </div>
      </div>

      ${miniCalGridHTML}

      ${displayedEvents.length === 0 ? `
        <div style="font-size:12.5px;color:var(--text-tertiary);padding:6px 2px">
          ${ptCal.selectedDate ? `${esc(ptCal.selectedDate)} 当日无安排` : '近期暂无未完成待办或待随访节点'}
        </div>
      ` : `
        <div class="record-list" style="margin-top:6px">
          ${displayedEvents.map((ev, eIdx) => `
            <div class="record-item">
              ${ev.kind === 'todo'
                ? `<input type="checkbox" class="todo-check" data-hub-toggle-todo="${esc(ev.todoId)}" ${ev.done ? 'checked' : ''} aria-label="勾选完成">`
                : `<span style="font-size:14px;margin-top:1px">${ev.done ? '✓' : '⚑'}</span>`
              }
              <div class="record-main">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                  <span class="badge ${esc(ev.categoryBadge)}">${esc(ev.categoryLabel)}</span>
                  <span class="record-title ${ev.done ? 'todo-done-text' : ''}">${esc(ev.title)}</span>
                  ${ev.overdue ? '<span class="badge badge-overdue">已超期</span>' : ''}
                </div>
                <div class="record-meta">
                  <span class="nowrap-date">${esc(ev.date)}${ev.time ? ` ${esc(ev.time)}` : ''}</span>
                  ${ev.relativeText ? ` · ${esc(ev.relativeText)}` : ''}
                </div>
              </div>
              <div class="record-actions">
                <button type="button" class="btn btn-soft btn-xs" data-hub-ics="${eIdx}" title="加入 iPhone 日历">日历</button>
                ${ev.kind === 'todo' ? `
                  <button type="button" class="btn btn-secondary btn-xs" data-hub-edit-todo="${esc(ev.todoId)}">改</button>
                  <button type="button" class="btn btn-danger btn-xs" data-hub-del-todo="${esc(ev.todoId)}">删</button>
                ` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `}
    </section>
  `;

  // ---------------- P4 三个清晰子页入口卡（消费 v4 cells 统计） ----------------
  const curStageId = dp.currentStage?.id || dp.lastStage?.id || 'pvdl';
  const curCycleKey = dp.currentStage
    ? getDefaultCycleKeyForStage(dp.currentStageEntry, dp.currentStage, today)
    : null;
  const curChemoPlan = (p.chemoPlans || []).find(
    (cp) => cp && cp.stageId === curStageId && (cp.cycleKey || null) === (curCycleKey || null)
  ) || (p.chemoPlans || []).find((cp) => cp && cp.stageId === curStageId) || null;

  const doneChemoCount = curChemoPlan ? (curChemoPlan.cells || []).filter((c) => c.status === 'done').length : 0;
  const totalChemoCount = curChemoPlan ? (curChemoPlan.cells || []).length : 0;
  const colChemoCount = curChemoPlan ? (curChemoPlan.columns || []).length : 0;
  const venVcrCheck = stageHasVenOrVcr(ctx.protocol, curStageId, curCycleKey, curChemoPlan);
  const hasTriazoleInteraction = dp.activeTriazoles.length > 0 && venVcrCheck.any;

  const chemoSummaryText = curChemoPlan
    ? `本阶段 ${colChemoCount} 列药物 · 已执行 ${doneChemoCount}/${totalChemoCount} 格${dp.bsaText ? ` · BSA ${dp.bsaText} m²` : ''}`
    : `点击按最新身高体重${dp.bsaText ? `（BSA ${dp.bsaText} m²）` : ''}一键生成二维临床执行矩阵`;

  const totalComps = (p.complications || []).length;
  const activeCompCount = dp.activeComplications.length;
  const compSummaryText = activeCompCount > 0
    ? `进行中 ${activeCompCount} 项：${dp.activeComplications.map((c) => c.title || c.category).slice(0, 2).join('、')}（共 ${totalComps} 条）`
    : (totalComps > 0 ? `当前平稳无活动并发症 · 历史记录 ${totalComps} 条` : '当前无并发症记录 · 支持 10 类儿科血液模板速记');

  const profileSummaryText = [
    `BSA ${dp.bsaText ? `${dp.bsaText} m²` : '未测'}`,
    `DNR ${dp.dnrSummary.executedMgM2}/${dp.dnrSummary.limitMgM2} mg/m²`,
    `MRD ${(p.mrd || []).length} 条`,
    `全程化验 ${(p.labs || []).length} 次`,
    `已记 ${sortedSh.length} 阶段`
  ].join(' · ');

  const subpageCardsHTML = `
    <section class="subpage-nav-stack" aria-label="临床管理子页入口">
      <button type="button" class="subpage-entry-card" data-open-subpage="chemo">
        <div class="subpage-entry-main">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="subpage-entry-title">💊 化疗临床执行矩阵</span>
            ${hasTriazoleInteraction ? '<span class="badge badge-overdue">⚠ 三唑类减量警示</span>' : ''}
            ${dp.measurementStale?.stale ? '<span class="badge badge-placeholder">身高体重待更新</span>' : ''}
          </div>
          <div class="subpage-entry-desc">${esc(chemoSummaryText)}</div>
        </div>
        <span class="subpage-entry-arrow">›</span>
      </button>

      <button type="button" class="subpage-entry-card" data-open-subpage="complications">
        <div class="subpage-entry-main">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="subpage-entry-title">🩺 并发症与相关治疗</span>
            ${activeCompCount > 0 ? `<span class="badge badge-overdue">处理/观察 ${activeCompCount}</span>` : '<span class="badge badge-archived">平稳</span>'}
          </div>
          <div class="subpage-entry-desc">${esc(compSummaryText)}</div>
        </div>
        <span class="subpage-entry-arrow">›</span>
      </button>

      <button type="button" class="subpage-entry-card" data-open-subpage="profile">
        <div class="subpage-entry-main">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="subpage-entry-title">📋 基本资料 · 诊断 · 疗效 · 全程化验 · 阶段时间</span>
          </div>
          <div class="subpage-entry-desc">${esc(profileSummaryText)}</div>
        </div>
        <span class="subpage-entry-arrow">›</span>
      </button>
    </section>
  `;

  // ---------------- P5 折叠式「本阶段方案要点」（顶部常驻红色 danger 警示条） ----------------
  let currentGuideCardHTML = '';
  if (dp.status !== 'archived' && dp.currentStage) {
    const dangerPrecs = (dp.currentStage.precautions || []).filter((pr) => pr.level === 'danger');
    const pinnedDangerHTML = dangerPrecs.length > 0 ? `
      <div style="padding:0 14px 10px">
        ${dangerPrecs.map((pr) => `
          <div class="danger-alert-strip">
            <strong>⚠ ${esc(pr.title || '关键警示')}：</strong>${esc(pr.detail || '')}
          </div>
        `).join('')}
      </div>
    ` : '';

    const guideBodyHTML = renderStageKeyPointsHTML(dp.currentStage, ctx.protocol, {
      patientItTier: dp.itTier,
      stageProgress: dp.stageProgress,
      stageEntry: dp.currentStageEntry,
      excludeDangerInList: true
    });

    currentGuideCardHTML = `
      <section class="section-card ${guideCollapsed ? 'collapsed' : ''}" data-sec="hub_stage_guide">
        <button type="button" class="section-header" id="hub-guide-toggle-btn">
          <span>本阶段方案要点</span>
          <span class="section-header-right">
            <span>${guideCollapsed ? '点击展开详情' : esc(dp.currentStage.short || dp.currentStage.name)}</span>
            <span class="chevron">▾</span>
          </span>
        </button>
        ${pinnedDangerHTML}
        <div class="section-body">
          ${guideBodyHTML}
          <div style="margin-top:10px;padding-top:8px;border-top:0.5px solid var(--separator);display:flex;justify-content:flex-end">
            <button type="button" class="btn btn-soft btn-xs" id="detail-open-qref-btn">查看全程速查表 ›</button>
          </div>
        </div>
      </section>
    `;
  }

  container.innerHTML = `
    <!-- P1 + T1 + T5 顶部核心摘要卡 -->
    <section class="hero-card" aria-label="患者核心摘要">
      <div class="hero-top">
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="hero-initials">${esc(p.initials)}</span>
            <span class="badge ${esc(dp.badgeClass)}">${esc(dp.statusLabel)}</span>
            <span class="badge badge-outpatient">${esc(dp.branchLabel)}</span>
            ${p.diagnosis?.riskGroup ? `<span class="badge ${p.diagnosis.riskGroup === 'HR' ? 'badge-overdue' : 'badge-inpatient'}">${esc(p.diagnosis.riskGroup)}</span>` : ''}
          </div>
          <div class="hero-sub">
            住院号 ${esc(p.mrn)} · ${sexLabel} · ${esc(dp.ageText)}${dp.ageMonths !== null && dp.ageMonths < 48 ? `（${dp.ageMonths}月龄）` : ''} · ${esc(bedDisplay)}
          </div>
        </div>
        <div class="hero-quick-btns">
          ${dp.status !== 'archived' ? `<button type="button" class="btn btn-secondary btn-xs" id="hero-change-stage-btn">更改阶段</button>` : ''}
          <button type="button" class="btn btn-soft btn-xs" id="hero-copy-summary-btn">复制摘要</button>
        </div>
      </div>

      <div class="hero-grid">
        <div class="hero-stat full">
          <div class="hero-stat-label">当前阶段与进度</div>
          <div class="hero-stat-val ${dp.stageAnomaly || isProgressOverdue ? 'overdue' : ''}">${esc(stageDisplay)}</div>
        </div>
        <div class="hero-stat full">
          <div class="hero-stat-label">下一预计节点及日期</div>
          ${msHTML}
        </div>
      </div>
    </section>

    <!-- P1 常用临床操作区 -->
    <section class="action-grid" aria-label="临床快捷操作">
      <button type="button" class="btn btn-soft" id="act-admit-btn" ${admitDisabled ? 'disabled' : ''}>
        ${dp.status === 'inpatient' ? `已在院（${esc(dp.currentBed)}床）` : '办理入院（填床号）'}
      </button>

      <button type="button" class="btn btn-secondary" id="act-discharge-btn" ${dischargeDisabled ? 'disabled' : ''}>
        ${dp.status === 'inpatient' ? `办理出院（${esc(dp.currentBed)}床）` : '办理出院'}
      </button>

      <button type="button" class="btn btn-primary" id="act-advance-btn" ${advanceDisabled ? 'disabled' : ''}>
        ${dp.status === 'archived' ? '已完成全部阶段' : '推进至下一阶段'}
      </button>

      ${dp.status === 'archived'
        ? `<button type="button" class="btn btn-soft" id="act-unarchive-btn">取消归档</button>`
        : `<button type="button" class="btn btn-secondary" id="act-archive-btn">结疗归档</button>`
      }
    </section>

    <!-- T2 本阶段按日笔记与已完成阶段档案 -->
    ${stageNoteCardHTML}

    <!-- T4 本阶段评估点闭环 -->
    ${stageEvalsCardHTML}

    <!-- T3 本阶段血象趋势与化验 -->
    ${stageLabsCardHTML}

    <!-- P3 自定义待办与患者小日历 -->
    ${scheduleCardHTML}

    <!-- P4 三个独立临床子页入口 -->
    ${subpageCardsHTML}

    <!-- P5 折叠式「本阶段方案要点」 -->
    ${currentGuideCardHTML}
  `;

  // T1 更改当前阶段 & T5 一键复制脱敏摘要
  container.querySelector('#hero-change-stage-btn')?.addEventListener('click', () => {
    openChangeStageModal(p, ctx);
  });

  container.querySelector('#hero-copy-summary-btn')?.addEventListener('click', async () => {
    const txt = formatPatientSummaryText(dp, ctx.protocol, today);
    const ok = await copyTextToClipboard(txt);
    showToast(ok ? '已复制患者查房摘要（脱敏纯文本，可直接粘贴交班）' : '复制失败，请检查浏览器权限');
  });

  // 下一节点 .ics
  container.querySelector('#hero-ics-btn')?.addEventListener('click', async () => {
    if (!ms) return;
    try {
      const res = await openICSFile({
        uid: `ms-${p.id}-${ms.id}-${ms.date}`,
        summary: `[ALL] ${p.initials} · ${ms.name}`,
        description: `患者：${p.initials}（住院号 ${p.mrn}${dp.currentBed ? `，${dp.currentBed}床` : ''}）\n阶段：${dp.currentStage?.name || ''}\n事项：${ms.name}`,
        date: ms.date,
        time: '08:00',
        filename: `${p.initials}_${ms.name}`
      });
      if (!res?.aborted) showToast('已生成日历提醒文件 (.ics)');
    } catch (e) {
      showToast(e.message || '导出日历文件失败');
    }
  });

  // 快捷临床操作
  container.querySelector('#act-admit-btn')?.addEventListener('click', () => {
    if (!admitDisabled) openAdmissionModal(p, null, ctx, 'admit');
  });
  container.querySelector('#act-discharge-btn')?.addEventListener('click', () => {
    if (!dischargeDisabled && dp.activeAdmission) openAdmissionModal(p, dp.activeAdmission.id, ctx, 'discharge');
  });
  container.querySelector('#act-advance-btn')?.addEventListener('click', () => {
    if (!advanceDisabled) openAdvanceStageModal(p, ctx);
  });

  container.querySelector('#act-archive-btn')?.addEventListener('click', async () => {
    const isMaint2 = dp.currentStageEntry?.stageId === 'maint2';
    const prefixWarn = !isMaint2 && dp.currentStage
      ? `注意：${p.initials} 当前仍处于「${dp.currentStage.name}」（尚未进入维持治疗2）！\n`
      : '';
    const ok = await confirmDialog({
      title: isMaint2 ? '确认结疗归档？' : '提前结疗归档确认？',
      message: `${prefixWarn}将自动结束当前进行中的阶段并办理出院（如有在院记录），将 ${p.initials} 移入「患者 → 已结疗」列表。后续可随时取消归档。`,
      confirmText: '确认归档',
      cancelText: '取消',
      danger: !isMaint2
    });
    if (!ok) return;
    const archivedPatient = applyArchivePatient(p, today);
    if (await ctx.savePatient(archivedPatient)) {
      showToast('患者已结疗归档');
    }
  });

  container.querySelector('#act-unarchive-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '取消归档？',
      message: `将把 ${p.initials} 恢复为在治随访状态，并自动重新打开最后阶段。`,
      confirmText: '确认恢复',
      cancelText: '取消'
    });
    if (!ok) return;
    const restored = applyUnarchivePatient(p);
    if (await ctx.savePatient(restored)) {
      showToast('已取消归档');
    }
  });

  // T2 按日阶段笔记增删改 + 打开往期已完成阶段档案
  container.querySelector('#add-stage-note-btn')?.addEventListener('click', () => {
    if (targetShIdx !== -1) openStageNoteModal(p, targetShIdx, null, ctx);
  });
  container.querySelectorAll('[data-edit-sn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (targetShIdx !== -1) openStageNoteModal(p, targetShIdx, btn.getAttribute('data-edit-sn'), ctx);
    });
  });
  container.querySelectorAll('[data-del-sn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (targetShIdx === -1) return;
      if (!(await confirmDialog({ title: '删除该条阶段笔记？', message: '删除后不可恢复，是否确认？', confirmText: '删除', danger: true }))) return;
      const noteId = btn.getAttribute('data-del-sn');
      const next = clonePatient(p);
      const list = sortStageHistory(next.stageHistory || []);
      if (list[targetShIdx]) {
        list[targetShIdx].stageNotes = (list[targetShIdx].stageNotes || []).filter((x) => x.id !== noteId);
        next.stageHistory = list;
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) showToast('已删除阶段笔记');
      }
    });
  });
  container.querySelectorAll('[data-open-stage-arch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openStageArchiveModal(p, Number(btn.getAttribute('data-open-stage-arch')), ctx);
    });
  });

  // T4 评估点录入/修改结果
  container.querySelectorAll('[data-hub-eval-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const evItem = evalItemsForHub[Number(btn.getAttribute('data-hub-eval-idx'))];
      if (evItem && dp.currentStageEntry) {
        openEvalResultModal(p, dp.currentStageEntry, evItem, ctx);
      }
    });
  });

  // T3 本阶段化验录入与编辑
  container.querySelector('#hub-add-lab-btn')?.addEventListener('click', () => {
    openLabModal(p, null, ctx, targetNoteEntry?.stageId || null);
  });
  container.querySelectorAll('[data-hub-edit-lab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLabModal(p, btn.getAttribute('data-hub-edit-lab'), ctx);
    });
  });

  // P3 患者小日历与日程交互
  container.querySelector('#toggle-mini-cal-btn')?.addEventListener('click', () => {
    ptCal.showGrid = !ptCal.showGrid;
    if (!ptCal.showGrid) ptCal.selectedDate = null;
    ctx.rerender();
  });

  container.querySelector('#pt-cal-prev')?.addEventListener('click', () => {
    if (ptCal.month === 1) { ptCal.year -= 1; ptCal.month = 12; }
    else ptCal.month -= 1;
    ctx.rerender();
  });

  container.querySelector('#pt-cal-next')?.addEventListener('click', () => {
    if (ptCal.month === 12) { ptCal.year += 1; ptCal.month = 1; }
    else ptCal.month += 1;
    ctx.rerender();
  });

  container.querySelector('#pt-cal-all-btn')?.addEventListener('click', () => {
    if (ptCal.selectedDate) {
      ptCal.selectedDate = null;
    } else {
      ptCal.year = ty;
      ptCal.month = tm;
      ptCal.selectedDate = today;
    }
    ctx.rerender();
  });

  container.querySelectorAll('[data-pt-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ds = btn.getAttribute('data-pt-cal-date');
      if (ptCal.selectedDate === ds) {
        ptCal.selectedDate = null;
      } else {
        const [y, m] = ds.split('-').map(Number);
        ptCal.year = y;
        ptCal.month = m;
        ptCal.selectedDate = ds;
      }
      ctx.rerender();
    });
  });

  container.querySelector('#hub-add-todo-btn')?.addEventListener('click', () => {
    openTodoModal(p, null, ctx, { date: ptCal.selectedDate || today });
  });

  container.querySelectorAll('[data-hub-toggle-todo]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const id = chk.getAttribute('data-hub-toggle-todo');
      const next = clonePatient(p);
      const item = (next.todos || []).find((x) => x.id === id);
      if (item) {
        item.done = chk.checked;
        next.updatedAt = nowISO();
        await ctx.savePatient(next);
      }
    });
  });

  container.querySelectorAll('[data-hub-edit-todo]').forEach((b) => {
    b.addEventListener('click', () => openTodoModal(p, b.getAttribute('data-hub-edit-todo'), ctx));
  });

  container.querySelectorAll('[data-hub-del-todo]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除该日程安排？', message: '删除后无法恢复，是否确认？', confirmText: '删除', danger: true }))) return;
      const id = b.getAttribute('data-hub-del-todo');
      const next = clonePatient(p);
      next.todos = (next.todos || []).filter((x) => x.id !== id);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除日程安排');
    });
  });

  container.querySelectorAll('[data-hub-ics]').forEach((b) => {
    b.addEventListener('click', async () => {
      const ev = displayedEvents[Number(b.getAttribute('data-hub-ics'))];
      if (!ev) return;
      try {
        const res = await openICSFile({
          uid: ev.icsUid || ev.id,
          summary: `[ALL·${ev.categoryLabel}] ${p.initials} · ${ev.title}`,
          description: `患者：${p.initials}（住院号 ${p.mrn}${dp.currentBed ? `，${dp.currentBed}床` : ''}）\n分类：${ev.categoryLabel}\n事项：${ev.title}`,
          date: ev.date,
          time: ev.time || '08:00',
          filename: `${p.initials}_${ev.title}`
        });
        if (!res?.aborted) showToast('已生成日历提醒文件 (.ics)');
      } catch (e) {
        showToast(e.message || '导出日历文件失败');
      }
    });
  });

  // P4 跳转三大临床子页
  container.querySelectorAll('[data-open-subpage]').forEach((card) => {
    card.addEventListener('click', () => {
      ctx.openPatientSubpage(card.getAttribute('data-open-subpage'));
    });
  });

  // P5 折叠切换与全程速查
  container.querySelector('#hub-guide-toggle-btn')?.addEventListener('click', () => {
    ctx.uiState.collapsedSections.hub_stage_guide = !ctx.uiState.collapsedSections.hub_stage_guide;
    ctx.rerender();
  });

  container.querySelector('#detail-open-qref-btn')?.addEventListener('click', () => {
    ctx.openQuickRef?.();
  });
}

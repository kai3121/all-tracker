// 全局随访与治疗日历视图（v5.0：支持顶部「全部 / 中高危B / 低危B / T-ALL」方案过滤、方案徽章、分类筛选 + 含口服药开关 + 直接勾选完成化疗格与待办 + .ics 导出）
import { nowISO } from '../constants.js';
import { todayStr, collectAllCalendarEvents } from '../derive.js';
import { openICSFile } from '../ics.js';
import { esc, showToast } from '../ui.js';

function formatUTCYMD(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildMonthGrid(year, month) {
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

function matchCategoryFilter(ev, catFilter) {
  if (!catFilter || catFilter === 'all') return true;
  if (catFilter === 'chemo') return ev.kind === 'chemo';
  if (catFilter === 'evaluation') return ev.kind === 'evaluation' || ev.kind === 'stage_end';
  if (catFilter === 'todo') return ev.kind === 'todo';
  return true;
}

export function renderCalendarView(container, ctx) {
  const today = todayStr();
  const [ty, tm] = today.split('-').map(Number);

  if (!ctx.uiState.calYear) ctx.uiState.calYear = ty;
  if (!ctx.uiState.calMonth) ctx.uiState.calMonth = tm;
  if (!ctx.uiState.calSelectedDate) ctx.uiState.calSelectedDate = today;
  if (!ctx.uiState.calScope) ctx.uiState.calScope = 'all';
  if (!ctx.uiState.calCategory) ctx.uiState.calCategory = 'all';
  if (ctx.uiState.calIncludeOral === undefined) ctx.uiState.calIncludeOral = false;

  const year = ctx.uiState.calYear;
  const month = ctx.uiState.calMonth;
  const selectedDate = ctx.uiState.calSelectedDate;
  const scope = ctx.uiState.calScope;
  const catFilter = ctx.uiState.calCategory;
  const includeOral = Boolean(ctx.uiState.calIncludeOral);
  const protoFilter = ctx.uiState.listProtocolFilter || 'all';

  const protoFilteredPatients = protoFilter === 'all'
    ? ctx.derivedPatients
    : ctx.derivedPatients.filter((dp) => dp.protocolId === protoFilter);

  const sourcePatients = scope === 'inpatient'
    ? protoFilteredPatients.filter((dp) => dp.status === 'inpatient')
    : protoFilteredPatients.filter((dp) => dp.status !== 'archived');

  const rawEventsByDate = collectAllCalendarEvents(sourcePatients, today, { includeOralChemo: includeOral });
  const cells = buildMonthGrid(year, month);
  const dayEvents = (rawEventsByDate[selectedDate] || []).filter((ev) => matchCategoryFilter(ev, catFilter));

  const kindLabelMap = {
    chemo: { text: '化疗给药', cls: 'badge-inpatient' },
    todo: { text: '待办', cls: 'badge-placeholder' },
    evaluation: { text: '评估点', cls: 'badge-inpatient' },
    stage_end: { text: '预计结束', cls: 'badge-archived' }
  };

  container.innerHTML = `
    <div class="segmented-control" style="grid-template-columns: 1fr 1fr;margin-bottom:8px" role="tablist" aria-label="日历患者范围">
      <button type="button" class="seg-btn ${scope === 'all' ? 'active' : ''}" data-cal-scope="all">全部在治患者 (${protoFilteredPatients.filter((x) => x.status !== 'archived').length})</button>
      <button type="button" class="seg-btn ${scope === 'inpatient' ? 'active' : ''}" data-cal-scope="inpatient">仅在院患者 (${protoFilteredPatients.filter((x) => x.status === 'inpatient').length})</button>
    </div>

    <div class="cal-filter-bar">
      <div class="quick-opt-chips" style="margin-bottom:0;flex:1">
        ${[
          ['all', '全部'],
          ['chemo', '💊 化疗用药'],
          ['evaluation', '🎯 评估点'],
          ['todo', '📌 待办']
        ].map(([k, lbl]) => `
          <button type="button" class="quick-chip ${catFilter === k ? 'active' : ''}" data-cal-cat="${k}">${lbl}</button>
        `).join('')}
      </div>
      <label class="cal-oral-toggle" title="默认仅显示静脉/肌注/鞘注化疗项，勾选后包含日常口服药（如DEX/6-MP/VEN/Das）">
        <input type="checkbox" id="cal-include-oral-chk" ${includeOral ? 'checked' : ''}>
        <span>含口服药</span>
      </label>
    </div>

    <section class="cal-card" aria-label="月历">
      <div class="cal-toolbar">
        <div style="display:flex;align-items:center;gap:6px">
          <button type="button" class="btn btn-secondary btn-xs" id="cal-prev-btn" aria-label="上个月">‹ 上月</button>
          <button type="button" class="btn btn-secondary btn-xs" id="cal-next-btn" aria-label="下个月">下月 ›</button>
        </div>
        <div class="cal-month-title">${year}年${month}月</div>
        <button type="button" class="btn btn-soft btn-xs" id="cal-today-btn">今日</button>
      </div>

      <div class="cal-weekdays">
        <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
      </div>

      <div class="cal-days">
        ${cells.map((cell) => {
          const evs = (rawEventsByDate[cell.dateStr] || []).filter((e) => matchCategoryFilter(e, catFilter));
          const hasOverdue = evs.some((e) => e.overdue);
          const hasChemo = evs.some((e) => e.kind === 'chemo' && !e.done);
          const hasTodo = evs.some((e) => e.kind === 'todo' && !e.overdue && !e.done);
          const hasEval = evs.some((e) => (e.kind === 'evaluation' && !e.done) || e.kind === 'stage_end');

          const isToday = cell.dateStr === today;
          const isSel = cell.dateStr === selectedDate;

          return `
            <button type="button" class="cal-day ${cell.inMonth ? '' : 'other-month'} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}" data-cal-date="${cell.dateStr}">
              <span class="cal-day-num">${cell.dayNum}</span>
              <span class="cal-dots">
                ${hasOverdue ? '<span class="cal-dot overdue"></span>' : ''}
                ${hasChemo ? '<span class="cal-dot chemo"></span>' : ''}
                ${hasTodo ? '<span class="cal-dot todo"></span>' : ''}
                ${hasEval ? '<span class="cal-dot evaluation"></span>' : ''}
              </span>
            </button>
          `;
        }).join('')}
      </div>

      <div style="display:flex;justify-content:center;flex-wrap:wrap;gap:10px;margin-top:10px;font-size:11px;color:var(--text-tertiary)">
        <span style="white-space:nowrap"><i class="cal-dot overdue" style="display:inline-block;margin-right:3px"></i>超期</span>
        <span style="white-space:nowrap"><i class="cal-dot chemo" style="display:inline-block;margin-right:3px"></i>化疗用药</span>
        <span style="white-space:nowrap"><i class="cal-dot evaluation" style="display:inline-block;margin-right:3px"></i>评估/结程</span>
        <span style="white-space:nowrap"><i class="cal-dot todo" style="display:inline-block;margin-right:3px"></i>待办</span>
      </div>
    </section>

    <div class="group-title">${esc(selectedDate)} 事件列表（${dayEvents.length} 项）</div>
    ${dayEvents.length === 0
      ? `
        <div class="empty-card">
          <div class="empty-title" style="font-size:14.5px">当日无符合筛选条件的化疗、评估或待办</div>
          <div class="empty-desc" style="margin-bottom:0">可切换上方方案/分类筛选、开启「含口服药」，或点击带圆点的日期查看。</div>
        </div>
      `
      : `
        <div class="record-list">
          ${dayEvents.map((ev, idx) => {
            const meta = ev.kind === 'todo' && ev.categoryLabel
              ? { text: `待办·${ev.categoryLabel}`, cls: 'badge-placeholder' }
              : (ev.kind === 'chemo'
                  ? { text: ev.done ? '✓ 已用药' : (ev.isOralRoutine ? '口服化疗' : '注射/鞘注'), cls: ev.done ? 'badge-archived' : 'badge-inpatient' }
                  : (ev.kind === 'evaluation' && ev.done
                      ? { text: '✓ 已评估', cls: 'badge-archived' }
                      : (kindLabelMap[ev.kind] || { text: '事件', cls: 'badge-outpatient' })));
            const pBadge = ev.status === 'inpatient' && ev.currentBed
              ? `${ev.initials}·${ev.currentBed}床`
              : ev.initials;

            let checkInputHTML = '';
            if (ev.kind === 'todo') {
              checkInputHTML = `<input type="checkbox" class="todo-check" data-cal-toggle-todo="${esc(ev.todoId)}" data-cal-patient="${esc(ev.patientId)}" ${ev.done ? 'checked' : ''} aria-label="勾选完成待办">`;
            } else if (ev.kind === 'chemo') {
              checkInputHTML = `<input type="checkbox" class="todo-check" data-cal-toggle-chemo="${esc(ev.cellId)}" data-cal-plan="${esc(ev.planId)}" data-cal-patient="${esc(ev.patientId)}" ${ev.done ? 'checked' : ''} aria-label="勾选标记化疗已用">`;
            }

            return `
              <div class="record-item" style="background:var(--bg-card);border:0.5px solid var(--separator)">
                ${checkInputHTML}
                <div class="record-main">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="badge ${meta.cls}">${meta.text}</span>
                    ${ev.protocolTabLabel ? `<span class="badge badge-outpatient" style="font-size:10px">${esc(ev.protocolTabLabel)}</span>` : ''}
                    <button type="button" style="color:var(--accent);font-weight:700;font-size:13.5px" data-cal-open-patient="${esc(ev.patientId)}">${esc(pBadge)} ›</button>
                    ${ev.overdue ? '<span class="badge badge-overdue">已超期</span>' : ''}
                  </div>
                  <div class="record-title ${ev.done ? 'todo-done-text' : ''}" style="margin-top:4px">${esc(ev.title)}</div>
                  <div class="record-meta">
                    <span class="nowrap-date">${esc(ev.date)}${ev.time ? ` ${esc(ev.time)}` : ''}</span> · <span style="white-space:nowrap">${esc(ev.stageName || '')}</span>
                  </div>
                </div>
                <div class="record-actions">
                  <button type="button" class="btn btn-soft btn-xs" data-cal-ics="${idx}">日历</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `
    }
  `;

  container.querySelectorAll('[data-cal-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.uiState.calScope = btn.getAttribute('data-cal-scope');
      ctx.rerender();
    });
  });

  container.querySelectorAll('[data-cal-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.uiState.calCategory = btn.getAttribute('data-cal-cat');
      ctx.rerender();
    });
  });

  container.querySelector('#cal-include-oral-chk')?.addEventListener('change', (e) => {
    ctx.uiState.calIncludeOral = Boolean(e.target.checked);
    ctx.rerender();
  });

  container.querySelector('#cal-prev-btn')?.addEventListener('click', () => {
    if (ctx.uiState.calMonth === 1) {
      ctx.uiState.calYear -= 1;
      ctx.uiState.calMonth = 12;
    } else {
      ctx.uiState.calMonth -= 1;
    }
    ctx.rerender();
  });

  container.querySelector('#cal-next-btn')?.addEventListener('click', () => {
    if (ctx.uiState.calMonth === 12) {
      ctx.uiState.calYear += 1;
      ctx.uiState.calMonth = 1;
    } else {
      ctx.uiState.calMonth += 1;
    }
    ctx.rerender();
  });

  container.querySelector('#cal-today-btn')?.addEventListener('click', () => {
    ctx.uiState.calYear = ty;
    ctx.uiState.calMonth = tm;
    ctx.uiState.calSelectedDate = today;
    ctx.rerender();
  });

  container.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ds = btn.getAttribute('data-cal-date');
      const [y, m] = ds.split('-').map(Number);
      ctx.uiState.calYear = y;
      ctx.uiState.calMonth = m;
      ctx.uiState.calSelectedDate = ds;
      ctx.rerender();
    });
  });

  container.querySelectorAll('[data-cal-open-patient]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.openPatient(btn.getAttribute('data-cal-open-patient')));
  });

  container.querySelectorAll('[data-cal-toggle-todo]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const pid = chk.getAttribute('data-cal-patient');
      const tid = chk.getAttribute('data-cal-toggle-todo');
      const dp = ctx.derivedPatients.find((x) => x.id === pid);
      if (!dp) return;
      const next = typeof structuredClone === 'function' ? structuredClone(dp.patient) : JSON.parse(JSON.stringify(dp.patient));
      const td = (next.todos || []).find((x) => x.id === tid);
      if (td) {
        td.done = chk.checked;
        next.updatedAt = nowISO();
        await ctx.savePatient(next);
      }
    });
  });

  container.querySelectorAll('[data-cal-toggle-chemo]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const pid = chk.getAttribute('data-cal-patient');
      const planId = chk.getAttribute('data-cal-plan');
      const cellId = chk.getAttribute('data-cal-toggle-chemo');
      const dp = ctx.derivedPatients.find((x) => x.id === pid);
      if (!dp) return;
      const next = typeof structuredClone === 'function' ? structuredClone(dp.patient) : JSON.parse(JSON.stringify(dp.patient));
      const cp = (next.chemoPlans || []).find((x) => x.id === planId);
      const cell = (cp?.cells || []).find((x) => x.id === cellId);
      if (cell) {
        cell.status = chk.checked ? 'done' : 'pending';
        next.updatedAt = nowISO();
        await ctx.savePatient(next);
      }
    });
  });

  container.querySelectorAll('[data-cal-ics]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ev = dayEvents[Number(btn.getAttribute('data-cal-ics'))];
      if (!ev) return;
      try {
        const res = await openICSFile({
          uid: ev.icsUid || ev.id,
          summary: `[ALL] ${ev.initials} · ${ev.title}`,
          description: `患者：${ev.initials}${ev.currentBed ? `（${ev.currentBed}床）` : ''}\n事项：${ev.title}\n日期：${ev.date}`,
          date: ev.date,
          time: ev.time || '08:00',
          filename: `${ev.initials}_${ev.title}`
        });
        if (!res?.aborted) showToast('已生成日历提醒文件 (.ics)');
      } catch (e) {
        showToast(e.message || '导出日历文件失败');
      }
    });
  });
}

// 子页 1：化疗临床执行矩阵（满足 v4.0 验收标准 X1–X5）
// 二维粘性矩阵（冻结双行药名/剂量表头 + 冻结左侧日期列 + 今日浅蓝高亮）、单击格切换已用/未用、本日全标已用、未用药顺延 N 天、列/格增删改、三唑类红字警示、HD-MTX 前次结论带出与校正 CCR 计算器
import { genId, nowISO } from '../constants.js';
import {
  todayStr,
  parseYMD,
  addDays,
  diffDays,
  isOpenDate,
  sortStageHistory,
  getChemoCycleOptionsForStage,
  getDefaultCycleKeyForStage,
  resolveMatrixPlanDateBounds,
  generateChemoPlanForStage,
  recalculatePendingChemoItems,
  shiftPendingChemoCells,
  calcCorrectedCcr,
  isOralRoutineDrug,
  isHdMtxStage,
  getPreviousMtxMonitor,
  stageHasVenOrVcr
} from '../derive.js';
import { esc, openSheet, closeOverlay, confirmDialog, showToast } from '../ui.js';
import { openMeasurementModal } from './detail-modals.js';

function clonePatient(p) {
  return structuredClone ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function computeDayLabel(baseStartDate, dateStr) {
  if (!baseStartDate || !parseYMD(baseStartDate) || !parseYMD(dateStr)) return '';
  const off = (diffDays(baseStartDate, dateStr) ?? 0) + 1;
  return off <= 0 ? 'D0' : `D${off}`;
}

function sortPlanCells(plan) {
  const colOrder = new Map((plan.columns || []).map((c, i) => [c.colId, i]));
  plan.cells = (plan.cells || []).sort((a, b) => {
    const cmp = String(a.date || '').localeCompare(String(b.date || ''));
    return cmp !== 0 ? cmp : (colOrder.get(a.colId) ?? 999) - (colOrder.get(b.colId) ?? 999);
  });
}

// 1. 新增 / 编辑 / 删除 药物列（X4）
function openChemoColumnModal(patient, planId, colId, baseStartDate, ctx) {
  const plan = (patient.chemoPlans || []).find((cp) => cp.id === planId);
  if (!plan) return;
  const existing = colId ? (plan.columns || []).find((c) => c.colId === colId) : null;
  const today = todayStr();

  const rec = existing || {
    drug: '',
    drugTag: 'OTHER',
    standard: '个体化医嘱',
    actualDose: '',
    route: '静滴，qd',
    dnrMgPerM2: null,
    isOralRoutine: false,
    note: ''
  };

  const bodyHTML = `
    <div id="col-err" class="form-error" style="display:none"></div>
    <form id="col-form" novalidate>
      <div class="form-group">
        <label class="form-label">药物名称<span class="req">*</span></label>
        <input id="col-drug" class="form-input" type="text" placeholder="如 右丙亚胺、门冬酰胺酶、长春地辛" value="${esc(rec.drug || '')}" required>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">实际单日/单次剂量<span class="req">*</span></label>
          <input id="col-dose" class="form-input" type="text" placeholder="如 1.25 mg、250 mg" value="${esc(rec.actualDose || '')}" required>
        </div>
        <div class="form-group">
          <label class="form-label">方案标准剂量说明</label>
          <input id="col-std" class="form-input" type="text" placeholder="如 1.5 mg/m²" value="${esc(rec.standard || '')}">
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">给药途径与频次<span class="req">*</span></label>
          <input id="col-route" class="form-input" type="text" placeholder="如 静滴，qd / 口服，bid" value="${esc(rec.route || '')}" required>
        </div>
        <div class="form-group">
          <label class="form-label">药物联动标识</label>
          <select id="col-tag" class="form-select">
            ${[
              ['OTHER', '常规药物 (OTHER)'],
              ['VCR', '长春新碱 (VCR)'],
              ['VEN', '维奈克拉 (VEN)'],
              ['DNR', '柔红霉素 (DNR)'],
              ['HDMTX', '大剂量MTX (HDMTX)'],
              ['BLINA', '贝林妥欧 (BLINA)'],
              ['IT', '三联鞘注 (IT)'],
              ['PEGASP', '培门冬酶 (PEGASP)'],
              ['6MP', '巯嘌呤 (6MP)']
            ].map(([k, lbl]) => `<option value="${k}" ${rec.drugTag === k ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">给药性质（日历过滤）</label>
          <select id="col-oral" class="form-select">
            <option value="false" ${!rec.isOralRoutine ? 'selected' : ''}>静脉 / 肌注 / 鞘注（默认进日历）</option>
            <option value="true" ${rec.isOralRoutine ? 'selected' : ''}>日常口服药（日历默认隐藏）</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">DNR 折算剂量 (mg/m²)</label>
          <input id="col-dnr" class="form-input" type="number" step="0.5" min="0" inputmode="decimal" placeholder="仅柔红霉素填如 25" value="${rec.dnrMgPerM2 != null ? esc(rec.dnrMgPerM2) : ''}">
        </div>
      </div>

      ${!existing ? `
        <div class="form-group">
          <label class="form-label">初始排药日期（新增列时自动生成给药格）</label>
          <input id="col-init-date" class="form-input" type="date" value="${esc(plan.cells?.[0]?.date || baseStartDate || today)}">
          <div class="form-hint">保存后也可在矩阵任意日期格继续添加给药记录</div>
        </div>
      ` : `
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-secondary);margin-bottom:10px;cursor:pointer">
          <input id="col-sync-pending" type="checkbox" checked style="width:18px;height:18px;accent-color:var(--accent)">
          <span>同步更新本列所有「未用」且未单独手调格的剂量</span>
        </label>
      `}

      <div class="form-group">
        <label class="form-label">列备注 / 调量说明</label>
        <input id="col-note" class="form-input" type="text" placeholder="如 合用三唑类减量、个体化加用护心等" value="${esc(rec.note || '')}">
      </div>

      <div style="display:flex;gap:8px;margin-top:6px">
        ${existing ? `<button type="button" class="btn btn-danger" id="col-del-btn" style="flex:1">删除整列</button>` : ''}
        <button type="submit" class="btn btn-primary" style="flex:2">保存药物列</button>
      </div>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#col-err');
    const drug = c.querySelector('#col-drug').value.trim();
    const actualDose = c.querySelector('#col-dose').value.trim();
    const standard = c.querySelector('#col-std').value.trim() || '个体化医嘱';
    const route = c.querySelector('#col-route').value.trim();
    const drugTag = c.querySelector('#col-tag').value;
    const isOral = c.querySelector('#col-oral').value === 'true';
    const dnrRaw = c.querySelector('#col-dnr').value.trim();
    const dnrMgPerM2 = dnrRaw !== '' && Number(dnrRaw) > 0 ? Number(dnrRaw) : (drugTag === 'DNR' ? 25 : null);
    const note = c.querySelector('#col-note').value.trim();

    if (!drug || !actualDose || !route) {
      err.textContent = '请完整填写药物名称、实际剂量与给药途径';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === planId);
    if (!targetPlan) return;
    targetPlan.columns = targetPlan.columns || [];
    targetPlan.cells = targetPlan.cells || [];

    if (existing) {
      const idx = targetPlan.columns.findIndex((x) => x.colId === existing.colId);
      if (idx !== -1) {
        const doseChanged = actualDose !== existing.actualDose;
        targetPlan.columns[idx] = {
          ...existing,
          drug,
          drugTag,
          standard,
          route,
          dnrMgPerM2,
          isOralRoutine: isOral,
          actualDose,
          doseCustomized: Boolean(existing.doseCustomized || doseChanged),
          note
        };
        const syncPending = Boolean(c.querySelector('#col-sync-pending')?.checked);
        if (syncPending) {
          targetPlan.cells = targetPlan.cells.map((cell) => {
            if (cell.colId === existing.colId && cell.status !== 'done' && !cell.customized) {
              return { ...cell, dose: actualDose };
            }
            return cell;
          });
        }
      }
    } else {
      const newColId = genId('col');
      const newCol = {
        colId: newColId,
        drug,
        drugTag,
        standard,
        calcType: 'fixed',
        unitDose: null,
        unit: '',
        maxDose: null,
        blinaConfig: null,
        route,
        dnrMgPerM2,
        isOralRoutine: isOral || isOralRoutineDrug({ drug, route, drugTag }),
        actualDose,
        doseCustomized: true,
        note
      };
      targetPlan.columns.push(newCol);

      const initDate = c.querySelector('#col-init-date')?.value || '';
      if (parseYMD(initDate)) {
        targetPlan.cells.push({
          id: genId('cell'),
          colId: newColId,
          date: initDate,
          dayLabel: computeDayLabel(baseStartDate, initDate) || 'D1',
          dose: actualDose,
          status: 'pending',
          customized: true,
          note: ''
        });
        sortPlanCells(targetPlan);
      }
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(existing ? '已更新药物列' : '已新增药物列');
  };

  openSheet({
    title: existing ? '编辑药物列' : '新增自定义药物列',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelector('#col-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
      c.querySelector('#col-del-btn')?.addEventListener('click', async () => {
        if ((plan.columns || []).length <= 1) {
          showToast('矩阵至少需保留 1 个药物列');
          return;
        }
        const ok = await confirmDialog({
          title: '删除该药物列？',
          message: `将同时移除「${existing.drug}」列及其下属的所有给药单元格记录，是否确认？`,
          confirmText: '确认删除',
          danger: true
        });
        if (!ok) return;
        const next = clonePatient(patient);
        const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === planId);
        if (!targetPlan) return;
        targetPlan.columns = (targetPlan.columns || []).filter((x) => x.colId !== existing.colId);
        targetPlan.cells = (targetPlan.cells || []).filter((x) => x.colId !== existing.colId);
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) {
          closeOverlay();
          showToast('已删除药物列');
        }
      });
    }
  });
}

// 2. 新增 / 编辑 / 删除 单个给药单元格（X1、X4）
function openChemoCellModal(patient, planId, cellId, baseStartDate, ctx, preset = null) {
  const plan = (patient.chemoPlans || []).find((cp) => cp.id === planId);
  if (!plan || !Array.isArray(plan.columns) || plan.columns.length === 0) return;

  const existing = cellId ? (plan.cells || []).find((x) => x.id === cellId) : null;
  const defaultCol = plan.columns.find((c) => c.colId === (existing?.colId || preset?.colId)) || plan.columns[0];
  const defaultDate = existing?.date || preset?.date || plan.cells?.[0]?.date || baseStartDate || todayStr();

  const rec = existing || {
    colId: defaultCol.colId,
    date: defaultDate,
    dose: defaultCol.actualDose || '',
    status: 'pending',
    note: ''
  };

  const colOptionsHTML = plan.columns
    .map((c) => `<option value="${esc(c.colId)}" data-def-dose="${esc(c.actualDose || '')}" ${c.colId === rec.colId ? 'selected' : ''}>${esc(c.drug)}（${esc(c.actualDose || c.standard || '—')}）</option>`)
    .join('');

  const bodyHTML = `
    <div id="cell-err" class="form-error" style="display:none"></div>
    <form id="cell-form" novalidate>
      <div class="form-group">
        <label class="form-label">所属药物列<span class="req">*</span></label>
        <select id="cell-col" class="form-select">${colOptionsHTML}</select>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">给药日期<span class="req">*</span></label>
          <input id="cell-date" class="form-input" type="date" value="${esc(rec.date)}" required>
        </div>
        <div class="form-group">
          <label class="form-label">执行状态</label>
          <select id="cell-status" class="form-select">
            <option value="pending" ${rec.status !== 'done' ? 'selected' : ''}>未用（待执行）</option>
            <option value="done" ${rec.status === 'done' ? 'selected' : ''}>✓ 已用（已执行）</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">当日医嘱剂量<span class="req">*</span></label>
        <input id="cell-dose" class="form-input" type="text" placeholder="如 1.25 mg、80% 减量 4.00 g" value="${esc(rec.dose || '')}" required>
        <div class="form-hint" id="cell-col-ref-hint">列实时计算值：${esc(defaultCol.actualDose || '—')}（手动修改后将自动加锁保护，不被身高体重重算覆盖）</div>
      </div>

      <div class="form-group">
        <label class="form-label">备注 / 调量原因</label>
        <input id="cell-note" class="form-input" type="text" placeholder="如 粒缺减量、合用伏立康唑减量 50%" value="${esc(rec.note || '')}">
      </div>

      <div style="display:flex;gap:8px;margin-top:6px">
        ${existing ? `<button type="button" class="btn btn-danger" id="cell-del-btn" style="flex:1">删除该格</button>` : ''}
        <button type="submit" class="btn btn-primary" style="flex:2">保存给药格</button>
      </div>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#cell-err');
    const colIdVal = c.querySelector('#cell-col').value;
    const dateVal = c.querySelector('#cell-date').value;
    const statusVal = c.querySelector('#cell-status').value === 'done' ? 'done' : 'pending';
    const doseVal = c.querySelector('#cell-dose').value.trim();
    const noteVal = c.querySelector('#cell-note').value.trim();

    if (!colIdVal || !parseYMD(dateVal) || !doseVal) {
      err.textContent = '请选择有效给药日期并填写当日医嘱剂量';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === planId);
    if (!targetPlan) return;
    targetPlan.cells = targetPlan.cells || [];

    const colDef = (targetPlan.columns || []).find((x) => x.colId === colIdVal);
    const isDoseDiffFromCol = colDef ? doseVal !== colDef.actualDose : true;
    const isChanged = existing
      ? (isDoseDiffFromCol || dateVal !== existing.date || colIdVal !== existing.colId)
      : true;

    const updatedCell = {
      id: existing?.id || genId('cell'),
      colId: colIdVal,
      date: dateVal,
      dayLabel: computeDayLabel(baseStartDate, dateVal) || existing?.dayLabel || 'D1',
      dose: doseVal,
      status: statusVal,
      customized: Boolean(existing?.customized || isChanged),
      note: noteVal
    };

    if (existing) {
      const idx = targetPlan.cells.findIndex((x) => x.id === existing.id);
      if (idx !== -1) targetPlan.cells[idx] = updatedCell;
    } else {
      targetPlan.cells.push(updatedCell);
    }

    sortPlanCells(targetPlan);
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(existing ? '已更新给药格' : '已新增给药格');
  };

  openSheet({
    title: existing ? '编辑给药单元格' : '新增给药单元格',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      const colSel = c.querySelector('#cell-col');
      const doseInp = c.querySelector('#cell-dose');
      const hintEl = c.querySelector('#cell-col-ref-hint');
      let doseTouched = Boolean(existing);

      doseInp?.addEventListener('input', () => { doseTouched = true; });
      colSel?.addEventListener('change', () => {
        const chosen = plan.columns.find((x) => x.colId === colSel.value);
        if (chosen) {
          if (hintEl) hintEl.textContent = `列实时计算值：${chosen.actualDose || '—'}（手动修改后将自动加锁保护）`;
          if (!doseTouched && doseInp) doseInp.value = chosen.actualDose || '';
        }
      });

      c.querySelector('#cell-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
      c.querySelector('#cell-del-btn')?.addEventListener('click', async () => {
        if ((plan.cells || []).length <= 1) {
          showToast('当前执行表至少需保留 1 个给药格');
          return;
        }
        const ok = await confirmDialog({
          title: '删除该给药格？',
          message: '删除后该日该药给药记录将移除，是否确认？',
          confirmText: '删除',
          danger: true
        });
        if (!ok) return;
        const next = clonePatient(patient);
        const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === planId);
        if (!targetPlan) return;
        targetPlan.cells = (targetPlan.cells || []).filter((x) => x.id !== existing.id);
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) {
          closeOverlay();
          showToast('已删除给药格');
        }
      });
    }
  });
}

// 3. 未用药顺延 N 天弹窗（X3）
function openShiftPendingCellsModal(patient, planId, baseStartDate, ctx) {
  const plan = (patient.chemoPlans || []).find((cp) => cp.id === planId);
  if (!plan) return;
  const today = todayStr();
  const pendingDates = (plan.cells || [])
    .filter((c) => c.status !== 'done' && parseYMD(c.date))
    .map((c) => c.date)
    .sort();
  const defaultFrom = pendingDates.find((d) => d >= today) || pendingDates[0] || today;

  const bodyHTML = `
    <div id="shf-err" class="form-error" style="display:none"></div>
    <form id="shf-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;line-height:1.45">
        因粒缺感染、肝功异常或节假日推迟化疗时，可将起始日及之后的<strong>全部「未用」给药格</strong>整体顺延；已标记「✓ 已用」的历史记录严格保持不变。
      </div>

      <div class="form-group">
        <label class="form-label">顺延起始日期（含当日及之后未用药）<span class="req">*</span></label>
        <input id="shf-from" class="form-input" type="date" value="${esc(defaultFrom)}" required>
      </div>

      <div class="form-group">
        <label class="form-label">顺延天数（正数往后推迟，负数提前）<span class="req">*</span></label>
        <div class="quick-opt-chips" style="margin-bottom:6px">
          ${[1, 2, 3, 5, 7, -1].map((n) => `
            <button type="button" class="quick-chip ${n === 3 ? 'active' : ''}" data-shf-preset="${n}">${n > 0 ? `+${n} 天` : `${n} 天`}</button>
          `).join('')}
        </div>
        <input id="shf-days" class="form-input" type="number" step="1" inputmode="numeric" value="3" required>
      </div>

      <div id="shf-preview" style="background:var(--accent-soft);color:var(--accent);border-radius:9px;padding:9px 11px;font-size:12.5px;font-weight:600;margin-bottom:12px"></div>

      <button type="submit" class="btn btn-primary" style="width:100%">确认顺延未用药</button>
    </form>
  `;

  const updatePreview = (c) => {
    const fromVal = c.querySelector('#shf-from')?.value || '';
    const delta = Math.round(Number(c.querySelector('#shf-days')?.value || 0));
    const prevEl = c.querySelector('#shf-preview');
    if (!prevEl) return;
    const hitCount = (plan.cells || []).filter((cell) => cell.status !== 'done' && cell.date >= fromVal).length;
    const doneKept = (plan.cells || []).filter((cell) => cell.status === 'done').length;
    if (!Number.isFinite(delta) || delta === 0) {
      prevEl.textContent = '请输入非 0 的顺延天数';
      return;
    }
    prevEl.textContent = `预计顺延 ${hitCount} 个未用药格（${delta > 0 ? `往后推迟 ${delta} 天` : `往前提前 ${Math.abs(delta)} 天`}），${doneKept} 个已用药格保持锁定不动。`;
  };

  const save = async (c) => {
    const err = c.querySelector('#shf-err');
    const fromDate = c.querySelector('#shf-from').value;
    const deltaDays = Math.round(Number(c.querySelector('#shf-days').value));
    if (!parseYMD(fromDate) || !Number.isFinite(deltaDays) || deltaDays === 0) {
      err.textContent = '请填写有效起始日期及非 0 的顺延整数天数';
      err.style.display = 'block';
      return;
    }

    const res = shiftPendingChemoCells(plan, fromDate, deltaDays, baseStartDate);
    if (res.shiftedCount === 0) {
      err.textContent = `${fromDate} 及之后没有待顺延的「未用」给药格`;
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const idx = (next.chemoPlans || []).findIndex((cp) => cp.id === planId);
    if (idx !== -1) {
      next.chemoPlans[idx] = res.plan;
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) {
        closeOverlay();
        showToast(`已将 ${res.shiftedCount} 个未用药格${deltaDays > 0 ? `顺延 +${deltaDays}` : `调整 ${deltaDays}`} 天`);
      }
    }
  };

  openSheet({
    title: '未用药整体顺延 N 天',
    bodyHTML,
    rightActionText: '顺延',
    onRightAction: save,
    onMount: (c) => {
      const daysInp = c.querySelector('#shf-days');
      const fromInp = c.querySelector('#shf-from');
      c.querySelectorAll('[data-shf-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-shf-preset');
          if (daysInp) daysInp.value = v;
          c.querySelectorAll('[data-shf-preset]').forEach((b) => b.classList.toggle('active', b === btn));
          updatePreview(c);
        });
      });
      daysInp?.addEventListener('input', () => {
        c.querySelectorAll('[data-shf-preset]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-shf-preset') === daysInp.value.trim()));
        updatePreview(c);
      });
      fromInp?.addEventListener('change', () => updatePreview(c));
      updatePreview(c);
      c.querySelector('#shf-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

export function renderPatientChemoView(container, dp, ctx) {
  if (!dp) return;
  const p = dp.patient;
  const today = todayStr();
  const sortedSh = sortStageHistory(p.stageHistory || []);

  // 跟踪患者当前开放阶段，推进或更改阶段后自动对齐最新阶段
  const activeOpenStageId = dp.currentStageEntry?.stageId || null;
  if (
    !ctx.uiState.chemoSel ||
    ctx.uiState.chemoSel.patientId !== p.id ||
    ctx.uiState.chemoSel.trackedCurrentStageId !== activeOpenStageId
  ) {
    const defaultStageEntry = dp.currentStageEntry || sortedSh[sortedSh.length - 1] || { stageId: 'pvdl', startDate: p.enrollDate };
    const defaultStage = ctx.protocol.stagesById[defaultStageEntry.stageId];
    ctx.uiState.chemoSel = {
      patientId: p.id,
      trackedCurrentStageId: activeOpenStageId,
      stageId: defaultStageEntry.stageId,
      cycleKey: defaultStage ? getDefaultCycleKeyForStage(defaultStageEntry, defaultStage, today) : null,
      showAllDays: false
    };
  }
  const sel = ctx.uiState.chemoSel;
  const selectedStage = ctx.protocol.stagesById[sel.stageId] || dp.currentStage || ctx.protocol.stages[0];
  sel.stageId = selectedStage.id;

  const matchedShEntries = sortedSh.filter((s) => s.stageId === selectedStage.id);
  const selectedStageEntry = matchedShEntries[matchedShEntries.length - 1] || null;
  const isHistoricalClosedStage = Boolean(
    dp.status === 'archived' || (selectedStageEntry && !isOpenDate(selectedStageEntry.endDate))
  );

  const cycleOptions = getChemoCycleOptionsForStage(selectedStage, selectedStageEntry);
  if (cycleOptions.length > 0) {
    if (!cycleOptions.some((o) => o.cycleKey === sel.cycleKey)) {
      sel.cycleKey = getDefaultCycleKeyForStage(selectedStageEntry, selectedStage, today) || cycleOptions[0].cycleKey;
    }
  } else {
    sel.cycleKey = null;
  }

  const currentPlan = (p.chemoPlans || []).find(
    (cp) => cp && cp.stageId === selectedStage.id && (cp.cycleKey || null) === (sel.cycleKey || null)
  ) || null;

  const { baseStartDate, totalDays } = resolveMatrixPlanDateBounds(
    selectedStageEntry || { stageId: selectedStage.id, startDate: p.enrollDate || today },
    selectedStage,
    sel.cycleKey,
    today
  );

  // 阶段下拉选项
  const recordedStageIds = new Set(sortedSh.map((s) => s.stageId));
  const stageSelectOptionsHTML = [
    ...sortedSh.map((sh) => {
      const st = ctx.protocol.stagesById[sh.stageId];
      if (!st) return '';
      const tag = isOpenDate(sh.endDate) ? '【当前阶段】' : '【已完成】';
      return `<option value="${esc(st.id)}" ${st.id === selectedStage.id ? 'selected' : ''}>${tag} ${esc(st.name)}（${esc(sh.startDate)}）</option>`;
    }),
    ...ctx.protocol.stages
      .filter((st) => !recordedStageIds.has(st.id))
      .map((st) => `<option value="${esc(st.id)}" ${st.id === selectedStage.id ? 'selected' : ''}>[预览] ${esc(st.name)}</option>`)
  ].join('');

  const cycleTabsHTML = cycleOptions.length > 0 ? `
    <div class="cycle-pills-scroll" role="tablist" aria-label="周期切换">
      ${cycleOptions.map((co) => {
        const hasPlan = (p.chemoPlans || []).some((cp) => cp.stageId === selectedStage.id && cp.cycleKey === co.cycleKey);
        return `
          <button type="button" class="cycle-pill ${sel.cycleKey === co.cycleKey ? 'active' : ''}" data-chemo-cycle="${esc(co.cycleKey)}">
            <span>${esc(co.label)}</span>
            ${co.drugTag ? `<span class="cycle-pill-tag">${esc(co.drugTag)}</span>` : ''}
            ${hasPlan ? '<span class="cycle-pill-dot"></span>' : ''}
          </button>
        `;
      }).join('')}
    </div>
  ` : '';

  // 计算基准条 + 身高体重超 30 天黄字提醒
  const basis = currentPlan?.basis || {
    date: dp.latestMeasurement?.date || null,
    heightCm: dp.latestMeasurement?.heightCm ?? null,
    weightKg: dp.latestMeasurement?.weightKg ?? null,
    bsa: dp.bsaText ? Number(dp.bsaText) : null,
    ageMonths: dp.ageMonths
  };
  const effectiveBsa = basis.bsa != null ? Number(basis.bsa) : (dp.bsaText ? Number(dp.bsaText) : null);

  const staleInfo = dp.measurementStale;
  const showStaleAlert = !isHistoricalClosedStage && staleInfo?.stale;
  const staleBannerHTML = showStaleAlert ? `
    <div class="stale-hw-banner">
      <div style="flex:1;min-width:0">
        <strong>⚠ ${staleInfo.missing
          ? '尚未录入身高体重，按体表面积计算的药物暂无法得出剂量'
          : `身高体重已 ${staleInfo.daysAgo} 天未更新（超过 30 天），更新后将自动同步开放阶段未用药剂量`
        }</strong>
      </div>
      <button type="button" class="btn btn-secondary btn-xs" id="chemo-update-hw-btn" style="flex-shrink:0">更新身高体重</button>
    </div>
  ` : '';

  // 三唑类抗真菌药联动红字警示（按阶段+周期精确匹配）
  const venVcrCheck = stageHasVenOrVcr(ctx.protocol, selectedStage.id, sel.cycleKey, currentPlan);
  const showTriazoleWarning = dp.activeTriazoles.length > 0 && venVcrCheck.any;
  const triazoleDrugNames = [...new Set(dp.activeTriazoles.map((t) => t.drug))].join('、');
  const triazoleBannerHTML = showTriazoleWarning ? `
    <div class="danger-alert-strip" style="margin-bottom:10px">
      <strong>⚠ 在用三唑类抗真菌药（${esc(triazoleDrugNames)}）：</strong>
      ${venVcrCheck.hasVen ? '维奈克拉 (VEN) 须按表6.2.1 大幅减量（伏立康唑稳态 60 mg/m²/d、泊沙康唑 40 mg/m²/d）；' : ''}
      ${venVcrCheck.hasVcr ? '长春新碱 (VCR) 须减量 50%（单次极量仍 ≤2 mg）；' : ''}
      请点击对应药物格核对并锁定调量医嘱！
      <button type="button" style="color:var(--red);text-decoration:underline;font-weight:700;margin-left:4px" id="jump-to-comp-from-chemo">查看抗真菌药 ›</button>
    </div>
  ` : '';

  // X5 HD-MTX 前次结论带出 + 校正 CCR 计算器（表 5.4.4.1）+ 本次血药浓度监测
  let mtxSectionHTML = '';
  if (isHdMtxStage(selectedStage.id)) {
    const prevMtx = getPreviousMtxMonitor(p, selectedStage.id, ctx.protocol);
    const curMtx = currentPlan?.mtxMonitor || { c20h: null, c44h: null, c68h: null, cfDoses: null, nextAdjust: '' };
    const savedCcr = currentPlan?.ccrCalc || null;
    const initCcrEval = savedCcr && effectiveBsa
      ? calcCorrectedCcr(savedCcr.rawCcr, effectiveBsa)
      : (savedCcr ? {
          rawCcr: savedCcr.rawCcr,
          correctedCcr: savedCcr.correctedCcr,
          suggestedPct: savedCcr.suggestedPct,
          suggestedLabel: savedCcr.suggestedPct === 0 ? '暂停/肾科会诊' : `${savedCcr.suggestedPct}%`,
          warn: savedCcr.suggestedPct < 100,
          danger: savedCcr.suggestedPct <= 40,
          advice: savedCcr.suggestedPct === 100
            ? '校正 CCR > 85 ml/min/1.73m²：给 100% 标准剂量'
            : (savedCcr.suggestedPct === 0 ? '校正 CCR < 20：建议暂停 HD-MTX 并请肾科会诊' : `按表 5.4.4.1 建议起始剂量调整为 ${savedCcr.suggestedPct}%`)
        } : null);

    const prevBannerHTML = prevMtx ? `
      <div class="mtx-prev-banner">
        <div style="font-size:12px;font-weight:700;color:var(--accent);margin-bottom:3px">
          📌 上一程（${esc(prevMtx.stageName)}）监测与调量结论：
        </div>
        <div style="font-size:12.5px;line-height:1.4">
          20h：<strong>${prevMtx.mtxMonitor.c20h ?? '—'} μM</strong> ·
          44h：<strong>${prevMtx.mtxMonitor.c44h ?? '—'} μM</strong> ·
          68h：<strong>${prevMtx.mtxMonitor.c68h ?? '—'} μM</strong> ·
          CF解救：<strong>${prevMtx.mtxMonitor.cfDoses ?? '—'} 次</strong>
          ${prevMtx.mtxMonitor.nextAdjust ? `<div style="margin-top:3px;color:var(--text-primary)"><strong>本程参考备忘：</strong>${esc(prevMtx.mtxMonitor.nextAdjust)}</div>` : ''}
        </div>
      </div>
    ` : '';

    mtxSectionHTML = `
      <section class="hub-card" style="margin-bottom:10px" aria-label="HD-MTX校正CCR计算与浓度监测">
        ${prevBannerHTML}

        <!-- X5 校正 CCR 实时计算器（表 5.4.4.1） -->
        <div class="ccr-calc-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px">
            <span style="font-size:13.5px;font-weight:750;color:var(--text-primary)">🧮 校正 CCR 起始剂量计算器（表 5.4.4.1）</span>
            <span style="font-size:11.5px;color:var(--text-tertiary)">公式：实测 CCR × 1.73 / BSA(${effectiveBsa ? effectiveBsa.toFixed(2) : '未测'})</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <div style="flex:1;min-width:165px;display:flex;align-items:center;gap:6px">
              <input id="ccr-raw-input" class="form-input" style="padding:7px 10px;font-size:16px" type="number" step="0.1" min="1" inputmode="decimal" placeholder="输入实测 CCR (ml/min)" value="${savedCcr?.rawCcr ?? ''}">
            </div>
            ${currentPlan ? `<button type="button" class="btn btn-soft btn-xs" id="save-ccr-calc-btn" style="padding:8px 11px">保存 CCR 记录</button>` : ''}
          </div>
          <div id="ccr-live-result" class="ccr-result-banner ${initCcrEval ? (initCcrEval.danger ? 'is-danger' : (initCcrEval.warn ? 'is-warn' : 'is-ok')) : ''}" style="${initCcrEval ? '' : 'display:none'}">
            ${initCcrEval ? `
              <div><strong>校正 CCR：${esc(initCcrEval.correctedCcr)} ml/min/1.73m²</strong> · 建议给药比例：<strong>${esc(initCcrEval.suggestedLabel)}</strong></div>
              <div style="font-size:11.5px;margin-top:2px">${esc(initCcrEval.advice)}</div>
            ` : ''}
          </div>
        </div>

        <hr style="border:none;border-top:0.5px solid var(--separator);margin:10px 0">

        <div class="hub-card-header" style="margin-bottom:6px">
          <span class="hub-card-title" style="font-size:13.5px">🧪 本程 HD-MTX 血药浓度与下次调量备忘</span>
          ${currentPlan ? `<button type="button" class="btn btn-primary btn-xs" id="save-mtx-mon-btn">保存浓度备忘</button>` : ''}
        </div>
        ${currentPlan ? `
          <div class="mtx-inputs-grid">
            <div>
              <label class="form-label" style="font-size:11px">20h 稳态 (μM)</label>
              <input id="mtx-c20" class="form-input" style="padding:6px 8px;font-size:16px" type="number" step="0.01" inputmode="decimal" placeholder="目标 65" value="${curMtx.c20h ?? ''}">
            </div>
            <div>
              <label class="form-label" style="font-size:11px">44h 浓度 (μM)</label>
              <input id="mtx-c44" class="form-input" style="padding:6px 8px;font-size:16px" type="number" step="0.01" inputmode="decimal" placeholder="<1.0" value="${curMtx.c44h ?? ''}">
            </div>
            <div>
              <label class="form-label" style="font-size:11px">68h 浓度 (μM)</label>
              <input id="mtx-c68" class="form-input" style="padding:6px 8px;font-size:16px" type="number" step="0.01" inputmode="decimal" placeholder="<0.1停救" value="${curMtx.c68h ?? ''}">
            </div>
            <div>
              <label class="form-label" style="font-size:11px">CF 解救剂次</label>
              <input id="mtx-cf" class="form-input" style="padding:6px 8px;font-size:16px" type="number" step="1" inputmode="numeric" placeholder="常规 3" value="${curMtx.cfDoses ?? ''}">
            </div>
          </div>
          <div style="margin-top:6px">
            <input id="mtx-next-adj" class="form-input" style="padding:7px 10px;font-size:16px" type="text" placeholder="记录下次 HD-MTX 剂量调整备忘（如 按6.1.2维持原量 / 减量20%并12-16h早测）" value="${esc(curMtx.nextAdjust || '')}">
          </div>
        ` : `<div style="font-size:12px;color:var(--text-tertiary)">请先点击下方「一键生成本阶段执行矩阵」后记录本程 MTX 浓度。</div>`}
      </section>
    `;
  }

  // 二维临床执行矩阵主体区（X1、X3、X4）
  let planBodyHTML = '';
  if (!currentPlan) {
    planBodyHTML = `
      <div class="empty-card" style="margin-top:8px">
        <div class="empty-title">本阶段尚未生成化疗执行矩阵</div>
        <div class="empty-desc">
          将依据《CCCG-I/HR-B-ALL-2025 V1.2》官方剂量公式，结合患者最近身高体重${dp.bsaText ? `（BSA ${esc(dp.bsaText)} m²）` : ''}与月龄自动生成二维临床执行矩阵。
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="chemo-generate-btn">一键生成本阶段执行矩阵</button>
      </div>
    `;
  } else {
    const columns = currentPlan.columns || [];
    const cells = currentPlan.cells || [];
    const totalCells = cells.length;
    const doneCells = cells.filter((c) => c.status === 'done').length;

    // 组织 (date -> colId -> cell[]) 映射与日期行集合
    const cellsByDateCol = new Map();
    const dayLabelByDate = new Map();
    const dateSet = new Set();

    for (const cell of cells) {
      if (!cell || !cell.date) continue;
      dateSet.add(cell.date);
      if (cell.dayLabel && !dayLabelByDate.has(cell.date)) {
        dayLabelByDate.set(cell.date, cell.dayLabel);
      }
      const key = `${cell.date}__${cell.colId}`;
      if (!cellsByDateCol.has(key)) cellsByDateCol.set(key, []);
      cellsByDateCol.get(key).push(cell);
    }

    if (sel.showAllDays && parseYMD(baseStartDate)) {
      const span = Math.min(90, Math.max(1, Number(totalDays) || 14));
      for (let d = 0; d < span; d++) {
        const ds = addDays(baseStartDate, d);
        if (ds) dateSet.add(ds);
      }
    }

    const sortedDates = [...dateSet].sort();
    const todayPendingCells = cells.filter((c) => c.date === today && c.status !== 'done');

    const headRow1ColsHTML = columns.map((col) => {
      const triazoleHit = showTriazoleWarning && (
        (venVcrCheck.hasVen && col.drugTag === 'VEN') ||
        (venVcrCheck.hasVcr && col.drugTag === 'VCR')
      );
      return `
        <th class="matrix-col-hdr ${triazoleHit ? 'is-triazole-col' : ''}">
          <div class="matrix-col-hdr-top">
            <span class="matrix-col-drug">${esc(col.drug)}</span>
            <button type="button" class="matrix-col-edit-btn" data-edit-col="${esc(col.colId)}" title="编辑或删除该药物列" aria-label="编辑${esc(col.drug)}列">✎</button>
          </div>
          <div class="matrix-col-std">${esc(col.standard || '—')}${col.route ? ` · ${esc(col.route)}` : ''}</div>
          ${triazoleHit ? '<div class="matrix-col-warn-tag">⚠ 三唑类需减量</div>' : ''}
        </th>
      `;
    }).join('');

    const headRow2ColsHTML = columns.map((col) => `
      <th class="matrix-col-dose">
        <span class="matrix-actual-dose-val">${esc(col.actualDose || '—')}</span>
        ${col.doseCustomized ? '<span class="matrix-mini-lock" title="列剂量已手调锁定">手调</span>' : ''}
      </th>
    `).join('');

    const bodyRowsHTML = sortedDates.map((dateStr) => {
      const isTodayRow = dateStr === today;
      const dLabel = dayLabelByDate.get(dateStr) || computeDayLabel(baseStartDate, dateStr);
      const rowCells = columns.flatMap((col) => cellsByDateCol.get(`${dateStr}__${col.colId}`) || []);
      const rowPendingCount = rowCells.filter((c) => c.status !== 'done').length;

      const tdsHTML = columns.map((col) => {
        const list = cellsByDateCol.get(`${dateStr}__${col.colId}`) || [];
        if (list.length === 0) {
          return `
            <td class="matrix-td is-empty">
              <button type="button" class="matrix-empty-add" data-add-cell-at="${esc(dateStr)}" data-add-cell-col="${esc(col.colId)}" aria-label="在${esc(dateStr)}添加${esc(col.drug)}">·</button>
            </td>
          `;
        }
        return `
          <td class="matrix-td">
            ${list.map((cell) => {
              const isDone = cell.status === 'done';
              const triazoleHitCell = showTriazoleWarning && (
                (venVcrCheck.hasVen && col.drugTag === 'VEN') ||
                (venVcrCheck.hasVcr && col.drugTag === 'VCR')
              );
              return `
                <div class="matrix-cell-box ${isDone ? 'is-done' : 'is-pending'} ${cell.customized ? 'is-custom' : ''} ${triazoleHitCell && !isDone ? 'is-warn' : ''}">
                  <button type="button" class="matrix-cell-toggle" data-toggle-cell="${esc(cell.id)}" aria-label="切换${esc(col.drug)} ${esc(dateStr)}已用或未用">
                    <span class="matrix-cell-status">${isDone ? '✓ 已用' : '○ 未用'}</span>
                    <span class="matrix-cell-dose">${esc(cell.dose)}</span>
                    ${cell.customized ? '<span class="matrix-cell-tag">手调</span>' : ''}
                    ${cell.note ? `<span class="matrix-cell-note" title="${esc(cell.note)}">${esc(cell.note)}</span>` : ''}
                  </button>
                  <button type="button" class="matrix-cell-edit" data-edit-cell="${esc(cell.id)}" title="修改剂量/日期/备注" aria-label="编辑${esc(col.drug)} ${esc(dateStr)}单元格">✎</button>
                </div>
              `;
            }).join('')}
          </td>
        `;
      }).join('');

      return `
        <tr class="matrix-row ${isTodayRow ? 'is-today' : ''}">
          <td class="matrix-sticky-col matrix-date-cell ${isTodayRow ? 'is-today' : ''}">
            <div style="display:flex;align-items:center;gap:4px;flex-wrap:nowrap">
              <span class="nowrap-date matrix-date-md">${esc(dateStr.slice(5))}</span>
              ${dLabel ? `<span class="matrix-day-badge">${esc(dLabel)}</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:4px;margin-top:3px;flex-wrap:wrap">
              ${isTodayRow ? '<span class="matrix-today-pill">今日</span>' : ''}
              ${rowPendingCount > 0 ? `<button type="button" class="matrix-row-done-btn" data-mark-day-done="${esc(dateStr)}">${isTodayRow ? '本日全标已用' : '全标已用'}</button>` : (rowCells.length > 0 ? '<span class="matrix-row-alldone">✓ 已清</span>' : '')}
            </div>
          </td>
          ${tdsHTML}
        </tr>
      `;
    }).join('');

    planBodyHTML = `
      <!-- 矩阵顶部快捷操作栏（X1、X3、X4） -->
      <div class="matrix-toolbar-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
          <div style="font-size:12.5px;font-weight:650;color:var(--text-secondary)">
            共 ${columns.length} 列药物 · 已执行 <strong>${doneCells}/${totalCells}</strong> 格
            ${isHistoricalClosedStage ? ' <span class="badge badge-outpatient">历史阶段剂量已锁定</span>' : ''}
          </div>
          <label class="matrix-toggle-days">
            <input type="checkbox" id="chemo-toggle-alldays" ${sel.showAllDays ? 'checked' : ''}>
            <span>展开全阶段每日</span>
          </label>
        </div>

        <div class="matrix-actions-row">
          ${todayPendingCells.length > 0 ? `
            <button type="button" class="btn btn-primary btn-xs" id="chemo-mark-today-all-btn">✓ 本日全标已用 (${todayPendingCells.length})</button>
          ` : ''}
          <button type="button" class="btn btn-soft btn-xs" id="chemo-shift-days-btn">⇄ 未用药顺延 N 天</button>
          <button type="button" class="btn btn-secondary btn-xs" id="chemo-add-col-btn">+ 药物列</button>
          <button type="button" class="btn btn-secondary btn-xs" id="chemo-add-cell-btn">+ 给药格</button>
          ${!isHistoricalClosedStage ? `<button type="button" class="btn btn-secondary btn-xs" id="chemo-recalc-btn">按最新BSA重算</button>` : ''}
        </div>
        <div style="font-size:11px;color:var(--text-tertiary);margin-top:5px">
          操作说明：<strong>单击任意药格</strong>直接切换「✓ 已用 / ○ 未用」；点药格右上角 <strong>✎</strong> 单独改剂量或备注；左右滑动查看全部药物列。
        </div>
      </div>

      <!-- X1 二维粘性临床执行矩阵（容器内横向滚动，外层页面零溢出） -->
      <div class="matrix-scroll-wrap" role="region" aria-label="化疗二维临床执行矩阵">
        <table class="chemo-matrix-table">
          <thead>
            <tr class="matrix-head-r1">
              <th class="matrix-sticky-col matrix-corner-r1">日期 · 天数</th>
              ${headRow1ColsHTML}
            </tr>
            <tr class="matrix-head-r2">
              <th class="matrix-sticky-col matrix-corner-r2">实时实际剂量</th>
              ${headRow2ColsHTML}
            </tr>
          </thead>
          <tbody>
            ${bodyRowsHTML || `<tr><td colspan="${columns.length + 1}" style="padding:18px;text-align:center;color:var(--text-tertiary)">暂无给药行，请点击「+ 给药格」添加</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
  }

  container.innerHTML = `
    <!-- 顶部阶段与周期切换 -->
    <div class="hub-card" style="margin-bottom:10px;padding:10px 12px">
      <div class="form-group" style="margin-bottom:${cycleOptions.length > 0 ? '8px' : '0'}">
        <label class="form-label" for="chemo-stage-select">选择治疗阶段</label>
        <select id="chemo-stage-select" class="form-select" style="padding:7px 10px;font-size:16px">
          ${stageSelectOptionsHTML}
        </select>
      </div>
      ${cycleTabsHTML}
    </div>

    <!-- 计算基准条 + 常驻安全免责提示（X2） -->
    <div class="chemo-basis-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
        <div style="font-size:12.5px;color:var(--text-primary)">
          <strong>计算基准：</strong>
          身高 ${basis.heightCm ?? '未录'} cm ·
          体重 ${basis.weightKg ?? '未录'} kg ·
          BSA <strong>${basis.bsa != null ? `${Number(basis.bsa).toFixed(2)} m²` : '未算'}</strong> ·
          月龄 ${basis.ageMonths ?? '—'} 月
          ${basis.date ? `<span class="nowrap-date" style="color:var(--text-tertiary)">（测于 ${esc(basis.date)}）</span>` : ''}
        </div>
        <button type="button" class="btn btn-soft btn-xs" id="chemo-basis-hw-btn">录入身高体重</button>
      </div>
      <div class="chemo-disclaimer-line">
        提示：仅作辅助计算，医嘱执行前须核对（VCR极量 2mg · VEN极量 400mg · Blina按45kg分档 · 鞘注按月龄三档）
      </div>
    </div>

    ${staleBannerHTML}
    ${triazoleBannerHTML}
    ${mtxSectionHTML}
    ${planBodyHTML}
  `;

  // 自动将当前激活周期滚动居中展示
  const activePill = container.querySelector('.cycle-pill.active');
  if (activePill && typeof activePill.scrollIntoView === 'function') {
    activePill.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  // 事件绑定：阶段与周期切换
  container.querySelector('#chemo-stage-select')?.addEventListener('change', (e) => {
    sel.stageId = e.target.value;
    sel.cycleKey = null;
    ctx.rerender();
  });

  container.querySelectorAll('[data-chemo-cycle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sel.cycleKey = btn.getAttribute('data-chemo-cycle');
      ctx.rerender();
    });
  });

  container.querySelector('#chemo-toggle-alldays')?.addEventListener('change', (e) => {
    sel.showAllDays = Boolean(e.target.checked);
    ctx.rerender();
  });

  container.querySelector('#chemo-basis-hw-btn')?.addEventListener('click', () => openMeasurementModal(p, null, ctx));
  container.querySelector('#chemo-update-hw-btn')?.addEventListener('click', () => openMeasurementModal(p, null, ctx));
  container.querySelector('#jump-to-comp-from-chemo')?.addEventListener('click', () => ctx.openPatientSubpage('complications'));

  // 一键生成本阶段执行矩阵
  container.querySelector('#chemo-generate-btn')?.addEventListener('click', async () => {
    const effectiveEntry = selectedStageEntry || { stageId: selectedStage.id, startDate: today };
    const plan = generateChemoPlanForStage(p, effectiveEntry, selectedStage, ctx.protocol, sel.cycleKey, today);
    if (!plan) return;
    const next = clonePatient(p);
    next.chemoPlans = Array.isArray(next.chemoPlans) ? next.chemoPlans : [];
    next.chemoPlans.push(plan);
    next.updatedAt = nowISO();
    if (await ctx.savePatient(next)) {
      showToast('已生成本阶段二维化疗执行矩阵');
    }
  });

  // 单击格切换已用 / 未用（X1）
  container.querySelectorAll('[data-toggle-cell]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!currentPlan) return;
      const cellId = btn.getAttribute('data-toggle-cell');
      const next = clonePatient(p);
      const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === currentPlan.id);
      const targetCell = (targetPlan?.cells || []).find((x) => x.id === cellId);
      if (targetCell) {
        targetCell.status = targetCell.status === 'done' ? 'pending' : 'done';
        next.updatedAt = nowISO();
        await ctx.savePatient(next);
      }
    });
  });

  // 本日/指定日全标已用（X3）
  const markDateAllDone = async (dateStr) => {
    if (!currentPlan || !dateStr) return;
    const next = clonePatient(p);
    const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === currentPlan.id);
    if (!targetPlan) return;
    let changed = 0;
    for (const cell of targetPlan.cells || []) {
      if (cell.date === dateStr && cell.status !== 'done') {
        cell.status = 'done';
        changed += 1;
      }
    }
    if (changed > 0) {
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) {
        showToast(`${dateStr === today ? '本日' : dateStr.slice(5)} ${changed} 项给药已全标为「已用」`);
      }
    }
  };

  container.querySelector('#chemo-mark-today-all-btn')?.addEventListener('click', () => markDateAllDone(today));
  container.querySelectorAll('[data-mark-day-done]').forEach((btn) => {
    btn.addEventListener('click', () => markDateAllDone(btn.getAttribute('data-mark-day-done')));
  });

  // 未用药顺延 N 天（X3）
  container.querySelector('#chemo-shift-days-btn')?.addEventListener('click', () => {
    if (currentPlan) openShiftPendingCellsModal(p, currentPlan.id, baseStartDate, ctx);
  });

  // 列 / 格 增删改（X4）
  container.querySelector('#chemo-add-col-btn')?.addEventListener('click', () => {
    if (currentPlan) openChemoColumnModal(p, currentPlan.id, null, baseStartDate, ctx);
  });
  container.querySelectorAll('[data-edit-col]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPlan) openChemoColumnModal(p, currentPlan.id, btn.getAttribute('data-edit-col'), baseStartDate, ctx);
    });
  });

  container.querySelector('#chemo-add-cell-btn')?.addEventListener('click', () => {
    if (currentPlan) openChemoCellModal(p, currentPlan.id, null, baseStartDate, ctx);
  });
  container.querySelectorAll('[data-edit-cell]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPlan) openChemoCellModal(p, currentPlan.id, btn.getAttribute('data-edit-cell'), baseStartDate, ctx);
    });
  });
  container.querySelectorAll('[data-add-cell-at]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPlan) {
        openChemoCellModal(p, currentPlan.id, null, baseStartDate, ctx, {
          date: btn.getAttribute('data-add-cell-at'),
          colId: btn.getAttribute('data-add-cell-col')
        });
      }
    });
  });

  // 手动按最新 BSA 重算未用药格（X2）
  container.querySelector('#chemo-recalc-btn')?.addEventListener('click', async () => {
    if (!currentPlan || isHistoricalClosedStage) return;
    const cells = currentPlan.cells || [];
    const doneCount = cells.filter((c) => c.status === 'done').length;
    const customPendingCount = cells.filter((c) => c.status !== 'done' && c.customized).length;
    const recalcTargetCount = cells.filter((c) => c.status !== 'done' && !c.customized).length;

    const ok = await confirmDialog({
      title: '按最新身高体重同步未用药格？',
      message: `将按患者最新身高体重（BSA ${dp.bsaText || '未测'} m²）与月龄更新各标准药物列实际剂量及 ${recalcTargetCount} 个未用药格；严格锁定 ${doneCount} 个已用药格与 ${customPendingCount} 个已手调格不改动。`,
      confirmText: '确认同步',
      cancelText: '取消'
    });
    if (!ok) return;

    const effectiveEntry = selectedStageEntry || { stageId: selectedStage.id, startDate: today };
    const updatedPlan = recalculatePendingChemoItems(
      currentPlan,
      p,
      effectiveEntry,
      selectedStage,
      ctx.protocol,
      { includeCustomized: false, refDate: today }
    );

    const next = clonePatient(p);
    const idx = (next.chemoPlans || []).findIndex((cp) => cp.id === currentPlan.id);
    if (idx !== -1) {
      next.chemoPlans[idx] = updatedPlan;
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) {
        showToast(`已同步 ${recalcTargetCount} 个未用药格，锁定 ${doneCount} 个已用与 ${customPendingCount} 个手调格`, 3000);
      }
    }
  });

  // X5 校正 CCR 实时计算与保存
  const ccrInput = container.querySelector('#ccr-raw-input');
  const ccrResultBox = container.querySelector('#ccr-live-result');
  ccrInput?.addEventListener('input', () => {
    const rawVal = Number(ccrInput.value);
    if (!ccrResultBox) return;
    if (!(rawVal > 0) || !(effectiveBsa > 0)) {
      ccrResultBox.style.display = rawVal > 0 && !(effectiveBsa > 0) ? 'block' : 'none';
      if (rawVal > 0 && !(effectiveBsa > 0)) {
        ccrResultBox.className = 'ccr-result-banner is-warn';
        ccrResultBox.textContent = '请先录入患者身高体重以计算 BSA，方可换算校正 CCR。';
      }
      return;
    }
    const res = calcCorrectedCcr(rawVal, effectiveBsa);
    if (!res) {
      ccrResultBox.style.display = 'none';
      return;
    }
    ccrResultBox.style.display = 'block';
    ccrResultBox.className = `ccr-result-banner ${res.danger ? 'is-danger' : (res.warn ? 'is-warn' : 'is-ok')}`;
    ccrResultBox.innerHTML = `
      <div><strong>校正 CCR：${esc(res.correctedCcr)} ml/min/1.73m²</strong> · 建议给药比例：<strong>${esc(res.suggestedLabel)}</strong></div>
      <div style="font-size:11.5px;margin-top:2px">${esc(res.advice)}</div>
    `;
  });

  container.querySelector('#save-ccr-calc-btn')?.addEventListener('click', async () => {
    if (!currentPlan) return;
    const rawVal = Number(ccrInput?.value);
    if (!(rawVal > 0) || !(effectiveBsa > 0)) {
      showToast(effectiveBsa > 0 ? '请先输入正数实测 CCR (ml/min)' : '请先录入患者身高体重计算 BSA');
      return;
    }
    const res = calcCorrectedCcr(rawVal, effectiveBsa);
    if (!res) return;
    const next = clonePatient(p);
    const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === currentPlan.id);
    if (!targetPlan) return;
    targetPlan.ccrCalc = {
      rawCcr: res.rawCcr,
      correctedCcr: res.correctedCcr,
      suggestedPct: res.suggestedPct
    };
    next.updatedAt = nowISO();
    if (await ctx.savePatient(next)) {
      showToast(`已保存校正 CCR（${res.correctedCcr} ml/min/1.73m² · 建议 ${res.suggestedLabel}）`);
    }
  });

  // 保存 HD-MTX 浓度与下次调量备忘
  container.querySelector('#save-mtx-mon-btn')?.addEventListener('click', async () => {
    if (!currentPlan) return;
    const parseOptNum = (selStr) => {
      const raw = container.querySelector(selStr)?.value.trim() ?? '';
      if (raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    const next = clonePatient(p);
    const targetPlan = (next.chemoPlans || []).find((cp) => cp.id === currentPlan.id);
    if (!targetPlan) return;
    targetPlan.mtxMonitor = {
      c20h: parseOptNum('#mtx-c20'),
      c44h: parseOptNum('#mtx-c44'),
      c68h: parseOptNum('#mtx-c68'),
      cfDoses: parseOptNum('#mtx-cf'),
      nextAdjust: container.querySelector('#mtx-next-adj')?.value.trim() || ''
    };
    next.updatedAt = nowISO();
    if (await ctx.savePatient(next)) {
      showToast('已保存 MTX 浓度与下次调量备忘');
    }
  });
}

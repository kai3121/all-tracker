// 患者治疗主页、阶段档案与各临床子记录模态框（满足 v4.0 验收标准 Q1–Q3、T1、T2、T4、X2）
import {
  LAB_FIELDS,
  TODO_CATEGORIES,
  MRD_METHODS,
  MRD_METHOD_SHORT,
  COMPLICATION_STATUS_META,
  checkLabAbnormal,
  genId,
  nowISO
} from '../constants.js';
import {
  todayStr,
  addDays,
  diffDays,
  parseYMD,
  isOpenDate,
  sortStageHistory,
  deriveCurrentStageEntry,
  resolveSubCycleSchedule,
  getActiveAdmission,
  getAdvanceStagePlan,
  applyAdvanceStage,
  changeCurrentStage,
  syncOpenChemoPlansWithMeasurements,
  parseMrdNumeric,
  checkHighRiskMrdAlert,
  findEvalResultForItem,
  buildStageArchiveSnapshot,
  formatStageSummaryText
} from '../derive.js';
import {
  esc,
  openSheet,
  closeOverlay,
  confirmDialog,
  showToast,
  copyTextToClipboard,
  renderAncPltTrendSvgHTML
} from '../ui.js';

function clonePatient(p) {
  return structuredClone ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function evalIdToReadableName(tp, protocol) {
  if (!tp) return '';
  for (const st of protocol?.stages || []) {
    for (const ev of st.evaluations || []) {
      if (ev.id === tp) return ev.name;
    }
  }
  return tp;
}

function readableNameToEvalIdIfUnique(inputText, protocol, evalType) {
  if (!inputText) return '';
  const matches = [];
  for (const st of protocol?.stages || []) {
    for (const ev of st.evaluations || []) {
      if (ev.id === inputText) return ev.id;
      if ((!evalType || ev.type === evalType) && ev.name === inputText) {
        matches.push(ev.id);
      }
    }
  }
  return matches.length === 1 ? matches[0] : inputText;
}

function inferStageIdForDate(stageHistory, dateStr) {
  const sorted = sortStageHistory(stageHistory || []);
  if (sorted.length === 0) return 'pvdl';
  if (!parseYMD(dateStr)) return sorted[sorted.length - 1].stageId;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const sh = sorted[i];
    const endBound = isOpenDate(sh.endDate) ? '9999-12-31' : sh.endDate;
    if (sh.startDate && dateStr >= sh.startDate && dateStr <= endBound) {
      return sh.stageId;
    }
  }
  if (dateStr < sorted[0].startDate) return sorted[0].stageId;
  return sorted[sorted.length - 1].stageId;
}

// 1. 身高体重记录 新增/编辑（X2：保存时自动触发开放阶段化疗矩阵实时重算）
export function openMeasurementModal(patient, idx, ctx) {
  const isEdit = idx !== null && idx !== undefined;
  const item = isEdit ? patient.measurements[idx] : { date: todayStr(), heightCm: '', weightKg: '' };

  const bodyHTML = `
    <div id="m-err" class="form-error" style="display:none"></div>
    <form id="m-form" novalidate>
      <div class="form-group">
        <label class="form-label">测量日期<span class="req">*</span></label>
        <input id="m-date" class="form-input" type="date" value="${esc(item.date || todayStr())}" required>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">身高 (cm)<span class="req">*</span></label>
          <input id="m-height" class="form-input" type="number" step="0.1" inputmode="decimal" placeholder="如 108.0" value="${esc(item.heightCm ?? '')}" required>
        </div>
        <div class="form-group">
          <label class="form-label">体重 (kg)<span class="req">*</span></label>
          <input id="m-weight" class="form-input" type="number" step="0.1" inputmode="decimal" placeholder="如 18.5" value="${esc(item.weightKg ?? '')}" required>
        </div>
      </div>
      <div class="form-hint" style="margin-bottom:10px">
        保存后将自动重算当前开放阶段矩阵中的「未用」标准剂量格（已用药格、已手调格及历史阶段严格锁定）。
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存并同步化疗剂量</button>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#m-err');
    const date = c.querySelector('#m-date').value;
    const heightCm = Number(c.querySelector('#m-height').value);
    const weightKg = Number(c.querySelector('#m-weight').value);
    if (!parseYMD(date) || !(heightCm > 0) || !(weightKg > 0)) {
      err.textContent = '请填写有效测量日期及正数身高、体重';
      err.style.display = 'block';
      return;
    }
    const next = clonePatient(patient);
    next.measurements = next.measurements || [];
    const rec = { date, heightCm, weightKg };
    if (isEdit) next.measurements[idx] = rec;
    else next.measurements.push(rec);
    next.measurements.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    const syncRes = syncOpenChemoPlansWithMeasurements(next, ctx.protocol, todayStr());
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(
      syncRes.updatedPlanCount > 0
        ? '已保存身高体重，并自动同步当前阶段未用药剂量'
        : '已保存身高体重'
    );
  };

  openSheet({
    title: isEdit ? '编辑身高体重' : '录入身高体重',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#m-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 2. 诊断信息编辑（Q1：全部高频字段提供 formOptions 一键点选胶囊 + 保留自定义输入）
export function openDiagnosisModal(patient, ctx) {
  const d = patient.diagnosis || {};
  const fopts = ctx.protocol?.formOptions || {};
  const immOpts = fopts.immunophenotype || ['Common B-ALL', 'Pre-B-ALL', 'Pro-B-ALL', 'Mature B-ALL', 'B-ALL (NOS)'];
  const riskOpts = fopts.riskGroup || [
    { value: 'IR', label: '中危 (IR)' },
    { value: 'HR', label: '高危 (HR)' },
    { value: 'LR', label: '低危 (LR)' }
  ];
  const cnsOpts = fopts.cnsStatus || ['CNS1', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'];
  const fusionOpts = fopts.fusionGenes || ['阴性', 'ETV6-RUNX1', 'TCF3-PBX1', 'MLLr / KMT2A', 'Ph-like', 'MEF2D重排', 'ZNF384重排', 'DUX4重排', 'PAX5变异'];
  const karyoOpts = fopts.karyotype || ['正常核型', '高二倍体 (>50)', '低二倍体 (<44)', 't(1;19)', 't(12;21)', '11q23重排', 'iAMP21'];

  const renderStringChips = (targetSel, opts, curVal) => `
    <div class="quick-opt-chips" data-chip-group="${targetSel}">
      ${opts.map((opt) => `<button type="button" class="quick-chip ${curVal === opt ? 'active' : ''}" data-fill-target="${targetSel}" data-fill-val="${esc(opt)}">${esc(opt)}</button>`).join('')}
    </div>
  `;

  const bodyHTML = `
    <div id="dg-err" class="form-error" style="display:none"></div>
    <form id="diag-form" novalidate>
      <div class="form-group">
        <label class="form-label">免疫分型</label>
        ${renderStringChips('#dg-imm', immOpts, d.immunophenotype || '')}
        <input id="dg-imm" class="form-input" type="text" placeholder="点选上方常见分型或自由输入" value="${esc(d.immunophenotype || '')}">
      </div>

      <div class="form-group">
        <label class="form-label">危险度分组</label>
        <div class="quick-opt-chips" data-chip-group="#dg-risk">
          ${riskOpts.map((ro) => `<button type="button" class="quick-chip ${(d.riskGroup || '') === ro.value ? 'active' : ''}" data-fill-target="#dg-risk" data-fill-val="${esc(ro.value)}">${esc(ro.label)}</button>`).join('')}
        </div>
        <input id="dg-risk" class="form-input" type="text" placeholder="IR / HR / LR 或自由备注" value="${esc(d.riskGroup || '')}">
      </div>

      <div class="form-group">
        <label class="form-label">CNS 状态</label>
        ${renderStringChips('#dg-cns', cnsOpts, d.cnsStatus || '')}
        <input id="dg-cns" class="form-input" type="text" placeholder="CNS1 / CNS2 / CNS3 / TLP+" value="${esc(d.cnsStatus || '')}">
      </div>

      <div class="form-group">
        <label class="form-label">融合基因（本方案排除 Ph+ / BCR-ABL1）</label>
        ${renderStringChips('#dg-fusion', fusionOpts, d.fusionGenes || '')}
        <input id="dg-fusion" class="form-input" type="text" placeholder="点选常见融合基因或输入完整报告" value="${esc(d.fusionGenes || '')}">
      </div>

      <div class="form-group">
        <label class="form-label">染色体核型</label>
        ${renderStringChips('#dg-karyo', karyoOpts, d.karyotype || '')}
        <input id="dg-karyo" class="form-input" type="text" placeholder="点选常见核型或输入如 46,XY[20]" value="${esc(d.karyotype || '')}">
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">保存诊断信息</button>
    </form>
  `;

  const save = async (c) => {
    const fusionVal = c.querySelector('#dg-fusion').value.trim();
    if (/bcr-abl|ph\+/i.test(fusionVal)) {
      const err = c.querySelector('#dg-err');
      err.textContent = '提示：CCCG-I/HR-B-ALL-2025 方案排除 Ph+ (BCR-ABL1) 患儿，请核对融合基因或改填 Ph-like';
      err.style.display = 'block';
      return;
    }
    const next = clonePatient(patient);
    next.diagnosis = {
      immunophenotype: c.querySelector('#dg-imm').value.trim(),
      riskGroup: c.querySelector('#dg-risk').value.trim(),
      cnsStatus: c.querySelector('#dg-cns').value.trim(),
      fusionGenes: fusionVal,
      karyotype: c.querySelector('#dg-karyo').value.trim()
    };
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存诊断信息');
  };

  openSheet({
    title: '编辑诊断信息',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-fill-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetSel = btn.getAttribute('data-fill-target');
          const val = btn.getAttribute('data-fill-val');
          const inp = c.querySelector(targetSel);
          if (inp) {
            inp.value = val;
            c.querySelectorAll(`[data-fill-target="${targetSel}"]`).forEach((b) => {
              b.classList.toggle('active', b === btn);
            });
          }
        });
      });

      ['#dg-imm', '#dg-risk', '#dg-cns', '#dg-fusion', '#dg-karyo'].forEach((sel) => {
        const inp = c.querySelector(sel);
        inp?.addEventListener('input', () => {
          const v = inp.value.trim();
          c.querySelectorAll(`[data-fill-target="${sel}"]`).forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-fill-val') === v);
          });
        });
      });

      c.querySelector('#diag-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 3. 入组日期与随机信息编辑
export function openTreatmentMetaModal(patient, ctx) {
  const randVal = patient.randomized === true ? 'true' : (patient.randomized === false ? 'false' : 'null');
  const armVal = patient.arm || '';

  const bodyHTML = `
    <div id="tm-err" class="form-error" style="display:none"></div>
    <form id="tm-form" novalidate>
      <div class="form-group">
        <label class="form-label">入组日期<span class="req">*</span></label>
        <input id="tm-enroll" class="form-input" type="date" value="${esc(patient.enrollDate || '')}" required>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">是否随机</label>
          <select id="tm-rand" class="form-select">
            <option value="null" ${randVal === 'null' ? 'selected' : ''}>未到决策点</option>
            <option value="true" ${randVal === 'true' ? 'selected' : ''}>是（随机分支）</option>
            <option value="false" ${randVal === 'false' ? 'selected' : ''}>否（非随机分支）</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">随机分组</label>
          <select id="tm-arm" class="form-select">
            <option value="" ${armVal === '' ? 'selected' : ''}>未指定 / 不适用</option>
            <option value="A" ${armVal === 'A' ? 'selected' : ''}>A组（Blina28 + HD-MTX×3）</option>
            <option value="B" ${armVal === 'B' ? 'selected' : ''}>B组（Blina14 + HD-MTX×3 + Blina14）</option>
          </select>
        </div>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存修改</button>
    </form>
  `;

  const save = async (c) => {
    const enrollDate = c.querySelector('#tm-enroll').value;
    const err = c.querySelector('#tm-err');
    if (!parseYMD(enrollDate)) {
      err.textContent = '请填写有效的入组日期';
      err.style.display = 'block';
      return;
    }
    if (patient.birthDate && enrollDate < patient.birthDate) {
      err.textContent = `入组日期不能早于出生日期（${patient.birthDate}）`;
      err.style.display = 'block';
      return;
    }
    const rSel = c.querySelector('#tm-rand').value;
    const armSel = c.querySelector('#tm-arm').value;
    const randomized = rSel === 'true' ? true : (rSel === 'false' ? false : null);
    const arm = randomized === true && (armSel === 'A' || armSel === 'B') ? armSel : null;

    const next = clonePatient(patient);
    next.enrollDate = enrollDate;
    next.randomized = randomized;
    next.arm = arm;
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已更新入组与分组信息');
  };

  openSheet({
    title: '编辑治疗分组信息',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#tm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 4. 办理入院 / 办理出院 / 编辑住院记录
export function openAdmissionModal(patient, admId, ctx, mode = 'full') {
  const list = patient.admissions || [];
  const existing = admId ? list.find((a) => a.id === admId) : null;
  const today = todayStr();

  if (mode === 'admit') {
    const activeAdm = getActiveAdmission(patient);
    if (activeAdm) {
      showToast(`患者已在院（${activeAdm.bed}床），请勿重复办理入院`);
      return;
    }
    const bodyHTML = `
      <div id="adm-err" class="form-error" style="display:none"></div>
      <form id="adm-form" novalidate>
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label">入院日期<span class="req">*</span></label>
            <input id="adm-in" class="form-input" type="date" value="${esc(today)}" required>
          </div>
          <div class="form-group">
            <label class="form-label">床号<span class="req">*</span></label>
            <input id="adm-bed" class="form-input" type="text" placeholder="如 12、05" required>
          </div>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%">确认办理入院</button>
      </form>
    `;
    const save = async (c) => {
      const admitDate = c.querySelector('#adm-in').value;
      const bed = c.querySelector('#adm-bed').value.trim();
      const err = c.querySelector('#adm-err');
      if (!parseYMD(admitDate) || !bed) {
        err.textContent = '请填写有效入院日期与床号';
        err.style.display = 'block';
        return;
      }
      if (getActiveAdmission(patient)) {
        err.textContent = '患者已存在未出院记录，不能重复办理入院';
        err.style.display = 'block';
        return;
      }
      const next = clonePatient(patient);
      next.admissions = next.admissions || [];
      next.admissions.push({ id: genId('adm'), admitDate, dischargeDate: null, bed });
      next.admissions.sort((a, b) => String(a.admitDate || '').localeCompare(String(b.admitDate || '')));
      next.updatedAt = nowISO();
      if (!(await ctx.savePatient(next))) return;
      closeOverlay();
      showToast(`已办理入院（${bed}床）`);
    };
    openSheet({
      title: '办理入院',
      bodyHTML,
      rightActionText: '入院',
      onRightAction: save,
      onMount: (c) => c.querySelector('#adm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
    });
    return;
  }

  if (mode === 'discharge' && existing) {
    const cmp = diffDays(existing.admitDate, today);
    const defaultOut = cmp !== null && cmp >= 0 ? today : existing.admitDate;
    const bodyHTML = `
      <div id="adm-err" class="form-error" style="display:none"></div>
      <form id="adm-form" novalidate>
        <div style="font-size:13.5px;color:var(--text-secondary);margin-bottom:10px">
          将为 <strong>${esc(patient.initials)}</strong>（${esc(existing.bed)}床，${esc(existing.admitDate)} 入院）办理出院并切换为“出院”状态。
        </div>
        <div class="form-group">
          <label class="form-label">出院日期<span class="req">*</span></label>
          <input id="adm-out" class="form-input" type="date" min="${esc(existing.admitDate)}" value="${esc(defaultOut)}" required>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%">确认办理出院</button>
      </form>
    `;
    const save = async (c) => {
      const outDate = c.querySelector('#adm-out').value;
      const d = diffDays(existing.admitDate, outDate);
      if (!parseYMD(outDate) || d === null || d < 0) {
        const err = c.querySelector('#adm-err');
        err.textContent = `出院日期不能早于入院日期（${existing.admitDate}）`;
        err.style.display = 'block';
        return;
      }
      const next = clonePatient(patient);
      const target = next.admissions.find((a) => a.id === existing.id);
      if (target) target.dischargeDate = outDate;
      next.updatedAt = nowISO();
      if (!(await ctx.savePatient(next))) return;
      closeOverlay();
      showToast('已办理出院');
    };
    openSheet({
      title: '确认办理出院',
      bodyHTML,
      rightActionText: '出院',
      onRightAction: save,
      onMount: (c) => c.querySelector('#adm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
    });
    return;
  }

  const otherOpen = list.find((a) => a.id !== existing?.id && isOpenDate(a.dischargeDate));
  const rec = existing || { admitDate: today, dischargeDate: today, bed: '' };
  const mustHaveDischarge = Boolean(patient.archived || otherOpen);

  const bodyHTML = `
    <div id="adm-err" class="form-error" style="display:none"></div>
    <form id="adm-form" novalidate>
      <div class="form-group">
        <label class="form-label">床号<span class="req">*</span></label>
        <input id="adm-bed" class="form-input" type="text" placeholder="如 12" value="${esc(rec.bed || '')}" required>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">入院日期<span class="req">*</span></label>
          <input id="adm-in" class="form-input" type="date" value="${esc(rec.admitDate || today)}" required>
        </div>
        <div class="form-group">
          <label class="form-label">出院日期${mustHaveDischarge ? '<span class="req">*</span>' : '（留空为在院）'}</label>
          <input id="adm-out" class="form-input" type="date" value="${esc(rec.dischargeDate || '')}" ${mustHaveDischarge ? 'required' : ''}>
        </div>
      </div>
      ${otherOpen ? `<div class="form-hint" style="margin-bottom:10px">提示：当前已有在院记录（${esc(otherOpen.bed)}床），未出院记录最多只能有一条，补录历史住院请填写出院日期。</div>` : ''}
      <button type="submit" class="btn btn-primary" style="width:100%">保存住院记录</button>
    </form>
  `;

  const save = async (c) => {
    const bed = c.querySelector('#adm-bed').value.trim();
    const admitDate = c.querySelector('#adm-in').value;
    const outRaw = c.querySelector('#adm-out').value.trim();
    const dischargeDate = outRaw === '' ? null : outRaw;

    const err = c.querySelector('#adm-err');
    if (!bed || !parseYMD(admitDate)) {
      err.textContent = '请填写床号与有效入院日期';
      err.style.display = 'block';
      return;
    }
    if (dischargeDate !== null) {
      const d = diffDays(admitDate, dischargeDate);
      if (!parseYMD(dischargeDate) || d === null || d < 0) {
        err.textContent = '出院日期不能早于入院日期';
        err.style.display = 'block';
        return;
      }
    }
    if (patient.archived && dischargeDate === null) {
      err.textContent = '已结疗归档患者不能存在未出院记录，请填写出院日期或先取消归档';
      err.style.display = 'block';
      return;
    }
    if (otherOpen && dischargeDate === null) {
      err.textContent = `患者当前已在院（${otherOpen.bed}床），未出院住院记录最多只能有一条，请填写出院日期`;
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    next.admissions = next.admissions || [];
    if (existing) {
      const idx = next.admissions.findIndex((a) => a.id === existing.id);
      if (idx !== -1) next.admissions[idx] = { ...existing, bed, admitDate, dischargeDate };
    } else {
      next.admissions.push({ id: genId('adm'), bed, admitDate, dischargeDate });
    }
    next.admissions.sort((a, b) => String(a.admitDate || '').localeCompare(String(b.admitDate || '')));
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存住院记录');
  };

  openSheet({
    title: existing ? '编辑住院记录' : '新增住院记录',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#adm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 5. 推进至下一阶段（21 阶段决策规则）
export function openAdvanceStageModal(patient, ctx) {
  const { protocol } = ctx;
  const plan = getAdvanceStagePlan(patient, protocol);
  if (!plan.canAdvance) {
    showToast(plan.reason || '当前无法推进阶段');
    return;
  }

  const today = todayStr();
  const cmpToday = diffDays(plan.currentEntry.startDate, today);
  const defaultEnd = cmpToday !== null && cmpToday >= 0 ? today : plan.currentEntry.startDate;
  const defaultNextStart = addDays(defaultEnd, 1);

  let decisionFieldsHTML = '';
  if (plan.mode === 'decision_randomize') {
    const rInit = plan.presetRandomized === true ? 'yes' : (plan.presetRandomized === false ? 'no' : '');
    decisionFieldsHTML = `
      <div class="form-group">
        <label class="form-label">是否进入随机分支（必选）<span class="req">*</span></label>
        <select id="adv-rand" class="form-select" required>
          <option value="" ${rInit === '' ? 'selected' : ''}>— 请选择流向 —</option>
          <option value="yes" ${rInit === 'yes' ? 'selected' : ''}>随机入组 → ${esc(plan.yesStage?.name || 'CAT诱导缓解')}</option>
          <option value="no" ${rInit === 'no' ? 'selected' : ''}>非随机分支 → ${esc(plan.noStage?.name || '改良mini-CVD+VEN诱导')}</option>
        </select>
      </div>
      <div class="form-group" id="adv-arm-wrap" style="${rInit === 'yes' ? '' : 'display:none'}">
        <label class="form-label">随机分组（可推迟至 CAT 诱导结束时选择）</label>
        <select id="adv-arm" class="form-select">
          <option value="" ${!plan.presetArm ? 'selected' : ''}>暂定，待 CAT 诱导推进时选择</option>
          <option value="A" ${plan.presetArm === 'A' ? 'selected' : ''}>A组（Blina28 + HD-MTX×3）</option>
          <option value="B" ${plan.presetArm === 'B' ? 'selected' : ''}>B组（Blina14 + HD-MTX×3 + Blina14）</option>
        </select>
      </div>
    `;
  } else if (plan.mode === 'decision_arm') {
    decisionFieldsHTML = `
      <div class="form-group">
        <label class="form-label">确认随机分组去向<span class="req">*</span></label>
        <select id="adv-arm-req" class="form-select" required>
          <option value="" ${!plan.presetArm ? 'selected' : ''}>— 请选择 A组 或 B组 —</option>
          <option value="A" ${plan.presetArm === 'A' ? 'selected' : ''}>A组 → ${esc(plan.armAStage?.name || 'Blina28')}</option>
          <option value="B" ${plan.presetArm === 'B' ? 'selected' : ''}>B组 → ${esc(plan.armBStage?.name || 'Blina14（第1轮）')}</option>
        </select>
      </div>
    `;
  } else if (plan.mode === 'linear') {
    decisionFieldsHTML = `
      <div class="form-group">
        <label class="form-label">下一治疗阶段</label>
        <div style="padding:10px 12px;border-radius:9px;background:var(--accent-soft);color:var(--accent);font-weight:650">
          → ${esc(plan.nextStage.name)}
        </div>
      </div>
    `;
  } else if (plan.mode === 'finish_maint2') {
    decisionFieldsHTML = `
      <div style="padding:10px 12px;border-radius:9px;background:var(--green-soft);color:var(--green);font-size:13.5px;margin-bottom:12px">
        <strong>维持治疗2已完成！</strong><br>
        确认后将闭合本阶段及未出院住院记录，并将患者移入「患者 → 已结疗」列表。
      </div>
    `;
  }

  const bodyHTML = `
    <div id="adv-err" class="form-error" style="display:none"></div>
    <form id="adv-form" novalidate>
      <div style="font-size:13px;color:var(--text-secondary);margin-bottom:10px">
        当前阶段：<strong>${esc(plan.currentStage.name)}</strong>（开始于 ${esc(plan.currentEntry.startDate)}）
      </div>
      <div class="form-group">
        <label class="form-label">${plan.mode === 'finish_maint2' ? '结疗结束日期' : '本阶段结束日期'}<span class="req">*</span></label>
        <input id="adv-end" class="form-input" type="date" min="${esc(plan.currentEntry.startDate)}" value="${esc(defaultEnd)}" required>
      </div>
      ${decisionFieldsHTML}
      ${plan.mode !== 'finish_maint2' ? `
        <div class="form-group">
          <label class="form-label">下一阶段开始日期（默认次日，可手动调整）<span class="req">*</span></label>
          <input id="adv-next-start" class="form-input" type="date" value="${esc(defaultNextStart)}" required>
        </div>
      ` : ''}
      <button type="submit" class="btn btn-primary" style="width:100%">
        ${plan.mode === 'finish_maint2' ? '结束并结疗归档' : '确认推进阶段'}
      </button>
    </form>
  `;

  let nextStartTouched = false;

  const save = async (c) => {
    const errBox = c.querySelector('#adv-err');
    try {
      const endDate = c.querySelector('#adv-end').value;
      const nextStartDate = c.querySelector('#adv-next-start')?.value;
      let randomized = patient.randomized;
      let arm = patient.arm;

      if (plan.mode === 'decision_randomize') {
        const sel = c.querySelector('#adv-rand').value;
        if (sel !== 'yes' && sel !== 'no') {
          throw new Error('PVDL 推进时必须选择“随机入组”或“非随机分支”');
        }
        randomized = sel === 'yes';
        arm = randomized ? (c.querySelector('#adv-arm').value || null) : null;
      } else if (plan.mode === 'decision_arm') {
        arm = c.querySelector('#adv-arm-req').value;
      }

      const updated = applyAdvanceStage(
        patient,
        { endDate, nextStartDate, randomized, arm, archiveNow: true },
        protocol
      );
      if (!(await ctx.savePatient(updated))) return;
      closeOverlay();
      showToast(plan.mode === 'finish_maint2' ? '已完成疗程并结疗归档' : '已推进至下一阶段并生成执行矩阵');
    } catch (e) {
      errBox.textContent = e.message || '操作失败';
      errBox.style.display = 'block';
    }
  };

  openSheet({
    title: plan.mode === 'finish_maint2' ? '完成维持2并结疗归档' : '推进治疗阶段',
    bodyHTML,
    rightActionText: '确认',
    onRightAction: save,
    onMount: (c) => {
      const endInput = c.querySelector('#adv-end');
      const nextInput = c.querySelector('#adv-next-start');
      nextInput?.addEventListener('input', () => { nextStartTouched = true; });
      endInput?.addEventListener('change', () => {
        if (nextInput && !nextStartTouched && parseYMD(endInput.value)) {
          nextInput.value = addDays(endInput.value, 1);
        }
      });

      const randSel = c.querySelector('#adv-rand');
      const armWrap = c.querySelector('#adv-arm-wrap');
      randSel?.addEventListener('change', () => {
        if (armWrap) armWrap.style.display = randSel.value === 'yes' ? '' : 'none';
      });

      c.querySelector('#adv-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
    }
  });
}

// 5b. 更改当前阶段与进度（T1：直接更正录错阶段/分支/周次/周期，不留错误闭合历史阶段）
export function openChangeStageModal(patient, ctx) {
  const today = todayStr();
  const curEntry = deriveCurrentStageEntry(patient) || sortStageHistory(patient.stageHistory || []).slice(-1)[0] || { stageId: 'pvdl', startDate: today };
  const stages = ctx.protocol?.stages || [];

  const curBranchDefault = patient.randomized === false
    ? 'nonrandom'
    : (patient.arm === 'B' ? 'B' : 'A');

  const buildWeekOpts = (sid) => {
    const weeks = ctx.protocol?.stagesById?.[sid]?.weeks || [];
    return weeks.map((w) => `<option value="${esc(w.week)}">第 ${esc(w.week)} 周（${esc(w.title || `W${w.week}`)}）</option>`).join('');
  };

  const buildCycleOpts = (sid) => {
    const total = Number(ctx.protocol?.stagesById?.[sid]?.cycleConfig?.totalCycles) || (sid === 'maint1' ? 5 : 8);
    return Array.from({ length: total }, (_, i) => i + 1)
      .map((n) => `<option value="${n}">第 ${n} / ${total} 周期${sid === 'maint2' && n === 8 ? '（42天·无IV）' : ''}</option>`)
      .join('');
  };

  const bodyHTML = `
    <div id="cs-err" class="form-error" style="display:none"></div>
    <form id="cs-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;line-height:1.4">
        用于<strong>直接更正</strong>当前所处阶段、所属分支或具体周次/周期（不会把原阶段记为已完成历史；若为正常完成本阶段进入下一程，请用「推进至下一阶段」）。
      </div>

      <div class="form-group">
        <label class="form-label">目标治疗阶段（全部 21 阶段）<span class="req">*</span></label>
        <select id="cs-stage" class="form-select">
          ${stages.map((s) => `<option value="${esc(s.id)}" ${s.id === curEntry.stageId ? 'selected' : ''}>${esc(s.name)}（标准 ${s.durationDays}d）</option>`).join('')}
        </select>
      </div>

      <div class="form-group" id="cs-shared-wrap" style="display:none">
        <label class="form-label">所属分支路线<span class="req">*</span></label>
        <select id="cs-shared-branch" class="form-select">
          <option value="A" ${curBranchDefault === 'A' ? 'selected' : ''}>随机 A 组（Blina28 + HD-MTX×3）</option>
          <option value="B" ${curBranchDefault === 'B' ? 'selected' : ''}>随机 B 组（Blina14 + HD-MTX×3 + Blina14）</option>
          <option value="nonrandom" ${curBranchDefault === 'nonrandom' ? 'selected' : ''}>非随机分支（mini-CVD+VEN + CAT + HD-MTX×4）</option>
        </select>
      </div>

      <div class="form-group" id="cs-cat-wrap" style="display:none">
        <label class="form-label">随机分组（可暂定）</label>
        <select id="cs-cat-arm" class="form-select">
          <option value="" ${!patient.arm ? 'selected' : ''}>暂定（待 CAT 结束时选择）</option>
          <option value="A" ${patient.arm === 'A' ? 'selected' : ''}>A 组</option>
          <option value="B" ${patient.arm === 'B' ? 'selected' : ''}>B 组</option>
        </select>
      </div>

      <div class="form-group" id="cs-week-wrap" style="display:none">
        <label class="form-label">当前所处周次<span class="req">*</span></label>
        <select id="cs-week" class="form-select"></select>
      </div>

      <div class="form-group" id="cs-cycle-wrap" style="display:none">
        <label class="form-label">当前所处周期<span class="req">*</span></label>
        <select id="cs-cycle" class="form-select"></select>
      </div>

      <div class="form-group">
        <label class="form-label" id="cs-date-label">该阶段开始日期<span class="req">*</span></label>
        <input id="cs-date" class="form-input" type="date" value="${esc(curEntry.startDate || today)}" required>
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">确认更改当前阶段</button>
    </form>
  `;

  const syncVisibility = (c) => {
    const sid = c.querySelector('#cs-stage').value;
    const sharedWrap = c.querySelector('#cs-shared-wrap');
    const catWrap = c.querySelector('#cs-cat-wrap');
    const weekWrap = c.querySelector('#cs-week-wrap');
    const weekSel = c.querySelector('#cs-week');
    const cycleWrap = c.querySelector('#cs-cycle-wrap');
    const cycleSel = c.querySelector('#cs-cycle');
    const dateLbl = c.querySelector('#cs-date-label');

    sharedWrap.style.display = ['interim', 'reind', 'maint1', 'maint2'].includes(sid) ? '' : 'none';
    catWrap.style.display = sid === 'cat_ind' ? '' : 'none';

    if (sid === 'interim' || sid === 'reind') {
      weekWrap.style.display = '';
      cycleWrap.style.display = 'none';
      if (weekSel.dataset.forStage !== sid) {
        weekSel.innerHTML = buildWeekOpts(sid);
        weekSel.dataset.forStage = sid;
      }
      dateLbl.innerHTML = `所选周（W${weekSel.value}）开始日期<span class="req">*</span>`;
    } else if (sid === 'maint1' || sid === 'maint2') {
      weekWrap.style.display = 'none';
      cycleWrap.style.display = '';
      if (cycleSel.dataset.forStage !== sid) {
        cycleSel.innerHTML = buildCycleOpts(sid);
        cycleSel.dataset.forStage = sid;
      }
      dateLbl.innerHTML = `第 ${cycleSel.value} 周期开始日期<span class="req">*</span>`;
    } else {
      weekWrap.style.display = 'none';
      cycleWrap.style.display = 'none';
      dateLbl.innerHTML = '该阶段开始日期<span class="req">*</span>';
    }
  };

  const save = async (c) => {
    const err = c.querySelector('#cs-err');
    try {
      const stageId = c.querySelector('#cs-stage').value;
      const inputDate = c.querySelector('#cs-date').value;
      const sharedBranch = c.querySelector('#cs-shared-branch').value;
      const catArm = c.querySelector('#cs-cat-arm').value || null;
      const weekNum = (stageId === 'interim' || stageId === 'reind') ? Number(c.querySelector('#cs-week').value) : null;
      const cycleIndex = (stageId === 'maint1' || stageId === 'maint2') ? Number(c.querySelector('#cs-cycle').value) : null;

      const updated = changeCurrentStage(
        patient,
        {
          stageId,
          inputDate,
          weekNum,
          cycleIndex,
          sharedBranch,
          catArm,
          pvdlClearBranch: stageId === 'pvdl',
          rebuildChemoPlan: true
        },
        ctx.protocol,
        today
      );
      if (ctx.uiState) ctx.uiState.chemoSel = null;
      if (!(await ctx.savePatient(updated))) return;
      closeOverlay();
      const stName = ctx.protocol.stagesById[stageId]?.name || stageId;
      showToast(`已切换当前阶段为「${stName}」并同步执行矩阵`);
    } catch (e) {
      err.textContent = e.message || '阶段切换失败';
      err.style.display = 'block';
    }
  };

  openSheet({
    title: '更改当前阶段与进度',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      syncVisibility(c);
      c.querySelector('#cs-stage')?.addEventListener('change', () => syncVisibility(c));
      c.querySelector('#cs-week')?.addEventListener('change', () => syncVisibility(c));
      c.querySelector('#cs-cycle')?.addEventListener('change', () => syncVisibility(c));
      c.querySelector('#cs-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 5c. 按日阶段笔记 新增/编辑（T2：stageHistory[].stageNotes）
export function openStageNoteModal(patient, historyIdx, noteId, ctx) {
  const sortedSh = sortStageHistory(patient.stageHistory || []);
  const targetSh = sortedSh[historyIdx];
  if (!targetSh) return;

  const existing = noteId ? (targetSh.stageNotes || []).find((n) => n.id === noteId) : null;
  const stName = ctx.protocol?.stagesById?.[targetSh.stageId]?.name || targetSh.stageId;
  const today = todayStr();
  const defaultDate = existing?.date || (isOpenDate(targetSh.endDate) ? today : (targetSh.endDate || targetSh.startDate || today));

  const bodyHTML = `
    <div id="sn-err" class="form-error" style="display:none"></div>
    <form id="sn-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:8px">
        所属阶段：<strong>${esc(stName)}</strong>
      </div>
      <div class="form-group">
        <label class="form-label">记录日期<span class="req">*</span></label>
        <input id="sn-date" class="form-input" type="date" value="${esc(defaultDate)}" required>
      </div>
      <div class="form-group">
        <label class="form-label">当日病程 / 查房笔记<span class="req">*</span></label>
        <textarea id="sn-text" class="form-textarea" rows="4" placeholder="记录当日查房观察、剂量调整依据、骨髓抑制与感染处理、家属沟通要点等…" required>${esc(existing?.text || '')}</textarea>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存按日笔记</button>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#sn-err');
    const date = c.querySelector('#sn-date').value;
    const text = c.querySelector('#sn-text').value.trim();
    if (!parseYMD(date) || !text) {
      err.textContent = '请填写有效日期与笔记内容';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const list = sortStageHistory(next.stageHistory || []);
    const sh = list[historyIdx];
    if (!sh) return;
    sh.stageNotes = Array.isArray(sh.stageNotes) ? sh.stageNotes : [];

    const iso = nowISO();
    if (existing) {
      const idx = sh.stageNotes.findIndex((n) => n.id === existing.id);
      if (idx !== -1) sh.stageNotes[idx] = { ...existing, date, text, updatedAt: iso };
    } else {
      sh.stageNotes.push({ id: genId('sn'), date, text, updatedAt: iso });
    }
    sh.stageNotes.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    next.stageHistory = list;
    next.updatedAt = iso;

    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(existing ? '已更新阶段笔记' : '已添加按日阶段笔记');
  };

  openSheet({
    title: existing ? '编辑阶段笔记' : '新增按日阶段笔记',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#sn-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 5d. 本阶段评估点「录入结果 / 修改结果」闭环（T4 + Q2 + Q3）
export function openEvalResultModal(patient, stageEntry, evalItem, ctx) {
  if (!patient || !stageEntry || !evalItem) return;
  const today = todayStr();
  const stageId = stageEntry.stageId;
  const stageDef = ctx.protocol?.stagesById?.[stageId] || null;
  const cycleKey = evalItem.cycleKey || null;
  const existing = findEvalResultForItem(patient, stageId, evalItem, cycleKey);

  const scheduledDate = evalItem.date || addDays(stageEntry.startDate, Math.max(0, Number(evalItem.dayOffset || 1) - 1));
  const defaultDoneDate = existing?.doneDate || (scheduledDate && scheduledDate <= today ? scheduledDate : today);
  const det = existing?.details || {
    bmResult: evalItem.type === 'BM' || evalItem.type === 'MRD' ? 'M1' : null,
    mfcMrd: evalItem.type === 'MRD' ? '<0.01%' : null,
    ngsMrd: null,
    csfStatus: evalItem.type === 'LP' ? '阴性' : null,
    otherStatus: evalItem.type === 'OTHER' ? '正常' : null,
    otherValue: null
  };

  const parseInitMrdParts = (valStr) => {
    if (!valStr) return { lt: false, num: '' };
    const parsed = parseMrdNumeric(valStr);
    return {
      lt: parsed.belowLimit,
      num: parsed.numericPct !== null ? String(parsed.numericPct) : ''
    };
  };
  const initMfc = parseInitMrdParts(det.mfcMrd);
  const initNgs = parseInitMrdParts(det.ngsMrd);

  let typeFieldsHTML = '';
  if (evalItem.type === 'MRD') {
    typeFieldsHTML = `
      <div class="form-group">
        <label class="form-label">同步骨髓形态学（涂片）</label>
        <div class="quick-opt-chips">
          ${[
            ['M1', 'M1 (<5%)'],
            ['M2', 'M2 (5–25%)'],
            ['M3', 'M3 (≥25%)'],
            ['', '未同步查']
          ].map(([v, lbl]) => `<button type="button" class="quick-chip ${(det.bmResult || '') === v ? 'active' : ''}" data-er-bm="${esc(v)}">${esc(lbl)}</button>`).join('')}
        </div>
        <input type="hidden" id="er-bm-val" value="${esc(det.bmResult || '')}">
      </div>

      <div class="form-group">
        <label class="form-label">流式细胞术 MRD（MFC）<span class="req">*</span></label>
        <div class="quick-opt-chips">
          <button type="button" class="quick-chip" data-er-mfc-preset="<0.01%">✓ &lt;0.01%（阴性）</button>
          <button type="button" class="quick-chip" data-er-mfc-preset="0.01%">0.01%</button>
          <button type="button" class="quick-chip" data-er-mfc-preset="0.1%">0.1%</button>
          <button type="button" class="quick-chip" data-er-mfc-preset="1.0%">1.0%</button>
        </div>
        <div class="mrd-pct-input-wrap">
          <button type="button" class="mrd-lt-btn ${initMfc.lt ? 'active' : ''}" id="er-mfc-lt" title="切换小于号 <">&lt;</button>
          <input id="er-mfc-num" class="form-input mrd-num-input" type="number" step="0.0001" min="0" max="100" inputmode="decimal" placeholder="输入纯数字如 0.01" value="${esc(initMfc.num)}" required>
          <span class="mrd-pct-suffix">%</span>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">Ig/TCR 高通量测序 MRD（NGS，选填）</label>
        <div class="quick-opt-chips">
          <button type="button" class="quick-chip" data-er-ngs-preset="<0.0001%">✓ &lt;0.0001%（深层阴性）</button>
          <button type="button" class="quick-chip" data-er-ngs-preset="<0.01%">&lt;0.01%</button>
          <button type="button" class="quick-chip" data-er-ngs-preset="">未送检/清空</button>
        </div>
        <div class="mrd-pct-input-wrap">
          <button type="button" class="mrd-lt-btn ${initNgs.lt ? 'active' : ''}" id="er-ngs-lt" title="切换小于号 <">&lt;</button>
          <input id="er-ngs-num" class="form-input mrd-num-input" type="number" step="0.0001" min="0" max="100" inputmode="decimal" placeholder="未送检留空，或填如 0.0001" value="${esc(initNgs.num)}">
          <span class="mrd-pct-suffix">%</span>
        </div>
      </div>

      <div id="er-hr-alert" class="danger-alert-strip" style="display:none;margin-bottom:10px"></div>
    `;
  } else if (evalItem.type === 'BM') {
    typeFieldsHTML = `
      <div class="form-group">
        <label class="form-label">骨髓细胞形态学结果<span class="req">*</span></label>
        <div class="quick-opt-chips">
          ${[
            ['M1', 'M1 完全缓解 (<5%)'],
            ['M2', 'M2 部分缓解 (5–25%)'],
            ['M3', 'M3 未缓解 (≥25%)']
          ].map(([v, lbl]) => `<button type="button" class="quick-chip ${(det.bmResult || 'M1') === v ? 'active' : ''}" data-er-bm-only="${esc(v)}">${esc(lbl)}</button>`).join('')}
        </div>
        <input id="er-bm-only-inp" class="form-input" type="text" value="${esc(det.bmResult || 'M1')}" required>
      </div>
    `;
  } else if (evalItem.type === 'LP') {
    typeFieldsHTML = `
      <div class="form-group">
        <label class="form-label">腰穿鞘注与脑脊液状态<span class="req">*</span></label>
        <div class="quick-opt-chips">
          ${['阴性', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'].map((v) => `
            <button type="button" class="quick-chip ${(det.csfStatus || '阴性') === v ? 'active' : ''}" data-er-csf="${esc(v)}">${esc(v)}</button>
          `).join('')}
        </div>
        <input id="er-csf-inp" class="form-input" type="text" value="${esc(det.csfStatus || '阴性')}" required>
      </div>
      <div id="er-csf-alert" class="danger-alert-strip" style="display:none;margin-bottom:10px">
        <strong>⚠ 方案 5.1.1 / 5.6 鞘注强化提示：</strong>CNS2、CNS3 或 TLP+（损伤性腰穿伴幼稚细胞）患儿，须在 PVDL 诱导 D9、D16 增加三联鞘注直至脑脊液连续两次阴性！
      </div>
    `;
  } else {
    typeFieldsHTML = `
      <div class="form-group">
        <label class="form-label">评估结论<span class="req">*</span></label>
        <div class="quick-opt-chips">
          ${['正常', '轻度异常（可继续）', '明显异常（需干预/推迟）'].map((v) => `
            <button type="button" class="quick-chip ${(det.otherStatus || '正常') === v ? 'active' : ''}" data-er-other="${esc(v)}">${esc(v)}</button>
          `).join('')}
        </div>
        <input id="er-other-status" class="form-input" type="text" value="${esc(det.otherStatus || '正常')}" required>
      </div>
      <div class="form-group">
        <label class="form-label">关键指标数值（如 QTc/LVEF、实测CCR、肝肾功等）</label>
        <input id="er-other-val" class="form-input" type="text" placeholder="如 QTc 410ms，LVEF 65% / 实测CCR 88 ml/min" value="${esc(det.otherValue || '')}">
      </div>
    `;
  }

  const bodyHTML = `
    <div id="er-err" class="form-error" style="display:none"></div>
    <form id="er-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px">
        评估节点：<strong>${esc(evalItem.name)}</strong>（预计 ${esc(scheduledDate)}）
      </div>

      <div class="form-group">
        <label class="form-label">实际完成日期<span class="req">*</span></label>
        <input id="er-date" class="form-input" type="date" value="${esc(defaultDoneDate)}" required>
      </div>

      ${typeFieldsHTML}

      <div class="form-group">
        <label class="form-label">补充说明</label>
        <input id="er-note" class="form-input" type="text" placeholder="选填备注" value="${esc(existing?.note || '')}">
      </div>

      <div style="display:flex;gap:8px;margin-top:6px">
        ${existing ? `<button type="button" class="btn btn-danger" id="er-revoke-btn" style="flex:1">撤销完成</button>` : ''}
        <button type="submit" class="btn btn-primary" style="flex:2">保存评估结果</button>
      </div>
    </form>
  `;

  const buildPctStr = (ltActive, rawNumStr) => {
    const s = String(rawNumStr || '').trim();
    if (!s) return null;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return null;
    return `${ltActive ? '<' : ''}${s}%`;
  };

  const updateLiveAlerts = (c) => {
    if (evalItem.type === 'MRD') {
      const mfcStr = buildPctStr(c.querySelector('#er-mfc-lt')?.classList.contains('active'), c.querySelector('#er-mfc-num')?.value);
      const ngsStr = buildPctStr(c.querySelector('#er-ngs-lt')?.classList.contains('active'), c.querySelector('#er-ngs-num')?.value);
      const ctxKey = `${stageId} ${evalItem.id} ${evalItem.name}`;
      const msg = (mfcStr && checkHighRiskMrdAlert(ctxKey, mfcStr)) || (ngsStr && checkHighRiskMrdAlert(ctxKey, ngsStr)) || null;
      const box = c.querySelector('#er-hr-alert');
      if (box) {
        box.style.display = msg ? 'block' : 'none';
        box.textContent = msg ? `⚠ ${msg}` : '';
      }
    } else if (evalItem.type === 'LP') {
      const csf = c.querySelector('#er-csf-inp')?.value.trim() || '';
      const box = c.querySelector('#er-csf-alert');
      if (box) {
        box.style.display = /CNS2|CNS3|TLP\+/i.test(csf) ? 'block' : 'none';
      }
    }
  };

  const save = async (c) => {
    const err = c.querySelector('#er-err');
    const doneDate = c.querySelector('#er-date').value;
    const note = c.querySelector('#er-note').value.trim();

    if (!parseYMD(doneDate)) {
      err.textContent = '请填写有效的实际完成日期';
      err.style.display = 'block';
      return;
    }

    const details = {
      bmResult: null,
      mfcMrd: null,
      ngsMrd: null,
      csfStatus: null,
      otherStatus: null,
      otherValue: null
    };
    let summary = '';

    if (evalItem.type === 'MRD') {
      const mfcLt = Boolean(c.querySelector('#er-mfc-lt')?.classList.contains('active'));
      const mfcNum = c.querySelector('#er-mfc-num')?.value.trim() || '';
      const mfcVal = buildPctStr(mfcLt, mfcNum);
      if (!mfcVal) {
        err.textContent = '请输入有效的流式 MRD 百分比数值（纯数字）';
        err.style.display = 'block';
        return;
      }
      const ngsLt = Boolean(c.querySelector('#er-ngs-lt')?.classList.contains('active'));
      const ngsNum = c.querySelector('#er-ngs-num')?.value.trim() || '';
      const ngsVal = ngsNum ? buildPctStr(ngsLt, ngsNum) : null;
      const bmVal = c.querySelector('#er-bm-val')?.value.trim() || null;

      details.bmResult = bmVal;
      details.mfcMrd = mfcVal;
      details.ngsMrd = ngsVal;
      summary = [bmVal, `流式 ${mfcVal}`, ngsVal ? `NGS ${ngsVal}` : ''].filter(Boolean).join(' · ');
    } else if (evalItem.type === 'BM') {
      const bmVal = c.querySelector('#er-bm-only-inp')?.value.trim() || '';
      if (!bmVal) {
        err.textContent = '请填写骨髓形态学结果（如 M1）';
        err.style.display = 'block';
        return;
      }
      details.bmResult = bmVal;
      summary = `骨髓形态学 ${bmVal}`;
    } else if (evalItem.type === 'LP') {
      const csfVal = c.querySelector('#er-csf-inp')?.value.trim() || '';
      if (!csfVal) {
        err.textContent = '请选择或填写脑脊液结果';
        err.style.display = 'block';
        return;
      }
      details.csfStatus = csfVal;
      summary = `三联鞘注顺利 · 脑脊液${csfVal}`;
    } else {
      const stVal = c.querySelector('#er-other-status')?.value.trim() || '';
      const valText = c.querySelector('#er-other-val')?.value.trim() || '';
      if (!stVal) {
        err.textContent = '请填写评估结论';
        err.style.display = 'block';
        return;
      }
      details.otherStatus = stVal;
      details.otherValue = valText || null;
      summary = valText ? `${stVal} · ${valText}` : stVal;
    }

    const next = clonePatient(patient);
    next.evalResults = Array.isArray(next.evalResults) ? next.evalResults : [];
    next.mrd = Array.isArray(next.mrd) ? next.mrd : [];
    next.bmAssessments = Array.isArray(next.bmAssessments) ? next.bmAssessments : [];

    const erId = existing?.id || genId('er');
    const erRecord = {
      id: erId,
      stageId,
      cycleKey,
      evalId: evalItem.id,
      evalName: evalItem.name,
      evalType: evalItem.type,
      doneDate,
      summary,
      details,
      note
    };

    const existingIdx = next.evalResults.findIndex((x) => x.id === erId);
    if (existingIdx !== -1) next.evalResults[existingIdx] = erRecord;
    else next.evalResults.push(erRecord);

    // 同步 mrd / bmAssessments（按 evalResultId 幂等去重，绝不产生重复记录）
    next.mrd = next.mrd.filter((m) => m.evalResultId !== erId);
    next.bmAssessments = next.bmAssessments.filter((b) => b.evalResultId !== erId);

    if (evalItem.type === 'MRD') {
      if (details.mfcMrd) {
        const pMfc = parseMrdNumeric(details.mfcMrd);
        next.mrd.push({
          id: genId('mrd'),
          date: doneDate,
          timepoint: evalItem.id,
          value: pMfc.value,
          method: 'MFC',
          belowLimit: pMfc.belowLimit,
          numericPct: pMfc.numericPct,
          evalResultId: erId,
          note: note || `${evalItem.name} 流式MRD`
        });
      }
      if (details.ngsMrd) {
        const pNgs = parseMrdNumeric(details.ngsMrd);
        next.mrd.push({
          id: genId('mrd'),
          date: doneDate,
          timepoint: evalItem.id,
          value: pNgs.value,
          method: 'NGS',
          belowLimit: pNgs.belowLimit,
          numericPct: pNgs.numericPct,
          evalResultId: erId,
          note: note || `${evalItem.name} Ig/TCR NGS MRD`
        });
      }
      // 若同步录入了骨髓形态学 M1/M2/M3，同时联动完成同阶段同天配对的 BM 评估点（如 pvdl_d19_bm）
      if (details.bmResult && stageDef) {
        const siblingBmEval = (stageDef.evaluations || []).find(
          (ev) => ev.type === 'BM' && Number(ev.dayOffset) === Number(evalItem.dayOffset)
        );
        if (siblingBmEval) {
          const existingSib = findEvalResultForItem(next, stageId, siblingBmEval, cycleKey);
          const sibErId = existingSib?.id || genId('er');
          const sibRecord = {
            id: sibErId,
            stageId,
            cycleKey,
            evalId: siblingBmEval.id,
            evalName: siblingBmEval.name,
            evalType: 'BM',
            doneDate,
            summary: `骨髓形态学 ${details.bmResult}`,
            details: {
              bmResult: details.bmResult,
              mfcMrd: null,
              ngsMrd: null,
              csfStatus: null,
              otherStatus: null,
              otherValue: null
            },
            note: note || `${siblingBmEval.name}（同步录入）`
          };
          const sibIdx = next.evalResults.findIndex((x) => x.id === sibErId);
          if (sibIdx !== -1) next.evalResults[sibIdx] = sibRecord;
          else next.evalResults.push(sibRecord);

          next.bmAssessments = next.bmAssessments.filter((b) => b.evalResultId !== sibErId);
          next.bmAssessments.push({
            id: genId('bm'),
            date: doneDate,
            timepoint: siblingBmEval.id,
            result: details.bmResult,
            evalResultId: sibErId,
            note: note || siblingBmEval.name
          });
        } else {
          next.bmAssessments.push({
            id: genId('bm'),
            date: doneDate,
            timepoint: evalItem.id,
            result: details.bmResult,
            evalResultId: erId,
            note: note || evalItem.name
          });
        }
      }
    } else if (evalItem.type === 'BM' && details.bmResult) {
      next.bmAssessments.push({
        id: genId('bm'),
        date: doneDate,
        timepoint: evalItem.id,
        result: details.bmResult,
        evalResultId: erId,
        note: note || evalItem.name
      });
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(`已记录「${evalItem.name}」结果并更新下一预计节点`);
  };

  openSheet({
    title: existing ? '修改评估节点结果' : '录入评估节点结果',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-er-bm]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-er-bm');
          const inp = c.querySelector('#er-bm-val');
          if (inp) inp.value = v;
          c.querySelectorAll('[data-er-bm]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      c.querySelectorAll('[data-er-mfc-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = parseInitMrdParts(btn.getAttribute('data-er-mfc-preset'));
          c.querySelector('#er-mfc-lt')?.classList.toggle('active', p.lt);
          const numInp = c.querySelector('#er-mfc-num');
          if (numInp) numInp.value = p.num;
          updateLiveAlerts(c);
        });
      });

      c.querySelectorAll('[data-er-ngs-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const raw = btn.getAttribute('data-er-ngs-preset');
          if (!raw) {
            c.querySelector('#er-ngs-lt')?.classList.remove('active');
            const numInp = c.querySelector('#er-ngs-num');
            if (numInp) numInp.value = '';
          } else {
            const p = parseInitMrdParts(raw);
            c.querySelector('#er-ngs-lt')?.classList.toggle('active', p.lt);
            const numInp = c.querySelector('#er-ngs-num');
            if (numInp) numInp.value = p.num;
          }
          updateLiveAlerts(c);
        });
      });

      ['#er-mfc-lt', '#er-ngs-lt'].forEach((sel) => {
        c.querySelector(sel)?.addEventListener('click', (e) => {
          e.currentTarget.classList.toggle('active');
          updateLiveAlerts(c);
        });
      });
      ['#er-mfc-num', '#er-ngs-num'].forEach((sel) => {
        c.querySelector(sel)?.addEventListener('input', () => updateLiveAlerts(c));
      });

      c.querySelectorAll('[data-er-bm-only]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-er-bm-only');
          const inp = c.querySelector('#er-bm-only-inp');
          if (inp) inp.value = v;
          c.querySelectorAll('[data-er-bm-only]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      c.querySelectorAll('[data-er-csf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-er-csf');
          const inp = c.querySelector('#er-csf-inp');
          if (inp) inp.value = v;
          c.querySelectorAll('[data-er-csf]').forEach((b) => b.classList.toggle('active', b === btn));
          updateLiveAlerts(c);
        });
      });
      c.querySelector('#er-csf-inp')?.addEventListener('input', () => updateLiveAlerts(c));

      c.querySelectorAll('[data-er-other]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-er-other');
          const inp = c.querySelector('#er-other-status');
          if (inp) inp.value = v;
          c.querySelectorAll('[data-er-other]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      c.querySelector('#er-revoke-btn')?.addEventListener('click', async () => {
        if (!existing) return;
        const ok = await confirmDialog({
          title: '撤销该评估点完成记录？',
          message: '撤销后该评估点将恢复为待完成状态，并移除本次关联同步的疗效记录。',
          confirmText: '确认撤销',
          danger: true
        });
        if (!ok) return;
        const next = clonePatient(patient);
        next.evalResults = (next.evalResults || []).filter((x) => x.id !== existing.id);
        next.mrd = (next.mrd || []).filter((m) => m.evalResultId !== existing.id);
        next.bmAssessments = (next.bmAssessments || []).filter((b) => b.evalResultId !== existing.id);
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) {
          closeOverlay();
          showToast('已撤销评估完成记录');
        }
      });

      updateLiveAlerts(c);
      c.querySelector('#er-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 5e. 已完成阶段（及任意阶段）完整打包档案查阅弹窗（T2 + 一键复制阶段小结）
export function openStageArchiveModal(patient, historyIdx, ctx) {
  const snapshot = buildStageArchiveSnapshot(patient, ctx.protocol, historyIdx, todayStr());
  if (!snapshot) return;

  const spanText = snapshot.isOpen
    ? `${snapshot.startDate} ~ 进行中（已 ${snapshot.durationDays ?? '—'} 天 / 标准 ${snapshot.stdDurationDays ?? '—'} 天）`
    : `${snapshot.startDate} ~ ${snapshot.endDate}（实际 ${snapshot.durationDays ?? '—'} 天 / 标准 ${snapshot.stdDurationDays ?? '—'} 天）`;

  const notesHTML = snapshot.stageNotes.length > 0
    ? snapshot.stageNotes.map((sn) => `
        <div class="stage-note-row">
          <span class="nowrap-date stage-note-date">${esc(sn.date)}</span>
          <span class="stage-note-text">${esc(sn.text)}</span>
        </div>
      `).join('')
    : '<div style="font-size:12px;color:var(--text-tertiary)">本阶段无按日笔记记录</div>';

  const chemoHTML = snapshot.chemoPlans.length > 0
    ? `
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:6px">
        已执行 <strong>${snapshot.chemoStats.doneCells}/${snapshot.chemoStats.totalCells}</strong> 个给药格（共 ${snapshot.chemoStats.planCount} 张矩阵表）
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px">
        ${snapshot.chemoPlans[0].columns.map((col) => `
          <span class="badge badge-outpatient" style="font-size:11px">${esc(col.drug)}：${esc(col.actualDose)}</span>
        `).join('')}
      </div>
      ${snapshot.chemoPlans.map((cp) => {
        const extraBits = [];
        if (cp.ccrCalc) {
          extraBits.push(`校正CCR ${cp.ccrCalc.correctedCcr} ml/min/1.73m² (建议 ${cp.ccrCalc.suggestedPct === 0 ? '暂停' : `${cp.ccrCalc.suggestedPct}%`})`);
        }
        if (cp.mtxMonitor && (cp.mtxMonitor.c44h != null || cp.mtxMonitor.nextAdjust)) {
          extraBits.push(`MTX 20h:${cp.mtxMonitor.c20h ?? '—'} / 44h:${cp.mtxMonitor.c44h ?? '—'} μM${cp.mtxMonitor.nextAdjust ? ` · ${cp.mtxMonitor.nextAdjust}` : ''}`);
        }
        return extraBits.length > 0
          ? `<div style="font-size:11.5px;color:var(--accent);background:var(--accent-soft);padding:6px 8px;border-radius:7px;margin-bottom:6px">${esc(extraBits.join(' ｜ '))}</div>`
          : '';
      }).join('')}
      <button type="button" class="btn btn-soft btn-xs" id="arch-jump-chemo-btn">进入二维矩阵表查看明细 ›</button>
    `
    : '<div style="font-size:12px;color:var(--text-tertiary)">本阶段未生成化疗执行矩阵</div>';

  const evalsHTML = snapshot.evalResults.length > 0
    ? snapshot.evalResults.map((er) => `
        <div class="record-item" style="padding:7px 9px">
          <div class="record-main">
            <div style="font-size:13px;font-weight:650">✓ ${esc(er.evalName)}</div>
            <div style="font-size:12px;color:var(--green);font-weight:600;margin-top:2px">${esc(er.summary)}</div>
            <div class="record-meta"><span class="nowrap-date">${esc(er.doneDate)}</span>${er.note ? ` · ${esc(er.note)}` : ''}</div>
          </div>
        </div>
      `).join('')
    : '<div style="font-size:12px;color:var(--text-tertiary)">本阶段无已登记评估结果</div>';

  const labsSvgHTML = renderAncPltTrendSvgHTML(snapshot.labs, { maxPoints: 8 });
  const labsHTML = snapshot.labs.length > 0
    ? `
      ${labsSvgHTML}
      <div class="lab-table-wrap" style="margin-top:6px">
        <table class="lab-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>WBC</th><th>ANC</th><th>Hb</th><th>PLT</th><th>ALT</th><th>TBil</th><th>Cr</th>
            </tr>
          </thead>
          <tbody>
            ${snapshot.labs.map((l) => `
              <tr>
                <td class="nowrap-date" style="font-weight:600">${esc(l.date.slice(5))}</td>
                ${['wbc', 'anc', 'hb', 'plt', 'alt', 'tbil', 'cr'].map((k) => {
                  const v = l[k];
                  const chk = checkLabAbnormal(k, v);
                  const cls = chk.level === 'critical' ? 'lab-abnormal' : (chk.level === 'warn' ? 'lab-warn' : '');
                  return `<td class="${cls}">${v == null ? '—' : esc(`${v}${chk.arrow}`)}</td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `
    : '<div style="font-size:12px;color:var(--text-tertiary)">本阶段无化验记录</div>';

  const compsHTML = snapshot.complications.length > 0
    ? snapshot.complications.map((cp) => {
        const stMeta = COMPLICATION_STATUS_META[cp.status] || COMPLICATION_STATUS_META.resolved;
        const trSummary = (cp.treatments || []).map((t) => `${t.drug} ${t.dose}`).join('、');
        return `
          <div class="record-item" style="padding:7px 9px">
            <div class="record-main">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                <span style="font-size:13px;font-weight:650">${esc(cp.title || cp.category)}</span>
                ${cp.grade ? `<span class="badge badge-placeholder">CTCAE ${cp.grade}级</span>` : ''}
                <span class="badge ${esc(stMeta.badgeClass)}">${esc(stMeta.label)}</span>
              </div>
              <div class="record-meta">
                <span class="nowrap-date">${esc(cp.onsetDate)}${cp.resolvedDate ? ` → ${esc(cp.resolvedDate)}` : ''}</span>
                ${trSummary ? ` · 用药：${esc(trSummary)}` : ''}
              </div>
              ${cp.assessment ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:2px">${esc(cp.assessment)}</div>` : ''}
            </div>
          </div>
        `;
      }).join('')
    : '<div style="font-size:12px;color:var(--text-tertiary)">本阶段平稳，无并发症记录</div>';

  const bodyHTML = `
    <div style="background:var(--accent-soft);border-radius:10px;padding:10px 12px;margin-bottom:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="font-size:15px;font-weight:750;color:var(--accent)">${esc(snapshot.stageName)}</div>
        <button type="button" class="btn btn-primary btn-xs" id="arch-copy-summary-btn">📋 复制阶段小结</button>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">${esc(spanText)}</div>
    </div>

    <div class="arch-sec-block">
      <div class="arch-sec-title">📝 阶段按日笔记（${snapshot.stageNotes.length}）</div>
      <div class="stage-notes-feed">${notesHTML}</div>
    </div>

    <div class="arch-sec-block">
      <div class="arch-sec-title">💊 化疗执行矩阵摘要</div>
      ${chemoHTML}
    </div>

    <div class="arch-sec-block">
      <div class="arch-sec-title">🎯 关键评估点结果（${snapshot.evalResults.length}）</div>
      <div class="record-list">${evalsHTML}</div>
    </div>

    <div class="arch-sec-block">
      <div class="arch-sec-title">🩸 本阶段化验与血象趋势（${snapshot.labs.length}）</div>
      ${labsHTML}
    </div>

    <div class="arch-sec-block" style="margin-bottom:4px">
      <div class="arch-sec-title">🩺 本阶段并发症记录（${snapshot.complications.length}）</div>
      <div class="record-list">${compsHTML}</div>
    </div>
  `;

  const copyStageSummary = async () => {
    const txt = formatStageSummaryText(patient, snapshot);
    const ok = await copyTextToClipboard(txt);
    showToast(ok ? '已复制脱敏阶段小结（可直接粘贴至病程或交班）' : '复制失败，请检查浏览器权限');
  };

  openSheet({
    title: `${patient.initials} · 阶段完整档案`,
    bodyHTML,
    rightActionText: '复制小结',
    onRightAction: copyStageSummary,
    onMount: (c) => {
      c.querySelector('#arch-copy-summary-btn')?.addEventListener('click', copyStageSummary);
      c.querySelector('#arch-jump-chemo-btn')?.addEventListener('click', () => {
        closeOverlay();
        ctx.uiState.chemoSel = {
          patientId: patient.id,
          trackedCurrentStageId: deriveCurrentStageEntry(patient)?.stageId || null,
          stageId: snapshot.stageId,
          cycleKey: snapshot.chemoPlans[0]?.cycleKey || null,
          showAllDays: false
        };
        ctx.openPatientSubpage('chemo');
      });
    }
  });
}

// 6. MRD 记录 新增/编辑（Q2–Q3：流式 MFC / NGS 区分 + <0.01%/<0.0001% 快捷胶囊 + 固定 % 后缀 + 方案 4.2 高危实时提示）
export function openMrdModal(patient, recId, ctx) {
  const existing = (patient.mrd || []).find((m) => m.id === recId);
  const rec = existing || {
    date: todayStr(),
    timepoint: '',
    value: '<0.01%',
    method: 'MFC',
    belowLimit: true,
    numericPct: 0.01,
    evalResultId: null,
    note: ''
  };
  const displayTp = evalIdToReadableName(rec.timepoint, ctx.protocol);
  const parsedInit = parseMrdNumeric(rec.value);

  const evalOpts = [];
  for (const st of ctx.protocol.stages) {
    for (const ev of st.evaluations || []) {
      if (ev.type === 'MRD') {
        evalOpts.push(`<option value="${esc(ev.name)}">${esc(st.short)} · ${esc(ev.name)}</option>`);
      }
    }
  }

  const bodyHTML = `
    <div id="mrd-err" class="form-error" style="display:none"></div>
    <form id="mrd-form" novalidate>
      <div class="form-group">
        <label class="form-label">检测方法<span class="req">*</span></label>
        <div class="quick-opt-chips">
          ${Object.entries(MRD_METHODS).map(([k, meta]) => `
            <button type="button" class="quick-chip ${(rec.method || 'MFC') === k ? 'active' : ''}" data-mrd-method="${esc(k)}">${esc(meta.label)}</button>
          `).join('')}
        </div>
        <input type="hidden" id="mrd-method-val" value="${esc(rec.method || 'MFC')}">
      </div>

      <div class="form-group">
        <label class="form-label">检测结果（自动附带 % 百分号）<span class="req">*</span></label>
        <div class="quick-opt-chips">
          <button type="button" class="quick-chip" data-mrd-preset="<0.01%" data-mrd-m="MFC">✓ &lt;0.01%（流式阴性）</button>
          <button type="button" class="quick-chip" data-mrd-preset="<0.0001%" data-mrd-m="NGS">✓ &lt;0.0001%（NGS阴性）</button>
          <button type="button" class="quick-chip" data-mrd-preset="0.01%">0.01%</button>
          <button type="button" class="quick-chip" data-mrd-preset="0.1%">0.1%</button>
          <button type="button" class="quick-chip" data-mrd-preset="1.0%">1.0%</button>
        </div>
        <div class="mrd-pct-input-wrap">
          <button type="button" class="mrd-lt-btn ${parsedInit.belowLimit ? 'active' : ''}" id="mrd-lt-toggle" title="切换小于号 <">&lt;</button>
          <input id="mrd-num" class="form-input mrd-num-input" type="number" step="0.0001" min="0" max="100" inputmode="decimal" placeholder="输入数字如 0.01、0.15" value="${parsedInit.numericPct !== null ? esc(parsedInit.numericPct) : ''}" required>
          <span class="mrd-pct-suffix">%</span>
        </div>
        <div class="form-hint">点左侧「&lt;」切换阴性检测下限与阳性实测值，无需手动输入 %</div>
      </div>

      <div id="mrd-hr-alert" class="danger-alert-strip" style="display:none;margin-bottom:10px"></div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">检测日期<span class="req">*</span></label>
          <input id="mrd-date" class="form-input" type="date" value="${esc(rec.date || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">评估时点</label>
          <input id="mrd-tp" class="form-input" type="text" list="mrd-tp-list" placeholder="如 D19 / D46 / D124" value="${esc(displayTp)}">
          <datalist id="mrd-tp-list">${evalOpts.join('')}</datalist>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">备注</label>
        <input id="mrd-note" class="form-input" type="text" placeholder="选填实验室说明或复查计划" value="${esc(rec.note || '')}">
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存 MRD 记录</button>
    </form>
  `;

  const getComposedMrd = (c) => {
    const isLt = Boolean(c.querySelector('#mrd-lt-toggle')?.classList.contains('active'));
    const numStr = c.querySelector('#mrd-num')?.value.trim() || '';
    if (!numStr) return null;
    const n = Number(numStr);
    if (!Number.isFinite(n) || n < 0) return null;
    return parseMrdNumeric(`${isLt ? '<' : ''}${numStr}%`);
  };

  const refreshAlert = (c) => {
    const parsed = getComposedMrd(c);
    const tpRaw = c.querySelector('#mrd-tp')?.value.trim() || '';
    const tpId = readableNameToEvalIdIfUnique(tpRaw, ctx.protocol, 'MRD');
    const curSid = deriveCurrentStageEntry(patient)?.stageId || '';
    const msg = parsed ? checkHighRiskMrdAlert(`${tpId} ${tpRaw} ${curSid}`, parsed) : null;
    const box = c.querySelector('#mrd-hr-alert');
    if (box) {
      box.style.display = msg ? 'block' : 'none';
      box.textContent = msg ? `⚠ ${msg}` : '';
    }
  };

  const save = async (c) => {
    const date = c.querySelector('#mrd-date').value;
    const method = c.querySelector('#mrd-method-val').value || 'MFC';
    const parsed = getComposedMrd(c);
    const rawTp = c.querySelector('#mrd-tp').value.trim();
    const timepoint = readableNameToEvalIdIfUnique(rawTp, ctx.protocol, 'MRD');
    const note = c.querySelector('#mrd-note').value.trim();

    if (!parseYMD(date) || !parsed) {
      const err = c.querySelector('#mrd-err');
      err.textContent = '请填写有效检测日期与纯数字 MRD 百分比数值';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    next.mrd = next.mrd || [];
    const item = {
      id: existing?.id || genId('mrd'),
      date,
      timepoint,
      value: parsed.value,
      method,
      belowLimit: parsed.belowLimit,
      numericPct: parsed.numericPct,
      evalResultId: existing?.evalResultId ?? null,
      note
    };
    if (existing) {
      const i = next.mrd.findIndex((x) => x.id === existing.id);
      if (i !== -1) next.mrd[i] = item;
    } else {
      next.mrd.push(item);
    }
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(`已保存 ${MRD_METHOD_SHORT[method] || method} MRD（${parsed.value}）`);
  };

  openSheet({
    title: existing ? '编辑 MRD 记录' : '新增 MRD 记录',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-mrd-method]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = btn.getAttribute('data-mrd-method');
          c.querySelector('#mrd-method-val').value = m;
          c.querySelectorAll('[data-mrd-method]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      c.querySelectorAll('[data-mrd-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = btn.getAttribute('data-mrd-preset');
          const m = btn.getAttribute('data-mrd-m');
          if (m) {
            c.querySelector('#mrd-method-val').value = m;
            c.querySelectorAll('[data-mrd-method]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-mrd-method') === m));
          }
          const p = parseMrdNumeric(preset);
          c.querySelector('#mrd-lt-toggle')?.classList.toggle('active', p.belowLimit);
          c.querySelector('#mrd-num').value = p.numericPct !== null ? String(p.numericPct) : '';
          refreshAlert(c);
        });
      });

      c.querySelector('#mrd-lt-toggle')?.addEventListener('click', (e) => {
        e.currentTarget.classList.toggle('active');
        refreshAlert(c);
      });
      c.querySelector('#mrd-num')?.addEventListener('input', () => refreshAlert(c));
      c.querySelector('#mrd-tp')?.addEventListener('input', () => refreshAlert(c));

      refreshAlert(c);
      c.querySelector('#mrd-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 7. 骨髓评估 新增/编辑（带 M1/M2/M3 一键胶囊）
export function openBmModal(patient, recId, ctx) {
  const existing = (patient.bmAssessments || []).find((m) => m.id === recId);
  const rec = existing || { date: todayStr(), timepoint: '', result: 'M1', evalResultId: null, note: '' };
  const displayTp = evalIdToReadableName(rec.timepoint, ctx.protocol);

  const bmEvalOpts = [];
  for (const st of ctx.protocol.stages) {
    for (const ev of st.evaluations || []) {
      if (ev.type === 'BM') {
        bmEvalOpts.push(`<option value="${esc(ev.name)}">${esc(st.short)} · ${esc(ev.name)}</option>`);
      }
    }
  }

  const bodyHTML = `
    <div id="bm-err" class="form-error" style="display:none"></div>
    <form id="bm-form" novalidate>
      <div class="form-group">
        <label class="form-label">形态学结果<span class="req">*</span></label>
        <div class="quick-opt-chips">
          ${[
            ['M1', 'M1 完全缓解 (<5%)'],
            ['M2', 'M2 部分缓解 (5–25%)'],
            ['M3', 'M3 未缓解 (≥25%)']
          ].map(([v, lbl]) => `<button type="button" class="quick-chip ${(rec.result || '') === v ? 'active' : ''}" data-bm-chip="${esc(v)}">${esc(lbl)}</button>`).join('')}
        </div>
        <input id="bm-res" class="form-input" type="text" placeholder="M1 / M2 / M3" value="${esc(rec.result || '')}" required>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">骨穿日期<span class="req">*</span></label>
          <input id="bm-date" class="form-input" type="date" value="${esc(rec.date || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">评估节点</label>
          <input id="bm-tp" class="form-input" type="text" list="bm-tp-list" placeholder="如 D19 / D46" value="${esc(displayTp)}">
          <datalist id="bm-tp-list">${bmEvalOpts.join('')}</datalist>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">备注</label>
        <input id="bm-note" class="form-input" type="text" placeholder="原始幼稚细胞比例等说明" value="${esc(rec.note || '')}">
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存骨髓评估</button>
    </form>
  `;

  const save = async (c) => {
    const date = c.querySelector('#bm-date').value;
    const result = c.querySelector('#bm-res').value.trim();
    const rawTp = c.querySelector('#bm-tp').value.trim();
    const timepoint = readableNameToEvalIdIfUnique(rawTp, ctx.protocol, 'BM');
    const note = c.querySelector('#bm-note').value.trim();
    if (!parseYMD(date) || !result) {
      const err = c.querySelector('#bm-err');
      err.textContent = '请填写有效骨穿日期与结果';
      err.style.display = 'block';
      return;
    }
    const next = clonePatient(patient);
    next.bmAssessments = next.bmAssessments || [];
    const item = {
      id: existing?.id || genId('bm'),
      date,
      timepoint,
      result,
      evalResultId: existing?.evalResultId ?? null,
      note
    };
    if (existing) {
      const i = next.bmAssessments.findIndex((x) => x.id === existing.id);
      if (i !== -1) next.bmAssessments[i] = item;
    } else {
      next.bmAssessments.push(item);
    }
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存骨髓评估');
  };

  openSheet({
    title: existing ? '编辑骨髓评估' : '新增骨髓评估',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-bm-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const v = btn.getAttribute('data-bm-chip');
          c.querySelector('#bm-res').value = v;
          c.querySelectorAll('[data-bm-chip]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });
      c.querySelector('#bm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 8. 化验记录 新增/编辑（v4 关联 stageId，供治疗主页与阶段档案精准展示）
export function openLabModal(patient, recId, ctx, presetStageId = null) {
  const existing = (patient.labs || []).find((l) => l.id === recId);
  const sortedSh = sortStageHistory(patient.stageHistory || []);
  const curOpen = deriveCurrentStageEntry(patient);
  const defaultStageId = existing?.stageId || presetStageId || curOpen?.stageId || sortedSh[sortedSh.length - 1]?.stageId || 'pvdl';
  const rec = existing || { date: todayStr(), stageId: defaultStageId, note: '' };

  const stageOptsHTML = ctx.protocol.stages
    .map((s) => `<option value="${esc(s.id)}" ${rec.stageId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`)
    .join('');

  const inputsHTML = LAB_FIELDS.map((f) => `
    <div class="form-group">
      <label class="form-label" for="lab-${f.key}">${esc(f.label)} <span style="font-weight:400;color:var(--text-tertiary)">(${esc(f.unit)})</span></label>
      <input id="lab-${f.key}" class="form-input" type="number" step="${f.step}" inputmode="decimal" placeholder="${esc(f.placeholder)}" value="${rec[f.key] !== null && rec[f.key] !== undefined ? esc(rec[f.key]) : ''}">
    </div>
  `).join('');

  const bodyHTML = `
    <div id="lab-err" class="form-error" style="display:none"></div>
    <form id="lab-form" novalidate>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">化验日期<span class="req">*</span></label>
          <input id="lab-date" class="form-input" type="date" value="${esc(rec.date || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">归属治疗阶段</label>
          <select id="lab-stage" class="form-select">${stageOptsHTML}</select>
        </div>
      </div>
      <div class="form-row-2">
        ${inputsHTML}
      </div>
      <div class="form-group">
        <label class="form-label">化验备注</label>
        <input id="lab-note" class="form-input" type="text" placeholder="如 骨髓抑制期、输板后复查" value="${esc(rec.note || '')}">
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存化验记录</button>
    </form>
  `;

  const save = async (c) => {
    const date = c.querySelector('#lab-date').value;
    const stageId = c.querySelector('#lab-stage').value || inferStageIdForDate(patient.stageHistory, date);
    if (!parseYMD(date)) {
      const err = c.querySelector('#lab-err');
      err.textContent = '请选择有效的化验日期';
      err.style.display = 'block';
      return;
    }
    const item = { id: existing?.id || genId('lab'), date, stageId };
    for (const f of LAB_FIELDS) {
      const raw = c.querySelector(`#lab-${f.key}`).value.trim();
      const num = raw === '' ? null : Number(raw);
      item[f.key] = num !== null && Number.isFinite(num) ? num : null;
    }
    item.note = c.querySelector('#lab-note').value.trim();

    const next = clonePatient(patient);
    next.labs = next.labs || [];
    if (existing) {
      const i = next.labs.findIndex((x) => x.id === existing.id);
      if (i !== -1) next.labs[i] = item;
    } else {
      next.labs.push(item);
    }
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存化验记录');
  };

  openSheet({
    title: existing ? '编辑化验记录' : '新增化验记录',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      const dateInp = c.querySelector('#lab-date');
      const stageSel = c.querySelector('#lab-stage');
      let stageTouched = Boolean(existing || presetStageId);
      stageSel?.addEventListener('change', () => { stageTouched = true; });
      dateInp?.addEventListener('change', () => {
        if (!stageTouched && parseYMD(dateInp.value) && stageSel) {
          stageSel.value = inferStageIdForDate(patient.stageHistory, dateInp.value);
        }
      });
      c.querySelector('#lab-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 9. 检查与治疗日程（待办事项）新增/编辑
export function openTodoModal(patient, todoId, ctx, preset = null) {
  const existing = (patient.todos || []).find((t) => t.id === todoId);
  const rec = existing || {
    date: preset?.date || todayStr(),
    time: preset?.time || '08:00',
    category: preset?.category || 'check',
    text: preset?.text || '',
    done: false
  };
  const curCat = rec.category && TODO_CATEGORIES[rec.category] ? rec.category : 'check';

  const catOptionsHTML = Object.entries(TODO_CATEGORIES)
    .map(([k, meta]) => `<option value="${esc(k)}" ${curCat === k ? 'selected' : ''}>${esc(meta.label)}</option>`)
    .join('');

  const bodyHTML = `
    <div id="td-err" class="form-error" style="display:none"></div>
    <form id="td-form" novalidate>
      <div class="form-group">
        <label class="form-label">事项分类<span class="req">*</span></label>
        <select id="td-cat" class="form-select">${catOptionsHTML}</select>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">日期<span class="req">*</span></label>
          <input id="td-date" class="form-input" type="date" value="${esc(rec.date || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">提醒时间</label>
          <input id="td-time" class="form-input" type="time" value="${esc(rec.time || '08:00')}">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">安排内容<span class="req">*</span></label>
        <input id="td-text" class="form-input" type="text" placeholder="如 复查血常规+肝功、D19骨穿+MRD、W7心电图" value="${esc(rec.text || '')}" required>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存日程安排</button>
    </form>
  `;

  const save = async (c) => {
    const category = c.querySelector('#td-cat').value || 'check';
    const date = c.querySelector('#td-date').value;
    const time = c.querySelector('#td-time').value.trim();
    const text = c.querySelector('#td-text').value.trim();
    if (!parseYMD(date) || !text) {
      const err = c.querySelector('#td-err');
      err.textContent = '请填写有效日期与安排内容';
      err.style.display = 'block';
      return;
    }
    const next = clonePatient(patient);
    next.todos = next.todos || [];
    const item = {
      id: existing?.id || genId('td'),
      date,
      time,
      category,
      text,
      done: Boolean(existing?.done)
    };
    if (existing) {
      const i = next.todos.findIndex((x) => x.id === existing.id);
      if (i !== -1) next.todos[i] = item;
    } else {
      next.todos.push(item);
    }
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存检查/治疗安排');
  };

  openSheet({
    title: existing ? '编辑检查/治疗安排' : '添加检查/治疗安排',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#td-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 10. 综合临床备注编辑
export function openNotesModal(patient, ctx) {
  const bodyHTML = `
    <form id="note-form" novalidate>
      <div class="form-group">
        <label class="form-label">综合临床备注</label>
        <textarea id="note-text" class="form-textarea" rows="5" placeholder="全程查房要点、家属沟通记录、特殊过敏史等">${esc(patient.notes || '')}</textarea>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存备注</button>
    </form>
  `;

  const save = async (c) => {
    const next = clonePatient(patient);
    next.notes = c.querySelector('#note-text').value.trim();
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存综合备注');
  };

  openSheet({
    title: '编辑综合备注',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#note-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 11. 阶段开始/结束日期编辑与补录（严格保留 stageNotes[] 与 subStarts）
export function openStageHistoryModal(patient, idx, ctx, preset = null) {
  const sortedRef = sortStageHistory(patient.stageHistory || []);
  const isEdit = idx !== null && idx !== undefined;
  const rec = isEdit
    ? sortedRef[idx]
    : (preset || { stageId: 'pvdl', startDate: todayStr(), endDate: todayStr(), stageNotes: [] });

  const isEditingOpenStage = !patient.archived && isEdit && isOpenDate(rec.endDate);
  const otherOpenStageExists = sortedRef.some((item, i) => i !== idx && isOpenDate(item.endDate));
  const mustHaveEndDate = patient.archived || (!isEditingOpenStage && otherOpenStageExists);

  const stageOpts = ctx.protocol.stages
    .map((s) => `<option value="${esc(s.id)}" ${rec.stageId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`)
    .join('');

  const bodyHTML = `
    <div id="sh-err" class="form-error" style="display:none"></div>
    <form id="sh-form" novalidate>
      <div class="form-group">
        <label class="form-label">治疗阶段<span class="req">*</span></label>
        <select id="sh-stage" class="form-select" ${preset?.lockStage ? 'disabled' : ''}>${stageOpts}</select>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">开始日期<span class="req">*</span></label>
          <input id="sh-start" class="form-input" type="date" value="${esc(rec.startDate || '')}" required>
        </div>
        <div class="form-group">
          <label class="form-label">结束日期${mustHaveEndDate ? '<span class="req">*</span>' : ''}</label>
          <input id="sh-end" class="form-input" type="date" value="${esc(rec.endDate || '')}" ${isEditingOpenStage ? 'disabled placeholder="进行中"' : ''} ${mustHaveEndDate ? 'required' : ''}>
        </div>
      </div>
      ${isEditingOpenStage ? `
        <div class="form-hint" style="margin-bottom:10px">
          修改开始日期后，本阶段天数、周次/周期及预计评估日期将立即自动重算。更正阶段请点治疗主页顶部的「更改阶段」。
        </div>
      ` : ''}
      ${!isEditingOpenStage && otherOpenStageExists ? `
        <div class="form-hint" style="margin-bottom:10px">
          患者已有进行中的阶段，历史前序阶段请填写开始日期与结束日期。
        </div>
      ` : ''}
      <button type="submit" class="btn btn-primary" style="width:100%">保存阶段时间</button>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#sh-err');
    const stageId = preset?.lockStage ? rec.stageId : c.querySelector('#sh-stage').value;
    const startDate = c.querySelector('#sh-start').value;
    const endRaw = c.querySelector('#sh-end').value.trim();
    const endDate = isEditingOpenStage ? null : (endRaw === '' ? null : endRaw);

    if (!parseYMD(startDate)) {
      err.textContent = '请填写有效的阶段开始日期';
      err.style.display = 'block';
      return;
    }
    if (isEditingOpenStage && endRaw !== '') {
      err.textContent = '不得直接在此关闭当前开放阶段，请使用「推进至下一阶段」或「结疗归档」';
      err.style.display = 'block';
      return;
    }
    if (mustHaveEndDate && endDate === null) {
      err.textContent = patient.archived
        ? '已结疗归档患者的阶段必须包含结束日期'
        : '在治患者已有进行中的阶段，历史阶段请填写结束日期';
      err.style.display = 'block';
      return;
    }
    if (endDate !== null) {
      const d = diffDays(startDate, endDate);
      if (!parseYMD(endDate) || d === null || d < 0) {
        err.textContent = '阶段结束日期不能早于开始日期';
        err.style.display = 'block';
        return;
      }
    }

    const dupStage = sortedRef.some((item, i) => i !== idx && item.stageId === stageId);
    if (dupStage) {
      const stTitle = ctx.protocol.stagesById[stageId]?.name || stageId;
      err.textContent = `阶段「${stTitle}」已有记录，请直接点击该阶段右侧按钮修改时间`;
      err.style.display = 'block';
      return;
    }

    const otherOpenStage = sortedRef.find((item, i) => i !== idx && isOpenDate(item.endDate)) || null;
    if (!isEditingOpenStage && otherOpenStage) {
      const openName = ctx.protocol.stagesById[otherOpenStage.stageId]?.name || otherOpenStage.stageId;
      if (diffDays(startDate, otherOpenStage.startDate) < 0) {
        err.textContent = `历史阶段开始日期不能晚于当前进行中阶段「${openName}」的开始日期（${otherOpenStage.startDate}）`;
        err.style.display = 'block';
        return;
      }
      if (endDate !== null && diffDays(endDate, otherOpenStage.startDate) < 0) {
        err.textContent = `历史阶段结束日期不能晚于当前进行中阶段「${openName}」的开始日期（${otherOpenStage.startDate}）`;
        err.style.display = 'block';
        return;
      }
    }

    if (isEditingOpenStage) {
      const closedOthers = sortedRef.filter((item, i) => i !== idx && !isOpenDate(item.endDate));
      for (const prev of closedOthers) {
        const boundDate = prev.endDate || prev.startDate;
        if (boundDate && diffDays(boundDate, startDate) < 0) {
          const prevName = ctx.protocol.stagesById[prev.stageId]?.name || prev.stageId;
          err.textContent = `当前阶段开始日期不能早于已完成阶段「${prevName}」的结束日期（${boundDate}）`;
          err.style.display = 'block';
          return;
        }
      }
    }

    const next = clonePatient(patient);
    const list = sortStageHistory(next.stageHistory || []);
    const updatedEntry = isEdit
      ? { ...rec, stageId, startDate, endDate, stageNotes: Array.isArray(rec.stageNotes) ? rec.stageNotes : [] }
      : { stageId, startDate, endDate, stageNotes: [] };
    delete updatedEntry.stageNote;
    delete updatedEntry.subStarts;
    let prunedSubStarts = false;

    if (isEdit && rec.subStarts && rec.stageId === stageId) {
      const stMeta = ctx.protocol.stagesById[stageId];
      const firstSubKey = Array.isArray(stMeta?.subCycles) && stMeta.subCycles.length > 0
        ? stMeta.subCycles[0].id
        : (stMeta?.cycleConfig ? 'c1' : null);
      const nextSubs = { ...rec.subStarts };
      if (startDate !== rec.startDate && firstSubKey && nextSubs[firstSubKey]) {
        nextSubs[firstSubKey] = startDate;
      }
      for (const [k, subD] of Object.entries(nextSubs)) {
        const beforeStart = !parseYMD(subD) || diffDays(startDate, subD) < 0;
        const afterEnd = endDate !== null && diffDays(subD, endDate) < 0;
        if (beforeStart || afterEnd) {
          delete nextSubs[k];
          if (k !== firstSubKey) prunedSubStarts = true;
        }
      }
      if (Object.keys(nextSubs).length > 0) {
        updatedEntry.subStarts = nextSubs;
      }
    }

    if (isEdit) list[idx] = updatedEntry;
    else list.push(updatedEntry);

    next.stageHistory = sortStageHistory(list);
    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(prunedSubStarts ? '已保存阶段时间（越界的旧周期开始日已自动重置）' : '已保存阶段时间');
  };

  openSheet({
    title: isEdit ? '设置阶段时间' : '补录前序阶段时间',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      const startInp = c.querySelector('#sh-start');
      const endInp = c.querySelector('#sh-end');
      let endTouched = Boolean(isEdit && rec.endDate);
      endInp?.addEventListener('input', () => { endTouched = true; });
      startInp?.addEventListener('change', () => {
        if (!isEditingOpenStage && endInp && !endTouched && parseYMD(startInp.value)) {
          const stDur = Number(ctx.protocol.stagesById[preset?.lockStage ? rec.stageId : c.querySelector('#sh-stage').value]?.durationDays) || 14;
          endInp.value = addDays(startInp.value, stDur - 1);
        }
      });
      c.querySelector('#sh-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 12. 间期（c1–c6）/ 再诱导（w19–w21）/ 维持（c1–c8）各子周期实际开始日期设置弹窗
export function openSubStartsModal(patient, historyIdx, stage, ctx) {
  const sortedRef = sortStageHistory(patient.stageHistory || []);
  const stageEntry = sortedRef[historyIdx];
  if (!stageEntry || !stage) return;

  const schedule = resolveSubCycleSchedule(stageEntry, stage);
  if (schedule.length === 0) return;

  const bodyHTML = `
    <div id="subs-err" class="form-error" style="display:none"></div>
    <form id="subs-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;line-height:1.4">
        阶段 <strong>${esc(stage.name)}</strong> 开始于 <strong>${esc(stageEntry.startDate)}</strong>。<br>
        因骨髓抑制等推迟某周期/周时，可在下方设置实际开始日期；留空则自动按上一周期顺推。
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px">
        ${schedule.map((sc) => `
          <div style="background:var(--bg-grouped);border-radius:9px;padding:8px 10px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px">
              <span style="font-size:13px;font-weight:650">
                ${esc(sc.label || sc.id)}
                ${sc.drugTag ? `<span class="badge badge-outpatient" style="margin-left:4px">${esc(sc.drugTag)}</span>` : ''}
              </span>
              <span style="font-size:11.5px;color:var(--text-tertiary)">
                ${sc.customStartDate ? '<strong style="color:var(--accent)">已自定义</strong>' : `顺推：${esc(sc.effectiveStartDate)}`}
              </span>
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <input class="form-input" style="background:var(--bg-card);padding:6px 8px;font-size:16px" type="date" data-sub-id="${esc(sc.id)}" value="${esc(sc.customStartDate || '')}">
              <button type="button" class="btn btn-secondary btn-xs" data-clear-sub="${esc(sc.id)}">重置</button>
            </div>
          </div>
        `).join('')}
      </div>
      <div style="display:flex;gap:8px">
        <button type="button" class="btn btn-secondary" id="subs-clear-all-btn" style="flex:1">全部恢复顺推</button>
        <button type="submit" class="btn btn-primary" style="flex:2">保存周期开始日</button>
      </div>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#subs-err');
    const newSubStarts = {};
    let prevFilledDate = null;
    let prevLabel = '';

    for (const sc of schedule) {
      const inp = c.querySelector(`[data-sub-id="${sc.id}"]`);
      const val = (inp?.value || '').trim();
      if (!val) continue;
      if (!parseYMD(val)) {
        err.textContent = `「${sc.label || sc.id}」日期格式无效`;
        err.style.display = 'block';
        return;
      }
      if (diffDays(stageEntry.startDate, val) < 0) {
        err.textContent = `「${sc.label || sc.id}」开始日期不能早于阶段开始日期（${stageEntry.startDate}）`;
        err.style.display = 'block';
        return;
      }
      if (!isOpenDate(stageEntry.endDate) && diffDays(val, stageEntry.endDate) < 0) {
        err.textContent = `「${sc.label || sc.id}」开始日期不能晚于该阶段结束日期（${stageEntry.endDate}）`;
        err.style.display = 'block';
        return;
      }
      if (prevFilledDate && diffDays(prevFilledDate, val) < 0) {
        err.textContent = `「${sc.label || sc.id}」开始日期不能早于「${prevLabel}」（${prevFilledDate}）`;
        err.style.display = 'block';
        return;
      }
      newSubStarts[sc.id] = val;
      prevFilledDate = val;
      prevLabel = sc.label || sc.id;
    }

    const next = clonePatient(patient);
    const list = sortStageHistory(next.stageHistory || []);
    const target = { ...list[historyIdx] };
    if (Object.keys(newSubStarts).length > 0) {
      target.subStarts = newSubStarts;
      const firstId = schedule[0].id;
      if (newSubStarts[firstId]) {
        target.startDate = newSubStarts[firstId];
      }
    } else {
      delete target.subStarts;
    }
    list[historyIdx] = target;
    next.stageHistory = sortStageHistory(list);
    next.updatedAt = nowISO();

    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已更新各周期开始日期');
  };

  openSheet({
    title: '设置周期/周开始日期',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-clear-sub]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-clear-sub');
          const inp = c.querySelector(`[data-sub-id="${id}"]`);
          if (inp) inp.value = '';
        });
      });
      c.querySelector('#subs-clear-all-btn')?.addEventListener('click', () => {
        c.querySelectorAll('[data-sub-id]').forEach((inp) => { inp.value = ''; });
      });
      c.querySelector('#subs-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
    }
  });
}

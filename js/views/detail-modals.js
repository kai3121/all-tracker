// 患者治疗主页、阶段档案、离线智能化验导入、低危→中高危方案升级及各临床子记录模态框（v5.0：满足 M4、L1、L2、C4、Q1–Q3、T1、T2、T4、X2）
import {
  IHR_PROTOCOL_ID,
  LR_PROTOCOL_ID,
  TALL_PROTOCOL_ID,
  DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL,
  LAB_GROUPS,
  LAB_FIELDS,
  LAB_FIELD_BY_KEY,
  EXTENDED_LAB_KEYS,
  TODO_CATEGORIES,
  MRD_METHODS,
  MRD_METHOD_SHORT,
  COMPLICATION_STATUS_META,
  checkLabAbnormal,
  genId,
  nowISO
} from '../constants.js';
import { parseLabText } from '../lab-parser.js';
import {
  todayStr,
  addDays,
  diffDays,
  parseYMD,
  isOpenDate,
  sortStageHistory,
  getPatientProtocol,
  resolveStageMeta,
  deriveCurrentStageEntry,
  getEffectiveCycleConfig,
  resolveSubCycleSchedule,
  getActiveAdmission,
  getAdvanceStagePlan,
  applyAdvanceStage,
  changeCurrentStage,
  upgradeLrPatientToIhr,
  isTallEtpPatient,
  syncOpenChemoPlansWithMeasurements,
  parseMrdNumeric,
  checkProtocolMrdClinicalAlert,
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
  return typeof structuredClone === 'function' ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function getProtoMapOrSingle(ctx) {
  return ctx?.protocols && Object.keys(ctx.protocols).length > 0 ? ctx.protocols : ctx?.protocol;
}

function evalIdToReadableName(tp, protocolsOrSingle, patient = null) {
  if (!tp) return '';
  const searchProtos = protocolsOrSingle && !protocolsOrSingle.stages
    ? Object.values(protocolsOrSingle)
    : [getPatientProtocol(patient, protocolsOrSingle)].filter(Boolean);
  for (const proto of searchProtos) {
    for (const st of proto?.stages || []) {
      for (const ev of st.evaluations || []) {
        if (ev.id === tp) return ev.name;
      }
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

function inferStageIdForDate(stageHistory, dateStr, fallbackStageId = 'pvdl') {
  const sorted = sortStageHistory(stageHistory || []);
  if (sorted.length === 0) return fallbackStageId;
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

function buildPatientStageSelectOptionsHTML(patient, ctx, selectedStageId) {
  const protoMap = getProtoMapOrSingle(ctx);
  const patientProto = getPatientProtocol(patient, protoMap);
  const stageMap = new Map();
  for (const sh of sortStageHistory(patient.stageHistory || [])) {
    if (sh?.stageId && !stageMap.has(sh.stageId)) {
      const meta = resolveStageMeta(sh.stageId, sh.protocolId, patient, protoMap, sh.stageName);
      const isCross = sh.protocolId && sh.protocolId !== patient.protocolId;
      stageMap.set(sh.stageId, `${isCross ? '[原低危] ' : ''}${meta?.name || sh.stageId}`);
    }
  }
  for (const st of patientProto?.stages || []) {
    if (!stageMap.has(st.id)) {
      stageMap.set(st.id, st.name);
    }
  }
  return [...stageMap.entries()]
    .map(([sid, sname]) => `<option value="${esc(sid)}" ${selectedStageId === sid ? 'selected' : ''}>${esc(sname)}</option>`)
    .join('');
}

export function renderLabExtendedSummaryHTML(lab) {
  if (!lab) return '';
  const chips = [];
  for (const k of EXTENDED_LAB_KEYS) {
    const v = lab[k];
    if (v === null || v === undefined || v === '') continue;
    const fMeta = LAB_FIELD_BY_KEY[k];
    const chk = checkLabAbnormal(k, v);
    const cls = chk.level === 'critical'
      ? 'lab-ext-chip is-crit'
      : (chk.level === 'warn' ? 'lab-ext-chip is-warn' : 'lab-ext-chip');
    chips.push(`<span class="${cls}">${esc(fMeta?.short || k)} ${esc(v)}${esc(chk.arrow)}</span>`);
  }
  if (Array.isArray(lab.customItems)) {
    for (const ci of lab.customItems) {
      if (!ci || !ci.name || ci.value === '' || ci.value == null) continue;
      const flagStr = ci.flag && ci.flag !== 'N' ? ci.flag : '';
      const isAbn = flagStr === '↑' || flagStr === '↓' || /H|L|阳|\+/i.test(flagStr);
      const cls = isAbn ? 'lab-ext-chip is-warn' : 'lab-ext-chip is-custom';
      chips.push(`<span class="${cls}">${esc(ci.name)} ${esc(ci.value)}${ci.unit ? ` ${esc(ci.unit)}` : ''}${flagStr ? esc(flagStr) : ''}</span>`);
    }
  }
  if (chips.length === 0) return '';
  return `<div class="lab-ext-chips">${chips.join('')}</div>`;
}

// 1. 身高体重记录 新增/编辑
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

    const syncRes = syncOpenChemoPlansWithMeasurements(next, getProtoMapOrSingle(ctx), todayStr());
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

// 2. 诊断信息编辑（自动读取患者所属方案 formOptions）
export function openDiagnosisModal(patient, ctx) {
  const patientProto = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const isTall = patient.protocolId === TALL_PROTOCOL_ID;
  const d = patient.diagnosis || {};
  const fopts = patientProto?.formOptions || {};
  const immOpts = fopts.immunophenotype || ['Common B-ALL', 'Pre-B-ALL', 'Pro-B-ALL', 'Mature B-ALL', 'B-ALL (NOS)'];
  const riskOpts = fopts.riskGroup || [
    { value: 'IR', label: '中危 (IR)' },
    { value: 'HR', label: '高危 (HR)' },
    { value: 'LR', label: '低危 (LR)' }
  ];
  const cnsOpts = fopts.cnsStatus || ['CNS1', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'];
  const fusionOpts = fopts.fusionGenes || ['阴性', 'ETV6-RUNX1', 'TCF3-PBX1', 'MLLr / KMT2A', 'Ph-like'];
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
        <label class="form-label">${isTall ? '基因突变 / 融合基因' : '融合基因（B-ALL 2025 排除 Ph+ / BCR-ABL1）'}</label>
        ${renderStringChips('#dg-fusion', fusionOpts, d.fusionGenes || '')}
        <input id="dg-fusion" class="form-input" type="text" placeholder="点选常见基因或输入完整报告" value="${esc(d.fusionGenes || '')}">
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
    if (!isTall && /bcr-abl|ph\+/i.test(fusionVal)) {
      const err = c.querySelector('#dg-err');
      err.textContent = '提示：CCCG-B-ALL-2025 方案排除 Ph+ (BCR-ABL1) 患儿，请核对融合基因或改填 Ph-like';
      err.style.display = 'block';
      return;
    }
    const immVal = c.querySelector('#dg-imm').value.trim();
    const next = clonePatient(patient);
    next.diagnosis = {
      ...next.diagnosis,
      immunophenotype: immVal,
      riskGroup: c.querySelector('#dg-risk').value.trim(),
      cnsStatus: c.querySelector('#dg-cns').value.trim(),
      fusionGenes: fusionVal,
      karyotype: c.querySelector('#dg-karyo').value.trim()
    };
    if (isTall && /^(?:ETP|near-ETP)/i.test(immVal)) {
      next.diagnosis.tSubtype = 'etp';
      next.protocolOptions = { ...(next.protocolOptions || {}), tSubtype: 'ETP' };
    }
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

// 3. 入组日期与方案路径配置编辑（自适应三方案：I/HR 随机分组、低危维持2减强配置、T-ALL 分型与 D46 分支）
export function openTreatmentMetaModal(patient, ctx) {
  const pid = patient.protocolId || IHR_PROTOCOL_ID;
  const opts = patient.protocolOptions || {};
  const randVal = patient.randomized === true ? 'true' : (patient.randomized === false ? 'false' : 'null');
  const armVal = patient.arm || '';

  let protoSpecificHTML = '';
  if (pid === LR_PROTOCOL_ID) {
    const maint2Mode = opts.lrMaint2Mode === 'reduced' ? 'reduced' : 'standard';
    const didBlina2 = opts.lrDidSecondBlina === false ? 'false' : 'true';
    protoSpecificHTML = `
      <div class="form-group">
        <label class="form-label">第 2 次 Blina-14 计划</label>
        <select id="tm-lr-blina2" class="form-select">
          <option value="true" ${didBlina2 === 'true' ? 'selected' : ''}>开展 / 计划开展第 2 次 Blina-14</option>
          <option value="false" ${didBlina2 === 'false' ? 'selected' : ''}>不开展第 2 次 Blina-14（后续不可省略再诱导2）</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">维持治疗 2 疗程模式</label>
        <select id="tm-lr-m2mode" class="form-select">
          <option value="standard" ${maint2Mode === 'standard' ? 'selected' : ''}>标准维持 2（9 周期 = 72 周）</option>
          <option value="reduced" ${maint2Mode === 'reduced' ? 'selected' : ''}>减强维持 2（4 周期 = 32 周 · FCM19&lt;0.01%且NGS46&lt;10⁻⁶）</option>
        </select>
      </div>
    `;
  } else if (pid === TALL_PROTOCOL_ID) {
    const isEtp = isTallEtpPatient(patient);
    const d46Br = opts.tNonEtpD46Branch || '';
    protoSpecificHTML = `
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">T-ALL 免疫分型主线</label>
          <select id="tm-t-sub" class="form-select">
            <option value="ETP" ${isEtp ? 'selected' : ''}>ETP / near-ETP 主线</option>
            <option value="non-ETP" ${!isEtp ? 'selected' : ''}>non-ETP 主线</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">non-ETP D46 分流</label>
          <select id="tm-t-d46" class="form-select">
            <option value="" ${!d46Br ? 'selected' : ''}>未到分流点 / ETP不适用</option>
            <option value="das" ${d46Br === 'das' ? 'selected' : ''}>D46&lt;0.01%：CAT+达沙替尼</option>
            <option value="hht_a" ${d46Br === 'hht_a' ? 'selected' : ''}>D46≥0.01%：HHT A组 (1mg)</option>
            <option value="hht_b" ${d46Br === 'hht_b' ? 'selected' : ''}>D46≥0.01%：HHT B组 (2mg)</option>
          </select>
        </div>
      </div>
    `;
  } else {
    protoSpecificHTML = `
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
    `;
  }

  const bodyHTML = `
    <div id="tm-err" class="form-error" style="display:none"></div>
    <form id="tm-form" novalidate>
      <div class="form-group">
        <label class="form-label">入组日期<span class="req">*</span></label>
        <input id="tm-enroll" class="form-input" type="date" value="${esc(patient.enrollDate || '')}" required>
      </div>
      ${protoSpecificHTML}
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

    const next = clonePatient(patient);
    next.enrollDate = enrollDate;
    next.protocolOptions = { ...(next.protocolOptions || {}) };
    next.diagnosis = { ...(next.diagnosis || {}) };

    if (pid === LR_PROTOCOL_ID) {
      next.protocolOptions.lrDidSecondBlina = c.querySelector('#tm-lr-blina2').value === 'true';
      next.protocolOptions.lrMaint2Mode = c.querySelector('#tm-lr-m2mode').value === 'reduced' ? 'reduced' : 'standard';
      if (!next.protocolOptions.lrDidSecondBlina) {
        next.protocolOptions.lrOmitReind2 = false;
      }
    } else if (pid === TALL_PROTOCOL_ID) {
      const tSub = c.querySelector('#tm-t-sub').value;
      const d46 = c.querySelector('#tm-t-d46').value || null;
      next.protocolOptions.tSubtype = tSub;
      next.diagnosis.tSubtype = tSub === 'ETP' ? 'etp' : 'non_etp';
      next.protocolOptions.tNonEtpD46Branch = tSub === 'ETP' ? null : d46;
      if (tSub === 'ETP' || d46 === 'das' || !d46) {
        next.randomized = d46 ? false : null;
        next.arm = null;
      } else {
        next.randomized = true;
        next.arm = d46 === 'hht_a' ? 'A' : 'B';
      }
    } else {
      const rSel = c.querySelector('#tm-rand').value;
      const armSel = c.querySelector('#tm-arm').value;
      const randomized = rSel === 'true' ? true : (rSel === 'false' ? false : null);
      const arm = randomized === true && (armSel === 'A' || armSel === 'B') ? armSel : null;
      next.randomized = randomized;
      next.arm = arm;
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已更新入组与路径配置');
  };

  openSheet({
    title: '编辑入组与方案路径配置',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => c.querySelector('#tm-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); })
  });
}

// 3b. 低危 B-ALL → 中高危 B-ALL 方案升级专属弹窗（M4：严禁在非低危患者上触发）
export function openLrUpgradeModal(patient, ctx, triggerAlert = null) {
  if (!patient || patient.protocolId !== LR_PROTOCOL_ID) {
    showToast('仅低危 B-ALL 方案患者支持升级转入中高危方案');
    return;
  }
  const ihrProto = ctx.protocols?.[IHR_PROTOCOL_ID];
  const lrProto = ctx.protocols?.[LR_PROTOCOL_ID] || ctx.protocol;
  if (!ihrProto) {
    showToast('未加载中高危 B-ALL 方案配置');
    return;
  }

  const today = todayStr();
  const curEntry = deriveCurrentStageEntry(patient);
  const curStageName = lrProto?.stagesById?.[curEntry?.stageId]?.name || curEntry?.stageId || '当前低危阶段';

  // 根据当前所处低危阶段或触发的 MRD 自动推荐默认升级路径
  let initPathway = triggerAlert?.pathwayKey || 'd60';
  if (!triggerAlert) {
    if (curEntry?.stageId === 'lr_vdlp') initPathway = 'd19';
    else if (curEntry?.stageId === 'lr_cat') initPathway = 'd46';
    else if (curEntry?.stageId === 'lr_blina14_1') initPathway = 'd60';
    else initPathway = 'custom';
  }

  const PATHWAY_CONFIGS = {
    d19: {
      label: '路径 1：诱导中升级（D19 MRD ≥ 1% / 低危排除基因）',
      defaultReason: '诱导中 D19 MRD ≥ 1%（或检出低危排除融合基因），按方案 4.2.3 / 5.4 转入 I/HR-B-ALL 方案',
      defaultTarget: 'cat_ind',
      choices: ['cat_ind', 'minicvd', 'pvdl']
    },
    d46: {
      label: '路径 2：诱导末升级（D46 MRD ≥ 0.01%）',
      defaultReason: '诱导末 D46 MRD ≥ 0.01%，按方案 5.4 转入 I/HR-B-ALL 巩固治疗',
      defaultTarget: 'a_blina28',
      choices: ['a_blina28', 'b_blina14_1', 'cat_early']
    },
    d60: {
      label: '路径 3：Blina-14 后升级（D60 MRD ≥ 0.01% → 转 I/HR B 组）',
      defaultReason: 'D60（Blina-14 后）MRD ≥ 0.01%，按方案 5.4 转入 I/HR-2025 B 组（5 g/m²×3 HD-MTX + Blina-14）',
      defaultTarget: 'b_hdmtx1',
      choices: ['b_hdmtx1']
    },
    custom: {
      label: '路径 4：临床个体化指定衔接阶段',
      defaultReason: '临床评估需升级转入 CCCG-I/HR-B-ALL-2025 方案强化治疗',
      defaultTarget: 'b_hdmtx1',
      choices: ihrProto.stages.map((s) => s.id)
    }
  };

  const defaultDate = curEntry?.startDate && curEntry.startDate > today ? curEntry.startDate : today;
  const initReason = triggerAlert?.reasonText || PATHWAY_CONFIGS[initPathway].defaultReason;
  const initTarget = triggerAlert?.defaultTargetStageId || PATHWAY_CONFIGS[initPathway].defaultTarget;

  const bodyHTML = `
    <div id="upg-err" class="form-error" style="display:none"></div>
    <form id="upg-form" novalidate>
      <div class="lr-upgrade-banner" style="margin-bottom:10px">
        <div style="font-size:13px;font-weight:750;color:var(--amber);margin-bottom:3px">
          ${triggerAlert ? `⚠️ ${esc(triggerAlert.title)}` : `低危 B-ALL → 中高危 B-ALL 方案升级向导`}
        </div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.45">
          当前低危阶段：<strong>${esc(curStageName)}</strong>（开始于 ${esc(curEntry?.startDate || '—')}）。<br>
          升级后将自动闭合当前低危阶段、固化既有低危阶段档案快照（保留 100% 笔记、化验、MRD 与化疗矩阵），无缝切换至 <strong>CCCG-I/HR-B-ALL-2025</strong> 并生成新阶段化疗矩阵。
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">选择临床升级路径<span class="req">*</span></label>
        <select id="upg-pathway" class="form-select">
          ${Object.entries(PATHWAY_CONFIGS).map(([k, cfg]) => `
            <option value="${k}" ${initPathway === k ? 'selected' : ''}>${esc(cfg.label)}</option>
          `).join('')}
        </select>
      </div>

      <div class="form-group">
        <label class="form-label">衔接中高危 B-ALL 目标阶段<span class="req">*</span></label>
        <select id="upg-target-stage" class="form-select"></select>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">升级转入日期<span class="req">*</span></label>
          <input id="upg-date" class="form-input" type="date" min="${esc(curEntry?.startDate || '')}" value="${esc(defaultDate)}" required>
        </div>
        <div class="form-group">
          <label class="form-label">升级后危险度</label>
          <select id="upg-risk" class="form-select">
            <option value="IR" selected>中危 (IR)</option>
            <option value="HR">高危 (HR)</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">升级原因与临床依据<span class="req">*</span></label>
        <textarea id="upg-reason" class="form-textarea" rows="3" placeholder="如 D60（Blina-14 后）MRD = 0.04% ≥ 0.01%，按方案 5.4 转入 I/HR B 组" required>${esc(initReason)}</textarea>
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">确认升级转入中高危 B-ALL 方案</button>
    </form>
  `;

  let reasonTouched = false;

  const populateTargetOptions = (c, chosenTargetOverride = null) => {
    const pw = c.querySelector('#upg-pathway').value || 'd60';
    const cfg = PATHWAY_CONFIGS[pw] || PATHWAY_CONFIGS.custom;
    const targetSel = c.querySelector('#upg-target-stage');
    const desired = chosenTargetOverride || cfg.defaultTarget;
    targetSel.innerHTML = cfg.choices
      .map((sid) => {
        const st = ihrProto.stagesById[sid];
        if (!st) return '';
        let prefix = '';
        if (sid.startsWith('a_')) prefix = '[随机A组] ';
        else if (sid.startsWith('b_')) prefix = '[随机B组] ';
        else if (sid === 'minicvd' || sid === 'cat_early' || sid.startsWith('nr_')) prefix = '[非随机] ';
        return `<option value="${esc(sid)}" ${sid === desired ? 'selected' : ''}>${esc(prefix + st.name)}（${st.durationDays}天）</option>`;
      })
      .join('');

    const reasonEl = c.querySelector('#upg-reason');
    if (reasonEl && !reasonTouched && !triggerAlert) {
      reasonEl.value = cfg.defaultReason;
    }
  };

  const save = async (c) => {
    const err = c.querySelector('#upg-err');
    try {
      const targetStageId = c.querySelector('#upg-target-stage').value;
      const upgradeDate = c.querySelector('#upg-date').value;
      const riskGroup = c.querySelector('#upg-risk').value;
      const reason = c.querySelector('#upg-reason').value.trim();

      const upgraded = upgradeLrPatientToIhr(
        patient,
        {
          upgradeDate,
          reason,
          triggerMrdId: triggerAlert?.mrdRecord?.id || null,
          targetStageId,
          riskGroup
        },
        ctx.protocols,
        today
      );

      if (ctx.uiState) ctx.uiState.chemoSel = null;
      if (!(await ctx.savePatient(upgraded))) return;
      await ctx.setActiveProtocol?.(IHR_PROTOCOL_ID);
      closeOverlay();
      const targetName = ihrProto.stagesById[targetStageId]?.name || targetStageId;
      showToast(`已将 ${patient.initials} 升级转入中高危 B-ALL（${targetName}）`, 3200);
    } catch (e) {
      err.textContent = e.message || '方案升级失败';
      err.style.display = 'block';
    }
  };

  openSheet({
    title: '转入中高危 B-ALL 方案',
    bodyHTML,
    rightActionText: '确认升级',
    onRightAction: save,
    onMount: (c) => {
      populateTargetOptions(c, initTarget);
      c.querySelector('#upg-reason')?.addEventListener('input', () => { reasonTouched = true; });
      c.querySelector('#upg-pathway')?.addEventListener('change', () => populateTargetOptions(c));
      c.querySelector('#upg-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
    }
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

// 5. 推进至下一阶段（支持三方案全部决策规则：I/HR 随机与分组、低危可选第2次Blina14/再诱导2、T-ALL non-ETP D46 三分流）
export function openAdvanceStageModal(patient, ctx) {
  const protocol = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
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
  } else if (plan.mode === 'decision_choice') {
    decisionFieldsHTML = `
      <div class="form-group">
        <label class="form-label">${esc(plan.decisionTitle || '选择下一阶段路径')}<span class="req">*</span></label>
        ${plan.decisionHint ? `<div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;line-height:1.4">${esc(plan.decisionHint)}</div>` : ''}
        <select id="adv-choice-stage" class="form-select" required>
          ${(plan.choices || []).map((ch) => `
            <option value="${esc(ch.stageId)}" ${ch.stageId === plan.presetNextStageId ? 'selected' : ''}>${esc(ch.label)}</option>
          `).join('')}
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
        <strong>${esc(plan.currentStage.name)}已完成！</strong><br>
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
      let chosenNextStageId = null;

      if (plan.mode === 'decision_randomize') {
        const sel = c.querySelector('#adv-rand').value;
        if (sel !== 'yes' && sel !== 'no') {
          throw new Error('PVDL 推进时必须选择“随机入组”或“非随机分支”');
        }
        randomized = sel === 'yes';
        arm = randomized ? (c.querySelector('#adv-arm').value || null) : null;
      } else if (plan.mode === 'decision_arm') {
        arm = c.querySelector('#adv-arm-req').value;
      } else if (plan.mode === 'decision_choice') {
        chosenNextStageId = c.querySelector('#adv-choice-stage').value;
      }

      const updated = applyAdvanceStage(
        patient,
        { endDate, nextStartDate, randomized, arm, chosenNextStageId, archiveNow: true },
        protocol
      );
      if (ctx.uiState) ctx.uiState.chemoSel = null;
      if (!(await ctx.savePatient(updated))) return;
      closeOverlay();
      showToast(plan.mode === 'finish_maint2' ? '已完成疗程并结疗归档' : '已推进至下一阶段并生成执行矩阵');
    } catch (e) {
      errBox.textContent = e.message || '操作失败';
      errBox.style.display = 'block';
    }
  };

  openSheet({
    title: plan.mode === 'finish_maint2' ? '完成疗程并结疗归档' : '推进治疗阶段',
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

// 5b. 更改当前阶段与进度（支持全部三方案所有阶段及周次/周期换算）
export function openChangeStageModal(patient, ctx) {
  const today = todayStr();
  const protocol = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const pid = patient.protocolId || protocol?.id || IHR_PROTOCOL_ID;
  const stages = protocol?.stages || [];
  const curEntry = deriveCurrentStageEntry(patient)
    || sortStageHistory(patient.stageHistory || []).slice(-1)[0]
    || { stageId: stages[0]?.id || 'pvdl', startDate: today };

  const curBranchDefault = patient.randomized === false
    ? 'nonrandom'
    : (patient.arm === 'B' ? 'B' : 'A');

  const curTLineDefault = isTallEtpPatient(patient)
    ? 't_etp'
    : (patient.protocolOptions?.tNonEtpD46Branch === 'hht_a'
        ? 't_nonetp_hht_a'
        : (patient.protocolOptions?.tNonEtpD46Branch === 'hht_b' ? 't_nonetp_hht_b' : 't_nonetp_das'));

  const buildWeekOpts = (sid) => {
    const st = protocol?.stagesById?.[sid];
    if (!st) return '';
    if (Array.isArray(st.weeks) && st.weeks.length > 0) {
      return st.weeks.map((w) => `<option value="${esc(w.week)}">第 ${esc(w.week)} 周（${esc(w.title || `W${w.week}`)}）</option>`).join('');
    }
    if (Array.isArray(st.weekRange) && st.weekRange.length === 2) {
      const [wMin, wMax] = st.weekRange.map(Number);
      const out = [];
      for (let w = wMin; w <= wMax; w++) {
        const sc = (st.subCycles || []).find((c) => w >= Number(c.weekStart) && w <= Number(c.weekEnd));
        const tag = sc?.label || sc?.drugTag || sc?.drug || `W${w}`;
        out.push(`<option value="${w}">第 ${w} 周（${esc(tag)}）</option>`);
      }
      return out.join('');
    }
    return '';
  };

  const buildCycleOpts = (sid) => {
    const st = protocol?.stagesById?.[sid];
    if (!st?.cycleConfig) return '';
    const eff = getEffectiveCycleConfig(st, patient);
    return Array.from({ length: eff.totalCycles }, (_, i) => i + 1)
      .map((n) => {
        let extra = '';
        if (sid === 'maint2' && n === 8) extra = '（42天·无IV）';
        else if (sid === 't_maint2') extra = n <= 5 ? '（8周·含IV）' : '（7周·纯口服）';
        else if (eff.isReducedLrMaint2) extra = '（减强模式）';
        return `<option value="${n}">第 ${n} / ${eff.totalCycles} 周期${extra}</option>`;
      })
      .join('');
  };

  const bodyHTML = `
    <div id="cs-err" class="form-error" style="display:none"></div>
    <form id="cs-form" novalidate>
      <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;line-height:1.4">
        用于<strong>直接更正</strong>当前所处阶段、所属分支或具体周次/周期（不会把原阶段记为已完成历史；正常进入下一程请用「推进至下一阶段」）。
      </div>

      <div class="form-group">
        <label class="form-label">目标治疗阶段（${esc(protocol?.shortName || '')} · 共 ${stages.length} 阶段）<span class="req">*</span></label>
        <select id="cs-stage" class="form-select">
          ${stages.map((s) => `<option value="${esc(s.id)}" ${s.id === curEntry.stageId ? 'selected' : ''}>${esc(s.name)}（标准 ${s.durationDays}d）</option>`).join('')}
        </select>
      </div>

      <div class="form-group" id="cs-shared-wrap" style="display:none">
        <label class="form-label">前序所属分支路线<span class="req">*</span></label>
        <select id="cs-shared-branch" class="form-select">
          <option value="A" ${curBranchDefault === 'A' ? 'selected' : ''}>随机 A 组（Blina28 + HD-MTX×3）</option>
          <option value="B" ${curBranchDefault === 'B' ? 'selected' : ''}>随机 B 组（Blina14 + HD-MTX×3 + Blina14）</option>
          <option value="nonrandom" ${curBranchDefault === 'nonrandom' ? 'selected' : ''}>非随机分支（mini-CVD+VEN + CAT + HD-MTX×4）</option>
        </select>
      </div>

      <div class="form-group" id="cs-tline-wrap" style="display:none">
        <label class="form-label">T-ALL 所属主线与支线<span class="req">*</span></label>
        <select id="cs-tline" class="form-select">
          <option value="t_etp" ${curTLineDefault === 't_etp' ? 'selected' : ''}>ETP / near-ETP 主线（无达沙替尼）</option>
          <option value="t_nonetp_das" ${curTLineDefault === 't_nonetp_das' ? 'selected' : ''}>non-ETP · D46&lt;0.01%（联用达沙替尼）</option>
          <option value="t_nonetp_hht_a" ${curTLineDefault === 't_nonetp_hht_a' ? 'selected' : ''}>non-ETP · HHT 随机 A 组 (1 mg/m²)</option>
          <option value="t_nonetp_hht_b" ${curTLineDefault === 't_nonetp_hht_b' ? 'selected' : ''}>non-ETP · HHT 随机 B 组 (2 mg/m²)</option>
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
    const st = protocol?.stagesById?.[sid];
    const sharedWrap = c.querySelector('#cs-shared-wrap');
    const tlineWrap = c.querySelector('#cs-tline-wrap');
    const catWrap = c.querySelector('#cs-cat-wrap');
    const weekWrap = c.querySelector('#cs-week-wrap');
    const weekSel = c.querySelector('#cs-week');
    const cycleWrap = c.querySelector('#cs-cycle-wrap');
    const cycleSel = c.querySelector('#cs-cycle');
    const dateLbl = c.querySelector('#cs-date-label');

    sharedWrap.style.display = pid === IHR_PROTOCOL_ID && ['interim', 'reind', 'maint1', 'maint2'].includes(sid) ? '' : 'none';
    const showTLine = pid === TALL_PROTOCOL_ID && (
      sid === 't_maint1' || sid === 't_maint2' ||
      sid.startsWith('t_nonetp_hdmtx') || sid === 't_nonetp_interim' || sid === 't_nonetp_reind'
    );
    tlineWrap.style.display = showTLine ? '' : 'none';
    catWrap.style.display = pid === IHR_PROTOCOL_ID && sid === 'cat_ind' ? '' : 'none';

    const hasWeeks = Boolean(st && Array.isArray(st.weekRange) && st.weekRange.length === 2);
    const hasCycles = Boolean(st && st.cycleConfig);

    if (hasWeeks) {
      weekWrap.style.display = '';
      cycleWrap.style.display = 'none';
      if (weekSel.dataset.forStage !== sid) {
        weekSel.innerHTML = buildWeekOpts(sid);
        weekSel.dataset.forStage = sid;
      }
      dateLbl.innerHTML = `所选周（W${weekSel.value}）开始日期<span class="req">*</span>`;
    } else if (hasCycles) {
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
      const st = protocol?.stagesById?.[stageId];
      const inputDate = c.querySelector('#cs-date').value;
      const sharedBranch = c.querySelector('#cs-shared-branch').value;
      const tLine = c.querySelector('#cs-tline')?.value || null;
      const catArm = c.querySelector('#cs-cat-arm').value || null;
      const hasWeeks = Boolean(st && Array.isArray(st.weekRange) && st.weekRange.length === 2);
      const hasCycles = Boolean(st && st.cycleConfig);
      const weekNum = hasWeeks ? Number(c.querySelector('#cs-week').value) : null;
      const cycleIndex = hasCycles ? Number(c.querySelector('#cs-cycle').value) : null;

      const updated = changeCurrentStage(
        patient,
        {
          stageId,
          inputDate,
          weekNum,
          cycleIndex,
          sharedBranch,
          tLine,
          catArm,
          pvdlClearBranch: stageId === 'pvdl',
          rebuildChemoPlan: true
        },
        protocol,
        today
      );
      if (ctx.uiState) ctx.uiState.chemoSel = null;
      if (!(await ctx.savePatient(updated))) return;
      closeOverlay();
      const stName = protocol?.stagesById?.[stageId]?.name || stageId;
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

// 5c. 按日阶段笔记 新增/编辑
export function openStageNoteModal(patient, historyIdx, noteId, ctx) {
  const sortedSh = sortStageHistory(patient.stageHistory || []);
  const targetSh = sortedSh[historyIdx];
  if (!targetSh) return;

  const existing = noteId ? (targetSh.stageNotes || []).find((n) => n.id === noteId) : null;
  const stMeta = resolveStageMeta(targetSh.stageId, targetSh.protocolId, patient, getProtoMapOrSingle(ctx), targetSh.stageName);
  const stName = stMeta?.name || targetSh.stageId;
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

// 5d. 本阶段评估点「录入结果 / 修改结果」闭环（支持低危升级实时提示与三方案 MRD 提示）
export function openEvalResultModal(patient, stageEntry, evalItem, ctx) {
  if (!patient || !stageEntry || !evalItem) return;
  const today = todayStr();
  const protocol = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const stageId = stageEntry.stageId;
  const stageDef = protocol?.stagesById?.[stageId] || null;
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
        <strong>⚠ 鞘注强化提示：</strong>CNS2、CNS3 或 TLP+（损伤性腰穿伴幼稚细胞）患儿，须在诱导期增加三联鞘注频次直至脑脊液连续两次阴性！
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
      const pid = patient.protocolId || IHR_PROTOCOL_ID;
      const msg = (mfcStr && checkProtocolMrdClinicalAlert(pid, ctxKey, mfcStr))
        || (ngsStr && checkProtocolMrdClinicalAlert(pid, ctxKey, ngsStr))
        || null;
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

// 5e. 已完成阶段（含跨方案低危升级前历史阶段）完整打包档案查阅弹窗
export function openStageArchiveModal(patient, historyIdx, ctx) {
  const snapshot = buildStageArchiveSnapshot(patient, getProtoMapOrSingle(ctx), historyIdx, todayStr());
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

  const protoTagHTML = snapshot.protocolShortName
    ? `<span class="badge badge-outpatient" style="margin-left:6px">${esc(snapshot.protocolShortName)}</span>`
    : '';

  const bodyHTML = `
    <div style="background:var(--accent-soft);border-radius:10px;padding:10px 12px;margin-bottom:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="font-size:15px;font-weight:750;color:var(--accent)">${esc(snapshot.stageName)}${protoTagHTML}</div>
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

// 6. MRD 记录 新增/编辑（v5.0 C4：按患者所属方案提供 mrdTimepoints 一键快捷时点胶囊 + 自由输入 + 三方案临床实时预警）
export function openMrdModal(patient, recId, ctx) {
  const protocol = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const pid = patient.protocolId || protocol?.id || IHR_PROTOCOL_ID;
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
  const displayTp = evalIdToReadableName(rec.timepoint, getProtoMapOrSingle(ctx), patient);
  const parsedInit = parseMrdNumeric(rec.value);

  const tpChips = Array.isArray(protocol?.mrdTimepoints) && protocol.mrdTimepoints.length > 0
    ? protocol.mrdTimepoints
    : (DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL[pid] || DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL[IHR_PROTOCOL_ID]);

  const evalOpts = [];
  for (const st of protocol?.stages || []) {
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
            <button type="button" class="quick-chip ${(rec.method || 'MFC') === k ? 'active' : ''}" data-mrd-method="${esc(k)}">${esc(meta.label || meta)}</button>
          `).join('')}
        </div>
        <input type="hidden" id="mrd-method-val" value="${esc(rec.method || 'MFC')}">
      </div>

      <div class="form-group">
        <label class="form-label">评估时点（点选本方案常用时点或自定义输入）</label>
        <div class="quick-opt-chips" id="mrd-tp-chips">
          ${tpChips.map((tp) => `
            <button type="button" class="quick-chip ${displayTp === tp ? 'active' : ''}" data-mrd-tp-chip="${esc(tp)}">${esc(tp)}</button>
          `).join('')}
        </div>
        <input id="mrd-tp" class="form-input" type="text" list="mrd-tp-list" placeholder="如 D19 / D46 / D60 / 再诱导前" value="${esc(displayTp)}">
        <datalist id="mrd-tp-list">${evalOpts.join('')}</datalist>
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
          <label class="form-label">备注</label>
          <input id="mrd-note" class="form-input" type="text" placeholder="选填实验室说明" value="${esc(rec.note || '')}">
        </div>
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
    const tpId = readableNameToEvalIdIfUnique(tpRaw, protocol, 'MRD');
    const curSid = deriveCurrentStageEntry(patient)?.stageId || '';
    const msg = parsed ? checkProtocolMrdClinicalAlert(pid, `${tpId} ${tpRaw} ${curSid}`, parsed) : null;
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
    const timepoint = readableNameToEvalIdIfUnique(rawTp, protocol, 'MRD');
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
    showToast(`已保存 ${MRD_METHOD_SHORT[method] || method} MRD（${rawTp ? `${rawTp} ` : ''}${parsed.value}）`);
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

      const tpInp = c.querySelector('#mrd-tp');
      c.querySelectorAll('[data-mrd-tp-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tpVal = btn.getAttribute('data-mrd-tp-chip');
          if (tpInp) tpInp.value = tpVal;
          c.querySelectorAll('[data-mrd-tp-chip]').forEach((b) => b.classList.toggle('active', b === btn));
          refreshAlert(c);
        });
      });
      tpInp?.addEventListener('input', () => {
        const curV = tpInp.value.trim();
        c.querySelectorAll('[data-mrd-tp-chip]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-mrd-tp-chip') === curV);
        });
        refreshAlert(c);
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

      refreshAlert(c);
      c.querySelector('#mrd-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 7. 骨髓评估 新增/编辑
export function openBmModal(patient, recId, ctx) {
  const protocol = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const existing = (patient.bmAssessments || []).find((m) => m.id === recId);
  const rec = existing || { date: todayStr(), timepoint: '', result: 'M1', evalResultId: null, note: '' };
  const displayTp = evalIdToReadableName(rec.timepoint, getProtoMapOrSingle(ctx), patient);

  const bmEvalOpts = [];
  for (const st of protocol?.stages || []) {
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
    const timepoint = readableNameToEvalIdIfUnique(rawTp, protocol, 'BM');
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

// 8. 化验记录 新增/编辑（v5.0 L1：17 项标准指标分 4 组 + 自定义化验项 customItems 增删改）
export function openLabModal(patient, recId, ctx, presetStageId = null) {
  const existing = (patient.labs || []).find((l) => l.id === recId);
  const sortedSh = sortStageHistory(patient.stageHistory || []);
  const curOpen = deriveCurrentStageEntry(patient);
  const patientProto = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const fallbackSid = patientProto?.stages?.[0]?.id || 'pvdl';
  const defaultStageId = existing?.stageId || presetStageId || curOpen?.stageId || sortedSh[sortedSh.length - 1]?.stageId || fallbackSid;
  const rec = existing || { date: todayStr(), stageId: defaultStageId, customItems: [], note: '' };

  let customRows = Array.isArray(rec.customItems)
    ? rec.customItems.map((ci) => ({ ...ci }))
    : [];

  const stageOptsHTML = buildPatientStageSelectOptionsHTML(patient, ctx, rec.stageId);

  const groupedFieldsHTML = LAB_GROUPS.map((grp) => {
    const grpFields = LAB_FIELDS.filter((f) => f.group === grp.id);
    const hasVal = grpFields.some((f) => rec[f.key] !== null && rec[f.key] !== undefined && rec[f.key] !== '');
    const isOpen = Boolean(grp.defaultOpen || hasVal);
    return `
      <details class="lab-form-section" ${isOpen ? 'open' : ''}>
        <summary class="lab-form-sec-title" style="cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between">
          <span>${esc(grp.label || grp.title)}</span>
          <span style="font-size:11px;font-weight:500;color:var(--text-tertiary)">${grp.defaultOpen ? '常用' : '点击展开/收起'}</span>
        </summary>
        <div class="form-row-2" style="margin-top:6px">
          ${grpFields.map((f) => `
            <div class="form-group" style="margin-bottom:8px">
              <label class="form-label" style="font-size:11.5px" for="lab-${f.key}">${esc(f.label)} <span style="font-weight:400;color:var(--text-tertiary)">(${esc(f.unit)})</span></label>
              <input id="lab-${f.key}" class="form-input" style="padding:7px 9px" type="number" step="${f.step}" inputmode="decimal" placeholder="${esc(f.placeholder)}" value="${rec[f.key] !== null && rec[f.key] !== undefined ? esc(rec[f.key]) : ''}">
            </div>
          `).join('')}
        </div>
      </details>
    `;
  }).join('');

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

      ${groupedFieldsHTML}

      <div class="lab-form-section">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
          <span class="lab-form-sec-title" style="margin-bottom:0">自定义扩展指标（如 LDH、PT-INR、铁蛋白、淀粉酶）</span>
          <button type="button" class="btn btn-soft btn-xs" id="lab-add-custom-btn">+ 添加自定义项</button>
        </div>
        <div id="lab-custom-list" style="display:flex;flex-direction:column;gap:6px"></div>
      </div>

      <div class="form-group">
        <label class="form-label">化验备注</label>
        <input id="lab-note" class="form-input" type="text" placeholder="如 骨髓抑制期、输板后复查" value="${esc(rec.note || '')}">
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存化验记录</button>
    </form>
  `;

  const syncCustomInputsToArr = (c) => {
    const rows = c.querySelectorAll('[data-ci-row]');
    if (rows.length === 0 && customRows.length === 0) return;
    const nextArr = [];
    rows.forEach((rowEl) => {
      nextArr.push({
        name: rowEl.querySelector('[data-ci-name]')?.value.trim() || '',
        value: rowEl.querySelector('[data-ci-val]')?.value.trim() || '',
        unit: rowEl.querySelector('[data-ci-unit]')?.value.trim() || '',
        flag: rowEl.querySelector('[data-ci-flag]')?.value || 'N'
      });
    });
    customRows = nextArr;
  };

  const renderCustomRows = (c) => {
    const listEl = c.querySelector('#lab-custom-list');
    if (!listEl) return;
    if (customRows.length === 0) {
      listEl.innerHTML = `<div style="font-size:12px;color:var(--text-tertiary)">暂无自定义项，可点右上角「+ 添加自定义项」或使用「智能导入」自动提取。</div>`;
      return;
    }
    listEl.innerHTML = customRows.map((ci, idx) => `
      <div class="custom-lab-edit-row" data-ci-row="${idx}">
        <input type="text" class="form-input" data-ci-name placeholder="项目名(如 LDH)" value="${esc(ci.name || '')}" style="flex:1.4;padding:6px 8px">
        <input type="text" class="form-input" data-ci-val placeholder="结果" value="${esc(ci.value ?? '')}" style="flex:1;padding:6px 8px">
        <input type="text" class="form-input" data-ci-unit placeholder="单位" value="${esc(ci.unit || '')}" style="flex:0.9;padding:6px 8px">
        <select class="form-select" data-ci-flag style="flex:0.75;padding:6px 4px">
          <option value="N" ${(!ci.flag || ci.flag === 'N') ? 'selected' : ''}>正常</option>
          <option value="↑" ${ci.flag === '↑' ? 'selected' : ''}>↑偏高</option>
          <option value="↓" ${ci.flag === '↓' ? 'selected' : ''}>↓偏低</option>
        </select>
        <button type="button" class="btn btn-danger btn-xs" data-ci-del="${idx}" style="padding:6px 8px">×</button>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-ci-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncCustomInputsToArr(c);
        const delIdx = Number(btn.getAttribute('data-ci-del'));
        customRows.splice(delIdx, 1);
        renderCustomRows(c);
      });
    });
  };

  const save = async (c) => {
    const date = c.querySelector('#lab-date').value;
    const stageId = c.querySelector('#lab-stage').value || inferStageIdForDate(patient.stageHistory, date, fallbackSid);
    if (!parseYMD(date)) {
      const err = c.querySelector('#lab-err');
      err.textContent = '请选择有效的化验日期';
      err.style.display = 'block';
      return;
    }
    syncCustomInputsToArr(c);
    const cleanedCustom = customRows.filter((ci) => ci.name && ci.value !== '');

    const item = { id: existing?.id || genId('lab'), date, stageId };
    for (const f of LAB_FIELDS) {
      const raw = c.querySelector(`#lab-${f.key}`)?.value.trim() ?? '';
      const num = raw === '' ? null : Number(raw);
      item[f.key] = num !== null && Number.isFinite(num) ? num : null;
    }
    item.customItems = cleanedCustom;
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
    title: existing ? '编辑化验记录（17项+自定义）' : '新增化验记录（17项+自定义）',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      renderCustomRows(c);
      c.querySelector('#lab-add-custom-btn')?.addEventListener('click', () => {
        syncCustomInputsToArr(c);
        customRows.push({ name: '', value: '', unit: '', flag: 'N' });
        renderCustomRows(c);
      });

      const dateInp = c.querySelector('#lab-date');
      const stageSel = c.querySelector('#lab-stage');
      let stageTouched = Boolean(existing || presetStageId);
      stageSel?.addEventListener('change', () => { stageTouched = true; });
      dateInp?.addEventListener('change', () => {
        if (!stageTouched && parseYMD(dateInp.value) && stageSel) {
          stageSel.value = inferStageIdForDate(patient.stageHistory, dateInp.value, fallbackSid);
        }
      });
      c.querySelector('#lab-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 8b. 离线智能化验导入弹窗（v5.0 L2：支持医院6列截屏实况文本 OCR + 临床简写 + 血小板比积 PCT 安全拦截 + 当日多单合并/新建）
const SAMPLE_OCR_DEMO_TEXT = [
  '白细胞计数 WBC 2.76 ×10~9/L ↓ 4.30-11.30',
  '中性粒细胞绝对值 NEU 1.48 ×10~9/L ↓ 1.60-7.80',
  '血红蛋白测定 HGB 116 g/L N 118-156',
  '血小板计数 PLT 273 ×10~9/L N 167-453',
  '血小板比积测定 PCT 2.60 mL/L N 1.60-3.50',
  '丙氨酸氨基转移酶 ALT 38 U/L N 7-30',
  '总胆红素 TBIL 11.2 μmol/L N 3.4-17.1',
  'C反应蛋白 CRP 14.6 mg/L ↑ 0-8',
  '国际标准比率 PT-INR 1.14 N 0.82-1.15',
  '纤维蛋白原含量 FIB 2.09 g/L N 2.00-4.00',
  '乳酸脱氢酶 LDH 231 U/L N 120-250'
].join('\n');

export function openSmartLabImportModal(patient, ctx, presetStageId = null) {
  const sortedSh = sortStageHistory(patient.stageHistory || []);
  const curOpen = deriveCurrentStageEntry(patient);
  const patientProto = getPatientProtocol(patient, getProtoMapOrSingle(ctx));
  const fallbackSid = patientProto?.stages?.[0]?.id || 'pvdl';
  const defaultStageId = presetStageId || curOpen?.stageId || sortedSh[sortedSh.length - 1]?.stageId || fallbackSid;
  const today = todayStr();
  const stageOptsHTML = buildPatientStageSelectOptionsHTML(patient, ctx, defaultStageId);

  let currentParsed = { date: null, fields: {}, customItems: [], warnings: [], unmatchedCount: 0 };
  let saveMode = 'merge'; // 'merge' | 'new'
  let saveModeTouched = false;
  let dateTouched = false;

  const bodyHTML = `
    <div id="sl-err" class="form-error" style="display:none"></div>
    <form id="sl-form" novalidate>
      <details class="iphone-ocr-tip">
        <summary>📱 iPhone 化验单截屏一键提取技巧（100% 离线）</summary>
        <div class="iphone-ocr-tip-body">
          1. <strong>相册实况文本</strong>：医院 App 截屏血常规/生化/凝血报告 → 在截图预览或相册长按文字点「全选 → 拷贝」→ 回到此处点「粘贴识别」；多张单子可分次导入并自动合并到同一天！<br>
          2. <strong>iOS 快捷指令</strong>：新建快捷指令「截屏 → 从图像中提取文本 → 拷贝至剪贴板 → 打开 URL」，绑定轻点背面即可 2 秒完成提取。<br>
          3. <strong>查房手写简写</strong>：也支持直接输入 <code>WBC 3.2 ANC 0.42 Hb 95 PLT 48 CRP 18.5 降钙素原 0.35 K 3.6</code>。
        </div>
      </details>

      <div class="form-group" style="margin-top:8px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;flex-wrap:wrap">
          <label class="form-label" style="margin-bottom:0" for="sl-raw">粘贴化验单实况文本或输入简写<span class="req">*</span></label>
          <div style="display:flex;gap:5px">
            <button type="button" class="btn btn-soft btn-xs" id="sl-paste-btn">📋 剪贴板粘贴</button>
            <button type="button" class="btn btn-secondary btn-xs" id="sl-demo-btn">示例</button>
            <button type="button" class="btn btn-secondary btn-xs" id="sl-clear-btn">清空</button>
          </div>
        </div>
        <textarea id="sl-raw" class="form-textarea" rows="4" placeholder="粘贴医院报告 OCR 文本（支持跨行折行表格）或输入如：WBC 2.76 ANC 1.48 Hb 116 PLT 273 ALT 42 CRP 18.5 K 3.8 Fib 2.09"></textarea>
      </div>

      <div id="sl-warnings" style="display:none;margin-bottom:10px"></div>

      <div id="sl-preview-wrap" class="smart-lab-box" style="margin-bottom:10px">
        <div style="font-size:12.5px;color:var(--text-tertiary);text-align:center;padding:8px 0">
          粘贴或输入文本后，此处将实时列出识别到的标准指标与扩展指标供核对修改
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">化验日期<span class="req">*</span></label>
          <input id="sl-date" class="form-input" type="date" value="${esc(today)}" required>
        </div>
        <div class="form-group">
          <label class="form-label">归属治疗阶段</label>
          <select id="sl-stage" class="form-select">${stageOptsHTML}</select>
        </div>
      </div>

      <div class="form-group" id="sl-merge-wrap">
        <label class="form-label">同日多张化验单保存方式</label>
        <div class="segmented-control" style="grid-template-columns: 1.35fr 1fr;margin-bottom:4px">
          <button type="button" class="seg-btn active" data-sl-mode="merge">合并到当日已有（保留未覆盖项）</button>
          <button type="button" class="seg-btn" data-sl-mode="new">新建一条记录</button>
        </div>
        <div class="form-hint" id="sl-merge-hint"></div>
      </div>

      <div class="form-group">
        <label class="form-label">化验备注（选填）</label>
        <input id="sl-note" class="form-input" type="text" placeholder="如 实况文本导入、血常规+生化+凝血">
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">确认导入化验数据</button>
    </form>
  `;

  const findLastSameDayLabIndex = (labsArr, dateStr) => {
    if (!Array.isArray(labsArr) || !dateStr) return -1;
    for (let idx = labsArr.length - 1; idx >= 0; idx--) {
      if (labsArr[idx] && labsArr[idx].date === dateStr) return idx;
    }
    return -1;
  };

  const findSameDayLab = (dateStr) => {
    const idx = findLastSameDayLabIndex(patient.labs, dateStr);
    return idx !== -1 ? patient.labs[idx] : null;
  };

  const updateMergeModeUI = (c) => {
    const dVal = c.querySelector('#sl-date')?.value || today;
    const sameDay = findSameDayLab(dVal);
    if (!saveModeTouched) {
      saveMode = sameDay ? 'merge' : 'new';
    }
    c.querySelectorAll('[data-sl-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-sl-mode') === saveMode);
    });
    const hintEl = c.querySelector('#sl-merge-hint');
    if (hintEl) {
      if (sameDay) {
        const existStdLabels = LAB_FIELDS
          .filter((f) => sameDay[f.key] !== null && sameDay[f.key] !== undefined && sameDay[f.key] !== '')
          .map((f) => f.label || f.key.toUpperCase());
        const existCustomLabels = (sameDay.customItems || [])
          .map((ci) => String(ci?.name || '').trim())
          .filter(Boolean);
        const existAll = [...existStdLabels, ...existCustomLabels];
        const summaryStr = existAll.length > 0
          ? `${existAll.slice(0, 6).join('、')}${existAll.length > 6 ? ` 等${existAll.length}项` : ''}`
          : '既有记录';
        hintEl.textContent = saveMode === 'merge'
          ? `检测到 ${dVal} 已有记录（含 ${summaryStr}）：将仅更新本次识别到的指标，完整保留原有未覆盖项。`
          : `检测到 ${dVal} 已有记录（含 ${summaryStr}）：将在同一日期下额外新建一条独立化验记录。`;
      } else {
        hintEl.textContent = `${dVal} 当日暂无已有记录，将直接创建该日化验记录。`;
      }
    }
  };

  const renderPreview = (c) => {
    const raw = c.querySelector('#sl-raw')?.value || '';
    currentParsed = parseLabText(raw);
    const parsedFields = currentParsed?.fields || currentParsed?.standard || {};
    const detectedDate = currentParsed?.date || currentParsed?.detectedDate || null;

    if (detectedDate && !dateTouched) {
      const dateInp = c.querySelector('#sl-date');
      if (dateInp && parseYMD(detectedDate)) {
        dateInp.value = detectedDate;
        const stageSel = c.querySelector('#sl-stage');
        if (stageSel) stageSel.value = inferStageIdForDate(patient.stageHistory, detectedDate, fallbackSid);
      }
    }
    updateMergeModeUI(c);

    const warnBox = c.querySelector('#sl-warnings');
    if (warnBox) {
      const warnList = (currentParsed?.warnings || [])
        .map((w) => (typeof w === 'string' ? w : (w?.message || '')))
        .filter(Boolean);
      if (warnList.length > 0) {
        warnBox.style.display = 'block';
        warnBox.innerHTML = warnList.map((msg) => `
          <div class="precaution-item prec-warn" style="margin-bottom:5px;font-size:12px">
            <strong>🛡 智能安全消歧拦截：</strong>${esc(msg)}
          </div>
        `).join('');
      } else {
        warnBox.style.display = 'none';
        warnBox.innerHTML = '';
      }
    }

    const prevWrap = c.querySelector('#sl-preview-wrap');
    if (!prevWrap) return;

    const stdEntries = LAB_FIELDS.filter((f) => parsedFields[f.key] !== undefined && parsedFields[f.key] !== null);
    const customEntries = Array.isArray(currentParsed?.customItems) ? currentParsed.customItems : [];

    if (stdEntries.length === 0 && customEntries.length === 0) {
      prevWrap.innerHTML = `
        <div style="font-size:12.5px;color:var(--text-tertiary);text-align:center;padding:8px 0">
          ${raw.trim() ? '暂未匹配到可识别的化验数值，请检查格式或点击上方「示例」查看支持格式' : '粘贴或输入文本后，此处将实时列出识别到的标准指标与扩展指标供核对修改'}
        </div>
      `;
      return;
    }

    const stdHTML = stdEntries.length > 0 ? `
      <div style="font-size:12px;font-weight:700;color:var(--accent);margin-bottom:6px">
        ✓ 已识别标准临床指标（${stdEntries.length} 项，可直接微调或取消勾选）
      </div>
      <div class="smart-std-grid">
        ${stdEntries.map((f) => {
          const val = parsedFields[f.key];
          const chk = checkLabAbnormal(f.key, val);
          const badgeCls = chk.level === 'critical' ? 'is-crit' : (chk.level === 'warn' ? 'is-warn' : '');
          return `
            <div class="smart-std-item ${badgeCls}">
              <label style="display:flex;align-items:center;gap:5px;font-size:11.5px;font-weight:650;margin-bottom:3px">
                <input type="checkbox" data-sl-std-chk="${esc(f.key)}" checked style="accent-color:var(--accent)">
                <span>${esc(f.label)}</span>
              </label>
              <div style="display:flex;align-items:center;gap:4px">
                <input type="number" step="any" inputmode="decimal" class="form-input" data-sl-std-val="${esc(f.key)}" value="${esc(val)}" style="padding:5px 7px;font-size:16px">
                <span style="font-size:11px;color:var(--text-tertiary);white-space:nowrap">${esc(f.unit)}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    const customHTML = customEntries.length > 0 ? `
      <div style="font-size:12px;font-weight:700;color:var(--text-secondary);margin:${stdEntries.length > 0 ? '10px' : '0'} 0 6px">
        + 自动归入自定义扩展项（${customEntries.length} 项，勾选保存）
      </div>
      <div style="display:flex;flex-direction:column;gap:5px">
        ${customEntries.map((ci, idx) => `
          <div class="smart-custom-item">
            <input type="checkbox" data-sl-ci-chk="${idx}" ${ci.selected === false ? '' : 'checked'} style="accent-color:var(--accent)">
            <input type="text" class="form-input" data-sl-ci-name="${idx}" value="${esc(ci.name)}" style="flex:1.5;padding:5px 7px;font-size:16px">
            <input type="text" class="form-input" data-sl-ci-val="${idx}" value="${esc(ci.value)}" style="flex:0.9;padding:5px 7px;font-size:16px">
            <span style="font-size:11.5px;color:var(--text-tertiary);min-width:34px">${esc(ci.unit || '')}${ci.flag && ci.flag !== 'N' ? ` ${esc(ci.flag)}` : ''}</span>
          </div>
        `).join('')}
      </div>
    ` : '';

    prevWrap.innerHTML = stdHTML + customHTML;
  };

  const save = async (c) => {
    const err = c.querySelector('#sl-err');
    const date = c.querySelector('#sl-date').value;
    const stageId = c.querySelector('#sl-stage').value || inferStageIdForDate(patient.stageHistory, date, fallbackSid);
    const note = c.querySelector('#sl-note').value.trim();

    if (!parseYMD(date)) {
      err.textContent = '请选择有效的化验日期';
      err.style.display = 'block';
      return;
    }

    const pickedStd = {};
    let pickedCount = 0;
    c.querySelectorAll('[data-sl-std-chk]').forEach((chk) => {
      if (!chk.checked) return;
      const key = chk.getAttribute('data-sl-std-chk');
      const valRaw = c.querySelector(`[data-sl-std-val="${key}"]`)?.value.trim() ?? '';
      const num = valRaw === '' ? null : Number(valRaw);
      if (num !== null && Number.isFinite(num)) {
        pickedStd[key] = num;
        pickedCount += 1;
      }
    });

    const pickedCustom = [];
    const customSource = Array.isArray(currentParsed?.customItems) ? currentParsed.customItems : [];
    c.querySelectorAll('[data-sl-ci-chk]').forEach((chk) => {
      if (!chk.checked) return;
      const idx = Number(chk.getAttribute('data-sl-ci-chk'));
      const orig = customSource[idx] || {};
      const name = c.querySelector(`[data-sl-ci-name="${idx}"]`)?.value.trim() || orig.name || '';
      const value = c.querySelector(`[data-sl-ci-val="${idx}"]`)?.value.trim() || orig.value || '';
      if (name && value !== '') {
        pickedCustom.push({
          name,
          value: String(value),
          unit: orig.unit || '',
          flag: orig.flag && orig.flag !== 'N' ? orig.flag : ''
        });
        pickedCount += 1;
      }
    });

    if (pickedCount === 0) {
      err.textContent = '未勾选任何有效化验指标，请先粘贴报告文本并核对预览项';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    next.labs = Array.isArray(next.labs) ? next.labs : [];

    const existingSameDayIdx = saveMode === 'merge'
      ? findLastSameDayLabIndex(next.labs, date)
      : -1;

    if (existingSameDayIdx !== -1) {
      const target = { ...next.labs[existingSameDayIdx] };
      target.stageId = stageId || target.stageId;
      for (const f of LAB_FIELDS) {
        if (pickedStd[f.key] !== undefined) {
          target[f.key] = pickedStd[f.key];
        } else if (target[f.key] === undefined) {
          target[f.key] = null;
        }
      }
      const mergedCustom = Array.isArray(target.customItems) ? [...target.customItems] : [];
      for (const ci of pickedCustom) {
        const hitIdx = mergedCustom.findIndex((x) => x && x.name === ci.name);
        if (hitIdx !== -1) mergedCustom[hitIdx] = ci;
        else mergedCustom.push(ci);
      }
      target.customItems = mergedCustom;
      if (note) {
        target.note = target.note ? `${target.note}；${note}` : note;
      }
      next.labs[existingSameDayIdx] = target;
      next.updatedAt = nowISO();
      if (!(await ctx.savePatient(next))) return;
      closeOverlay();
      showToast(`已将 ${pickedCount} 项指标无损合并至 ${date} 化验记录`);
    } else {
      const newLab = {
        id: genId('lab'),
        date,
        stageId,
        customItems: pickedCustom,
        note
      };
      for (const f of LAB_FIELDS) {
        newLab[f.key] = pickedStd[f.key] !== undefined ? pickedStd[f.key] : null;
      }
      next.labs.push(newLab);
      next.updatedAt = nowISO();
      if (!(await ctx.savePatient(next))) return;
      closeOverlay();
      showToast(`已智能导入 ${pickedCount} 项化验指标（${date}）`);
    }
  };

  openSheet({
    title: '✨ 智能导入化验（离线识别）',
    bodyHTML,
    rightActionText: '导入',
    onRightAction: save,
    onMount: (c) => {
      const rawInp = c.querySelector('#sl-raw');
      const dateInp = c.querySelector('#sl-date');
      const stageSel = c.querySelector('#sl-stage');

      updateMergeModeUI(c);

      rawInp?.addEventListener('input', () => renderPreview(c));

      c.querySelector('#sl-paste-btn')?.addEventListener('click', async () => {
        try {
          if (navigator.clipboard?.readText) {
            const clip = await navigator.clipboard.readText();
            if (clip && rawInp) {
              rawInp.value = clip;
              renderPreview(c);
              return;
            }
          }
          rawInp?.focus();
          showToast('请在输入框内长按选择「粘贴」');
        } catch (_) {
          rawInp?.focus();
          showToast('请在下方输入框内长按选择「粘贴」');
        }
      });

      c.querySelector('#sl-demo-btn')?.addEventListener('click', () => {
        if (rawInp) {
          rawInp.value = SAMPLE_OCR_DEMO_TEXT;
          renderPreview(c);
        }
      });

      c.querySelector('#sl-clear-btn')?.addEventListener('click', () => {
        if (rawInp) {
          rawInp.value = '';
          renderPreview(c);
        }
      });

      dateInp?.addEventListener('change', () => {
        dateTouched = true;
        if (parseYMD(dateInp.value) && stageSel) {
          stageSel.value = inferStageIdForDate(patient.stageHistory, dateInp.value, fallbackSid);
        }
        updateMergeModeUI(c);
      });

      c.querySelectorAll('[data-sl-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          saveModeTouched = true;
          saveMode = btn.getAttribute('data-sl-mode') || 'merge';
          updateMergeModeUI(c);
        });
      });

      c.querySelector('#sl-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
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

// 11. 阶段开始/结束日期编辑与补录（支持跨方案历史阶段）
export function openStageHistoryModal(patient, idx, ctx, preset = null) {
  const protoMap = getProtoMapOrSingle(ctx);
  const protocol = getPatientProtocol(patient, protoMap);
  const sortedRef = sortStageHistory(patient.stageHistory || []);
  const isEdit = idx !== null && idx !== undefined;
  const rec = isEdit
    ? sortedRef[idx]
    : (preset || { stageId: protocol?.stages?.[0]?.id || 'pvdl', startDate: todayStr(), endDate: todayStr(), stageNotes: [] });

  const isEditingOpenStage = !patient.archived && isEdit && isOpenDate(rec.endDate);
  const otherOpenStageExists = sortedRef.some((item, i) => i !== idx && isOpenDate(item.endDate));
  const mustHaveEndDate = patient.archived || (!isEditingOpenStage && otherOpenStageExists);

  const stageOpts = buildPatientStageSelectOptionsHTML(patient, ctx, rec.stageId);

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
      const stTitle = resolveStageMeta(stageId, rec.protocolId, patient, protoMap)?.name || stageId;
      err.textContent = `阶段「${stTitle}」已有记录，请直接点击该阶段右侧按钮修改时间`;
      err.style.display = 'block';
      return;
    }

    const otherOpenStage = sortedRef.find((item, i) => i !== idx && isOpenDate(item.endDate)) || null;
    if (!isEditingOpenStage && otherOpenStage) {
      const openName = resolveStageMeta(otherOpenStage.stageId, otherOpenStage.protocolId, patient, protoMap)?.name || otherOpenStage.stageId;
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
          const prevName = resolveStageMeta(prev.stageId, prev.protocolId, patient, protoMap, prev.stageName)?.name || prev.stageId;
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
      const stMeta = resolveStageMeta(stageId, rec.protocolId, patient, protoMap);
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
          const chosenSid = preset?.lockStage ? rec.stageId : c.querySelector('#sh-stage').value;
          const stDur = Number(resolveStageMeta(chosenSid, rec.protocolId, patient, protoMap)?.durationDays) || 14;
          endInp.value = addDays(startInp.value, stDur - 1);
        }
      });
      c.querySelector('#sh-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 12. 各子周期实际开始日期设置弹窗
export function openSubStartsModal(patient, historyIdx, stage, ctx) {
  const sortedRef = sortStageHistory(patient.stageHistory || []);
  const stageEntry = sortedRef[historyIdx];
  if (!stageEntry || !stage) return;

  const schedule = resolveSubCycleSchedule(stageEntry, stage, patient);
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

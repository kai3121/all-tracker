// 新建患者与编辑患者基本信息表单（满足 v4.0 验收标准 E1、E2、Q1：间期 W1–18 / 再诱导 W19–21 精准选周 + 诊断高频一键胶囊 + 自动生成本阶段二维执行矩阵）
import { genId, nowISO } from '../constants.js';
import {
  todayStr,
  parseYMD,
  addDays,
  diffDays,
  sortStageHistory,
  inferBranchFromStageSelection,
  buildStageEntryForWeek,
  ensureStageChemoPlan
} from '../derive.js';
import { esc, openSheet, closeOverlay, showToast } from '../ui.js';

const SHARED_POST_STAGES = new Set(['interim', 'reind', 'maint1', 'maint2']);

function buildWeekOptionsHTML(stageId, protocol) {
  if (stageId === 'interim') {
    const weeks = protocol?.stagesById?.interim?.weeks || [];
    if (weeks.length > 0) {
      return weeks
        .map((w) => `<option value="${esc(w.week)}">第 ${esc(w.week)} 周（${esc(w.title || `W${w.week} · ${w.drugTag || ''}`)}）</option>`)
        .join('');
    }
    return Array.from({ length: 18 }, (_, i) => i + 1)
      .map((w) => `<option value="${w}">第 ${w} 周（W${w}）</option>`)
      .join('');
  }
  if (stageId === 'reind') {
    const weeks = protocol?.stagesById?.reind?.weeks || [
      { week: 19, title: 'W19 · HD-Ara-C + DEX + VCR + PEG-ASP' },
      { week: 20, title: 'W20 · VCR 周（停 DEX）' },
      { week: 21, title: 'W21 · DEX + VCR 周' }
    ];
    return weeks
      .map((w) => `<option value="${esc(w.week)}">第 ${esc(w.week)} 周（${esc(w.title || `W${w.week}`)}）</option>`)
      .join('');
  }
  return '';
}

export function openNewPatientModal(ctx) {
  const today = todayStr();
  const stages = ctx.protocol?.stages || [];
  const fopts = ctx.protocol?.formOptions || {};
  const riskOpts = fopts.riskGroup || [
    { value: 'IR', label: '中危 (IR)' },
    { value: 'HR', label: '高危 (HR)' },
    { value: 'LR', label: '低危 (LR)' }
  ];
  const immOpts = fopts.immunophenotype || ['Common B-ALL', 'Pre-B-ALL', 'Pro-B-ALL', 'Mature B-ALL', 'B-ALL (NOS)'];
  const cnsOpts = fopts.cnsStatus || ['CNS1', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'];
  const fusionOpts = fopts.fusionGenes || ['阴性', 'ETV6-RUNX1', 'TCF3-PBX1', 'MLLr / KMT2A', 'Ph-like', 'MEF2D重排', 'ZNF384重排', 'DUX4重排', 'PAX5变异'];

  const stageOptionsHTML = stages
    .map((s) => `<option value="${esc(s.id)}">${esc(s.name)}（标准 ${s.durationDays} 天）</option>`)
    .join('');

  const bodyHTML = `
    <div id="patient-form-err" class="form-error" style="display:none"></div>
    <form id="new-patient-form" novalidate>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="np-initials">姓名缩写<span class="req">*</span></label>
          <input id="np-initials" class="form-input" type="text" maxlength="10" autocapitalize="characters" placeholder="如 ZXM" required>
          <div class="form-hint">不存真实姓名</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="np-mrn">住院号<span class="req">*</span></label>
          <input id="np-mrn" class="form-input" type="text" inputmode="numeric" placeholder="如 20260001" required>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="np-sex">性别<span class="req">*</span></label>
          <select id="np-sex" class="form-select" required>
            <option value="M">男（M）</option>
            <option value="F">女（F）</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="np-birth">出生日期<span class="req">*</span></label>
          <input id="np-birth" class="form-input" type="date" max="${esc(today)}" required>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="np-enroll">入组日期<span class="req">*</span></label>
        <input id="np-enroll" class="form-input" type="date" value="${esc(today)}" required>
      </div>

      <hr style="border:none;border-top:0.5px solid var(--separator);margin:12px 0">
      <div style="font-size:13px;font-weight:700;color:var(--accent);margin-bottom:8px">当前治疗阶段与精准周次 / 开始时间</div>

      <div class="form-group">
        <label class="form-label" for="np-curr-stage">当前所在阶段<span class="req">*</span></label>
        <select id="np-curr-stage" class="form-select">${stageOptionsHTML}</select>
      </div>

      <div class="form-group" id="np-shared-branch-wrap" style="display:none">
        <label class="form-label" for="np-shared-branch">所属前期分支路线<span class="req">*</span></label>
        <select id="np-shared-branch" class="form-select">
          <option value="A">随机 A 组（Blina28 + HD-MTX×3）</option>
          <option value="B">随机 B 组（Blina14 + HD-MTX×3 + Blina14）</option>
          <option value="nonrandom">非随机分支（mini-CVD+VEN + CAT + HD-MTX×4）</option>
        </select>
      </div>

      <div class="form-group" id="np-cat-arm-wrap" style="display:none">
        <label class="form-label" for="np-cat-arm">随机分组（可暂定）</label>
        <select id="np-cat-arm" class="form-select">
          <option value="">暂定（待 CAT 结束时选择）</option>
          <option value="A">A 组</option>
          <option value="B">B 组</option>
        </select>
      </div>

      <div class="form-group" id="np-week-wrap" style="display:none">
        <label class="form-label" for="np-week-sel">当前具体周次<span class="req">*</span></label>
        <select id="np-week-sel" class="form-select"></select>
      </div>

      <div class="form-group">
        <label class="form-label" id="np-curr-start-label" for="np-curr-start">当前阶段开始日期<span class="req">*</span></label>
        <input id="np-curr-start" class="form-input" type="date" value="${esc(today)}" required>
        <div class="form-hint" id="np-week-calc-hint" style="display:none;color:var(--accent)"></div>
      </div>

      <div id="np-prior-stages-box" style="display:none;background:var(--bg-grouped);border-radius:10px;padding:10px;margin-bottom:12px"></div>

      <hr style="border:none;border-top:0.5px solid var(--separator);margin:12px 0">
      <div style="font-size:12.5px;font-weight:650;color:var(--text-secondary);margin-bottom:8px">选填体格与诊断（填入身高体重自动生成本阶段二维剂量矩阵）</div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="np-height">最近身高 (cm)</label>
          <input id="np-height" class="form-input" type="number" step="0.1" min="20" max="230" inputmode="decimal" placeholder="如 108.0">
        </div>
        <div class="form-group">
          <label class="form-label" for="np-weight">最近体重 (kg)</label>
          <input id="np-weight" class="form-input" type="number" step="0.1" min="1" max="150" inputmode="decimal" placeholder="如 18.5">
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="np-bed">当前在院床号</label>
        <input id="np-bed" class="form-input" type="text" placeholder="如 12（留空则为院外随访状态）">
      </div>

      <!-- Q1 诊断高频一键胶囊选择 -->
      <div class="form-group">
        <label class="form-label" for="np-risk">危险度分组</label>
        <div class="quick-opt-chips">
          ${riskOpts.map((ro) => `<button type="button" class="quick-chip" data-np-fill="#np-risk" data-np-val="${esc(ro.value)}">${esc(ro.label)}</button>`).join('')}
        </div>
        <input id="np-risk" class="form-input" type="text" placeholder="点选上方 IR / HR 或自由输入">
      </div>

      <div class="form-group">
        <label class="form-label" for="np-imm">免疫分型（选填）</label>
        <div class="quick-opt-chips">
          ${immOpts.map((v) => `<button type="button" class="quick-chip" data-np-fill="#np-imm" data-np-val="${esc(v)}">${esc(v)}</button>`).join('')}
        </div>
        <input id="np-imm" class="form-input" type="text" placeholder="点选常见分型或自由输入">
      </div>

      <div class="form-group">
        <label class="form-label" for="np-cns">CNS 状态（选填）</label>
        <div class="quick-opt-chips">
          ${cnsOpts.map((v) => `<button type="button" class="quick-chip" data-np-fill="#np-cns" data-np-val="${esc(v)}">${esc(v)}</button>`).join('')}
        </div>
        <input id="np-cns" class="form-input" type="text" placeholder="CNS1 / CNS2 / CNS3 / TLP+">
      </div>

      <div class="form-group">
        <label class="form-label" for="np-fusion">融合基因（选填）</label>
        <div class="quick-opt-chips">
          ${fusionOpts.map((v) => `<button type="button" class="quick-chip" data-np-fill="#np-fusion" data-np-val="${esc(v)}">${esc(v)}</button>`).join('')}
        </div>
        <input id="np-fusion" class="form-input" type="text" placeholder="点选常见融合基因或输入报告">
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%;margin-top:6px">保存患者并生成执行矩阵</button>
    </form>
  `;

  let currStartManuallyEdited = false;
  let lastWeekStage = '';
  const priorStartDrafts = {};

  const computeEffectiveCurrentEntry = (container) => {
    const stageId = container.querySelector('#np-curr-stage').value;
    const rawDate = container.querySelector('#np-curr-start').value;
    if (!parseYMD(rawDate)) return null;
    if (stageId === 'interim' || stageId === 'reind') {
      const w = Number(container.querySelector('#np-week-sel').value);
      return buildStageEntryForWeek(stageId, w, rawDate, ctx.protocol);
    }
    return { stageId, startDate: rawDate, endDate: null, stageNotes: [] };
  };

  const updateWeekHint = (container) => {
    const stageId = container.querySelector('#np-curr-stage').value;
    const hintEl = container.querySelector('#np-week-calc-hint');
    const lblEl = container.querySelector('#np-curr-start-label');
    if (stageId === 'interim' || stageId === 'reind') {
      const w = Number(container.querySelector('#np-week-sel').value);
      lblEl.innerHTML = `第 ${w} 周（W${w}）开始日期<span class="req">*</span>`;
      const entry = computeEffectiveCurrentEntry(container);
      if (entry) {
        const subPairs = Object.entries(entry.subStarts || {}).map(([k, v]) => `${k}=${v}`).join('，');
        hintEl.textContent = `自动换算：本阶段起始 ${entry.startDate}${subPairs ? `（周期锚点 ${subPairs}）` : ''}`;
        hintEl.style.display = 'block';
      } else {
        hintEl.style.display = 'none';
      }
    } else {
      lblEl.innerHTML = '当前阶段开始日期<span class="req">*</span>';
      hintEl.style.display = 'none';
    }
  };

  const renderPriorList = (container) => {
    const stageId = container.querySelector('#np-curr-stage').value;
    const branchSel = container.querySelector('#np-shared-branch').value;
    const sharedWrap = container.querySelector('#np-shared-branch-wrap');
    const catArmWrap = container.querySelector('#np-cat-arm-wrap');
    const weekWrap = container.querySelector('#np-week-wrap');
    const weekSel = container.querySelector('#np-week-sel');
    const priorBox = container.querySelector('#np-prior-stages-box');

    sharedWrap.style.display = SHARED_POST_STAGES.has(stageId) ? '' : 'none';
    catArmWrap.style.display = stageId === 'cat_ind' ? '' : 'none';

    if (stageId === 'interim' || stageId === 'reind') {
      weekWrap.style.display = '';
      if (lastWeekStage !== stageId) {
        weekSel.innerHTML = buildWeekOptionsHTML(stageId, ctx.protocol);
        lastWeekStage = stageId;
      }
    } else {
      weekWrap.style.display = 'none';
      lastWeekStage = '';
    }

    updateWeekHint(container);

    const { path } = inferBranchFromStageSelection(stageId, branchSel);
    const priorIds = path.slice(0, -1);

    if (priorIds.length === 0) {
      priorBox.style.display = 'none';
      priorBox.innerHTML = '';
      return;
    }

    priorBox.style.display = 'block';
    priorBox.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px">
        <span style="font-size:12.5px;font-weight:700;color:var(--text-primary)">前序各阶段开始日期（共 ${priorIds.length} 阶段，选填）</span>
        <button type="button" class="btn btn-soft btn-xs" id="np-autofill-priors-btn">按标准时长推算填入</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${priorIds.map((pid) => {
          const st = ctx.protocol.stagesById[pid];
          const val = priorStartDrafts[pid] || '';
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
              <label style="font-size:12.5px;color:var(--text-secondary);flex:1;min-width:0" for="np-prior-${esc(pid)}">
                ${esc(st?.short || st?.name || pid)} <span style="font-size:11px;color:var(--text-tertiary)">(${st?.durationDays || '?'}d)</span>
              </label>
              <input id="np-prior-${esc(pid)}" data-prior-stage="${esc(pid)}" class="form-input" style="width:152px;padding:6px 8px;font-size:16px;background:var(--bg-card)" type="date" value="${esc(val)}">
            </div>
          `;
        }).join('')}
      </div>
      <div class="form-hint" style="margin-top:6px">填写后将自动计算相邻阶段起止日；未填项可在「基本资料与阶段时间」子页随时补录。</div>
    `;

    priorBox.querySelectorAll('[data-prior-stage]').forEach((inp) => {
      inp.addEventListener('change', () => {
        priorStartDrafts[inp.getAttribute('data-prior-stage')] = inp.value;
      });
    });

    priorBox.querySelector('#np-autofill-priors-btn')?.addEventListener('click', () => {
      const curEntry = computeEffectiveCurrentEntry(container);
      if (!curEntry || !parseYMD(curEntry.startDate)) return;
      let cursor = curEntry.startDate;
      for (let i = priorIds.length - 1; i >= 0; i--) {
        const pid = priorIds[i];
        const dur = Number(ctx.protocol.stagesById[pid]?.durationDays) || 14;
        cursor = addDays(cursor, -dur);
        priorStartDrafts[pid] = cursor;
      }
      if (priorStartDrafts.pvdl) {
        container.querySelector('#np-enroll').value = priorStartDrafts.pvdl;
      }
      renderPriorList(container);
    });
  };

  const handleSubmit = async (container) => {
    const errBox = container.querySelector('#patient-form-err');
    const showErr = (msg) => {
      errBox.textContent = msg;
      errBox.style.display = 'block';
    };

    const initials = container.querySelector('#np-initials').value.trim().toUpperCase();
    const mrn = container.querySelector('#np-mrn').value.trim();
    const sex = container.querySelector('#np-sex').value;
    const birthDate = container.querySelector('#np-birth').value;
    const enrollDate = container.querySelector('#np-enroll').value;
    const currStageId = container.querySelector('#np-curr-stage').value;
    const rawStartInput = container.querySelector('#np-curr-start').value;
    const sharedBranch = container.querySelector('#np-shared-branch').value;
    const catArm = container.querySelector('#np-cat-arm').value;
    const bed = container.querySelector('#np-bed').value.trim();
    const riskGroup = container.querySelector('#np-risk').value.trim();
    const immunophenotype = container.querySelector('#np-imm').value.trim();
    const cnsStatus = container.querySelector('#np-cns').value.trim();
    const fusionGenes = container.querySelector('#np-fusion').value.trim();
    const heightRaw = container.querySelector('#np-height').value.trim();
    const weightRaw = container.querySelector('#np-weight').value.trim();

    if (!initials) return showErr('请填写患者姓名缩写');
    if (!mrn) return showErr('请填写住院号');
    if (sex !== 'M' && sex !== 'F') return showErr('请选择性别');
    if (!parseYMD(birthDate)) return showErr('请选择有效的出生日期');
    if (!parseYMD(enrollDate)) return showErr('请选择有效的入组日期');
    if (!parseYMD(rawStartInput)) return showErr('请设置当前阶段/周次的开始日期');
    if (/bcr-abl|ph\+/i.test(fusionGenes)) {
      return showErr('提示：CCCG-I/HR-B-ALL-2025 方案排除 Ph+ (BCR-ABL1) 患儿，请核对融合基因');
    }

    const currentEntry = computeEffectiveCurrentEntry(container);
    if (!currentEntry || !parseYMD(currentEntry.startDate)) {
      return showErr('无法计算当前阶段开始日期，请检查日期输入');
    }
    if (birthDate > enrollDate) return showErr('出生日期不能晚于入组日期');
    if (currentEntry.startDate < birthDate) return showErr('阶段换算开始日期早于出生日期，请核对周次或日期');

    const branchInfo = inferBranchFromStageSelection(currStageId, sharedBranch);
    let randomized = branchInfo.randomized;
    let arm = branchInfo.arm;
    if (currStageId === 'cat_ind' && (catArm === 'A' || catArm === 'B')) {
      arm = catArm;
    }

    const priorIds = branchInfo.path.slice(0, -1);
    const rawEntries = [];
    for (const pid of priorIds) {
      const inp = container.querySelector(`[data-prior-stage="${pid}"]`);
      const val = (inp ? inp.value : priorStartDrafts[pid] || '').trim();
      if (val) {
        if (!parseYMD(val)) return showErr(`前序阶段「${pid}」开始日期无效`);
        if (val < birthDate) return showErr('前序阶段开始日期不能早于出生日期');
        rawEntries.push({ stageId: pid, startDate: val, isCurrent: false });
      }
    }
    rawEntries.push({ ...currentEntry, isCurrent: true });

    for (let i = 1; i < rawEntries.length; i++) {
      if (diffDays(rawEntries[i - 1].startDate, rawEntries[i].startDate) < 0) {
        const prevName = ctx.protocol.stagesById[rawEntries[i - 1].stageId]?.short || rawEntries[i - 1].stageId;
        const nextName = ctx.protocol.stagesById[rawEntries[i].stageId]?.short || rawEntries[i].stageId;
        return showErr(`阶段「${nextName}」（${rawEntries[i].startDate}）不能早于前序阶段「${prevName}」（${rawEntries[i - 1].startDate}）`);
      }
    }

    if (currStageId !== 'interim' && currStageId !== 'reind' && rawEntries.length === 1 && currentEntry.startDate < enrollDate) {
      return showErr('当前阶段开始日期不能早于入组日期');
    }

    const stageHistory = rawEntries.map((item, idx) => {
      if (item.isCurrent) {
        const out = {
          stageId: item.stageId,
          startDate: item.startDate,
          endDate: null,
          stageNotes: []
        };
        if (item.subStarts && Object.keys(item.subStarts).length > 0) {
          out.subStarts = item.subStarts;
        }
        return out;
      }
      const nextStart = rawEntries[idx + 1].startDate;
      const autoEnd = addDays(nextStart, -1);
      const endDate = diffDays(item.startDate, autoEnd) >= 0 ? autoEnd : item.startDate;
      return { stageId: item.stageId, startDate: item.startDate, endDate, stageNotes: [] };
    });

    const effectiveEnrollDate = stageHistory[0].startDate < enrollDate
      ? stageHistory[0].startDate
      : enrollDate;

    const measurements = [];
    if (heightRaw !== '' || weightRaw !== '') {
      const h = heightRaw !== '' ? Number(heightRaw) : null;
      const w = weightRaw !== '' ? Number(weightRaw) : null;
      if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
        measurements.push({
          date: today,
          weightKg: w,
          heightCm: h
        });
      }
    }

    const admissions = [];
    if (bed) {
      admissions.push({
        id: genId('adm'),
        admitDate: effectiveEnrollDate <= today ? today : effectiveEnrollDate,
        dischargeDate: null,
        bed
      });
    }

    const isoNow = nowISO();
    const patient = {
      id: genId('p'),
      initials,
      mrn,
      sex,
      birthDate,
      measurements,
      diagnosis: {
        immunophenotype,
        riskGroup,
        fusionGenes,
        karyotype: '',
        cnsStatus
      },
      enrollDate: effectiveEnrollDate,
      randomized,
      arm,
      stageHistory: sortStageHistory(stageHistory),
      admissions,
      archived: false,
      mrd: [],
      bmAssessments: [],
      evalResults: [],
      labs: [],
      todos: [],
      chemoPlans: [],
      complications: [],
      notes: '',
      createdAt: isoNow,
      updatedAt: isoNow
    };

    const openEntry = patient.stageHistory.find((s) => !s.endDate);
    const stageDef = ctx.protocol?.stagesById?.[currStageId];
    if (openEntry && stageDef) {
      ensureStageChemoPlan(patient, openEntry, stageDef, ctx.protocol, today);
    }

    const saved = await ctx.savePatient(patient);
    if (!saved) return;
    closeOverlay();
    showToast('已保存患者并生成本阶段执行矩阵');
    ctx.openPatient(patient.id);
  };

  openSheet({
    title: '新建患者',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: (container) => handleSubmit(container),
    onMount: (container) => {
      const enrollInp = container.querySelector('#np-enroll');
      const stageSel = container.querySelector('#np-curr-stage');
      const branchSel = container.querySelector('#np-shared-branch');
      const weekSel = container.querySelector('#np-week-sel');
      const currStartInp = container.querySelector('#np-curr-start');

      container.querySelectorAll('[data-np-fill]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetSel = btn.getAttribute('data-np-fill');
          const val = btn.getAttribute('data-np-val');
          const inp = container.querySelector(targetSel);
          if (inp) {
            inp.value = inp.value === val ? '' : val;
            container.querySelectorAll(`[data-np-fill="${targetSel}"]`).forEach((b) => {
              b.classList.toggle('active', b.getAttribute('data-np-val') === inp.value);
            });
          }
        });
      });

      currStartInp.addEventListener('input', () => {
        currStartManuallyEdited = true;
        updateWeekHint(container);
      });

      enrollInp.addEventListener('change', () => {
        if (stageSel.value === 'pvdl' && !currStartManuallyEdited && parseYMD(enrollInp.value)) {
          currStartInp.value = enrollInp.value;
        }
      });

      stageSel.addEventListener('change', () => {
        if (stageSel.value === 'pvdl' && !currStartManuallyEdited && parseYMD(enrollInp.value)) {
          currStartInp.value = enrollInp.value;
        }
        renderPriorList(container);
      });

      branchSel.addEventListener('change', () => renderPriorList(container));
      weekSel.addEventListener('change', () => updateWeekHint(container));

      renderPriorList(container);

      container.querySelector('#new-patient-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSubmit(container);
      });
    }
  });
}

export function openEditBasicModal(patient, ctx) {
  const today = todayStr();
  const bodyHTML = `
    <div id="edit-basic-err" class="form-error" style="display:none"></div>
    <form id="edit-basic-form" novalidate>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="eb-initials">姓名缩写<span class="req">*</span></label>
          <input id="eb-initials" class="form-input" type="text" maxlength="10" autocapitalize="characters" value="${esc(patient.initials)}" required>
        </div>
        <div class="form-group">
          <label class="form-label" for="eb-mrn">住院号<span class="req">*</span></label>
          <input id="eb-mrn" class="form-input" type="text" inputmode="numeric" value="${esc(patient.mrn)}" required>
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="eb-sex">性别<span class="req">*</span></label>
          <select id="eb-sex" class="form-select">
            <option value="M" ${patient.sex === 'M' ? 'selected' : ''}>男（M）</option>
            <option value="F" ${patient.sex === 'F' ? 'selected' : ''}>女（F）</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="eb-birth">出生日期<span class="req">*</span></label>
          <input id="eb-birth" class="form-input" type="date" max="${esc(today)}" value="${esc(patient.birthDate)}" required>
        </div>
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%">保存修改</button>
    </form>
  `;

  const save = async (container) => {
    const errBox = container.querySelector('#edit-basic-err');
    const initials = container.querySelector('#eb-initials').value.trim().toUpperCase();
    const mrn = container.querySelector('#eb-mrn').value.trim();
    const sex = container.querySelector('#eb-sex').value;
    const birthDate = container.querySelector('#eb-birth').value;

    if (!initials || !mrn || !parseYMD(birthDate)) {
      errBox.textContent = '请完整填写缩写、住院号与有效出生日期';
      errBox.style.display = 'block';
      return;
    }
    if (patient.enrollDate && birthDate > patient.enrollDate) {
      errBox.textContent = `出生日期不能晚于入组日期（${patient.enrollDate}）`;
      errBox.style.display = 'block';
      return;
    }

    const updated = {
      ...patient,
      initials,
      mrn,
      sex,
      birthDate,
      updatedAt: nowISO()
    };
    const ok = await ctx.savePatient(updated);
    if (!ok) return;
    closeOverlay();
    showToast('已保存');
  };

  openSheet({
    title: '编辑基本信息',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelector('#edit-basic-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
    }
  });
}

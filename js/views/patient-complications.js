// 子页 2：并发症与相关治疗（满足 v3.0 验收标准 K1–K3）
// 当前阶段/全部阶段筛选、10 类儿科血液预设模板（仅类型+发生日必填）、4 块结构化增删改（基础信息 / 多条相关指标检查 / 多条相关治疗用药含三唑类联动 / 动态评估与化疗延迟）
import {
  COMPLICATION_STATUS_META,
  CHEMO_IMPACT_META,
  DEFAULT_COMPLICATION_TEMPLATES,
  genId,
  nowISO
} from '../constants.js';
import {
  todayStr,
  parseYMD,
  diffDays,
  isTriazoleDrugName,
  getPatientProtocol,
  resolveStageMeta
} from '../derive.js';
import { esc, openSheet, closeOverlay, confirmDialog, showToast } from '../ui.js';

function clonePatient(p) {
  return typeof structuredClone === 'function' ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function getTemplates(ctx, patient = null) {
  const proto = patient ? getPatientProtocol(patient, ctx.protocols || ctx.protocol) : ctx.protocol;
  const list = proto?.complicationTemplates;
  return Array.isArray(list) && list.length > 0 ? list : DEFAULT_COMPLICATION_TEMPLATES;
}

// 1. 新增 / 编辑并发症基础信息与动态评估（支持 10 类预设模板一键切换，仅类型+发生日必填）
function openComplicationBaseModal(patient, compId, ctx, defaultStageId, presetTemplateId = null) {
  const patientProto = getPatientProtocol(patient, ctx.protocols || ctx.protocol);
  const templates = getTemplates(ctx, patient);
  const existing = compId ? (patient.complications || []).find((c) => c.id === compId) : null;
  const today = todayStr();

  const initTpl = templates.find((t) => t.id === (existing?.category || presetTemplateId || 'FN')) || templates[0];

  const rec = existing || {
    stageId: defaultStageId || patientProto?.stages?.[0]?.id || 'pvdl',
    category: initTpl.id,
    title: initTpl.label,
    onsetDate: today,
    grade: 3,
    status: 'active',
    resolvedDate: null,
    assessment: '',
    chemoImpact: 'none',
    delayDays: null
  };

  const stageMap = new Map();
  for (const sh of patient.stageHistory || []) {
    if (sh?.stageId && !stageMap.has(sh.stageId)) {
      const meta = resolveStageMeta(sh.stageId, sh.protocolId, patient, ctx.protocols || patientProto, sh.stageName);
      stageMap.set(sh.stageId, meta?.name || sh.stageId);
    }
  }
  for (const s of patientProto?.stages || []) {
    if (!stageMap.has(s.id)) stageMap.set(s.id, s.name);
  }
  const stageOptsHTML = [...stageMap.entries()]
    .map(([sid, sname]) => `<option value="${esc(sid)}" ${rec.stageId === sid ? 'selected' : ''}>${esc(sname)}</option>`)
    .join('');

  const tplOptsHTML = templates
    .map((t) => `<option value="${esc(t.id)}" ${rec.category === t.id ? 'selected' : ''}>${esc(t.label)}</option>`)
    .join('');

  const bodyHTML = `
    <div id="comp-err" class="form-error" style="display:none"></div>
    <form id="comp-form" novalidate>
      ${!existing ? `
        <div style="margin-bottom:10px">
          <div style="font-size:12px;font-weight:650;color:var(--text-secondary);margin-bottom:5px">快捷选择临床预设模板：</div>
          <div style="display:flex;flex-wrap:wrap;gap:5px">
            ${templates.map((t) => `
              <button type="button" class="tpl-quick-chip ${rec.category === t.id ? 'active' : ''}" data-pick-tpl="${esc(t.id)}">${esc(t.label.replace(/\s*\(.*?\)/, ''))}</button>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">并发症类型<span class="req">*</span></label>
          <select id="cp-cat" class="form-select" required>${tplOptsHTML}</select>
        </div>
        <div class="form-group">
          <label class="form-label">发生日期<span class="req">*</span></label>
          <input id="cp-onset" class="form-input" type="date" value="${esc(rec.onsetDate || today)}" required>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">具体临床诊断 / 标题（选填，默认取类型名）</label>
        <input id="cp-title" class="form-input" type="text" placeholder="如 化疗后粒缺伴发热（大肠埃希菌）" value="${esc(rec.title || '')}">
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">所属治疗阶段</label>
          <select id="cp-stage" class="form-select">${stageOptsHTML}</select>
        </div>
        <div class="form-group">
          <label class="form-label">CTCAE 分级</label>
          <select id="cp-grade" class="form-select">
            <option value="" ${!rec.grade ? 'selected' : ''}>未分级</option>
            ${[1, 2, 3, 4, 5].map((g) => `<option value="${g}" ${Number(rec.grade) === g ? 'selected' : ''}>${g} 级</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">当前状态</label>
          <select id="cp-status" class="form-select">
            <option value="active" ${rec.status === 'active' ? 'selected' : ''}>治疗中</option>
            <option value="observing" ${rec.status === 'observing' ? 'selected' : ''}>观察中</option>
            <option value="resolved" ${rec.status === 'resolved' ? 'selected' : ''}>已缓解</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">缓解日期（选填）</label>
          <input id="cp-resolved-date" class="form-input" type="date" value="${esc(rec.resolvedDate || '')}">
        </div>
      </div>

      <hr style="border:none;border-top:0.5px solid var(--separator);margin:10px 0">

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">对化疗计划影响</label>
          <select id="cp-impact" class="form-select">
            <option value="none" ${rec.chemoImpact === 'none' ? 'selected' : ''}>未影响化疗</option>
            <option value="delayed" ${rec.chemoImpact === 'delayed' ? 'selected' : ''}>推迟化疗</option>
            <option value="held" ${rec.chemoImpact === 'held' ? 'selected' : ''}>暂停化疗</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">推迟化疗天数</label>
          <input id="cp-delay" class="form-input" type="number" min="0" step="1" inputmode="numeric" placeholder="如 3" value="${rec.delayDays != null ? esc(rec.delayDays) : ''}">
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">动态评估与诊疗计划</label>
        <textarea id="cp-assess" class="form-textarea" rows="2" placeholder="记录病情演变、培养药敏结果、降阶梯/停药及复查计划…">${esc(rec.assessment || '')}</textarea>
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">${existing ? '保存修改' : '创建并发症记录（随后可添检查与用药）'}</button>
    </form>
  `;

  let titleTouched = Boolean(existing);

  const save = async (c) => {
    const err = c.querySelector('#comp-err');
    const category = c.querySelector('#cp-cat').value;
    const onsetDate = c.querySelector('#cp-onset').value;
    const tplObj = templates.find((t) => t.id === category);
    const title = c.querySelector('#cp-title').value.trim() || tplObj?.label || category;
    const stageId = c.querySelector('#cp-stage').value;
    const gradeRaw = c.querySelector('#cp-grade').value;
    const grade = gradeRaw ? Number(gradeRaw) : null;
    const status = c.querySelector('#cp-status').value;
    const resDateRaw = c.querySelector('#cp-resolved-date').value.trim();
    const chemoImpact = c.querySelector('#cp-impact').value;
    const delayRaw = c.querySelector('#cp-delay').value.trim();
    const delayDays = delayRaw !== '' && Number(delayRaw) >= 0 ? Number(delayRaw) : null;
    const assessment = c.querySelector('#cp-assess').value.trim();

    if (!category || !parseYMD(onsetDate)) {
      err.textContent = '请选择并发症类型并填写有效的发生日期';
      err.style.display = 'block';
      return;
    }

    // P1-4：切换为 active / observing 时强制清空 resolvedDate；resolved 未填缓解日时取 max(onsetDate, today)
    let resolvedDate = null;
    if (status === 'resolved') {
      if (resDateRaw !== '') {
        resolvedDate = resDateRaw;
      } else {
        const cmpToday = diffDays(onsetDate, today);
        resolvedDate = cmpToday !== null && cmpToday >= 0 ? today : onsetDate;
      }
    }

    if (resolvedDate && (!parseYMD(resolvedDate) || diffDays(onsetDate, resolvedDate) < 0)) {
      err.textContent = '缓解日期不能早于发生日期';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    next.complications = Array.isArray(next.complications) ? next.complications : [];

    if (existing) {
      const idx = next.complications.findIndex((x) => x.id === existing.id);
      if (idx !== -1) {
        next.complications[idx] = {
          ...existing,
          stageId,
          category,
          title,
          onsetDate,
          grade,
          status,
          resolvedDate,
          chemoImpact,
          delayDays,
          assessment
        };
      }
    } else {
      next.complications.unshift({
        id: genId('comp'),
        stageId,
        category,
        title,
        onsetDate,
        grade,
        status,
        resolvedDate,
        tests: [],
        treatments: [],
        assessment,
        chemoImpact,
        delayDays
      });
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast(existing ? '已更新并发症信息' : '已新增并发症记录');
  };

  openSheet({
    title: existing ? '编辑并发症基础与评估' : '新增并发症记录',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      const catSel = c.querySelector('#cp-cat');
      const titleInp = c.querySelector('#cp-title');
      const statusSel = c.querySelector('#cp-status');
      const resDateInp = c.querySelector('#cp-resolved-date');
      titleInp?.addEventListener('input', () => { titleTouched = true; });
      statusSel?.addEventListener('change', () => {
        if (statusSel.value !== 'resolved' && resDateInp) {
          resDateInp.value = '';
        }
      });

      const applyTplSelection = (tplId) => {
        catSel.value = tplId;
        const hit = templates.find((t) => t.id === tplId);
        if (hit && !titleTouched) {
          titleInp.value = hit.label;
        }
        c.querySelectorAll('[data-pick-tpl]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-pick-tpl') === tplId);
        });
      };

      catSel?.addEventListener('change', () => applyTplSelection(catSel.value));
      c.querySelectorAll('[data-pick-tpl]').forEach((b) => {
        b.addEventListener('click', () => applyTplSelection(b.getAttribute('data-pick-tpl')));
      });

      c.querySelector('#comp-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        save(c);
      });
    }
  });
}

// 2. 相关指标检查（tests[]）新增/编辑
function openCompTestModal(patient, compId, testId, ctx) {
  const comp = (patient.complications || []).find((c) => c.id === compId);
  if (!comp) return;
  const templates = getTemplates(ctx);
  const tpl = templates.find((t) => t.id === comp.category);
  const suggested = tpl?.suggestedTests || ['最高体温', 'ANC', 'CRP', 'PCT', '血培养'];

  const existing = testId ? (comp.tests || []).find((t) => t.id === testId) : null;
  const rec = existing || { date: todayStr(), item: '', value: '', abnormal: true };

  const bodyHTML = `
    <div id="ct-err" class="form-error" style="display:none"></div>
    <form id="ct-form" novalidate>
      <div style="margin-bottom:8px">
        <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">常见推荐检查项（点击填入）：</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px">
          ${suggested.map((s) => `<button type="button" class="tpl-quick-chip" data-pick-test="${esc(s)}">${esc(s)}</button>`).join('')}
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">检查日期<span class="req">*</span></label>
          <input id="ct-date" class="form-input" type="date" value="${esc(rec.date || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">是否异常高亮</label>
          <select id="ct-abn" class="form-select">
            <option value="true" ${rec.abnormal ? 'selected' : ''}>异常（标红）</option>
            <option value="false" ${!rec.abnormal ? 'selected' : ''}>正常 / 阴性</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">检查项目<span class="req">*</span></label>
        <input id="ct-item" class="form-input" type="text" placeholder="如 最高体温、CRP、血培养、胸部CT" value="${esc(rec.item || '')}" required>
      </div>

      <div class="form-group">
        <label class="form-label">结果数值 / 描述<span class="req">*</span></label>
        <input id="ct-val" class="form-input" type="text" placeholder="如 39.2℃、68 mg/L、大肠埃希菌阳性" value="${esc(rec.value || '')}" required>
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">保存指标检查</button>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#ct-err');
    const date = c.querySelector('#ct-date').value;
    const item = c.querySelector('#ct-item').value.trim();
    const value = c.querySelector('#ct-val').value.trim();
    const abnormal = c.querySelector('#ct-abn').value === 'true';

    if (!parseYMD(date) || !item || !value) {
      err.textContent = '请填写有效日期、检查项目与结果';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const targetComp = (next.complications || []).find((x) => x.id === compId);
    if (!targetComp) return;
    targetComp.tests = Array.isArray(targetComp.tests) ? targetComp.tests : [];

    const updated = { id: existing?.id || genId('ct'), date, item, value, abnormal };
    if (existing) {
      const i = targetComp.tests.findIndex((x) => x.id === existing.id);
      if (i !== -1) targetComp.tests[i] = updated;
    } else {
      targetComp.tests.push(updated);
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存相关指标检查');
  };

  openSheet({
    title: existing ? '编辑指标检查' : '添加相关指标检查',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      c.querySelectorAll('[data-pick-test]').forEach((b) => {
        b.addEventListener('click', () => {
          const inp = c.querySelector('#ct-item');
          if (inp) inp.value = b.getAttribute('data-pick-test');
        });
      });
      c.querySelector('#ct-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

// 3. 相关治疗用药（treatments[]）新增/编辑（自动识别/勾选三唑类抗真菌药，联动 VEN/VCR 警示）
function openCompTreatmentModal(patient, compId, trId, ctx) {
  const comp = (patient.complications || []).find((c) => c.id === compId);
  if (!comp) return;
  const templates = getTemplates(ctx);
  const tpl = templates.find((t) => t.id === comp.category);
  const suggestedDrugs = tpl?.suggestedDrugs || ['美罗培南', '万古霉素', '伏立康唑(三唑)', '泊沙康唑(三唑)', '卡泊芬净'];

  const existing = trId ? (comp.treatments || []).find((t) => t.id === trId) : null;
  const rec = existing || {
    drug: '',
    dose: '',
    startDate: comp.onsetDate || todayStr(),
    endDate: null,
    isTriazole: false,
    note: ''
  };

  const bodyHTML = `
    <div id="tr-err" class="form-error" style="display:none"></div>
    <form id="tr-form" novalidate>
      <div style="margin-bottom:8px">
        <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">常见抗感染/支持药物（点击填入）：</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px">
          ${suggestedDrugs.map((d) => `<button type="button" class="tpl-quick-chip" data-pick-drug="${esc(d)}">${esc(d)}</button>`).join('')}
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">药物名称<span class="req">*</span></label>
        <input id="tr-drug" class="form-input" type="text" placeholder="如 美罗培南、伏立康唑、奥曲肽" value="${esc(rec.drug || '')}" required>
      </div>

      <div class="form-group">
        <label class="form-label">剂量与用法</label>
        <input id="tr-dose" class="form-input" type="text" placeholder="如 20 mg/kg q8h IV、7 mg/kg q12h PO" value="${esc(rec.dose || '')}">
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label">开始日期<span class="req">*</span></label>
          <input id="tr-start" class="form-input" type="date" value="${esc(rec.startDate || todayStr())}" required>
        </div>
        <div class="form-group">
          <label class="form-label">停药日期（在用留空）</label>
          <input id="tr-end" class="form-input" type="date" value="${esc(rec.endDate || '')}">
        </div>
      </div>

      <label style="display:flex;align-items:center;gap:8px;padding:9px 10px;border-radius:9px;background:var(--red-soft);margin-bottom:10px;cursor:pointer">
        <input type="checkbox" id="tr-triazole" class="todo-check" style="margin-top:0" ${rec.isTriazole || isTriazoleDrugName(rec.drug) ? 'checked' : ''}>
        <span style="font-size:12.5px;line-height:1.35">
          <strong style="color:var(--red)">属于三唑类抗真菌药（CYP3A抑制剂联动）</strong><br>
          <span style="color:var(--text-secondary)">在用期间将在含 VEN / VCR 阶段的化疗用药表顶部触发红字减量警示</span>
        </span>
      </label>

      <div class="form-group">
        <label class="form-label">备注</label>
        <input id="tr-note" class="form-input" type="text" placeholder="如 监测血药谷浓度、血培养转阴后降阶梯" value="${esc(rec.note || '')}">
      </div>

      <button type="submit" class="btn btn-primary" style="width:100%">保存治疗用药</button>
    </form>
  `;

  const save = async (c) => {
    const err = c.querySelector('#tr-err');
    const drug = c.querySelector('#tr-drug').value.trim();
    const dose = c.querySelector('#tr-dose').value.trim();
    const startDate = c.querySelector('#tr-start').value;
    const endRaw = c.querySelector('#tr-end').value.trim();
    const endDate = endRaw === '' ? null : endRaw;
    const isTriazole = Boolean(c.querySelector('#tr-triazole').checked);
    const note = c.querySelector('#tr-note').value.trim();

    if (!drug || !parseYMD(startDate)) {
      err.textContent = '请填写药物名称与有效开始日期';
      err.style.display = 'block';
      return;
    }
    if (endDate && (!parseYMD(endDate) || diffDays(startDate, endDate) < 0)) {
      err.textContent = '停药日期不能早于开始日期';
      err.style.display = 'block';
      return;
    }

    const next = clonePatient(patient);
    const targetComp = (next.complications || []).find((x) => x.id === compId);
    if (!targetComp) return;
    targetComp.treatments = Array.isArray(targetComp.treatments) ? targetComp.treatments : [];

    const updated = {
      id: existing?.id || genId('tr'),
      drug,
      dose,
      startDate,
      endDate,
      isTriazole,
      note
    };
    if (existing) {
      const i = targetComp.treatments.findIndex((x) => x.id === existing.id);
      if (i !== -1) targetComp.treatments[i] = updated;
    } else {
      targetComp.treatments.push(updated);
    }

    next.updatedAt = nowISO();
    if (!(await ctx.savePatient(next))) return;
    closeOverlay();
    showToast('已保存相关治疗用药');
  };

  openSheet({
    title: existing ? '编辑治疗用药' : '添加相关治疗用药',
    bodyHTML,
    rightActionText: '保存',
    onRightAction: save,
    onMount: (c) => {
      const drugInp = c.querySelector('#tr-drug');
      const triChk = c.querySelector('#tr-triazole');
      let manualTriazoleTouched = Boolean(
        existing && Boolean(existing.isTriazole) !== isTriazoleDrugName(existing.drug)
      );

      triChk?.addEventListener('change', () => {
        manualTriazoleTouched = true;
      });

      const syncAutoTriazole = () => {
        if (!manualTriazoleTouched) {
          triChk.checked = isTriazoleDrugName(drugInp.value);
        }
      };
      drugInp?.addEventListener('input', syncAutoTriazole);

      c.querySelectorAll('[data-pick-drug]').forEach((b) => {
        b.addEventListener('click', () => {
          const raw = b.getAttribute('data-pick-drug') || '';
          manualTriazoleTouched = false;
          drugInp.value = raw.replace(/\(三唑\)/g, '');
          triChk.checked = isTriazoleDrugName(raw);
        });
      });

      c.querySelector('#tr-form')?.addEventListener('submit', (e) => { e.preventDefault(); save(c); });
    }
  });
}

export function renderPatientComplicationsView(container, dp, ctx) {
  if (!dp) return;
  const p = dp.patient;
  const allComps = [...(p.complications || [])].sort(
    (a, b) => String(b.onsetDate || '').localeCompare(String(a.onsetDate || ''))
  );

  const curStageId = dp.currentStage?.id || dp.lastStage?.id || 'pvdl';
  const curStageComps = allComps.filter((c) => c.stageId === curStageId);

  if (!ctx.uiState.compScopeByPt) ctx.uiState.compScopeByPt = {};
  if (!ctx.uiState.compScopeByPt[p.id]) {
    ctx.uiState.compScopeByPt[p.id] = dp.status === 'archived' ? 'all' : 'current';
  }
  const scope = ctx.uiState.compScopeByPt[p.id];
  const visibleComps = scope === 'current' ? curStageComps : allComps;
  const templates = getTemplates(ctx);

  const cardsHTML = visibleComps.length === 0 ? `
    <div class="empty-card" style="margin-top:8px">
      <div class="empty-title" style="font-size:15px">
        ${scope === 'current' ? '本阶段暂无并发症记录' : '暂无并发症记录'}
      </div>
      <div class="empty-desc">
        ${scope === 'current' && allComps.length > 0
          ? `患者往期阶段共有 ${allComps.length} 条记录，可切换上方「全部阶段」查看，或点击下方新增。`
          : '支持粒缺伴发热 (FN)、肺炎、脓毒症、黏膜炎、胰腺炎、CRS/ICANS 等 10 类儿科血液模板快速记录。'
        }
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="comp-empty-add-btn">+ 新增并发症</button>
    </div>
  ` : visibleComps.map((comp) => {
    const stMeta = COMPLICATION_STATUS_META[comp.status] || COMPLICATION_STATUS_META.active;
    const impMeta = CHEMO_IMPACT_META[comp.chemoImpact] || CHEMO_IMPACT_META.none;
    const resolvedSt = resolveStageMeta(comp.stageId, null, p, ctx.protocols || ctx.protocol);
    const stageName = resolvedSt?.short || resolvedSt?.name || comp.stageId;
    const tests = comp.tests || [];
    const treatments = comp.treatments || [];

    const impactText = comp.chemoImpact === 'delayed' && comp.delayDays
      ? `推迟化疗 ${comp.delayDays} 天`
      : impMeta.label;

    return `
      <section class="comp-detail-card">
        <!-- 1. 基础信息头部 -->
        <div class="comp-card-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
              <span style="font-size:15px;font-weight:750">${esc(comp.title || comp.category)}</span>
              <span class="badge ${esc(stMeta.badgeClass)}">${esc(stMeta.label)}</span>
              ${comp.grade ? `<span class="badge ${comp.grade >= 3 ? 'badge-overdue' : 'badge-placeholder'}">CTCAE ${esc(comp.grade)}级</span>` : ''}
            </div>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;display:flex;flex-wrap:wrap;gap:6px">
              <span>阶段：<strong>${esc(stageName)}</strong></span>
              <span>·</span>
              <span class="nowrap-date">发生：${esc(comp.onsetDate)}</span>
              ${comp.resolvedDate ? `<span class="nowrap-date">· 缓解：${esc(comp.resolvedDate)}</span>` : ''}
            </div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0">
            <button type="button" class="btn btn-secondary btn-xs" data-edit-comp="${esc(comp.id)}">编辑</button>
            <button type="button" class="btn btn-danger btn-xs" data-del-comp="${esc(comp.id)}">删</button>
          </div>
        </div>

        <!-- 2. 相关指标检查 -->
        <div class="comp-subblock">
          <div class="comp-subblock-head">
            <span>🔬 相关指标检查（${tests.length}）</span>
            <button type="button" class="btn btn-soft btn-xs" data-add-ct="${esc(comp.id)}">+ 添加指标检查</button>
          </div>
          ${tests.length === 0
            ? `<div style="font-size:12px;color:var(--text-tertiary)">暂无指标记录</div>`
            : `<div style="display:flex;flex-direction:column;gap:4px">
                ${tests.map((ct) => `
                  <div class="comp-mini-row">
                    <div style="min-width:0;flex:1;font-size:12.5px">
                      <span class="nowrap-date" style="color:var(--text-tertiary);margin-right:4px">${esc(ct.date.slice(5))}</span>
                      <strong>${esc(ct.item)}：</strong>
                      <span style="color:${ct.abnormal ? 'var(--red)' : 'var(--text-primary)'};font-weight:${ct.abnormal ? '700' : '500'}">${esc(ct.value)}</span>
                    </div>
                    <div style="display:flex;gap:6px;flex-shrink:0;font-size:12px">
                      <button type="button" style="color:var(--accent);font-weight:600" data-edit-ct="${esc(ct.id)}" data-parent-comp="${esc(comp.id)}">改</button>
                      <button type="button" style="color:var(--red);font-weight:600" data-del-ct="${esc(ct.id)}" data-parent-comp="${esc(comp.id)}">删</button>
                    </div>
                  </div>
                `).join('')}
              </div>`
          }
        </div>

        <!-- 3. 相关治疗用药（含三唑类标识） -->
        <div class="comp-subblock">
          <div class="comp-subblock-head">
            <span>💉 相关治疗用药（${treatments.length}）</span>
            <button type="button" class="btn btn-soft btn-xs" data-add-tr="${esc(comp.id)}">+ 添加治疗用药</button>
          </div>
          ${treatments.length === 0
            ? `<div style="font-size:12px;color:var(--text-tertiary)">暂无治疗用药记录</div>`
            : `<div style="display:flex;flex-direction:column;gap:5px">
                ${treatments.map((tr) => {
                  const isTri = Boolean(tr.isTriazole || isTriazoleDrugName(tr.drug));
                  return `
                    <div class="comp-mini-row">
                      <div style="min-width:0;flex:1;font-size:12.5px">
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                          <strong>${esc(tr.drug)}</strong>
                          ${tr.dose ? `<span style="color:var(--text-secondary)">${esc(tr.dose)}</span>` : ''}
                          ${isTri ? '<span class="badge badge-overdue" style="font-size:10px">三唑类(CYP3A联动)</span>' : ''}
                          ${!tr.endDate ? '<span class="badge badge-inpatient" style="font-size:10px">在用</span>' : ''}
                        </div>
                        <div style="font-size:11.5px;color:var(--text-tertiary);margin-top:1px">
                          <span class="nowrap-date">${esc(tr.startDate)}</span> → <span class="nowrap-date">${esc(tr.endDate || '今')}</span>
                          ${tr.note ? ` · ${esc(tr.note)}` : ''}
                        </div>
                      </div>
                      <div style="display:flex;gap:6px;flex-shrink:0;font-size:12px">
                        <button type="button" style="color:var(--accent);font-weight:600" data-edit-tr="${esc(tr.id)}" data-parent-comp="${esc(comp.id)}">改</button>
                        <button type="button" style="color:var(--red);font-weight:600" data-del-tr="${esc(tr.id)}" data-parent-comp="${esc(comp.id)}">删</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>`
          }
        </div>

        <!-- 4. 动态评估与对化疗影响 -->
        <div class="comp-subblock" style="border-bottom:none;padding-bottom:0">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
            <span style="font-size:12px;font-weight:700;color:var(--text-secondary)">📋 动态评估与化疗影响</span>
            <span class="badge ${esc(impMeta.badgeClass)}">${esc(impactText)}</span>
          </div>
          <div style="font-size:12.5px;color:${comp.assessment ? 'var(--text-primary)' : 'var(--text-tertiary)'};margin-top:4px;line-height:1.4;white-space:pre-wrap">${esc(comp.assessment || '点击右上角「编辑」补充病情动态评估与后续化疗安排')}</div>
        </div>
      </section>
    `;
  }).join('');

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
      <div class="segmented-control" style="grid-template-columns:1fr 1fr;margin-bottom:0;flex:1">
        <button type="button" class="seg-btn ${scope === 'current' ? 'active' : ''}" data-comp-scope="current">当前阶段 (${curStageComps.length})</button>
        <button type="button" class="seg-btn ${scope === 'all' ? 'active' : ''}" data-comp-scope="all">全部阶段 (${allComps.length})</button>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="comp-top-add-btn" style="flex-shrink:0">+ 新增并发症</button>
    </div>

    <!-- 10 类预设模板一键速建条 -->
    <div class="hub-card" style="padding:8px 10px;margin-bottom:10px">
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:5px;font-weight:600">点击临床模板快速记录（仅类型+日期必填）：</div>
      <div class="tpl-bar-scroll">
        ${templates.map((t) => `
          <button type="button" class="tpl-quick-chip" data-fast-tpl="${esc(t.id)}">+ ${esc(t.label.replace(/\s*\(.*?\)/, ''))}</button>
        `).join('')}
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:10px">
      ${cardsHTML}
    </div>
  `;

  container.querySelectorAll('[data-comp-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.uiState.compScopeByPt[p.id] = btn.getAttribute('data-comp-scope');
      ctx.rerender();
    });
  });

  container.querySelector('#comp-top-add-btn')?.addEventListener('click', () => {
    openComplicationBaseModal(p, null, ctx, curStageId);
  });
  container.querySelector('#comp-empty-add-btn')?.addEventListener('click', () => {
    openComplicationBaseModal(p, null, ctx, curStageId);
  });

  container.querySelectorAll('[data-fast-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openComplicationBaseModal(p, null, ctx, curStageId, btn.getAttribute('data-fast-tpl'));
    });
  });

  container.querySelectorAll('[data-edit-comp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openComplicationBaseModal(p, btn.getAttribute('data-edit-comp'), ctx, curStageId);
    });
  });

  container.querySelectorAll('[data-del-comp]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-del-comp');
      if (!(await confirmDialog({ title: '删除该条并发症记录？', message: '将一并删除其关联的指标检查与治疗用药，且不可恢复。', confirmText: '删除', danger: true }))) return;
      const next = clonePatient(p);
      next.complications = (next.complications || []).filter((x) => x.id !== cid);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除并发症记录');
    });
  });

  // 指标检查增删改
  container.querySelectorAll('[data-add-ct]').forEach((btn) => {
    btn.addEventListener('click', () => openCompTestModal(p, btn.getAttribute('data-add-ct'), null, ctx));
  });
  container.querySelectorAll('[data-edit-ct]').forEach((btn) => {
    btn.addEventListener('click', () => openCompTestModal(p, btn.getAttribute('data-parent-comp'), btn.getAttribute('data-edit-ct'), ctx));
  });
  container.querySelectorAll('[data-del-ct]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-parent-comp');
      const tid = btn.getAttribute('data-del-ct');
      const next = clonePatient(p);
      const targetComp = (next.complications || []).find((x) => x.id === cid);
      if (targetComp) {
        targetComp.tests = (targetComp.tests || []).filter((x) => x.id !== tid);
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) showToast('已删除指标检查');
      }
    });
  });

  // 治疗用药增删改
  container.querySelectorAll('[data-add-tr]').forEach((btn) => {
    btn.addEventListener('click', () => openCompTreatmentModal(p, btn.getAttribute('data-add-tr'), null, ctx));
  });
  container.querySelectorAll('[data-edit-tr]').forEach((btn) => {
    btn.addEventListener('click', () => openCompTreatmentModal(p, btn.getAttribute('data-parent-comp'), btn.getAttribute('data-edit-tr'), ctx));
  });
  container.querySelectorAll('[data-del-tr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-parent-comp');
      const trId = btn.getAttribute('data-del-tr');
      const next = clonePatient(p);
      const targetComp = (next.complications || []).find((x) => x.id === cid);
      if (targetComp) {
        targetComp.treatments = (targetComp.treatments || []).filter((x) => x.id !== trId);
        next.updatedAt = nowISO();
        if (await ctx.savePatient(next)) showToast('已删除治疗用药');
      }
    });
  });
}

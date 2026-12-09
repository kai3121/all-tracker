// 子页 3：基本资料 · 诊断 · 疗效 · 全程化验 · 阶段时间（v5.0：支持三方案路径展示、跨方案低危升级轨迹与时间轴、17项+自定义化验表与智能导入 L1/L2、手机号拨打 R2）
import {
  LR_PROTOCOL_ID,
  TALL_PROTOCOL_ID,
  LAB_FIELDS,
  MRD_METHOD_SHORT,
  checkLabAbnormal,
  nowISO
} from '../constants.js';
import {
  BRANCH_STAGE_PATHS,
  todayStr,
  addDays,
  diffDays,
  isOpenDate,
  sortStageHistory,
  getPatientProtocol,
  resolveStageMeta,
  isTallEtpPatient,
  calcExpectedStageEndDate,
  syncOpenChemoPlansWithMeasurements
} from '../derive.js';
import {
  esc,
  confirmDialog,
  showToast,
  renderAncPltTrendSvgHTML,
  renderMrdTrendStripHTML
} from '../ui.js';
import { openEditBasicModal } from './patient-form.js';
import {
  openMeasurementModal,
  openDiagnosisModal,
  openTreatmentMetaModal,
  openLrUpgradeModal,
  openAdmissionModal,
  openMrdModal,
  openBmModal,
  openLabModal,
  openSmartLabImportModal,
  openNotesModal,
  openStageHistoryModal,
  openSubStartsModal,
  openStageArchiveModal
} from './detail-modals.js';

function clonePatient(p) {
  return typeof structuredClone === 'function' ? structuredClone(p) : JSON.parse(JSON.stringify(p));
}

function formatTimepoint(tp, protoMapOrSingle, patient, fallback) {
  if (!tp) return fallback;
  const searchList = protoMapOrSingle && !protoMapOrSingle.stages
    ? Object.values(protoMapOrSingle)
    : [getPatientProtocol(patient, protoMapOrSingle)].filter(Boolean);
  for (const proto of searchList) {
    for (const st of proto?.stages || []) {
      for (const ev of st.evaluations || []) {
        if (ev.id === tp) return ev.name;
      }
    }
  }
  return tp;
}

function renderBranchStageTimelineHTML(dp, sortedStageHistory, protoMap, patientProto, today) {
  const p = dp.patient;
  const basePath = [...(BRANCH_STAGE_PATHS[dp.branchKey] || BRANCH_STAGE_PATHS.undecided)];
  const currStageId = dp.currentStageEntry?.stageId || null;

  let pathIds;
  if (dp.hasUpgradedFromLr) {
    // 跨方案升级患者：前段按已记录的真实低危+已进入中高危阶段按序排列，后段衔接当前中高危分支的未进入阶段
    pathIds = [];
    for (const sh of sortedStageHistory) {
      if (sh?.stageId && !pathIds.includes(sh.stageId)) {
        pathIds.push(sh.stageId);
      }
    }
    const basePos = currStageId ? basePath.indexOf(currStageId) : -1;
    if (basePos !== -1) {
      for (const nxtSid of basePath.slice(basePos + 1)) {
        if (!pathIds.includes(nxtSid)) pathIds.push(nxtSid);
      }
    }
  } else {
    pathIds = [...basePath];
    for (const sh of sortedStageHistory) {
      if (sh?.stageId && !pathIds.includes(sh.stageId)) {
        pathIds.push(sh.stageId);
      }
    }
  }

  const recordedByStage = new Map();
  sortedStageHistory.forEach((sh, idx) => {
    if (!recordedByStage.has(sh.stageId)) {
      recordedByStage.set(sh.stageId, []);
    }
    recordedByStage.get(sh.stageId).push({ sh, idx });
  });

  const currPathPos = currStageId ? pathIds.indexOf(currStageId) : -1;

  let projectedCursor = null;
  if (dp.currentStageEntry && dp.currentStage) {
    const expEnd = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today, p);
    projectedCursor = expEnd
      ? addDays(expEnd, 1)
      : addDays(dp.currentStageEntry.startDate, Number(dp.currentStage.durationDays));
  }

  const rows = [];
  pathIds.forEach((sid, pos) => {
    const recs = recordedByStage.get(sid);
    const sampleSh = recs?.[0]?.sh || null;
    const stMeta = resolveStageMeta(sid, sampleSh?.protocolId, p, protoMap, sampleSh?.stageName);
    if (!stMeta || !stMeta.id) return;

    if (recs && recs.length > 0) {
      for (const { sh, idx } of recs) {
        const isOpen = isOpenDate(sh.endDate);
        const isCrossProto = Boolean(sh.protocolId && sh.protocolId !== p.protocolId);
        const rawSpan = isOpen
          ? diffDays(sh.startDate, today)
          : diffDays(sh.startDate, sh.endDate);
        const actualDays = rawSpan !== null ? rawSpan + 1 : null;
        const stdDays = Number(stMeta.durationDays) || null;

        let compareText = '';
        if (actualDays !== null && stdDays) {
          if (isOpen) {
            const over = actualDays - stdDays;
            compareText = over > 0
              ? `已进行 ${actualDays} 天 / 标准 ${stdDays} 天（超标准 ${over} 天）`
              : `已进行 ${actualDays} 天 / 标准 ${stdDays} 天`;
          } else {
            const delta = actualDays - stdDays;
            const deltaStr = delta === 0 ? '与标准一致' : (delta > 0 ? `+${delta} 天` : `${delta} 天`);
            compareText = `实际 ${actualDays} 天 / 标准 ${stdDays} 天（${deltaStr}）`;
          }
        }

        const hasSubCycleSupport = Boolean(
          (Array.isArray(stMeta.subCycles) && stMeta.subCycles.length > 0) || stMeta.cycleConfig
        );
        const customSubs = sh.subStarts && typeof sh.subStarts === 'object'
          ? Object.entries(sh.subStarts).filter(([, v]) => Boolean(v))
          : [];
        const subSummaryHTML = customSubs.length > 0
          ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">
              ${customSubs.map(([k, v]) => `<span class="badge badge-placeholder nowrap-date" style="font-size:10.5px">${esc(k)}: ${esc(v)}</span>`).join('')}
            </div>`
          : '';

        rows.push(`
          <div class="branch-stage-row ${isOpen ? 'is-current' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
              <div style="min-width:0;flex:1">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                  <span style="font-weight:700;font-size:14px">${esc(sh.stageName || stMeta.name)}</span>
                  ${isCrossProto ? '<span class="badge badge-placeholder" style="background:var(--amber-soft);color:var(--amber)">原低危方案</span>' : ''}
                  ${isOpen
                    ? '<span class="badge badge-inpatient">当前阶段</span>'
                    : '<span class="badge badge-outpatient">已完成</span>'
                  }
                </div>
                <div class="stage-date-range">
                  <span class="nowrap-date">开始：<strong>${esc(sh.startDate)}</strong></span>
                  <span class="date-sep">·</span>
                  <span class="nowrap-date">结束：${isOpen ? '进行中' : `<strong>${esc(sh.endDate)}</strong>`}</span>
                </div>
                ${compareText ? `
                  <div style="font-size:12px;color:${isOpen && actualDays !== null && stdDays && actualDays > stdDays ? 'var(--red)' : 'var(--accent)'};font-weight:500;margin-top:2px">
                    ${esc(compareText)}
                  </div>
                ` : ''}
                ${subSummaryHTML}
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0">
                <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">
                  <button type="button" class="btn btn-secondary btn-xs" data-arch-sh="${idx}">阶段档案</button>
                  <button type="button" class="btn btn-soft btn-xs" data-edit-sh="${idx}">${isOpen ? '改开始日' : '改时间'}</button>
                  <button type="button" class="btn btn-danger btn-xs" data-del-sh="${idx}">删</button>
                </div>
                ${hasSubCycleSupport
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-substarts-sh="${idx}">周期/周开始日</button>`
                  : ''
                }
              </div>
            </div>
          </div>
        `);
      }
      return;
    }

    const isPriorMissing = !dp.hasUpgradedFromLr && (dp.status === 'archived' || (currPathPos !== -1 && pos < currPathPos));
    if (isPriorMissing) {
      rows.push(`
        <div class="branch-stage-row is-missing">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div>
              <div style="font-weight:650;font-size:13.5px">
                ${esc(stMeta.name)} <span class="badge badge-placeholder">未记录</span>
              </div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">
                标准时长 ${stMeta.durationDays} 天 · 点击右侧补录历史开始时间
              </div>
            </div>
            <button type="button" class="btn btn-soft btn-xs" data-backfill-stage="${esc(sid)}">补录开始时间</button>
          </div>
        </div>
      `);
      return;
    }

    const projStart = projectedCursor;
    if (projectedCursor && Number(stMeta.durationDays) > 0) {
      projectedCursor = addDays(projectedCursor, Number(stMeta.durationDays));
    }
    rows.push(`
      <div class="branch-stage-row is-upcoming">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div>
            <div style="font-weight:600;font-size:13.5px;color:var(--text-secondary)">
              ${esc(stMeta.name)} <span class="badge badge-outpatient">待进入</span>
            </div>
            <div style="font-size:12px;color:var(--text-tertiary);margin-top:2px">
              标准 ${stMeta.durationDays} 天${projStart ? ` · <span class="nowrap-date">预计约 ${esc(projStart)} 启动</span>` : ''}
            </div>
          </div>
        </div>
      </div>
    `);
  });

  if (dp.branchKey === 'undecided' || dp.branchKey === 'random_pending') {
    const noteText = dp.branchKey === 'undecided'
      ? '注：当前尚未到「是否随机」决策点，推进 PVDL 选择分支后将自动展开完整的巩固治疗阶段序列。'
      : '注：当前尚未选定随机 A/B 组，确定 A/B 组后将展开对应的 Blina + HD-MTX 阶段序列。';
    rows.splice(
      dp.branchKey === 'undecided' ? 1 : 2,
      0,
      `<div style="font-size:12px;color:var(--amber);background:var(--amber-soft);padding:7px 10px;border-radius:8px">${esc(noteText)}</div>`
    );
  }

  return `<div class="branch-path-list">${rows.join('')}</div>`;
}

export function renderPatientProfileView(container, dp, ctx) {
  if (!dp) return;
  const p = dp.patient;
  const protoMap = ctx.protocols && Object.keys(ctx.protocols).length > 0 ? ctx.protocols : ctx.protocol;
  const patientProto = dp.protocol || getPatientProtocol(p, protoMap);
  const today = todayStr();
  const collapsed = ctx.uiState.collapsedSections || {};
  const isCollapsed = (sec) => Boolean(collapsed[sec]);

  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const phoneClean = String(p.phone || '').trim();
  const sortedMeasurements = (p.measurements || [])
    .map((m, idx) => ({ m, idx }))
    .sort((a, b) => String(b.m.date || '').localeCompare(String(a.m.date || '')));

  const sortedAdmissions = [...(p.admissions || [])]
    .sort((a, b) => String(b.admitDate || '').localeCompare(String(a.admitDate || '')));

  const sortedMrd = [...(p.mrd || [])]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const sortedBm = [...(p.bmAssessments || [])]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const sortedLabs = [...(p.labs || [])]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const sortedStageHistory = sortStageHistory(p.stageHistory || []);

  const diag = p.diagnosis || {};
  const hasDiag = Boolean(diag.immunophenotype || diag.riskGroup || diag.fusionGenes || diag.karyotype || diag.cnsStatus);

  const dnr = dp.dnrSummary;
  const isOverDnr = dnr.executedMgM2 > dnr.limitMgM2;

  // 按方案自适应入组与路径配置 KV 行
  let treatMetaRowsHTML = `
    <div class="kv-row"><span class="kv-label">当前执行方案</span><span class="kv-val"><strong>${esc(patientProto?.name || dp.protocolShortName)}</strong></span></div>
    <div class="kv-row"><span class="kv-label">入组日期</span><span class="kv-val"><span class="nowrap-date">${esc(p.enrollDate)}</span>（第 ${dp.enrollDay ?? '—'} 天）</span></div>
  `;
  if (p.protocolId === LR_PROTOCOL_ID) {
    const m2Text = p.protocolOptions?.lrMaint2Mode === 'reduced' ? '减强维持 2（4 周期 = 32 周）' : '标准维持 2（9 周期 = 72 周）';
    const b2Text = p.protocolOptions?.lrDidSecondBlina === false ? '不开展（后续不可省略再诱导2）' : '开展 / 计划开展';
    treatMetaRowsHTML += `
      <div class="kv-row"><span class="kv-label">第 2 次 Blina-14</span><span class="kv-val">${esc(b2Text)}</span></div>
      <div class="kv-row"><span class="kv-label">维持治疗 2 模式</span><span class="kv-val">${esc(m2Text)}</span></div>
    `;
  } else if (p.protocolId === TALL_PROTOCOL_ID) {
    const tSubText = isTallEtpPatient(p) ? 'ETP / near-ETP 主线' : 'non-ETP 主线';
    const brMap = { das: 'D46<0.01% · CAT+达沙替尼', hht_a: 'D46≥0.01% · HHT A组 (1 mg/m²)', hht_b: 'D46≥0.01% · HHT B组 (2 mg/m²)' };
    const d46Text = isTallEtpPatient(p) ? '不适用（ETP主线）' : (brMap[p.protocolOptions?.tNonEtpD46Branch] || '待 D46 分流');
    treatMetaRowsHTML += `
      <div class="kv-row"><span class="kv-label">T-ALL 分型主线</span><span class="kv-val">${esc(tSubText)}</span></div>
      <div class="kv-row"><span class="kv-label">non-ETP D46 分流</span><span class="kv-val">${esc(d46Text)}</span></div>
    `;
  } else {
    treatMetaRowsHTML += `
      <div class="kv-row"><span class="kv-label">是否随机</span><span class="kv-val">${p.randomized === true ? '是（随机分支）' : (p.randomized === false ? '否（非随机分支）' : '未到决策点')}</span></div>
      <div class="kv-row"><span class="kv-label">随机分组</span><span class="kv-val">${p.arm ? `${esc(p.arm)}组` : '—'}</span></div>
    `;
  }

  const transitionsHTML = dp.hasUpgradedFromLr ? `
    <div class="sub-header">
      <span>方案升级转换轨迹（${p.protocolTransitions.length}）</span>
    </div>
    <div class="record-list">
      ${p.protocolTransitions.map((tr) => {
        const fromSt = resolveStageMeta(tr.fromStageId, tr.fromProtocolId, p, protoMap)?.name || tr.fromStageId;
        const toSt = resolveStageMeta(tr.toStageId, tr.toProtocolId, p, protoMap)?.name || tr.toStageId;
        return `
          <div class="record-item">
            <div class="record-main">
              <div class="record-title">低危 B-ALL（${esc(fromSt)}） → 中高危 B-ALL（${esc(toSt)}）</div>
              <div class="record-meta"><span class="nowrap-date">${esc(tr.date)}</span> · ${esc(tr.reason)}</div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  ` : '';

  container.innerHTML = `
    <!-- 顶部柔红霉素（DNR）累积剂量进度条 -->
    <section class="dnr-progress-card" aria-label="柔红霉素累积剂量">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span style="font-size:13.5px;font-weight:750">
          ❤️ 柔红霉素 (DNR) 累积剂量
        </span>
        <span style="font-size:14px;font-weight:800;color:${isOverDnr ? 'var(--red)' : 'var(--accent)'}">
          ${esc(dnr.executedMgM2)} / ${esc(dnr.limitMgM2)} mg/m²
        </span>
      </div>
      <div class="dnr-bar-track">
        <div class="dnr-bar-fill ${isOverDnr ? 'is-over' : ''}" style="width:${dnr.percentExecuted}%"></div>
      </div>
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;font-size:11.5px;color:var(--text-secondary)">
        <span>已勾选执行 ${esc(dnr.executedMgM2)} mg/m²（已排计划 ${esc(dnr.plannedMgM2)} mg/m²）</span>
        <span>按用药表记录统计${dnr.hasUnplannedDnrHistory ? '（部分历史阶段未生成用药表）' : ''}</span>
      </div>
    </section>

    <!-- 1. 基本信息与身高体重/BSA -->
    <section class="section-card ${isCollapsed('pf_basic') ? 'collapsed' : ''}" data-sec="pf_basic">
      <button type="button" class="section-header" data-sec-toggle="pf_basic">
        <span>基本信息与体表面积</span>
        <span class="section-header-right">
          <span>BSA ${dp.bsaText ? `${esc(dp.bsaText)} m²` : '未测'}</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="kv-list">
          <div class="kv-row"><span class="kv-label">姓名缩写</span><span class="kv-val">${esc(p.initials)}</span></div>
          <div class="kv-row"><span class="kv-label">所属方案</span><span class="kv-val"><span class="proto-tag-pill" style="border-color:${esc(dp.protocolAccentColor)};color:${esc(dp.protocolAccentColor)}">${esc(dp.protocolShortName)}</span></span></div>
          <div class="kv-row"><span class="kv-label">住院号</span><span class="kv-val">${esc(p.mrn)}</span></div>
          <div class="kv-row"><span class="kv-label">性别</span><span class="kv-val">${sexLabel}（${esc(p.sex)}）</span></div>
          <div class="kv-row"><span class="kv-label">出生日期 / 年龄</span><span class="kv-val"><span class="nowrap-date">${esc(p.birthDate)}</span>（${esc(dp.ageText)}${dp.ageMonths !== null ? ` · ${dp.ageMonths}月龄` : ''}）</span></div>
          <div class="kv-row"><span class="kv-label">家属联系电话</span><span class="kv-val">${phoneClean ? `<a href="tel:${esc(phoneClean)}" class="phone-call-pill">📞 ${esc(phoneClean)}</a>` : '<span style="color:var(--text-tertiary)">未填写</span>'}</span></div>
          <div class="kv-row"><span class="kv-label">体表面积 (Mosteller)</span><span class="kv-val">${dp.bsaText ? `<strong>${esc(dp.bsaText)} m²</strong>` : '待录入身高体重'}</span></div>
        </div>
        <div style="margin-top:8px;display:flex;justify-content:flex-end">
          <button type="button" class="btn btn-soft btn-xs" id="edit-basic-btn">编辑基本信息 / 电话</button>
        </div>

        <div class="sub-header">
          <span>身高体重记录（${sortedMeasurements.length}）</span>
          <button type="button" class="btn btn-soft btn-xs" id="add-meas-btn">+ 新增</button>
        </div>
        ${sortedMeasurements.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-tertiary)">暂无身高体重记录</div>`
          : `<div class="record-list">
              ${sortedMeasurements.map(({ m, idx }) => {
                const singleBsa = m.heightCm > 0 && m.weightKg > 0
                  ? Math.sqrt((m.heightCm * m.weightKg) / 3600).toFixed(2)
                  : '—';
                return `
                  <div class="record-item">
                    <div class="record-main">
                      <div class="record-title">身高 ${esc(m.heightCm ?? '—')} cm · 体重 ${esc(m.weightKg ?? '—')} kg</div>
                      <div class="record-meta"><span class="nowrap-date">${esc(m.date)}</span> · BSA ${singleBsa} m²</div>
                    </div>
                    <div class="record-actions">
                      <button type="button" class="btn btn-secondary btn-xs" data-edit-meas="${idx}">编辑</button>
                      <button type="button" class="btn btn-danger btn-xs" data-del-meas="${idx}">删除</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`
        }
      </div>
    </section>

    <!-- 2. 诊断信息 -->
    <section class="section-card ${isCollapsed('pf_diag') ? 'collapsed' : ''}" data-sec="pf_diag">
      <button type="button" class="section-header" data-sec-toggle="pf_diag">
        <span>诊断信息</span>
        <span class="section-header-right">
          <span>${esc(diag.riskGroup || '待完善')}${diag.cnsStatus ? ` · ${esc(diag.cnsStatus)}` : ''}</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="kv-list">
          <div class="kv-row"><span class="kv-label">免疫分型</span><span class="kv-val">${esc(diag.immunophenotype || '—')}</span></div>
          <div class="kv-row"><span class="kv-label">危险度分组</span><span class="kv-val">${esc(diag.riskGroup || '—')}</span></div>
          <div class="kv-row"><span class="kv-label">融合基因 / 突变</span><span class="kv-val">${esc(diag.fusionGenes || '—')}</span></div>
          <div class="kv-row"><span class="kv-label">染色体核型</span><span class="kv-val">${esc(diag.karyotype || '—')}</span></div>
          <div class="kv-row"><span class="kv-label">CNS 状态</span><span class="kv-val">${esc(diag.cnsStatus || '—')}</span></div>
        </div>
        <div style="margin-top:10px;display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn btn-soft btn-xs" id="edit-diag-btn">${hasDiag ? '编辑诊断' : '+ 录入诊断'}</button>
          ${hasDiag ? `<button type="button" class="btn btn-danger btn-xs" id="clear-diag-btn">清空</button>` : ''}
        </div>
      </div>
    </section>

    <!-- 3. 疗效评估（MRD / 骨髓） -->
    <section class="section-card ${isCollapsed('pf_efficacy') ? 'collapsed' : ''}" data-sec="pf_efficacy">
      <button type="button" class="section-header" data-sec-toggle="pf_efficacy">
        <span>疗效评估（MRD / 骨髓）</span>
        <span class="section-header-right">
          <span>MRD ${sortedMrd.length} · 骨髓 ${sortedBm.length}</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="sub-header" style="margin-top:10px">
          <span>MRD 转阴趋势与记录（${sortedMrd.length}）</span>
          <button type="button" class="btn btn-soft btn-xs" id="add-mrd-btn">+ 新增 MRD</button>
        </div>
        ${renderMrdTrendStripHTML(p.mrd || [], patientProto)}
        ${sortedMrd.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-tertiary)">暂无 MRD 记录</div>`
          : `<div class="record-list">
              ${sortedMrd.map((m) => {
                const mBadge = MRD_METHOD_SHORT[m.method] || m.method || '流式';
                const isNeg = m.belowLimit === true || String(m.value || '').startsWith('<');
                return `
                  <div class="record-item">
                    <div class="record-main">
                      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                        <span class="badge ${m.method === 'NGS' ? 'badge-inpatient' : 'badge-outpatient'}">${esc(mBadge)}</span>
                        <span class="record-title" style="color:${isNeg ? 'var(--green)' : 'var(--red)'}">${esc(m.value)}</span>
                        <span style="font-size:12.5px;color:var(--text-secondary)">· ${esc(formatTimepoint(m.timepoint, protoMap, p, 'MRD检测'))}</span>
                      </div>
                      <div class="record-meta"><span class="nowrap-date">${esc(m.date)}</span>${m.note ? ` · ${esc(m.note)}` : ''}</div>
                    </div>
                    <div class="record-actions">
                      <button type="button" class="btn btn-secondary btn-xs" data-edit-mrd="${esc(m.id)}">编辑</button>
                      <button type="button" class="btn btn-danger btn-xs" data-del-mrd="${esc(m.id)}">删除</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`
        }

        <div class="sub-header">
          <span>骨髓评估（${sortedBm.length}）</span>
          <button type="button" class="btn btn-soft btn-xs" id="add-bm-btn">+ 新增骨髓</button>
        </div>
        ${sortedBm.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-tertiary)">暂无骨髓评估记录</div>`
          : `<div class="record-list">
              ${sortedBm.map((b) => `
                <div class="record-item">
                  <div class="record-main">
                    <div class="record-title">${esc(b.result)} <span style="font-weight:400;color:var(--text-secondary)">· ${esc(formatTimepoint(b.timepoint, protoMap, p, '骨髓形态'))}</span></div>
                    <div class="record-meta"><span class="nowrap-date">${esc(b.date)}</span>${b.note ? ` · ${esc(b.note)}` : ''}</div>
                  </div>
                  <div class="record-actions">
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-bm="${esc(b.id)}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-bm="${esc(b.id)}">删除</button>
                  </div>
                </div>
              `).join('')}
            </div>`
        }
      </div>
    </section>

    <!-- 4. 全程化验表（17项标准指标 + 自定义项 + 离线智能导入） -->
    <section class="section-card ${isCollapsed('pf_labs') ? 'collapsed' : ''}" data-sec="pf_labs">
      <button type="button" class="section-header" data-sec-toggle="pf_labs">
        <span>全程化验记录（17项+自定义）</span>
        <span class="section-header-right">
          <span>共 ${sortedLabs.length} 次</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="sub-header" style="margin-top:10px">
          <span>全程血象趋势与化验（异常自动高亮）</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-primary btn-xs" id="smart-lab-btn">✨ 智能导入</button>
            <button type="button" class="btn btn-soft btn-xs" id="add-lab-btn">+ 手动新增</button>
          </div>
        </div>
        ${renderAncPltTrendSvgHTML(p.labs || [], { maxPoints: 8 })}
        ${sortedLabs.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-tertiary)">暂无化验记录</div>`
          : `
            <div class="lab-table-wrap">
              <table class="lab-table">
                <thead>
                  <tr>
                    <th>日期</th>
                    ${LAB_FIELDS.map((f) => `<th>${esc(f.short)}<span class="th-unit">${esc(f.shortUnit)}</span></th>`).join('')}
                    <th>自定义项</th>
                    <th>备注</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${sortedLabs.map((l) => {
                    const customSummary = Array.isArray(l.customItems) && l.customItems.length > 0
                      ? l.customItems.map((ci) => `${ci.name}:${ci.value}${ci.unit ? ci.unit : ''}${ci.flag && ci.flag !== 'N' ? ci.flag : ''}`).join('；')
                      : '—';
                    return `
                      <tr>
                        <td style="font-weight:600" class="nowrap-date">${esc(l.date.slice(5))}</td>
                        ${LAB_FIELDS.map((f) => {
                          const val = l[f.key];
                          const chk = checkLabAbnormal(f.key, val);
                          const cls = chk.level === 'critical' ? 'lab-abnormal' : (chk.level === 'warn' ? 'lab-warn' : '');
                          const text = val === null || val === undefined || val === '' ? '—' : `${val}${chk.arrow}`;
                          return `<td class="${cls}" title="${esc(chk.reason || `${f.fullLabel} (${f.unit})`)}">${esc(text)}</td>`;
                        }).join('')}
                        <td style="font-size:11.5px;color:var(--text-secondary);max-width:160px;overflow:hidden;text-overflow:ellipsis" title="${esc(customSummary)}">${esc(customSummary)}</td>
                        <td style="color:var(--text-secondary);max-width:120px;overflow:hidden;text-overflow:ellipsis">${esc(l.note || '—')}</td>
                        <td>
                          <button type="button" style="color:var(--accent);font-weight:600;margin-right:4px" data-edit-lab="${esc(l.id)}">改</button>
                          <button type="button" style="color:var(--red);font-weight:600" data-del-lab="${esc(l.id)}">删</button>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-top:5px;line-height:1.4">
              左右滑动查看全部 17 项标准指标（血常规/肝肾功/电解质/白蛋白/CRP/降钙素原PCT/Fib/D-二聚体）及自定义扩展项。
            </div>
          `
        }
      </div>
    </section>

    <!-- 5. 治疗阶段与开始时间（全路径修改、跨方案历史与 subStarts） -->
    <section class="section-card ${isCollapsed('pf_timeline') ? 'collapsed' : ''}" data-sec="pf_timeline">
      <button type="button" class="section-header" data-sec-toggle="pf_timeline">
        <span>治疗阶段与开始时间</span>
        <span class="section-header-right">
          <span>已记 ${sortedStageHistory.length} 阶段</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="sub-header" style="margin-top:10px">
          <span>分支阶段路径（${esc(dp.branchLabel)}）</span>
          <button type="button" class="btn btn-soft btn-xs" id="add-sh-btn">+ 手动新增阶段</button>
        </div>
        ${renderBranchStageTimelineHTML(dp, sortedStageHistory, protoMap, patientProto, today)}
      </div>
    </section>

    <!-- 6. 入组路径配置 · 方案升级记录 · 住院记录 · 综合备注 -->
    <section class="section-card ${isCollapsed('pf_adm') ? 'collapsed' : ''}" data-sec="pf_adm">
      <button type="button" class="section-header" data-sec-toggle="pf_adm">
        <span>入组路径 · 住院记录 · 综合备注</span>
        <span class="section-header-right">
          <span>入组第 ${dp.enrollDay ?? '—'} 天</span>
          <span class="chevron">▾</span>
        </span>
      </button>
      <div class="section-body">
        <div class="kv-list">
          ${treatMetaRowsHTML}
        </div>
        <div style="margin-top:8px;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
          ${p.protocolId === LR_PROTOCOL_ID && dp.canUpgradeToIhr && dp.status !== 'archived'
            ? `<button type="button" class="btn btn-soft btn-xs" id="pf-lr-upgrade-btn" style="color:var(--amber);background:var(--amber-soft);font-weight:700">转入中高危 B-ALL 方案</button>`
            : ''
          }
          <button type="button" class="btn btn-soft btn-xs" id="edit-treat-meta-btn">编辑入组/路径配置</button>
        </div>

        ${transitionsHTML}

        <div class="sub-header">
          <span>住院记录（${sortedAdmissions.length}）</span>
          <button type="button" class="btn btn-soft btn-xs" id="add-adm-btn">+ 新增</button>
        </div>
        ${sortedAdmissions.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-tertiary)">暂无住院记录</div>`
          : `<div class="record-list">
              ${sortedAdmissions.map((adm) => {
                const open = isOpenDate(adm.dischargeDate);
                const rawDiff = open
                  ? diffDays(adm.admitDate, today)
                  : diffDays(adm.admitDate, adm.dischargeDate);
                const stayDays = rawDiff !== null ? rawDiff + 1 : null;
                return `
                  <div class="record-item">
                    <div class="record-main">
                      <div class="record-title">
                        ${esc(adm.bed)}床 ${open ? '<span class="badge badge-inpatient">在院中</span>' : ''}
                      </div>
                      <div class="record-meta">
                        <span class="nowrap-date">${esc(adm.admitDate)}</span> 至 <span class="nowrap-date">${open ? '今' : esc(adm.dischargeDate)}</span>（${stayDays !== null ? `${stayDays} 天` : '—'}）
                      </div>
                    </div>
                    <div class="record-actions">
                      <button type="button" class="btn btn-secondary btn-xs" data-edit-adm="${esc(adm.id)}">编辑</button>
                      <button type="button" class="btn btn-danger btn-xs" data-del-adm="${esc(adm.id)}">删除</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`
        }

        <div class="sub-header">
          <span>综合临床备注</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-soft btn-xs" id="edit-notes-btn">${p.notes ? '编辑备注' : '+ 添加备注'}</button>
            ${p.notes ? `<button type="button" class="btn btn-danger btn-xs" id="clear-notes-btn">清空</button>` : ''}
          </div>
        </div>
        <div style="background:var(--bg-grouped);border-radius:9px;padding:10px;font-size:13.5px;white-space:pre-wrap;color:${p.notes ? 'var(--text-primary)' : 'var(--text-tertiary)'}">${esc(p.notes || '暂无综合备注')}</div>
      </div>
    </section>

    <!-- 7. 底部独立危险操作区 -->
    <section class="danger-zone-card" aria-label="危险操作区">
      <div style="font-size:12px;color:var(--text-tertiary);margin-bottom:8px;text-align:center">
        危险操作：永久删除后无法恢复，删除前建议在「设置」中导出 JSON 备份
      </div>
      <button type="button" class="btn btn-danger" id="act-delete-patient-btn" style="width:100%">删除患者（${esc(p.initials)}）</button>
    </section>
  `;

  container.querySelectorAll('[data-sec-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = btn.getAttribute('data-sec-toggle');
      ctx.uiState.collapsedSections = ctx.uiState.collapsedSections || {};
      ctx.uiState.collapsedSections[sec] = !ctx.uiState.collapsedSections[sec];
      btn.closest('.section-card')?.classList.toggle('collapsed', ctx.uiState.collapsedSections[sec]);
    });
  });

  container.querySelector('#edit-basic-btn')?.addEventListener('click', () => openEditBasicModal(p, ctx));
  container.querySelector('#add-meas-btn')?.addEventListener('click', () => openMeasurementModal(p, null, ctx));
  container.querySelectorAll('[data-edit-meas]').forEach((b) => {
    b.addEventListener('click', () => openMeasurementModal(p, Number(b.getAttribute('data-edit-meas')), ctx));
  });
  container.querySelectorAll('[data-del-meas]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除该条记录？', message: '删除后将按剩余最近身高体重自动同步当前阶段未用药剂量，是否确认？', confirmText: '删除', danger: true }))) return;
      const next = clonePatient(p);
      next.measurements.splice(Number(b.getAttribute('data-del-meas')), 1);
      syncOpenChemoPlansWithMeasurements(next, protoMap, todayStr());
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除并同步当前阶段剂量基准');
    });
  });

  container.querySelector('#edit-diag-btn')?.addEventListener('click', () => openDiagnosisModal(p, ctx));
  container.querySelector('#clear-diag-btn')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '清空诊断信息？', message: '将清空当前填写的诊断字段。', confirmText: '清空', danger: true }))) return;
    const next = clonePatient(p);
    next.diagnosis = { ...next.diagnosis, immunophenotype: '', riskGroup: '', fusionGenes: '', karyotype: '', cnsStatus: '' };
    next.updatedAt = nowISO();
    if (await ctx.savePatient(next)) showToast('已清空诊断信息');
  });

  container.querySelector('#add-mrd-btn')?.addEventListener('click', () => openMrdModal(p, null, ctx));
  container.querySelectorAll('[data-edit-mrd]').forEach((b) => {
    b.addEventListener('click', () => openMrdModal(p, b.getAttribute('data-edit-mrd'), ctx));
  });
  container.querySelectorAll('[data-del-mrd]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除 MRD 记录？', message: '删除后无法恢复，是否确认？', confirmText: '删除', danger: true }))) return;
      const id = b.getAttribute('data-del-mrd');
      const next = clonePatient(p);
      next.mrd = (next.mrd || []).filter((x) => x.id !== id);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除');
    });
  });

  container.querySelector('#add-bm-btn')?.addEventListener('click', () => openBmModal(p, null, ctx));
  container.querySelectorAll('[data-edit-bm]').forEach((b) => {
    b.addEventListener('click', () => openBmModal(p, b.getAttribute('data-edit-bm'), ctx));
  });
  container.querySelectorAll('[data-del-bm]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除骨髓评估？', message: '删除后无法恢复，是否确认？', confirmText: '删除', danger: true }))) return;
      const id = b.getAttribute('data-del-bm');
      const next = clonePatient(p);
      next.bmAssessments = (next.bmAssessments || []).filter((x) => x.id !== id);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除');
    });
  });

  // 常规化验（智能导入 & 手动新增）
  container.querySelector('#smart-lab-btn')?.addEventListener('click', () => openSmartLabImportModal(p, ctx));
  container.querySelector('#add-lab-btn')?.addEventListener('click', () => openLabModal(p, null, ctx));
  container.querySelectorAll('[data-edit-lab]').forEach((b) => {
    b.addEventListener('click', () => openLabModal(p, b.getAttribute('data-edit-lab'), ctx));
  });
  container.querySelectorAll('[data-del-lab]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除化验记录？', message: '删除后无法恢复，是否确认？', confirmText: '删除', danger: true }))) return;
      const id = b.getAttribute('data-del-lab');
      const next = clonePatient(p);
      next.labs = (next.labs || []).filter((x) => x.id !== id);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除');
    });
  });

  container.querySelector('#add-sh-btn')?.addEventListener('click', () => openStageHistoryModal(p, null, ctx));
  container.querySelectorAll('[data-arch-sh]').forEach((b) => {
    b.addEventListener('click', () => openStageArchiveModal(p, Number(b.getAttribute('data-arch-sh')), ctx));
  });
  container.querySelectorAll('[data-edit-sh]').forEach((b) => {
    b.addEventListener('click', () => openStageHistoryModal(p, Number(b.getAttribute('data-edit-sh')), ctx));
  });
  container.querySelectorAll('[data-substarts-sh]').forEach((b) => {
    b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-substarts-sh'));
      const sh = sortedStageHistory[idx];
      const st = sh ? resolveStageMeta(sh.stageId, sh.protocolId, p, protoMap, sh.stageName) : null;
      if (sh && st) openSubStartsModal(p, idx, st, ctx);
    });
  });

  container.querySelectorAll('[data-backfill-stage]').forEach((b) => {
    b.addEventListener('click', () => {
      const sid = b.getAttribute('data-backfill-stage');
      const st = patientProto?.stagesById?.[sid];
      if (!st) return;
      const stdDur = Number(st.durationDays) || 14;

      const pathIds = BRANCH_STAGE_PATHS[dp.branchKey] || BRANCH_STAGE_PATHS.undecided;
      const pos = pathIds.indexOf(sid);
      let nextRecorded = null;
      let prevRecorded = null;
      if (pos !== -1) {
        for (let k = pos + 1; k < pathIds.length; k++) {
          const hit = sortedStageHistory.find((sh) => sh.stageId === pathIds[k]);
          if (hit) { nextRecorded = hit; break; }
        }
        for (let k = pos - 1; k >= 0; k--) {
          const hits = sortedStageHistory.filter((sh) => sh.stageId === pathIds[k]);
          if (hits.length > 0) { prevRecorded = hits[hits.length - 1]; break; }
        }
      }
      if (!nextRecorded && dp.currentStageEntry) nextRecorded = dp.currentStageEntry;

      const firstSid = patientProto?.stages?.[0]?.id || 'pvdl';
      let defaultStart;
      let defaultEnd;
      if (nextRecorded && nextRecorded.startDate) {
        defaultEnd = addDays(nextRecorded.startDate, -1);
        defaultStart = (sid === firstSid && p.enrollDate && diffDays(p.enrollDate, defaultEnd) >= 0)
          ? p.enrollDate
          : addDays(nextRecorded.startDate, -stdDur);
        if (prevRecorded && prevRecorded.endDate) {
          const minStart = addDays(prevRecorded.endDate, 1);
          if (minStart && diffDays(minStart, defaultStart) < 0 && diffDays(minStart, defaultEnd) >= 0) {
            defaultStart = minStart;
          }
        }
        if (diffDays(defaultStart, defaultEnd) < 0) defaultEnd = defaultStart;
      } else {
        defaultStart = sid === firstSid && p.enrollDate ? p.enrollDate : addDays(today, -stdDur);
        defaultEnd = addDays(defaultStart, stdDur - 1);
      }

      openStageHistoryModal(p, null, ctx, {
        stageId: sid,
        startDate: defaultStart,
        endDate: defaultEnd,
        lockStage: true
      });
    });
  });

  container.querySelectorAll('[data-del-sh]').forEach((b) => {
    b.addEventListener('click', async () => {
      const idx = Number(b.getAttribute('data-del-sh'));
      const target = sortedStageHistory[idx];
      if (!target) return;

      if (sortedStageHistory.length <= 1) {
        showToast(p.archived ? '归档患者至少需保留一条历史阶段' : '在治患者无前一阶段可回退，禁止删除唯一阶段');
        return;
      }

      const deletingOpen = !p.archived && isOpenDate(target.endDate);
      const msg = deletingOpen
        ? '删除当前进行中的阶段后，将自动重新打开前一阶段使其恢复为进行中状态，是否确认？'
        : '删除该条历史阶段记录后无法恢复，是否确认？';

      if (!(await confirmDialog({ title: '删除阶段记录？', message: msg, confirmText: '删除', danger: true }))) return;

      const next = clonePatient(p);
      const list = sortStageHistory(next.stageHistory || []);
      list.splice(idx, 1);

      if (!next.archived && list.length > 0 && !list.some((s) => isOpenDate(s.endDate))) {
        const reopenPos = Math.min(Math.max(0, idx - 1), list.length - 1);
        list[reopenPos].endDate = null;
      }
      next.stageHistory = sortStageHistory(list);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) {
        showToast(deletingOpen ? '已删除当前阶段并回退至前一阶段' : '已删除阶段记录');
      }
    });
  });

  container.querySelector('#pf-lr-upgrade-btn')?.addEventListener('click', () => {
    openLrUpgradeModal(p, ctx, dp.lrUpgradeAlert);
  });
  container.querySelector('#edit-treat-meta-btn')?.addEventListener('click', () => openTreatmentMetaModal(p, ctx));
  container.querySelector('#add-adm-btn')?.addEventListener('click', () => openAdmissionModal(p, null, ctx, 'full'));
  container.querySelectorAll('[data-edit-adm]').forEach((b) => {
    b.addEventListener('click', () => openAdmissionModal(p, b.getAttribute('data-edit-adm'), ctx, 'full'));
  });
  container.querySelectorAll('[data-del-adm]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除住院记录？', message: '删除后患者在院/出院状态将自动重新计算。', confirmText: '删除', danger: true }))) return;
      const id = b.getAttribute('data-del-adm');
      const next = clonePatient(p);
      next.admissions = (next.admissions || []).filter((x) => x.id !== id);
      next.updatedAt = nowISO();
      if (await ctx.savePatient(next)) showToast('已删除住院记录');
    });
  });

  container.querySelector('#edit-notes-btn')?.addEventListener('click', () => openNotesModal(p, ctx));
  container.querySelector('#clear-notes-btn')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '清空综合备注？', message: '确定清空当前综合备注内容吗？', confirmText: '清空', danger: true }))) return;
    const next = clonePatient(p);
    next.notes = '';
    next.updatedAt = nowISO();
    if (await ctx.savePatient(next)) showToast('已清空备注');
  });

  container.querySelector('#act-delete-patient-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '确认删除患者？',
      message: `将永久删除患者 ${p.initials}（住院号 ${p.mrn}）的全部治疗阶段、用药表、并发症与化验记录，且无法撤销。`,
      confirmText: '永久删除',
      cancelText: '取消',
      danger: true
    });
    if (!ok) return;
    if (await ctx.removePatient(p.id)) {
      showToast(`已删除患者 ${p.initials}`);
      ctx.goBack();
    }
  });
}

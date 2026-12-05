// 派生字段计算、v1/v2/v3→v4 无损迁移、二维化疗执行矩阵、身高体重自动联动、顺延、CCR计算、阶段更改、评估跳过、阶段打包档案与日历/排序引擎（严格依据 docs/02_数据结构.md v4.0）
import {
  PROTOCOL_VERSION,
  DNR_LIMIT_MG_M2,
  V1_STAGE_MIGRATION_MAP,
  IT_DOSE_TIERS,
  TRIAZOLE_DRUG_REGEX,
  DEFAULT_COMPLICATION_TEMPLATES,
  DEFAULT_FORM_OPTIONS,
  STATUS_META,
  EVAL_TYPE_SHORT,
  TODO_CATEGORIES,
  MRD_METHOD_SHORT,
  genId,
  nowISO
} from './constants.js';

const MS_PER_DAY = 86400000;

export function todayStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseYMD(str) {
  if (!str || typeof str !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const dt = new Date(utc);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, utc };
}

function ymdToUTC(str) {
  const p = parseYMD(str);
  return p ? p.utc : null;
}

export function diffDays(fromDateStr, toDateStr) {
  const a = ymdToUTC(fromDateStr);
  const b = ymdToUTC(toDateStr);
  if (a === null || b === null) return null;
  return Math.round((b - a) / MS_PER_DAY);
}

export function addDays(dateStr, deltaDays) {
  const base = ymdToUTC(dateStr);
  if (base === null || !Number.isFinite(deltaDays)) return null;
  const dt = new Date(base + Math.round(deltaDays) * MS_PER_DAY);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isOpenDate(val) {
  return val === null || val === undefined || val === '';
}

export function sortStageHistory(stageHistory = []) {
  return [...stageHistory].sort((a, b) => {
    const cmp = String(a?.startDate || '').localeCompare(String(b?.startDate || ''));
    if (cmp !== 0) return cmp;
    const aOpen = isOpenDate(a?.endDate);
    const bOpen = isOpenDate(b?.endDate);
    if (aOpen !== bOpen) return aOpen ? 1 : -1;
    return 0;
  });
}

export function inferStageIdByDate(sortedSh, dateStr) {
  if (!Array.isArray(sortedSh) || sortedSh.length === 0) return 'pvdl';
  if (!parseYMD(dateStr)) {
    return sortedSh[sortedSh.length - 1]?.stageId || 'pvdl';
  }
  for (const sh of sortedSh) {
    const endBound = isOpenDate(sh.endDate) ? '9999-12-31' : sh.endDate;
    if (sh.startDate <= dateStr && dateStr <= endBound) {
      return sh.stageId;
    }
  }
  let best = sortedSh[0];
  for (const sh of sortedSh) {
    if (sh.startDate <= dateStr) best = sh;
  }
  return best?.stageId || 'pvdl';
}

function inferComplicationCategory(rawText = '') {
  const s = String(rawText || '');
  if (/粒缺伴发热|\bFN\b/i.test(s)) return 'FN';
  if (/肺炎|肺部|曲霉|肺/i.test(s)) return 'pneumonia';
  if (/血流感染|脓毒|导管相关/i.test(s)) return 'sepsis';
  if (/黏膜炎|粘膜炎|口腔|回盲部/i.test(s)) return 'mucositis';
  if (/胰腺炎|淀粉酶|脂肪酶/i.test(s)) return 'pancreatitis';
  if (/CRS|ICANS|细胞因子/i.test(s)) return 'crs_icans';
  if (/MTX|排泄延迟|肌酐|肾/i.test(s)) return 'mtx_delay';
  if (/肝|胆红素|转氨酶|ALT|AST/i.test(s)) return 'hepatotox';
  if (/神经|步态|惊厥|癫痫|共济/i.test(s)) return 'neurotox';
  return 'other';
}

/**
 * 判断某化疗药物模板/列是否为日常连续口服药（Pred / 口服或窗口DEX / 6-MP / 口服MTX / VEN），用于全局日历默认过滤（docs/02 v4.0 2.5 & 3）
 */
export function isOralRoutineDrug(tplOrCol) {
  if (!tplOrCol) return false;
  if (typeof tplOrCol.isOralRoutine === 'boolean') return tplOrCol.isOralRoutine;
  const tag = String(tplOrCol.drugTag || '');
  const drug = String(tplOrCol.drug || '');
  const route = String(tplOrCol.route || '');
  if (tag === '6MP' || tag === 'VEN') return true;
  if (tag === 'VCR' || tag === 'DNR' || tag === 'IT' || tag === 'BLINA' || tag === 'HDMTX' || tag === 'PEGASP') {
    return false;
  }
  if (/泼尼松|\bPred\b/i.test(drug)) return true;
  if (/地塞米松|\bDEX\b/i.test(drug) && !/预处理|静注/.test(route)) return true;
  if (/甲氨蝶呤|\bMTX\b/i.test(drug) && /口服/.test(route)) return true;
  if (/口服/.test(route) && !/静滴|静注|静推|肌注|皮下|鞘内|输注/.test(route)) return true;
  return false;
}

/**
 * MRD 字符串与数值解析（支持纯数字自动补 %、<0.01% / <0.0001% 检出限下标记，docs/02 v4.0 2.3）
 */
export function parseMrdNumeric(rawInput, forceBelowLimit = null) {
  const s = String(rawInput ?? '').trim();
  if (!s) {
    return { value: '', belowLimit: Boolean(forceBelowLimit), numericPct: null };
  }
  if (/^(?:阴性|neg|negative)$/i.test(s)) {
    return { value: '阴性', belowLimit: true, numericPct: 0 };
  }
  const ltMatch = /^[<＜]\s*([0-9]*\.?[0-9]+)\s*%?$/.exec(s);
  if (ltMatch) {
    const num = Number(ltMatch[1]);
    return {
      value: `<${ltMatch[1]}%`,
      belowLimit: true,
      numericPct: Number.isFinite(num) ? num : null
    };
  }
  const numMatch = /^([0-9]*\.?[0-9]+)\s*%?$/.exec(s);
  if (numMatch) {
    const num = Number(numMatch[1]);
    const below = Boolean(forceBelowLimit);
    return {
      value: `${below ? '<' : ''}${numMatch[1]}%`,
      belowLimit: below,
      numericPct: Number.isFinite(num) ? num : null
    };
  }
  return {
    value: s.endsWith('%') ? s : s,
    belowLimit: Boolean(forceBelowLimit || s.startsWith('<') || s.startsWith('＜')),
    numericPct: null
  };
}

/**
 * 方案 4.2 高危 MRD 自动提示判定（docs/02 v4.0 第 3 节 & docs/03 Q3）
 * - D46 >= 1%
 * - D124 >= 0.01%
 * - 间期（interim）任意一次 >= 0.01%
 */
export function checkHighRiskMrdAlert(timepointOrContext = '', mrdInput = '', forceBelowLimit = null) {
  const parsed = typeof mrdInput === 'object' && mrdInput !== null
    ? mrdInput
    : parseMrdNumeric(mrdInput, forceBelowLimit);
  if (!parsed || parsed.belowLimit || parsed.numericPct === null || !Number.isFinite(parsed.numericPct)) {
    return null;
  }
  const pct = parsed.numericPct;
  const ctx = String(timepointOrContext || '');

  const isD46 = /d46|cat_ind|minicvd/i.test(ctx) && !/d60|d74|d124/i.test(ctx);
  const isD124 = /d124|a_hdmtx3|b_blina14_2/i.test(ctx);
  const isInterim = /interim|间期|\bW(?:[1-9]|1[0-8])\b/i.test(ctx);

  if (isD46 && pct >= 1) {
    return `方案 4.2 高危提示：D46 MRD 为 ${parsed.value}（≥ 1%），符合高危组（HR）标准（非高二倍体直接归入 HR；高二倍体需结合 D124 MRD），请关注后续巩固疗效与移植/CAR-T 指征。`;
  }
  if (isD124 && pct >= 0.01) {
    return `方案 4.2 / 5.9 高危提示：巩固结束 D124 MRD 为 ${parsed.value}（≥ 0.01%），归入高危组（HR）；按方案 5.9 建议评估 CAR-T 一线治疗或多中心会诊（MIT）桥接移植。`;
  }
  if (isInterim && pct >= 0.01) {
    return `方案 4.2.3 高危提示：间期治疗期间 MRD 为 ${parsed.value}（≥ 0.01%），经确认后归入高危组（HR），请及时复查骨穿并评估挽救方案。`;
  }
  return null;
}

/**
 * 将旧版 v3 chemoPlan.items[] 转换为 v4 二维矩阵 columns[] + cells[]（docs/02 v4.0 2.5）
 */
function convertLegacyChemoItemsToMatrix(cp, stageStartDate, rawProtocol = null) {
  const items = Array.isArray(cp?.items) ? cp.items : [];
  const stageDef = (rawProtocol?.stages || []).find((s) => s.id === cp?.stageId) || null;
  const tpls = stageDef ? resolveStageChemoTemplates(stageDef, cp?.cycleKey) : [];
  const tplByDrug = new Map(tpls.map((t) => [t.drug, t]));

  const columns = [];
  const colByDrug = new Map();
  const cells = [];
  const baseDate = parseYMD(stageStartDate)
    ? stageStartDate
    : (items[0]?.date && parseYMD(items[0].date) ? items[0].date : todayStr());

  for (const it of items) {
    if (!it || !it.drug) continue;
    let col = colByDrug.get(it.drug);
    if (!col) {
      const tpl = tplByDrug.get(it.drug) || null;
      col = {
        colId: tpl?.id || genId('col'),
        drug: it.drug,
        drugTag: it.drugTag || tpl?.drugTag || 'OTHER',
        standard: it.standard || tpl?.perUnit || '',
        calcType: tpl?.calcType || 'bsa',
        unitDose: tpl?.unitDose ?? null,
        unit: it.unit ?? tpl?.unit ?? '',
        maxDose: tpl?.maxDose ?? null,
        blinaConfig: tpl?.blinaConfig || null,
        route: it.route || tpl?.route || '',
        dnrMgPerM2: it.dnrMgPerM2 != null ? Number(it.dnrMgPerM2) : (tpl?.dnrMgPerM2 ?? null),
        isOralRoutine: isOralRoutineDrug(tpl || it),
        actualDose: it.calcDose || it.dose || '',
        doseCustomized: false,
        note: tpl?.note || it.note || ''
      };
      columns.push(col);
      colByDrug.set(it.drug, col);
    }

    const sDate = parseYMD(it.date) ? it.date : baseDate;
    const eDate = it.endDate && parseYMD(it.endDate) && diffDays(sDate, it.endDate) >= 0 ? it.endDate : null;
    if (eDate && eDate !== sDate) {
      const span = Math.min(60, diffDays(sDate, eDate) || 0);
      for (let k = 0; k <= span; k++) {
        const dStr = addDays(sDate, k);
        const off = (diffDays(baseDate, dStr) ?? 0) + 1;
        cells.push({
          id: genId('cell'),
          colId: col.colId,
          date: dStr,
          dayLabel: off <= 0 ? 'D0' : `D${off}`,
          dose: it.dose || col.actualDose,
          status: it.done ? 'done' : 'pending',
          customized: Boolean(it.customized),
          note: k === 0 ? (it.note || '') : ''
        });
      }
    } else {
      const off = (diffDays(baseDate, sDate) ?? 0) + 1;
      cells.push({
        id: it.id || genId('cell'),
        colId: col.colId,
        date: sDate,
        dayLabel: off <= 0 ? 'D0' : `D${off}`,
        dose: it.dose || col.actualDose,
        status: it.done ? 'done' : 'pending',
        customized: Boolean(it.customized),
        note: it.note || ''
      });
    }
  }

  const colOrder = new Map(columns.map((c, idx) => [c.colId, idx]));
  cells.sort((a, b) => {
    const cmp = String(a.date || '').localeCompare(String(b.date || ''));
    return cmp !== 0 ? cmp : (colOrder.get(a.colId) ?? 0) - (colOrder.get(b.colId) ?? 0);
  });

  const out = {
    id: cp.id || genId(`cp_${cp.stageId || 'st'}`),
    stageId: cp.stageId,
    cycleKey: cp.cycleKey ?? null,
    generatedAt: cp.generatedAt || nowISO(),
    basis: cp.basis || { date: null, heightCm: null, weightKg: null, bsa: null, ageMonths: null },
    mtxMonitor: cp.mtxMonitor ?? null,
    ccrCalc: cp.ccrCalc ?? null,
    columns,
    cells
  };
  return out;
}

/**
 * v1 / v2 / v3 → v4 患者记录自动无损迁移（docs/02 v4.0 第 2–3 节）
 * - v1 旧 stageId 映射；v2 adverseEvents/infections → complications
 * - v3 stageHistory[].stageNote 字符串 → stageNotes[] 按日数组
 * - v3 chemoPlans[].items[] → columns[] + cells[] 二维执行矩阵
 * - labs[] 自动匹配补齐 stageId；mrd[] 补齐 method / belowLimit / numericPct；补齐 evalResults[]
 */
export function migratePatientToV4(patient, rawProtocol = null) {
  if (!patient || typeof patient !== 'object') return { patient, migrated: false };
  let migrated = false;

  // 1. stageHistory 迁移：v1 stageId + stageNote → stageNotes[]
  const shRaw = Array.isArray(patient.stageHistory) ? patient.stageHistory : [];
  const nextSh = shRaw.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    let changed = false;
    let stageId = entry.stageId;
    if (V1_STAGE_MIGRATION_MAP[stageId]) {
      stageId = V1_STAGE_MIGRATION_MAP[stageId];
      changed = true;
    }

    let stageNotes;
    if (Array.isArray(entry.stageNotes)) {
      stageNotes = entry.stageNotes;
    } else {
      changed = true;
      const legacyText = typeof entry.stageNote === 'string' ? entry.stageNote.trim() : '';
      stageNotes = legacyText
        ? [{
            id: genId('sn'),
            date: parseYMD(entry.startDate) ? entry.startDate : (patient.enrollDate || todayStr()),
            text: legacyText,
            updatedAt: patient.updatedAt || nowISO()
          }]
        : [];
    }

    if ('stageNote' in entry) {
      changed = true;
    }

    if (!changed) return entry;
    migrated = true;
    const copy = { ...entry, stageId, stageNotes };
    delete copy.stageNote;
    return copy;
  });
  const sortedSh = sortStageHistory(nextSh);

  // 2. todos[].category 默认补齐为 "check"
  const todosRaw = Array.isArray(patient.todos) ? patient.todos : [];
  const nextTodos = todosRaw.map((td) => {
    if (!td || typeof td !== 'object') return td;
    if (td.category && TODO_CATEGORIES[td.category]) return td;
    migrated = true;
    return { ...td, category: 'check' };
  });

  // 3. adverseEvents + infections → complications 无损迁移
  const hasComplicationsArr = Array.isArray(patient.complications);
  const legacyAes = Array.isArray(patient.adverseEvents) ? patient.adverseEvents : [];
  const legacyInfs = Array.isArray(patient.infections) ? patient.infections : [];
  let nextComplications = hasComplicationsArr ? [...patient.complications] : [];

  if ((!hasComplicationsArr || nextComplications.length === 0) && (legacyAes.length > 0 || legacyInfs.length > 0)) {
    migrated = true;
    for (const ae of legacyAes) {
      if (!ae || typeof ae !== 'object') continue;
      const onset = parseYMD(ae.date) ? ae.date : (patient.enrollDate || todayStr());
      const resolved = Boolean(ae.resolved);
      nextComplications.push({
        id: ae.id ? `comp_${ae.id}` : genId('comp_ae'),
        stageId: inferStageIdByDate(sortedSh, onset),
        category: inferComplicationCategory(ae.name),
        title: ae.name || '不良事件（旧版迁移）',
        onsetDate: onset,
        grade: Number.isInteger(Number(ae.grade)) && Number(ae.grade) >= 1 && Number(ae.grade) <= 5 ? Number(ae.grade) : 2,
        status: resolved ? 'resolved' : 'active',
        resolvedDate: resolved ? onset : null,
        tests: [],
        treatments: [],
        assessment: ae.note ? `${ae.note}` : '自 v2 不良事件记录自动迁移',
        chemoImpact: 'none',
        delayDays: null
      });
    }
    for (const inf of legacyInfs) {
      if (!inf || typeof inf !== 'object') continue;
      const onset = parseYMD(inf.date) ? inf.date : (patient.enrollDate || todayStr());
      const resolved = Boolean(inf.resolved);
      const tests = [];
      if (inf.pathogen && String(inf.pathogen).trim()) {
        tests.push({
          id: genId('ct'),
          date: onset,
          item: '病原学结果',
          value: String(inf.pathogen).trim(),
          abnormal: !/^(未明确|阴性|-|—)$/.test(String(inf.pathogen).trim())
        });
      }
      nextComplications.push({
        id: inf.id ? `comp_${inf.id}` : genId('comp_inf'),
        stageId: inferStageIdByDate(sortedSh, onset),
        category: inferComplicationCategory(inf.site),
        title: inf.site || '感染记录（旧版迁移）',
        onsetDate: onset,
        grade: 3,
        status: resolved ? 'resolved' : 'active',
        resolvedDate: resolved ? onset : null,
        tests,
        treatments: [],
        assessment: [inf.pathogen ? `病原：${inf.pathogen}` : '', inf.note || ''].filter(Boolean).join(' · ') || '自 v2 感染记录自动迁移',
        chemoImpact: 'none',
        delayDays: null
      });
    }
  } else if (!hasComplicationsArr) {
    migrated = true;
  }

  // 4. labs[].stageId 自动按日期匹配阶段
  const labsRaw = Array.isArray(patient.labs) ? patient.labs : [];
  const nextLabs = labsRaw.map((lab) => {
    if (!lab || typeof lab !== 'object') return lab;
    if (lab.stageId !== undefined) return lab;
    migrated = true;
    return {
      ...lab,
      stageId: inferStageIdByDate(sortedSh, lab.date)
    };
  });

  // 5. mrd[] 补齐 method / belowLimit / numericPct / evalResultId
  const mrdRaw = Array.isArray(patient.mrd) ? patient.mrd : [];
  const nextMrd = mrdRaw.map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (m.method && typeof m.belowLimit === 'boolean' && m.numericPct !== undefined && m.evalResultId !== undefined) return m;
    migrated = true;
    const parsed = parseMrdNumeric(m.value);
    const inferredMethod = m.method || (/ngs/i.test(`${m.timepoint || ''} ${m.note || ''}`) ? 'NGS' : 'MFC');
    return {
      ...m,
      method: inferredMethod,
      belowLimit: typeof m.belowLimit === 'boolean' ? m.belowLimit : parsed.belowLimit,
      numericPct: m.numericPct !== undefined ? m.numericPct : parsed.numericPct,
      evalResultId: m.evalResultId ?? null
    };
  });

  // 5b. bmAssessments[] 补齐 evalResultId
  const bmRaw = Array.isArray(patient.bmAssessments) ? patient.bmAssessments : [];
  const nextBm = bmRaw.map((b) => {
    if (!b || typeof b !== 'object') return b;
    if (b.evalResultId !== undefined) return b;
    migrated = true;
    return {
      ...b,
      evalResultId: null
    };
  });

  // 6. evalResults[] 补齐
  const hasEvalResults = Array.isArray(patient.evalResults);
  if (!hasEvalResults) migrated = true;
  const nextEvalResults = hasEvalResults ? patient.evalResults : [];

  // 7. chemoPlans[]：旧 items[] 自动升级为 columns[] + cells[]
  const hasChemoPlans = Array.isArray(patient.chemoPlans);
  if (!hasChemoPlans) migrated = true;
  const shById = new Map(sortedSh.map((s) => [s.stageId, s]));
  const nextChemoPlans = (patient.chemoPlans || []).map((cp) => {
    if (!cp || typeof cp !== 'object') return cp;
    if (Array.isArray(cp.columns) && Array.isArray(cp.cells) && !('items' in cp)) {
      if (cp.ccrCalc === undefined) {
        migrated = true;
        return { ...cp, ccrCalc: null };
      }
      return cp;
    }
    migrated = true;
    const shEntry = shById.get(cp.stageId);
    return convertLegacyChemoItemsToMatrix(cp, shEntry?.startDate || patient.enrollDate, rawProtocol);
  });

  if ('adverseEvents' in patient || 'infections' in patient) {
    migrated = true;
  }

  if (!migrated) return { patient, migrated: false };

  const cleaned = { ...patient };
  delete cleaned.adverseEvents;
  delete cleaned.infections;
  cleaned.stageHistory = sortedSh;
  cleaned.todos = nextTodos;
  cleaned.complications = nextComplications;
  cleaned.labs = nextLabs;
  cleaned.mrd = nextMrd;
  cleaned.bmAssessments = nextBm;
  cleaned.evalResults = nextEvalResults;
  cleaned.chemoPlans = nextChemoPlans;
  cleaned.updatedAt = cleaned.updatedAt && String(cleaned.updatedAt).includes('T') ? cleaned.updatedAt : nowISO();

  return { patient: cleaned, migrated: true };
}

// 保持旧调用签名兼容
export const migratePatientToV3 = migratePatientToV4;
export const migratePatientV1ToV2 = migratePatientToV4;

/**
 * 判断与升级 settings.protocolOverrides（兼容 v2/v3 有效阶段覆盖并升级为 protocolVersion: 4，丢弃 v1 占位覆盖）
 */
export function isValidV4ProtocolOverrides(protocolOverrides) {
  return Boolean(
    protocolOverrides &&
    typeof protocolOverrides === 'object' &&
    !Array.isArray(protocolOverrides) &&
    protocolOverrides.protocolVersion === PROTOCOL_VERSION &&
    protocolOverrides.stages &&
    typeof protocolOverrides.stages === 'object'
  );
}

export const isValidV3ProtocolOverrides = isValidV4ProtocolOverrides;

export function isValidCompatibleProtocolOverrides(protocolOverrides) {
  return Boolean(
    protocolOverrides &&
    typeof protocolOverrides === 'object' &&
    !Array.isArray(protocolOverrides) &&
    (protocolOverrides.protocolVersion === 2 || protocolOverrides.protocolVersion === 3 || protocolOverrides.protocolVersion === 4) &&
    protocolOverrides.stages &&
    typeof protocolOverrides.stages === 'object'
  );
}

export const isValidV2ProtocolOverrides = isValidCompatibleProtocolOverrides;

export function migrateProtocolOverridesToV4(savedOverrides) {
  if (!savedOverrides) {
    return { overrides: { protocolVersion: PROTOCOL_VERSION, stages: {} }, migrated: false, discardedV1: false };
  }
  if (isValidV4ProtocolOverrides(savedOverrides)) {
    return { overrides: savedOverrides, migrated: false, discardedV1: false };
  }
  if (isValidCompatibleProtocolOverrides(savedOverrides)) {
    return {
      overrides: {
        protocolVersion: PROTOCOL_VERSION,
        stages: { ...savedOverrides.stages }
      },
      migrated: true,
      discardedV1: false
    };
  }
  const hadKeys = typeof savedOverrides === 'object' && Object.keys(savedOverrides).length > 0;
  return {
    overrides: { protocolVersion: PROTOCOL_VERSION, stages: {} },
    migrated: hadKeys,
    discardedV1: hadKeys
  };
}

export const migrateProtocolOverridesToV3 = migrateProtocolOverridesToV4;

/**
 * 合并 protocol.json（v4）与 settings.protocolOverrides
 */
export function mergeProtocol(rawProtocol, protocolOverrides = null) {
  const stageOverrides = isValidCompatibleProtocolOverrides(protocolOverrides)
    ? protocolOverrides.stages
    : {};

  const stages = (rawProtocol.stages || []).map((st) => {
    const ov = stageOverrides[st.id];
    const durationDays = ov && Number.isFinite(Number(ov.durationDays))
      ? Number(ov.durationDays)
      : Number(st.durationDays);
    const placeholder = ov && typeof ov.placeholder === 'boolean'
      ? ov.placeholder
      : Boolean(st.placeholder);
    const rawEvals = ov && Array.isArray(ov.evaluations)
      ? ov.evaluations
      : (st.evaluations || []);

    const evaluations = rawEvals
      .map((ev) => ({
        id: ev.id,
        name: ev.name,
        dayOffset: Number(ev.dayOffset),
        type: ev.type || 'OTHER',
        placeholder: Boolean(ev.placeholder)
      }))
      .sort((a, b) => a.dayOffset - b.dayOffset);

    return {
      ...st,
      durationDays,
      placeholder,
      next: Array.isArray(st.next) ? [...st.next] : [],
      evaluations,
      regimen: Array.isArray(st.regimen) ? st.regimen : [],
      startCriteria: Array.isArray(st.startCriteria) ? st.startCriteria : [],
      precautions: Array.isArray(st.precautions) ? st.precautions : [],
      weekRange: Array.isArray(st.weekRange) ? st.weekRange : null,
      subCycles: Array.isArray(st.subCycles) ? st.subCycles : null,
      weeks: Array.isArray(st.weeks) ? st.weeks : null,
      cycleConfig: st.cycleConfig && typeof st.cycleConfig === 'object' ? st.cycleConfig : null,
      chemoTemplates: Array.isArray(st.chemoTemplates) ? st.chemoTemplates : null,
      chemoTemplatesByVariant: st.chemoTemplatesByVariant && typeof st.chemoTemplatesByVariant === 'object'
        ? st.chemoTemplatesByVariant
        : null
    };
  });

  const stagesById = {};
  for (const s of stages) {
    stagesById[s.id] = s;
  }

  return {
    ...rawProtocol,
    stages,
    stagesById,
    globalPrecautions: Array.isArray(rawProtocol.globalPrecautions) ? rawProtocol.globalPrecautions : [],
    referenceTables: Array.isArray(rawProtocol.referenceTables) ? rawProtocol.referenceTables : [],
    complicationTemplates: Array.isArray(rawProtocol.complicationTemplates) && rawProtocol.complicationTemplates.length > 0
      ? rawProtocol.complicationTemplates
      : DEFAULT_COMPLICATION_TEMPLATES,
    formOptions: rawProtocol.formOptions && typeof rawProtocol.formOptions === 'object'
      ? { ...DEFAULT_FORM_OPTIONS, ...rawProtocol.formOptions }
      : DEFAULT_FORM_OPTIONS
  };
}

/**
 * 计算阶段内各子周期的实际起始与结束日期（未填项按 startDate 或上一周期顺推）
 */
export function resolveSubCycleSchedule(stageEntry, stage) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return [];
  const subStarts = stageEntry.subStarts && typeof stageEntry.subStarts === 'object'
    ? stageEntry.subStarts
    : {};

  let descriptors = [];
  if (Array.isArray(stage.subCycles) && stage.subCycles.length > 0) {
    const baseWeek = Array.isArray(stage.weekRange) ? stage.weekRange[0] : 1;
    descriptors = stage.subCycles.map((sc) => {
      const stdStartOffset = (Number(sc.weekStart) - baseWeek) * 7 + 1;
      const days = Number(sc.days) || 7;
      return {
        ...sc,
        days,
        stdStartOffset,
        stdEndOffset: stdStartOffset + days - 1
      };
    });
  } else if (stage.cycleConfig) {
    const { totalCycles, cycleDays, lastCycleDays = cycleDays, label = '周期' } = stage.cycleConfig;
    let offset = 1;
    for (let i = 1; i <= totalCycles; i++) {
      const days = i === totalCycles ? Number(lastCycleDays) : Number(cycleDays);
      descriptors.push({
        id: `c${i}`,
        cycleIndex: i,
        label: `第${i}${label}`,
        days,
        stdStartOffset: offset,
        stdEndOffset: offset + days - 1
      });
      offset += days;
    }
  }

  const out = [];
  for (let i = 0; i < descriptors.length; i++) {
    const desc = descriptors[i];
    const customRaw = subStarts[desc.id];
    const hasCustom = Boolean(customRaw && parseYMD(customRaw));
    const effectiveStartDate = hasCustom
      ? customRaw
      : (i === 0 ? stageEntry.startDate : addDays(out[i - 1].effectiveStartDate, out[i - 1].days));
    out.push({
      ...desc,
      customStartDate: hasCustom ? customRaw : null,
      effectiveStartDate,
      effectiveEndDate: addDays(effectiveStartDate, desc.days - 1)
    });
  }
  return out;
}

/**
 * 新建/更改患者指定周次换算（docs/02 第 3 节 buildStageEntryForWeek）
 */
export function buildStageEntryForWeek(stageId, weekNum, weekStartDate, protocol = null) {
  const w = Number(weekNum);
  if (!parseYMD(weekStartDate)) return null;

  if (stageId === 'interim') {
    const clampedW = Math.min(18, Math.max(1, Number.isFinite(w) ? Math.round(w) : 1));
    const stage = protocol?.stagesById?.interim;
    const subCycles = Array.isArray(stage?.subCycles) && stage.subCycles.length > 0
      ? stage.subCycles
      : [
          { id: 'c1', weekStart: 1, weekEnd: 3 },
          { id: 'c2', weekStart: 4, weekEnd: 6 },
          { id: 'c3', weekStart: 7, weekEnd: 9 },
          { id: 'c4', weekStart: 10, weekEnd: 12 },
          { id: 'c5', weekStart: 13, weekEnd: 15 },
          { id: 'c6', weekStart: 16, weekEnd: 18 }
        ];
    const cyc = subCycles.find((c) => clampedW >= Number(c.weekStart) && clampedW <= Number(c.weekEnd)) || subCycles[0];
    const cycleStart = addDays(weekStartDate, -(clampedW - Number(cyc.weekStart)) * 7);
    const stageStart = addDays(weekStartDate, -(clampedW - 1) * 7);
    return {
      stageId: 'interim',
      startDate: stageStart,
      endDate: null,
      subStarts: { [cyc.id]: cycleStart },
      stageNotes: []
    };
  }

  if (stageId === 'reind') {
    const clampedW = Math.min(21, Math.max(19, Number.isFinite(w) ? Math.round(w) : 19));
    const stageStart = addDays(weekStartDate, -(clampedW - 19) * 7);
    return {
      stageId: 'reind',
      startDate: stageStart,
      endDate: null,
      subStarts: { [`w${clampedW}`]: weekStartDate },
      stageNotes: []
    };
  }

  return {
    stageId,
    startDate: weekStartDate,
    endDate: null,
    stageNotes: []
  };
}

/**
 * 间期（W1–W18）/ 再诱导（W19–W21）当前周次与维持（1/2）当前周期派生
 */
export function deriveStageProgress(stageEntry, stage, today = todayStr()) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate) || !parseYMD(today)) {
    return null;
  }

  if (Array.isArray(stage.weekRange) && stage.weekRange.length === 2) {
    const [weekMin, weekMax] = stage.weekRange.map(Number);
    const subCycles = Array.isArray(stage.subCycles) ? stage.subCycles : [];
    const schedule = resolveSubCycleSchedule(stageEntry, stage);

    const expectedEnd = schedule.length > 0
      ? schedule[schedule.length - 1].effectiveEndDate
      : addDays(stageEntry.startDate, Number(stage.durationDays) - 1);

    let activeIdx = -1;
    for (let i = 0; i < schedule.length; i++) {
      const diff = diffDays(schedule[i].effectiveStartDate, today);
      if (diff !== null && diff >= 0) {
        activeIdx = i;
      }
    }

    let currentWeek;
    let activeCycle = null;
    if (schedule.length === 0) {
      const d = diffDays(stageEntry.startDate, today) ?? 0;
      currentWeek = d < 0 ? weekMin : weekMin + Math.floor(d / 7);
    } else if (activeIdx === -1) {
      currentWeek = weekMin;
      activeCycle = schedule[0];
    } else {
      const activeSc = schedule[activeIdx];
      activeCycle = subCycles[activeIdx] || activeSc;
      const d = diffDays(activeSc.effectiveStartDate, today) ?? 0;
      const rawWeek = Number(activeSc.weekStart) + Math.floor(d / 7);
      if (activeIdx < schedule.length - 1) {
        currentWeek = Math.min(Number(activeSc.weekEnd), rawWeek);
      } else {
        currentWeek = rawWeek;
      }
    }

    const overdueDays = expectedEnd ? Math.max(0, diffDays(expectedEnd, today) ?? 0) : 0;
    const clampedWeek = Math.min(weekMax, Math.max(weekMin, currentWeek));
    const isOverRange = currentWeek > weekMax || overdueDays > 0;
    const weekInfo = (stage.weeks || []).find((w) => Number(w.week) === clampedWeek) || null;
    if (!activeCycle) {
      activeCycle = subCycles.find(
        (c) => clampedWeek >= Number(c.weekStart) && clampedWeek <= Number(c.weekEnd)
      ) || null;
    }

    return {
      kind: 'week',
      week: clampedWeek,
      rawWeek: currentWeek,
      weekMin,
      weekMax,
      overdueDays,
      expectedEnd,
      cycle: activeCycle,
      weekInfo,
      shortLabel: isOverRange ? `W${weekMax}+` : `W${clampedWeek}`,
      chipLabel: isOverRange ? `W${weekMax}+` : `W${clampedWeek}`,
      detailLabel: isOverRange
        ? `第 ${weekMax} 周后（超期 ${overdueDays} 天）`
        : `第 ${clampedWeek} 周${activeCycle?.drugTag ? ` · ${activeCycle.drugTag}` : ''}`
    };
  }

  if (stage.cycleConfig) {
    const totalCycles = Number(stage.cycleConfig.totalCycles) || 1;
    const schedule = resolveSubCycleSchedule(stageEntry, stage);
    const expectedEnd = schedule.length > 0
      ? schedule[schedule.length - 1].effectiveEndDate
      : addDays(stageEntry.startDate, Number(stage.durationDays) - 1);

    let activeIdx = 0;
    for (let i = 0; i < schedule.length; i++) {
      const diff = diffDays(schedule[i].effectiveStartDate, today);
      if (diff !== null && diff >= 0) {
        activeIdx = i;
      }
    }

    const cycleIndex = activeIdx + 1;
    const activeSc = schedule[activeIdx];
    const dayInCycle = activeSc ? Math.max(1, (diffDays(activeSc.effectiveStartDate, today) ?? 0) + 1) : 1;
    const overdueDays = expectedEnd ? Math.max(0, diffDays(expectedEnd, today) ?? 0) : 0;

    return {
      kind: 'cycle',
      cycleIndex,
      totalCycles,
      dayInCycle,
      overdueDays,
      expectedEnd,
      shortLabel: `第${cycleIndex}/${totalCycles}周期`,
      chipLabel: `${cycleIndex}/${totalCycles}周期`,
      detailLabel: `第 ${cycleIndex}/${totalCycles} 周期${overdueDays > 0 ? `（超期 ${overdueDays} 天）` : ''}`,
      lastCycleNote: cycleIndex === totalCycles ? (stage.cycleConfig.lastCycleNote || '') : ''
    };
  }

  return null;
}

/**
 * 查找单个评估点在 patient.evalResults 中是否已有完成记录（兼容传对象 ev 或字符串 evId，以及同日合并的 MRD+BM 记录）
 */
export function findEvalResultForItem(patient, stageId, ev, cycleKey = null) {
  const list = Array.isArray(patient?.evalResults) ? patient.evalResults : [];
  if (!ev || list.length === 0) return null;
  const evId = typeof ev === 'string' ? ev : ev.id;
  const evType = typeof ev === 'object' && ev !== null ? ev.type : null;
  if (!evId) return null;

  const exact = list.find((er) => {
    if (!er || er.stageId !== stageId || er.evalId !== evId) return false;
    if (cycleKey && er.cycleKey && er.cycleKey !== cycleKey) return false;
    return true;
  });
  if (exact) return exact;

  // 若同阶段同天 MRD 评估已一并录入了 bmResult，视同配对的 BM 评估点也已完成
  if (evType === 'BM') {
    const paired = list.find((er) => {
      if (!er || er.stageId !== stageId) return false;
      if (cycleKey && er.cycleKey && er.cycleKey !== cycleKey) return false;
      if (!er.details?.bmResult) return false;
      const dMatch = /d(\d+)/i.exec(evId);
      return Boolean(dMatch && String(er.evalId || '').toLowerCase().includes(`d${dMatch[1]}`));
    });
    if (paired) return paired;
  }

  return null;
}

function buildEvalGroupLabel(items, minOffset) {
  if (items.length === 1) {
    const only = items[0];
    const name = only.dayOffset === 0 && !String(only.name).includes('D0')
      ? `D0（首次输注前）：${only.name}`
      : only.name;
    return {
      id: only.id,
      name,
      evalType: only.type || 'OTHER'
    };
  }
  const parts = [];
  for (const it of items) {
    let label;
    if (it.type === 'OTHER') {
      label = String(it.name || '其他').replace(/^(?:W\d+|D\d+)[\s·：:-]*/i, '').trim() || it.name || '其他';
    } else {
      label = EVAL_TYPE_SHORT[it.type] || it.name || it.type;
    }
    if (!parts.includes(label)) {
      parts.push(label);
    } else if (it.name && !parts.includes(it.name)) {
      parts.push(it.name);
    }
  }
  const weekMatches = items.map((it) => /^(W\d+)\b/i.exec(String(it.name || '').trim()));
  const sharedWeek = weekMatches.every(Boolean)
    && weekMatches.every((m) => m[1].toUpperCase() === weekMatches[0][1].toUpperCase())
    ? weekMatches[0][1].toUpperCase()
    : null;
  const prefix = sharedWeek || (minOffset === 0 ? 'D0（首次输注前）' : `D${minOffset}`);
  return {
    id: items.map((i) => i.id).join('+'),
    name: `${prefix}：${parts.join(' + ')}`,
    evalType: items[0].type || 'MRD'
  };
}

/**
 * 计算单个阶段内所有评估点的实际预计日期，支持附加 patient 的 evalResults 完成状态
 */
export function computeGroupedStageEvaluations(stageEntry, stage, patient = null) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return [];
  const evals = Array.isArray(stage.evaluations) ? stage.evaluations : [];
  if (evals.length === 0) return [];

  const schedule = resolveSubCycleSchedule(stageEntry, stage);
  const subStarts = stageEntry.subStarts && typeof stageEntry.subStarts === 'object'
    ? stageEntry.subStarts
    : {};
  const hasCustomSubStarts = Object.values(subStarts).some((v) => v && parseYMD(v));

  const datedList = [];
  for (const ev of evals) {
    const offset = Number(ev.dayOffset);
    if (!Number.isFinite(offset) || offset < 0) continue;

    let date = null;
    let cycleKey = null;
    const matchedCycle = schedule.find(
      (sc) => offset >= sc.stdStartOffset && offset <= sc.stdEndOffset
    );
    if (matchedCycle && (stage.id === 'interim' || stage.id === 'maint1' || stage.id === 'maint2')) {
      cycleKey = matchedCycle.id;
    }

    if (offset === 0) {
      date = stageEntry.startDate;
    } else if (hasCustomSubStarts && matchedCycle) {
      date = addDays(matchedCycle.effectiveStartDate, offset - matchedCycle.stdStartOffset);
    } else {
      date = addDays(stageEntry.startDate, offset - 1);
    }

    if (date) {
      const evalResult = patient ? findEvalResultForItem(patient, stage.id, ev, cycleKey) : null;
      datedList.push({
        ...ev,
        dayOffset: offset,
        date,
        cycleKey,
        completed: Boolean(evalResult),
        evalResult
      });
    }
  }

  const byDate = new Map();
  for (const item of datedList) {
    if (!byDate.has(item.date)) {
      byDate.set(item.date, []);
    }
    byDate.get(item.date).push(item);
  }

  const sortedDates = [...byDate.keys()].sort();
  const groups = [];

  for (const date of sortedDates) {
    const items = byDate.get(date);
    const minOffset = Math.min(...items.map((x) => x.dayOffset));
    const fullMeta = buildEvalGroupLabel(items, minOffset);
    const pendingItems = items.filter((it) => !it.completed);
    const pendingMeta = pendingItems.length > 0 ? buildEvalGroupLabel(pendingItems, minOffset) : null;
    const completedResults = [];
    const seenErIds = new Set();
    for (const it of items) {
      if (it.evalResult && !seenErIds.has(it.evalResult.id)) {
        seenErIds.add(it.evalResult.id);
        completedResults.push(it.evalResult);
      }
    }

    groups.push({
      id: fullMeta.id,
      date,
      dayOffset: minOffset,
      cycleKey: items[0]?.cycleKey || null,
      name: fullMeta.name,
      pendingName: pendingMeta ? pendingMeta.name : fullMeta.name,
      evalType: fullMeta.evalType,
      pendingEvalType: pendingMeta ? pendingMeta.evalType : fullMeta.evalType,
      allCompleted: pendingItems.length === 0,
      someCompleted: completedResults.length > 0,
      completedResults,
      items,
      pendingItems
    });
  }

  return groups;
}

export const computeStageEvaluationsWithStatus = computeGroupedStageEvaluations;

export function groupStageEvaluationsByDay(evaluations = []) {
  return computeGroupedStageEvaluations({ startDate: '2026-01-01' }, { evaluations });
}

export function getActiveAdmission(patient) {
  const list = Array.isArray(patient?.admissions) ? patient.admissions : [];
  const openList = list.filter((a) => a && isOpenDate(a.dischargeDate));
  if (openList.length === 0) return null;
  if (openList.length === 1) return openList[0];
  return [...openList].sort((a, b) => String(b.admitDate || '').localeCompare(String(a.admitDate || '')))[0];
}

export function deriveStatus(patient) {
  if (patient?.archived === true) return 'archived';
  return getActiveAdmission(patient) ? 'inpatient' : 'outpatient';
}

export function deriveCurrentBed(patient) {
  if (patient?.archived === true) return null;
  const adm = getActiveAdmission(patient);
  return adm && adm.bed ? String(adm.bed) : null;
}

export function deriveCurrentStageEntry(patient) {
  const list = Array.isArray(patient?.stageHistory) ? patient.stageHistory : [];
  return list.find((s) => s && isOpenDate(s.endDate)) || null;
}

export function calcAge(birthDate, today = todayStr()) {
  const b = parseYMD(birthDate);
  const t = parseYMD(today);
  if (!b || !t) return '—';

  let years = t.year - b.year;
  let months = t.month - b.month;
  if (t.day < b.day) {
    months -= 1;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) return '0岁0月';
  if (years < 2) {
    return `${years}岁${months}月`;
  }
  return `${years}岁`;
}

export function calcAgeMonths(birthDate, today = todayStr()) {
  const b = parseYMD(birthDate);
  const t = parseYMD(today);
  if (!b || !t) return null;
  let months = (t.year - b.year) * 12 + (t.month - b.month);
  if (t.day < b.day) {
    months -= 1;
  }
  return Math.max(0, months);
}

export function getIntrathecalTier(birthDate, today = todayStr()) {
  const ageMonths = calcAgeMonths(birthDate, today);
  if (ageMonths === null) return null;
  const tier = IT_DOSE_TIERS.find(
    (t) => ageMonths >= t.minMonths && ageMonths < t.maxMonthsExclusive
  ) || IT_DOSE_TIERS[IT_DOSE_TIERS.length - 1];
  return { ...tier, ageMonths };
}

export function getLatestMeasurement(measurements) {
  if (!Array.isArray(measurements) || measurements.length === 0) return null;
  const indexed = measurements
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m && (m.weightKg != null || m.heightCm != null));
  if (indexed.length === 0) return null;
  indexed.sort((a, b) => {
    const cmp = String(b.m.date || '').localeCompare(String(a.m.date || ''));
    return cmp !== 0 ? cmp : b.idx - a.idx;
  });
  return indexed[0].m;
}

export function getLatestValidBsaMeasurement(measurements) {
  if (!Array.isArray(measurements) || measurements.length === 0) return null;
  const valid = measurements
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m && Number(m.heightCm) > 0 && Number(m.weightKg) > 0);
  if (valid.length === 0) return null;
  valid.sort((a, b) => {
    const cmp = String(b.m.date || '').localeCompare(String(a.m.date || ''));
    return cmp !== 0 ? cmp : b.idx - a.idx;
  });
  return valid[0].m;
}

export function calcBSA(measurements) {
  const latest = getLatestValidBsaMeasurement(measurements);
  if (!latest) return null;
  const bsa = Math.sqrt((Number(latest.heightCm) * Number(latest.weightKg)) / 3600);
  return bsa.toFixed(2);
}

export function getLatestLab(labs) {
  if (!Array.isArray(labs) || labs.length === 0) return null;
  const indexed = labs
    .map((l, idx) => ({ l, idx }))
    .filter(({ l }) => l && l.date);
  if (indexed.length === 0) return null;
  indexed.sort((a, b) => {
    const cmp = String(b.l.date || '').localeCompare(String(a.l.date || ''));
    return cmp !== 0 ? cmp : b.idx - a.idx;
  });
  return indexed[0].l;
}

export function getStageLabs(patient, stageEntry) {
  if (!patient || !stageEntry) return [];
  const allLabs = Array.isArray(patient.labs) ? patient.labs : [];
  const sid = stageEntry.stageId;
  const sStart = stageEntry.startDate;
  const sEnd = isOpenDate(stageEntry.endDate) ? '9999-12-31' : stageEntry.endDate;
  return allLabs
    .filter((l) => {
      if (!l || !l.date) return false;
      if (l.stageId) return l.stageId === sid;
      return Boolean(sStart && l.date >= sStart && l.date <= sEnd);
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

/**
 * 身高体重过期判定（为空或距今 > 30 天提示更新）
 */
export function checkMeasurementStale(patient, today = todayStr()) {
  const latest = getLatestValidBsaMeasurement(patient?.measurements);
  if (!latest || !parseYMD(latest.date)) {
    return { stale: true, missing: true, daysAgo: null, latestDate: null };
  }
  const daysAgo = diffDays(latest.date, today);
  return {
    stale: daysAgo !== null && daysAgo > 30,
    missing: false,
    daysAgo,
    latestDate: latest.date
  };
}

/**
 * 化疗剂量数值格式化
 */
export function formatDoseNumber(val, unit = '') {
  if (!Number.isFinite(val)) return '—';
  if (unit === 'U') {
    return String(Math.round(val));
  }
  if (unit === 'g') {
    return val.toFixed(2);
  }
  return String(Number(val.toFixed(2)));
}

/**
 * 获取某阶段在化疗用药表中可切换的子周期列表（仅 interim、maint1、maint2 按周期拆分）
 */
export function getChemoCycleOptionsForStage(stage, stageEntry = null) {
  if (!stage) return [];
  const schedule = stageEntry && parseYMD(stageEntry.startDate)
    ? resolveSubCycleSchedule(stageEntry, stage)
    : [];

  if (stage.id === 'interim') {
    const subCycles = Array.isArray(stage.subCycles) ? stage.subCycles : [];
    return subCycles.map((sc, i) => ({
      cycleKey: sc.id,
      label: sc.label || `第${i + 1}周期`,
      drugTag: sc.drugTag || (i % 2 === 0 ? 'DNR' : 'VEN'),
      startDate: schedule[i]?.effectiveStartDate || null,
      days: Number(sc.days) || 21
    }));
  }

  if (stage.id === 'maint1' || stage.id === 'maint2') {
    const total = Number(stage.cycleConfig?.totalCycles) || (stage.id === 'maint1' ? 5 : 8);
    const cycleDays = Number(stage.cycleConfig?.cycleDays) || (stage.id === 'maint1' ? 28 : 56);
    const lastDays = Number(stage.cycleConfig?.lastCycleDays) || cycleDays;
    const out = [];
    for (let i = 1; i <= total; i++) {
      const ck = `c${i}`;
      out.push({
        cycleKey: ck,
        label: `第${i}/${total}周期${stage.id === 'maint2' && i === 8 ? ' (42天·无IV)' : ''}`,
        drugTag: stage.id === 'maint2' && i === 8 ? '无CTX/Ara-C' : '',
        startDate: schedule[i - 1]?.effectiveStartDate || null,
        days: i === total ? lastDays : cycleDays
      });
    }
    return out;
  }

  return [];
}

/**
 * 解析阶段及指定 cycleKey 对应的 ChemoTemplate 数组
 */
export function resolveStageChemoTemplates(stage, cycleKey = null) {
  if (!stage) return [];
  if (stage.id === 'interim' && stage.chemoTemplatesByVariant) {
    const isVen = cycleKey === 'c2' || cycleKey === 'c4' || cycleKey === 'c6';
    return stage.chemoTemplatesByVariant[isVen ? 'ven' : 'dnr'] || [];
  }
  if (stage.id === 'maint2' && stage.chemoTemplatesByVariant) {
    return stage.chemoTemplatesByVariant[cycleKey === 'c8' ? 'c8' : 'c1_7'] || [];
  }
  return Array.isArray(stage.chemoTemplates) ? stage.chemoTemplates : [];
}

export function getDefaultCycleKeyForStage(stageEntry, stage, today = todayStr()) {
  if (!stage) return null;
  if (stage.id !== 'interim' && stage.id !== 'maint1' && stage.id !== 'maint2') {
    return null;
  }
  if (stageEntry && parseYMD(stageEntry.startDate)) {
    const prog = deriveStageProgress(stageEntry, stage, today);
    if (prog?.kind === 'week' && prog.cycle?.id) {
      return prog.cycle.id;
    }
    if (prog?.kind === 'cycle' && prog.cycleIndex) {
      return `c${prog.cycleIndex}`;
    }
  }
  return 'c1';
}

export function getChemoBasis(patient, refDate = todayStr()) {
  const latestValid = getLatestValidBsaMeasurement(patient?.measurements);
  const latestAny = latestValid || getLatestMeasurement(patient?.measurements);
  const heightCm = latestAny?.heightCm != null ? Number(latestAny.heightCm) : null;
  const weightKg = latestAny?.weightKg != null ? Number(latestAny.weightKg) : null;
  const bsa = heightCm > 0 && weightKg > 0
    ? Number(Math.sqrt((heightCm * weightKg) / 3600).toFixed(2))
    : null;
  const ageMonths = calcAgeMonths(patient?.birthDate, refDate);
  return {
    date: latestAny?.date || null,
    heightCm: heightCm > 0 ? heightCm : null,
    weightKg: weightKg > 0 ? weightKg : null,
    bsa,
    ageMonths
  };
}

export function computeSingleTemplateDose(tpl, basis) {
  const calcType = tpl.calcType || 'bsa';
  const unit = tpl.unit || '';

  if (calcType === 'it_age') {
    if (basis.ageMonths === null || basis.ageMonths === undefined) {
      return { calcDose: '待录出生日期', extraNote: '' };
    }
    const tier = IT_DOSE_TIERS.find(
      (t) => basis.ageMonths >= t.minMonths && basis.ageMonths < t.maxMonthsExclusive
    ) || IT_DOSE_TIERS[IT_DOSE_TIERS.length - 1];
    return { calcDose: tier.compact, extraNote: `适用 ${tier.band} 档` };
  }

  if (calcType === 'fixed') {
    if (tpl.unitDose === null || tpl.unitDose === undefined || tpl.unitDose === '') {
      return { calcDose: tpl.actualDose || '个体化剂量', extraNote: '' };
    }
    const txt = `${formatDoseNumber(Number(tpl.unitDose), unit)}${unit ? ` ${unit}` : ''}`;
    return { calcDose: txt, extraNote: '' };
  }

  if (calcType === 'weight_kg') {
    if (!(basis.weightKg > 0)) {
      return { calcDose: '待录身高体重', extraNote: '' };
    }
    const raw = Number(tpl.unitDose) * basis.weightKg;
    return { calcDose: `${formatDoseNumber(raw, unit)}${unit ? ` ${unit}` : ''}`, extraNote: '' };
  }

  if (calcType === 'weight_tier_blina') {
    const cfg = tpl.blinaConfig || {
      weightCutoffKg: 45,
      lowBsaDose: 15,
      lowRampDose: 5,
      highFixedDose: 28,
      highRampDose: 9,
      unit: 'μg/d',
      rampEligible: true
    };
    if (!(basis.weightKg > 0)) {
      return { calcDose: '待录身高体重', extraNote: '' };
    }
    const bUnit = cfg.unit || 'μg/d';
    if (basis.weightKg < Number(cfg.weightCutoffKg)) {
      if (!(basis.bsa > 0)) {
        return { calcDose: '待录身高体重', extraNote: '' };
      }
      const sat = formatDoseNumber(Number(cfg.lowBsaDose) * basis.bsa, 'μg');
      const ramp = formatDoseNumber(Number(cfg.lowRampDose) * basis.bsa, 'μg');
      const rampNote = cfg.rampEligible ? `M2/M3第1周爬坡 ${ramp} ${bUnit}` : '';
      return { calcDose: `${sat} ${bUnit}`, extraNote: rampNote };
    }
    const sat = formatDoseNumber(Number(cfg.highFixedDose), 'μg');
    const ramp = formatDoseNumber(Number(cfg.highRampDose), 'μg');
    const rampNote = cfg.rampEligible ? `M2/M3第1周爬坡 ${ramp} ${bUnit}` : '';
    return { calcDose: `${sat} ${bUnit}`, extraNote: rampNote };
  }

  // bsa / bsa_cap
  if (!(basis.bsa > 0)) {
    return { calcDose: '待录身高体重', extraNote: '' };
  }
  const raw = Number(tpl.unitDose) * basis.bsa;
  if (calcType === 'bsa_cap' && tpl.maxDose !== null && tpl.maxDose !== undefined && raw > Number(tpl.maxDose)) {
    const capped = formatDoseNumber(Number(tpl.maxDose), unit);
    return { calcDose: `${capped}${unit ? ` ${unit}` : ''}`, extraNote: '已达极量' };
  }
  return { calcDose: `${formatDoseNumber(raw, unit)}${unit ? ` ${unit}` : ''}`, extraNote: '' };
}

export function isHdMtxStage(stageId) {
  return /^(?:a|b|nr)_hdmtx\d+$/.test(String(stageId || ''));
}

/**
 * HD-MTX 校正内生肌酐清除率计算器（表 5.4.4.1 / 9.3.5.1：Y = 实际报告值 × 1.73 / BSA）
 */
export function calcCorrectedCcr(rawCcr, bsa) {
  const raw = Number(rawCcr);
  const b = Number(bsa);
  if (!Number.isFinite(raw) || raw <= 0 || !Number.isFinite(b) || b <= 0) {
    return null;
  }
  const correctedCcr = Math.round(((raw * 1.73) / b) * 10) / 10;
  if (correctedCcr > 85) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 100,
      suggestedLabel: '100%',
      ratio: 1.0,
      warn: false,
      danger: false,
      advice: '校正 CCR > 85 ml/min/1.73m²：肾功能正常，给 100% 标准剂量（5 g/m²）'
    };
  }
  if (correctedCcr >= 70) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 80,
      suggestedLabel: '80%',
      ratio: 0.8,
      warn: true,
      danger: false,
      advice: '校正 CCR 70–85：按表 5.4.4.1 调整起始 HD-MTX 剂量为 80%（4.00 g/m²）'
    };
  }
  if (correctedCcr >= 55) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 70,
      suggestedLabel: '70%',
      ratio: 0.7,
      warn: true,
      danger: false,
      advice: '校正 CCR 55–70：按表 5.4.4.1 调整起始 HD-MTX 剂量为 70%（3.50 g/m²）'
    };
  }
  if (correctedCcr >= 40) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 50,
      suggestedLabel: '50%',
      ratio: 0.5,
      warn: true,
      danger: false,
      advice: '校正 CCR 40–55：按表 5.4.4.1 调整起始 HD-MTX 剂量为 50%（2.50 g/m²）'
    };
  }
  if (correctedCcr >= 20) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 40,
      suggestedLabel: '40%',
      ratio: 0.4,
      warn: true,
      danger: true,
      advice: '校正 CCR 20–40：按表 5.4.4.1 调整起始 HD-MTX 剂量为 40%（2.00 g/m²），12-16h早测浓度'
    };
  }
  return {
    rawCcr: raw,
    correctedCcr,
    suggestedPct: 0,
    suggestedLabel: '暂停/肾科会诊',
    ratio: 0,
    warn: true,
    danger: true,
    advice: '校正 CCR < 20 ml/min/1.73m²：不建议启动 HD-MTX，请暂停并请肾内科会诊'
  };
}

/**
 * 计算某张矩阵用药表的参考起始日与标准天数（用于展开全阶段每日及顺延更新 dayLabel）
 */
export function resolveMatrixPlanDateBounds(stageEntry, stage, cycleKey = null, fallbackDate = todayStr()) {
  const schedule = stageEntry && stage && parseYMD(stageEntry.startDate)
    ? resolveSubCycleSchedule(stageEntry, stage)
    : [];
  let baseStartDate = stageEntry?.startDate || fallbackDate;
  let totalDays = Number(stage?.durationDays) || 14;

  if (cycleKey && schedule.length > 0) {
    const hit = schedule.find((sc) => sc.id === cycleKey);
    if (hit) {
      baseStartDate = hit.effectiveStartDate;
      totalDays = Number(hit.days) || totalDays;
    }
  } else if (stage?.id === 'interim') {
    totalDays = 21;
  } else if (stage?.id === 'maint1') {
    totalDays = 28;
  } else if (stage?.id === 'maint2') {
    totalDays = cycleKey === 'c8' ? 42 : 56;
  }

  return { baseStartDate, totalDays, schedule };
}

/**
 * 为指定阶段（及可选 cycleKey）自动生成 v4 化疗临床执行矩阵表（columns[] + cells[]，docs/02 v4.0 2.5）
 */
export function generateChemoPlanForStage(patient, stageEntry, stage, protocol, cycleKey = null, refDate = todayStr()) {
  if (!patient || !stage) return null;
  const effectiveCycleKey = (stage.id === 'interim' || stage.id === 'maint1' || stage.id === 'maint2')
    ? (cycleKey || getDefaultCycleKeyForStage(stageEntry, stage, refDate))
    : null;

  const templates = resolveStageChemoTemplates(stage, effectiveCycleKey);
  const startFallback = stageEntry?.startDate || patient.enrollDate || refDate;
  const { baseStartDate, schedule } = resolveMatrixPlanDateBounds(stageEntry, stage, effectiveCycleKey, startFallback);

  // 对无 cycleKey 但含 subCycles 的阶段（如 reind W19/W20/W21），支持按 subStarts 偏移对应周内给药日
  const resolveOffsetDate = (dayOffset) => {
    const off = Number(dayOffset);
    if (off === 0) return baseStartDate;
    if (!effectiveCycleKey && schedule.length > 0) {
      const hit = schedule.find((sc) => off >= sc.stdStartOffset && off <= sc.stdEndOffset);
      if (hit) {
        return addDays(hit.effectiveStartDate, off - hit.stdStartOffset);
      }
    }
    return addDays(baseStartDate, off - 1);
  };

  const basis = getChemoBasis(patient, refDate);
  const columns = [];
  const cells = [];

  templates.forEach((tpl, colIdx) => {
    const { calcDose, extraNote } = computeSingleTemplateDose(tpl, basis);
    const mergedNote = [extraNote, tpl.note || ''].filter(Boolean).join('；');
    const colId = tpl.id || `${stage.id}_col_${colIdx + 1}`;

    columns.push({
      colId,
      drug: tpl.drug,
      drugTag: tpl.drugTag || 'OTHER',
      standard: tpl.perUnit || '',
      calcType: tpl.calcType || 'bsa',
      unitDose: tpl.unitDose ?? null,
      unit: tpl.unit || '',
      maxDose: tpl.maxDose ?? null,
      blinaConfig: tpl.blinaConfig || null,
      route: tpl.route || '',
      dnrMgPerM2: tpl.dnrMgPerM2 != null ? Number(tpl.dnrMgPerM2) : null,
      isOralRoutine: isOralRoutineDrug(tpl),
      actualDose: calcDose,
      doseCustomized: false,
      note: mergedNote
    });

    if (tpl.scheduleMode === 'range') {
      const sDay = Number(tpl.startDay) || 1;
      const eDay = Number(tpl.endDay) || sDay;
      for (let dOff = sDay; dOff <= eDay; dOff++) {
        const cellDate = resolveOffsetDate(dOff);
        cells.push({
          id: genId('cell'),
          colId,
          date: cellDate,
          dayLabel: dOff === 0 ? 'D0' : `D${dOff}`,
          dose: calcDose,
          status: 'pending',
          customized: false,
          note: ''
        });
      }
    } else {
      const daysArr = Array.isArray(tpl.days) ? tpl.days : [1];
      for (const rawOff of daysArr) {
        const dOff = Number(rawOff);
        const cellDate = resolveOffsetDate(dOff);
        cells.push({
          id: genId('cell'),
          colId,
          date: cellDate,
          dayLabel: dOff === 0 ? 'D0' : `D${dOff}`,
          dose: calcDose,
          status: 'pending',
          customized: false,
          note: ''
        });
      }
    }
  });

  const colOrder = new Map(columns.map((c, idx) => [c.colId, idx]));
  cells.sort((a, b) => {
    const cmp = String(a.date || '').localeCompare(String(b.date || ''));
    return cmp !== 0 ? cmp : (colOrder.get(a.colId) ?? 0) - (colOrder.get(b.colId) ?? 0);
  });

  return {
    id: genId(`cp_${stage.id}`),
    stageId: stage.id,
    cycleKey: effectiveCycleKey,
    generatedAt: nowISO(),
    basis,
    mtxMonitor: isHdMtxStage(stage.id)
      ? { c20h: null, c44h: null, c68h: null, cfDoses: null, nextAdjust: '' }
      : null,
    ccrCalc: null,
    columns,
    cells
  };
}

/**
 * 按最新身高体重重算某张矩阵用药表中未执行且未手调的列与格（绝不改动 status==='done' 或 customized===true）
 */
export function recalculatePendingChemoItems(existingPlan, patient, stageEntry, stage, protocol, options = {}) {
  const { includeCustomized = false, refDate = todayStr() } = options;
  if (!existingPlan || !patient) return existingPlan;

  const basis = getChemoBasis(patient, refDate);
  const templates = stage ? resolveStageChemoTemplates(stage, existingPlan.cycleKey) : [];
  const tplById = new Map(templates.map((t) => [t.id, t]));
  const tplByDrug = new Map(templates.map((t) => [t.drug, t]));

  const nextColumns = (existingPlan.columns || []).map((col) => {
    if (col.doseCustomized && !includeCustomized) {
      return col;
    }
    const tplSource = tplById.get(col.colId) || tplByDrug.get(col.drug) || col;
    if (!tplSource || (col.calcType === 'fixed' && col.unitDose == null && !tplById.has(col.colId))) {
      return col;
    }
    const { calcDose, extraNote } = computeSingleTemplateDose(tplSource, basis);
    const nextNote = col.doseCustomized
      ? col.note
      : ([extraNote, tplSource.note || col.note || ''].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('；'));
    return {
      ...col,
      actualDose: calcDose,
      doseCustomized: false,
      note: nextNote
    };
  });

  const colById = new Map(nextColumns.map((c) => [c.colId, c]));
  const nextCells = (existingPlan.cells || []).map((cell) => {
    if (cell.status === 'done') {
      return cell;
    }
    if (cell.customized && !includeCustomized) {
      return cell;
    }
    const col = colById.get(cell.colId);
    if (!col || (col.doseCustomized && !includeCustomized)) {
      return cell;
    }
    return {
      ...cell,
      dose: col.actualDose,
      customized: false
    };
  });

  return {
    ...existingPlan,
    generatedAt: nowISO(),
    basis,
    columns: nextColumns,
    cells: nextCells
  };
}

/**
 * 身高体重变更自动重算患者当前开放阶段的全部 chemoPlans（docs/02 v4.0 第 3 节 syncOpenChemoPlansWithMeasurements）
 * - 更新当前开放阶段 chemoPlans 的 basis、未手调列的 actualDose，以及所有 status==='pending' && !customized 格的 dose
 * - 严格锁定 status==='done'、customized===true 以及所有已闭合历史阶段
 */
export function syncOpenChemoPlansWithMeasurements(patient, protocol = null, refDate = todayStr()) {
  if (!patient || patient.archived) return { patient, updatedPlanCount: 0, updatedCellCount: 0 };
  const openEntry = deriveCurrentStageEntry(patient);
  if (!openEntry) return { patient, updatedPlanCount: 0, updatedCellCount: 0 };

  const stage = protocol?.stagesById?.[openEntry.stageId] || null;
  let updatedPlanCount = 0;
  let updatedCellCount = 0;

  const nextPlans = (patient.chemoPlans || []).map((cp) => {
    if (!cp || cp.stageId !== openEntry.stageId) return cp;
    // 多周期开放阶段中已 100% 完成给药的往期周期（如 interim c1–c3）整体锁定，不覆写 basis 与表头实际剂量
    if (Array.isArray(cp.cells) && cp.cells.length > 0 && cp.cells.every((c) => c.status === 'done')) {
      return cp;
    }
    const colById = new Map((cp.columns || []).map((col) => [col.colId, col]));
    const prevPendingCells = (cp.cells || []).filter(
      (c) => c.status !== 'done' && !c.customized && !colById.get(c.colId)?.doseCustomized
    );
    updatedPlanCount += 1;
    const updated = recalculatePendingChemoItems(cp, patient, openEntry, stage, protocol, {
      includeCustomized: false,
      refDate
    });
    updatedCellCount += prevPendingCells.length;
    return updated;
  });

  patient.chemoPlans = nextPlans;
  return { patient, updatedPlanCount, updatedCellCount };
}

/**
 * 未用药顺延 N 天（docs/02 v4.0 第 3 节 shiftPendingChemoCells）
 */
export function shiftPendingChemoCells(plan, fromDate, deltaDays, baseStartDate = null) {
  const shift = Math.round(Number(deltaDays));
  if (!plan || !Number.isFinite(shift) || shift === 0) {
    return { plan, shiftedCount: 0 };
  }
  const bound = fromDate && parseYMD(fromDate) ? fromDate : '0000-01-01';
  let shiftedCount = 0;

  const nextCells = (plan.cells || []).map((cell) => {
    if (!cell || cell.status === 'done' || !parseYMD(cell.date) || cell.date < bound) {
      return cell;
    }
    const newDate = addDays(cell.date, shift);
    if (!newDate) return cell;
    shiftedCount += 1;

    let nextDayLabel = cell.dayLabel || '';
    if (baseStartDate && parseYMD(baseStartDate)) {
      const off = (diffDays(baseStartDate, newDate) ?? 0) + 1;
      nextDayLabel = off <= 0 ? 'D0' : `D${off}`;
    } else {
      const m = /^D(\d+)$/i.exec(String(cell.dayLabel || '').trim());
      if (m) {
        const nextNum = Math.max(0, Number(m[1]) + shift);
        nextDayLabel = `D${nextNum}`;
      }
    }

    return {
      ...cell,
      date: newDate,
      dayLabel: nextDayLabel
    };
  });

  const colOrder = new Map((plan.columns || []).map((c, idx) => [c.colId, idx]));
  nextCells.sort((a, b) => {
    const cmp = String(a.date || '').localeCompare(String(b.date || ''));
    return cmp !== 0 ? cmp : (colOrder.get(a.colId) ?? 0) - (colOrder.get(b.colId) ?? 0);
  });

  return {
    plan: {
      ...plan,
      cells: nextCells
    },
    shiftedCount
  };
}

/**
 * 确保患者在指定阶段（及默认周期）拥有初始化疗矩阵表；若已存在则不重复创建
 */
export function ensureStageChemoPlan(patient, stageEntry, stage, protocol, refDate = todayStr()) {
  if (!patient || !stage) return patient;
  patient.chemoPlans = Array.isArray(patient.chemoPlans) ? patient.chemoPlans : [];
  const defaultCycleKey = getDefaultCycleKeyForStage(stageEntry, stage, refDate);
  const exists = patient.chemoPlans.some(
    (cp) => cp && cp.stageId === stage.id && (cp.cycleKey || null) === (defaultCycleKey || null)
  );
  if (!exists) {
    const plan = generateChemoPlanForStage(patient, stageEntry, stage, protocol, defaultCycleKey, refDate);
    if (plan) {
      patient.chemoPlans.push(plan);
    }
  }
  return patient;
}

/**
 * 三唑类抗真菌药联动判定
 */
export function isTriazoleDrugName(drugName = '') {
  return TRIAZOLE_DRUG_REGEX.test(String(drugName || ''));
}

export function getActiveTriazoleTreatments(patient, today = todayStr()) {
  const hits = [];
  for (const comp of patient?.complications || []) {
    if (!comp || comp.status === 'resolved') continue;
    for (const tr of comp.treatments || []) {
      if (!tr) continue;
      const stillOngoing = isOpenDate(tr.endDate) || (parseYMD(tr.endDate) && (diffDays(today, tr.endDate) ?? -1) >= 0);
      if (!stillOngoing) continue;
      if (tr.isTriazole === true || isTriazoleDrugName(tr.drug)) {
        hits.push({
          compId: comp.id,
          compTitle: comp.title || comp.category,
          treatmentId: tr.id,
          drug: tr.drug || '三唑类抗真菌药',
          dose: tr.dose || '',
          startDate: tr.startDate || ''
        });
      }
    }
  }
  return hits;
}

export function stageHasVenOrVcr(protocolOrStage, stageIdOrPlan = null, cycleKey = null, maybeChemoPlan = null) {
  let stage = null;
  let effCycleKey = cycleKey;
  let chemoPlan = maybeChemoPlan;

  if (protocolOrStage && (protocolOrStage.stagesById || Array.isArray(protocolOrStage.stages))) {
    const sid = typeof stageIdOrPlan === 'string' ? stageIdOrPlan : null;
    stage = sid
      ? (protocolOrStage.stagesById?.[sid] || (protocolOrStage.stages || []).find((s) => s.id === sid) || null)
      : null;
  } else if (protocolOrStage && typeof protocolOrStage === 'object') {
    stage = protocolOrStage;
    if (stageIdOrPlan && typeof stageIdOrPlan === 'object') {
      chemoPlan = stageIdOrPlan;
      if (effCycleKey === null || effCycleKey === undefined) {
        effCycleKey = chemoPlan.cycleKey ?? null;
      }
    }
  }

  let hasVen = false;
  let hasVcr = false;

  if (chemoPlan && Array.isArray(chemoPlan.columns) && chemoPlan.columns.length > 0) {
    for (const col of chemoPlan.columns) {
      if (col.drugTag === 'VEN' || /维奈克拉|\bVEN\b/i.test(String(col.drug || ''))) hasVen = true;
      if (col.drugTag === 'VCR' || /长春新碱|\bVCR\b/i.test(String(col.drug || ''))) hasVcr = true;
    }
  } else if (chemoPlan && Array.isArray(chemoPlan.items) && chemoPlan.items.length > 0) {
    for (const it of chemoPlan.items) {
      if (it.drugTag === 'VEN' || /维奈克拉|\bVEN\b/i.test(String(it.drug || ''))) hasVen = true;
      if (it.drugTag === 'VCR' || /长春新碱|\bVCR\b/i.test(String(it.drug || ''))) hasVcr = true;
    }
  }

  if (stage) {
    const cycleTpls = resolveStageChemoTemplates(stage, effCycleKey);
    for (const t of cycleTpls) {
      if (t.drugTag === 'VEN') hasVen = true;
      if (t.drugTag === 'VCR') hasVcr = true;
    }
  }

  return { hasVen, hasVcr, any: hasVen || hasVcr };
}

/**
 * 柔红霉素（DNR）累积剂量统计（基于 v4 矩阵 columns[].dnrMgPerM2 与 cells[]，兼容旧 items[]）
 */
const FALLBACK_INTERIM_STAGE = {
  id: 'interim',
  durationDays: 126,
  weekRange: [1, 18],
  subCycles: [
    { id: 'c1', weekStart: 1, weekEnd: 3, days: 21 },
    { id: 'c2', weekStart: 4, weekEnd: 6, days: 21 },
    { id: 'c3', weekStart: 7, weekEnd: 9, days: 21 },
    { id: 'c4', weekStart: 10, weekEnd: 12, days: 21 },
    { id: 'c5', weekStart: 13, weekEnd: 15, days: 21 },
    { id: 'c6', weekStart: 16, weekEnd: 18, days: 21 }
  ]
};

export function computeCumulativeDnr(patient, protocol = null, today = todayStr()) {
  let executedMgM2 = 0;
  let plannedMgM2 = 0;
  const plannedStageIds = new Set();
  const plannedInterimCycles = new Set();

  for (const cp of patient?.chemoPlans || []) {
    if (!cp) continue;
    plannedStageIds.add(cp.stageId);
    if (cp.stageId === 'interim' && cp.cycleKey) {
      plannedInterimCycles.add(cp.cycleKey);
    }

    if (Array.isArray(cp.columns) && Array.isArray(cp.cells)) {
      const dnrByColId = new Map();
      for (const col of cp.columns) {
        const dnr = Number(col?.dnrMgPerM2);
        if (col?.colId && Number.isFinite(dnr) && dnr > 0) {
          dnrByColId.set(col.colId, dnr);
        }
      }
      for (const cell of cp.cells) {
        const dnr = dnrByColId.get(cell?.colId);
        if (dnr) {
          plannedMgM2 += dnr;
          if (cell.status === 'done') {
            executedMgM2 += dnr;
          }
        }
      }
    } else if (Array.isArray(cp.items)) {
      for (const it of cp.items) {
        const dnr = Number(it?.dnrMgPerM2);
        if (Number.isFinite(dnr) && dnr > 0) {
          plannedMgM2 += dnr;
          if (it.done === true) {
            executedMgM2 += dnr;
          }
        }
      }
    }
  }

  let hasUnplannedDnrHistory = false;
  for (const sh of patient?.stageHistory || []) {
    if (!sh) continue;
    if (sh.stageId === 'pvdl' && !plannedStageIds.has('pvdl')) {
      hasUnplannedDnrHistory = true;
    } else if (sh.stageId === 'interim') {
      if (!isOpenDate(sh.endDate)) {
        for (const dnrCk of ['c1', 'c3', 'c5']) {
          if (!plannedInterimCycles.has(dnrCk)) {
            hasUnplannedDnrHistory = true;
          }
        }
      } else {
        const interimDef = protocol?.stagesById?.interim || FALLBACK_INTERIM_STAGE;
        const sched = resolveSubCycleSchedule(sh, interimDef);
        for (const sc of sched) {
          if ((sc.id === 'c1' || sc.id === 'c3' || sc.id === 'c5') && parseYMD(sc.effectiveStartDate)) {
            const started = (diffDays(sc.effectiveStartDate, today) ?? -1) >= 0;
            if (started && !plannedInterimCycles.has(sc.id)) {
              hasUnplannedDnrHistory = true;
            }
          }
        }
      }
    }
  }

  const pct = Math.min(100, Math.round((executedMgM2 / DNR_LIMIT_MG_M2) * 100));
  return {
    executedMgM2,
    plannedMgM2,
    limitMgM2: DNR_LIMIT_MG_M2,
    percentExecuted: pct,
    hasUnplannedDnrHistory
  };
}

/**
 * 上一次 HD-MTX 浓度与调量结论自动带出
 */
const PREV_HDMTX_MAP = {
  a_hdmtx2: 'a_hdmtx1',
  a_hdmtx3: 'a_hdmtx2',
  b_hdmtx2: 'b_hdmtx1',
  b_hdmtx3: 'b_hdmtx2',
  nr_hdmtx2: 'nr_hdmtx1',
  nr_hdmtx3: 'nr_hdmtx2',
  nr_hdmtx4: 'nr_hdmtx3'
};

export function getPreviousMtxMonitor(patient, currentStageId, protocol = null) {
  const prevStageId = PREV_HDMTX_MAP[currentStageId];
  if (!prevStageId) return null;
  const plans = (patient?.chemoPlans || []).filter((cp) => cp && cp.stageId === prevStageId && cp.mtxMonitor);
  if (plans.length === 0) return null;
  const prevPlan = plans[plans.length - 1];
  const m = prevPlan.mtxMonitor;
  const hasContent = m && (
    m.c20h != null ||
    m.c44h != null ||
    m.c68h != null ||
    m.cfDoses != null ||
    Boolean(String(m.nextAdjust || '').trim())
  );
  if (!hasContent) return null;
  return {
    stageId: prevStageId,
    stageName: protocol?.stagesById?.[prevStageId]?.name || prevStageId,
    mtxMonitor: m
  };
}

/**
 * 14 天备份提醒判定（按本地日期比对）
 */
export function checkBackupStatus(patientsCount, lastBackupAt, today = todayStr()) {
  if (!patientsCount || patientsCount <= 0) {
    return { needReminder: false, neverBackedUp: false, daysSince: 0, lastDate: null };
  }
  if (!lastBackupAt || typeof lastBackupAt !== 'string') {
    return { needReminder: true, neverBackedUp: true, daysSince: null, lastDate: null };
  }
  const trimmed = lastBackupAt.trim();
  let localDateStr = null;
  if (parseYMD(trimmed)) {
    localDateStr = trimmed;
  } else {
    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) {
      localDateStr = todayStr(dt);
    }
  }
  if (!localDateStr || !parseYMD(localDateStr)) {
    return { needReminder: true, neverBackedUp: true, daysSince: null, lastDate: null };
  }
  const rawDays = diffDays(localDateStr, today);
  if (rawDays === null) {
    return { needReminder: true, neverBackedUp: true, daysSince: null, lastDate: null };
  }
  const days = Math.max(0, rawDays);
  return {
    needReminder: days > 14,
    neverBackedUp: false,
    daysSince: days,
    lastDate: localDateStr
  };
}

export function calcStageDay(currentStageEntry, today = todayStr()) {
  if (!currentStageEntry || !currentStageEntry.startDate) return null;
  const d = diffDays(currentStageEntry.startDate, today);
  return d === null ? null : d + 1;
}

export function calcEnrollDay(enrollDate, today = todayStr()) {
  if (!enrollDate) return null;
  const d = diffDays(enrollDate, today);
  return d === null ? null : d + 1;
}

export function formatRelativeDays(daysAway) {
  if (daysAway === null || daysAway === undefined) return '';
  if (daysAway < 0) return `超期 ${Math.abs(daysAway)} 天`;
  if (daysAway === 0) return '今日';
  return `${daysAway} 天后`;
}

export function calcExpectedStageEndDate(stageEntry, stage, today = todayStr()) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return null;
  const prog = deriveStageProgress(stageEntry, stage, today);
  if (prog && prog.expectedEnd) {
    return prog.expectedEnd;
  }
  return addDays(stageEntry.startDate, Number(stage.durationDays) - 1);
}

/**
 * 下一预计节点推导（自动跳过 evalResults 中已完成的评估点；同日合并节点仅展示尚未完成项，docs/02 v4.0 第 3 节）
 */
export function deriveNextNode(patient, protocol, today = todayStr()) {
  if (!patient || patient.archived === true) return null;
  const currentEntry = deriveCurrentStageEntry(patient);
  if (!currentEntry || !currentEntry.startDate) return null;
  const stage = protocol?.stagesById?.[currentEntry.stageId];
  if (!stage) return null;

  const groupedEvals = computeGroupedStageEvaluations(currentEntry, stage, patient);
  for (const grp of groupedEvals) {
    if (grp.allCompleted) continue;
    const daysAway = diffDays(today, grp.date);
    if (daysAway !== null && daysAway >= 0) {
      return {
        kind: 'evaluation',
        id: grp.pendingItems.map((i) => i.id).join('+'),
        evalType: grp.pendingEvalType,
        name: grp.pendingName,
        stageId: stage.id,
        stageName: stage.name,
        date: grp.date,
        daysAway,
        overdue: false,
        overdueDays: 0,
        relativeText: formatRelativeDays(daysAway)
      };
    }
  }

  const endDate = calcExpectedStageEndDate(currentEntry, stage, today);
  if (!endDate) return null;
  const daysAway = diffDays(today, endDate);
  const overdue = daysAway !== null && daysAway < 0;
  return {
    kind: 'stage_end',
    id: `${stage.id}_end`,
    evalType: null,
    name: `${stage.short || stage.name}预计结束`,
    stageId: stage.id,
    stageName: stage.name,
    date: endDate,
    daysAway,
    overdue,
    overdueDays: overdue ? Math.abs(daysAway) : 0,
    relativeText: formatRelativeDays(daysAway)
  };
}

export const calcNextMilestone = deriveNextNode;

export function deriveBranchLabel(patient) {
  if (patient.randomized === true) {
    if (patient.arm === 'A') return 'A组';
    if (patient.arm === 'B') return 'B组';
    return '已随机·待分组';
  }
  if (patient.randomized === false) {
    return '非随机';
  }
  return '待随机决策';
}

export const BRANCH_STAGE_PATHS = {
  A: ['pvdl', 'cat_ind', 'a_blina28', 'a_hdmtx1', 'a_hdmtx2', 'a_hdmtx3', 'interim', 'reind', 'maint1', 'maint2'],
  B: ['pvdl', 'cat_ind', 'b_blina14_1', 'b_hdmtx1', 'b_hdmtx2', 'b_hdmtx3', 'b_blina14_2', 'interim', 'reind', 'maint1', 'maint2'],
  nonrandom: ['pvdl', 'minicvd', 'cat_early', 'nr_hdmtx1', 'nr_hdmtx2', 'nr_hdmtx3', 'nr_hdmtx4', 'interim', 'reind', 'maint1', 'maint2'],
  random_pending: ['pvdl', 'cat_ind', 'interim', 'reind', 'maint1', 'maint2'],
  undecided: ['pvdl', 'interim', 'reind', 'maint1', 'maint2']
};

export function getPatientBranchKey(patient) {
  const shIds = (patient?.stageHistory || []).map((s) => s.stageId);
  if (patient?.arm === 'A' || shIds.some((id) => id?.startsWith('a_'))) return 'A';
  if (patient?.arm === 'B' || shIds.some((id) => id?.startsWith('b_'))) return 'B';
  if (patient?.randomized === false || shIds.some((id) => id === 'minicvd' || id === 'cat_early' || id?.startsWith('nr_'))) {
    return 'nonrandom';
  }
  if (patient?.randomized === true || shIds.includes('cat_ind')) return 'random_pending';
  return 'undecided';
}

export function inferBranchFromStageSelection(stageId, chosenBranch = 'A') {
  if (stageId === 'pvdl') return { branchKey: 'undecided', randomized: null, arm: null, path: ['pvdl'] };
  if (stageId === 'cat_ind') return { branchKey: 'random_pending', randomized: true, arm: null, path: ['pvdl', 'cat_ind'] };
  if (stageId.startsWith('a_')) {
    const full = BRANCH_STAGE_PATHS.A;
    return { branchKey: 'A', randomized: true, arm: 'A', path: full.slice(0, full.indexOf(stageId) + 1) };
  }
  if (stageId.startsWith('b_')) {
    const full = BRANCH_STAGE_PATHS.B;
    return { branchKey: 'B', randomized: true, arm: 'B', path: full.slice(0, full.indexOf(stageId) + 1) };
  }
  if (stageId === 'minicvd' || stageId === 'cat_early' || stageId.startsWith('nr_')) {
    const full = BRANCH_STAGE_PATHS.nonrandom;
    return { branchKey: 'nonrandom', randomized: false, arm: null, path: full.slice(0, full.indexOf(stageId) + 1) };
  }
  const bKey = chosenBranch === 'B' ? 'B' : (chosenBranch === 'nonrandom' ? 'nonrandom' : 'A');
  const full = BRANCH_STAGE_PATHS[bKey];
  const idx = full.indexOf(stageId);
  return {
    branchKey: bKey,
    randomized: bKey !== 'nonrandom',
    arm: bKey === 'nonrandom' ? null : bKey,
    path: idx !== -1 ? full.slice(0, idx + 1) : [stageId]
  };
}

export function derivePatient(patient, protocol, today = todayStr()) {
  const status = deriveStatus(patient);
  const activeAdmission = getActiveAdmission(patient);
  const currentBed = status === 'inpatient' && activeAdmission?.bed ? String(activeAdmission.bed) : null;
  const currentStageEntry = deriveCurrentStageEntry(patient);
  const currentStage = currentStageEntry ? (protocol?.stagesById?.[currentStageEntry.stageId] || null) : null;

  const sortedHistory = sortStageHistory(Array.isArray(patient.stageHistory) ? patient.stageHistory : []);
  const lastStageEntry = sortedHistory.length > 0 ? sortedHistory[sortedHistory.length - 1] : null;
  const lastStage = lastStageEntry ? (protocol?.stagesById?.[lastStageEntry.stageId] || null) : null;

  const openCount = sortedHistory.filter((s) => s && isOpenDate(s.endDate)).length;
  const stageAnomaly = status !== 'archived' && (openCount !== 1 || !currentStage);

  const ageText = calcAge(patient.birthDate, today);
  const ageMonths = calcAgeMonths(patient.birthDate, today);
  const itTier = getIntrathecalTier(patient.birthDate, today);
  const latestMeasurement = getLatestMeasurement(patient.measurements);
  const bsaText = calcBSA(patient.measurements);
  const latestLab = getLatestLab(patient.labs);
  const currentStageLabs = getStageLabs(patient, currentStageEntry || lastStageEntry);
  const stageDay = calcStageDay(currentStageEntry, today);
  const enrollDay = calcEnrollDay(patient.enrollDate, today);
  const stageProgress = currentStageEntry && currentStage
    ? deriveStageProgress(currentStageEntry, currentStage, today)
    : null;
  const nextMilestone = deriveNextNode(patient, protocol, today);

  const complications = Array.isArray(patient.complications) ? patient.complications : [];
  const activeComplications = complications.filter((c) => c && c.status !== 'resolved');
  const activeTriazoles = getActiveTriazoleTreatments(patient, today);
  const measurementStale = checkMeasurementStale(patient, today);
  const dnrSummary = computeCumulativeDnr(patient, protocol, today);

  const dueOrOverdueTodos = (patient.todos || [])
    .filter((td) => td && !td.done && td.date && (diffDays(today, td.date) ?? 99) <= 0)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  return {
    patient,
    id: patient.id,
    status,
    statusLabel: STATUS_META[status]?.label || status,
    badgeClass: STATUS_META[status]?.badgeClass || '',
    activeAdmission,
    currentBed,
    currentStageEntry,
    currentStage,
    lastStageEntry,
    lastStage,
    stageAnomaly,
    ageText,
    ageMonths,
    itTier,
    latestMeasurement,
    bsaText,
    latestLab,
    currentStageLabs,
    stageDay,
    enrollDay,
    stageProgress,
    nextMilestone,
    activeComplications,
    activeTriazoles,
    measurementStale,
    dnrSummary,
    dueOrOverdueTodos,
    branchKey: getPatientBranchKey(patient),
    branchLabel: deriveBranchLabel(patient)
  };
}

export function applyArchivePatient(patient, finishDate = todayStr()) {
  if (!parseYMD(finishDate)) {
    throw new Error('请填写有效的结疗日期');
  }
  const next = structuredClone ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = true;

  for (const st of next.stageHistory || []) {
    if (st && isOpenDate(st.endDate)) {
      const cmp = diffDays(st.startDate, finishDate);
      st.endDate = cmp !== null && cmp >= 0 ? finishDate : st.startDate;
    }
  }
  next.stageHistory = sortStageHistory(next.stageHistory || []);

  for (const adm of next.admissions || []) {
    if (adm && isOpenDate(adm.dischargeDate)) {
      const cmp = diffDays(adm.admitDate, finishDate);
      adm.dischargeDate = cmp !== null && cmp >= 0 ? finishDate : adm.admitDate;
    }
  }
  next.updatedAt = nowISO();
  return next;
}

export function applyUnarchivePatient(patient) {
  const next = structuredClone ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = false;
  next.stageHistory = sortStageHistory(Array.isArray(next.stageHistory) ? next.stageHistory : []);
  if (next.stageHistory.length === 0) {
    next.stageHistory = [{ stageId: 'pvdl', startDate: next.enrollDate || todayStr(), endDate: null, stageNotes: [] }];
  } else {
    const hasOpen = next.stageHistory.some((s) => s && isOpenDate(s.endDate));
    if (!hasOpen) {
      next.stageHistory[next.stageHistory.length - 1].endDate = null;
    }
  }
  next.updatedAt = nowISO();
  return next;
}

export function getAdvanceStagePlan(patient, protocol) {
  const currentEntry = deriveCurrentStageEntry(patient);
  if (!currentEntry) {
    return { canAdvance: false, reason: '当前无进行中的治疗阶段' };
  }
  const stage = protocol?.stagesById?.[currentEntry.stageId];
  if (!stage) {
    return { canAdvance: false, reason: `未知阶段：${currentEntry.stageId}` };
  }

  if (stage.id === 'pvdl') {
    return {
      canAdvance: true,
      mode: 'decision_randomize',
      currentStage: stage,
      currentEntry,
      yesStage: protocol.stagesById[protocol.decision?.yes || 'cat_ind'],
      noStage: protocol.stagesById[protocol.decision?.no || 'minicvd'],
      presetRandomized: patient.randomized,
      presetArm: patient.arm
    };
  }

  if (stage.id === 'cat_ind') {
    const armAId = stage.next?.[0] || 'a_blina28';
    const armBId = stage.next?.[1] || 'b_blina14_1';
    return {
      canAdvance: true,
      mode: 'decision_arm',
      currentStage: stage,
      currentEntry,
      armAStage: protocol.stagesById[armAId] || { id: armAId, name: 'Blina28' },
      armBStage: protocol.stagesById[armBId] || { id: armBId, name: 'Blina14（第1轮）' },
      presetArm: patient.arm
    };
  }

  if (stage.id === 'maint2' || !stage.next || stage.next.length === 0) {
    return {
      canAdvance: true,
      mode: 'finish_maint2',
      currentStage: stage,
      currentEntry
    };
  }

  const nextStageId = stage.next[0];
  return {
    canAdvance: true,
    mode: 'linear',
    currentStage: stage,
    currentEntry,
    nextStage: protocol.stagesById[nextStageId] || { id: nextStageId, name: nextStageId }
  };
}

export function applyAdvanceStage(patient, params, protocol) {
  const plan = getAdvanceStagePlan(patient, protocol);
  if (!plan.canAdvance) {
    throw new Error(plan.reason || '无法推进阶段');
  }

  const { endDate, nextStartDate, randomized, arm, archiveNow } = params;
  if (!parseYMD(endDate)) {
    throw new Error('请填写有效的当前阶段结束日期');
  }
  const stageDiff = diffDays(plan.currentEntry.startDate, endDate);
  if (stageDiff === null || stageDiff < 0) {
    throw new Error(`阶段结束日期不能早于阶段开始日期（${plan.currentEntry.startDate}）`);
  }

  if (plan.mode === 'finish_maint2') {
    if (archiveNow === false) {
      throw new Error('维持治疗2推进完成即须结疗归档；若暂不归档请取消操作');
    }
    return applyArchivePatient(patient, endDate);
  }

  const nextPatient = structuredClone ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  const openIdx = (nextPatient.stageHistory || []).findIndex((s) => s && isOpenDate(s.endDate));
  if (openIdx === -1) {
    throw new Error('未找到进行中的阶段记录');
  }

  const actualNextStart = nextStartDate || addDays(endDate, 1);
  if (!parseYMD(actualNextStart)) {
    throw new Error('请填写有效的下一阶段开始日期');
  }
  const nextDiff = diffDays(endDate, actualNextStart);
  if (nextDiff === null || nextDiff < 0) {
    throw new Error('下一阶段开始日期不能早于上一阶段结束日期');
  }

  let nextStageId = null;

  if (plan.mode === 'decision_randomize') {
    if (randomized !== true && randomized !== false) {
      throw new Error('PVDL诱导缓解推进时必须选择“随机”或“非随机”');
    }
    nextPatient.randomized = randomized;
    if (randomized === true) {
      nextStageId = plan.yesStage.id;
      nextPatient.arm = (arm === 'A' || arm === 'B') ? arm : null;
    } else {
      nextStageId = plan.noStage.id;
      nextPatient.arm = null;
    }
  } else if (plan.mode === 'decision_arm') {
    const chosenArm = arm || nextPatient.arm;
    if (chosenArm !== 'A' && chosenArm !== 'B') {
      throw new Error('CAT诱导缓解推进时必须选择随机分组（A组 或 B组）');
    }
    nextPatient.randomized = true;
    nextPatient.arm = chosenArm;
    nextStageId = chosenArm === 'A' ? plan.armAStage.id : plan.armBStage.id;
  } else {
    nextStageId = plan.nextStage.id;
  }

  nextPatient.stageHistory[openIdx].endDate = endDate;
  const newStageEntry = {
    stageId: nextStageId,
    startDate: actualNextStart,
    endDate: null,
    stageNotes: []
  };
  nextPatient.stageHistory.push(newStageEntry);
  nextPatient.stageHistory = sortStageHistory(nextPatient.stageHistory);

  const nextStageDef = protocol?.stagesById?.[nextStageId];
  if (nextStageDef) {
    ensureStageChemoPlan(nextPatient, newStageEntry, nextStageDef, protocol, todayStr());
  }

  nextPatient.updatedAt = nowISO();
  return nextPatient;
}

function getValidAncestorStageIds(targetStageId, protocol) {
  const parentsMap = new Map();
  for (const st of protocol?.stages || []) {
    for (const nxt of st.next || []) {
      if (!parentsMap.has(nxt)) parentsMap.set(nxt, []);
      parentsMap.get(nxt).push(st.id);
    }
  }
  const ancestors = new Set();
  const queue = [...(parentsMap.get(targetStageId) || [])];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur && !ancestors.has(cur) && cur !== targetStageId) {
      ancestors.add(cur);
      for (const p of parentsMap.get(cur) || []) {
        if (!ancestors.has(p)) queue.push(p);
      }
    }
  }
  return ancestors;
}

/**
 * 更改当前阶段与进度（修正录错阶段/分支/周次/周期，严格维持不变量 1–4 与协议拓扑前驱合法性，docs/02 v4.0 第 3 节 & docs/03 T1）
 */
export function changeCurrentStage(patient, params, protocol, today = todayStr()) {
  const {
    stageId,
    inputDate,
    weekNum = null,
    cycleIndex = null,
    sharedBranch = 'A',
    catArm = null,
    pvdlClearBranch = false,
    rebuildChemoPlan = true
  } = params || {};

  const stage = protocol?.stagesById?.[stageId];
  if (!stage) {
    throw new Error('请选择有效的目标治疗阶段');
  }
  if (!parseYMD(inputDate)) {
    throw new Error('请填写有效的阶段/周次/周期开始日期');
  }

  const next = structuredClone ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = false;

  let newOpenEntry;
  if (stageId === 'interim' && weekNum !== null) {
    newOpenEntry = buildStageEntryForWeek('interim', weekNum, inputDate, protocol);
  } else if (stageId === 'reind' && weekNum !== null) {
    newOpenEntry = buildStageEntryForWeek('reind', weekNum, inputDate, protocol);
  } else if ((stageId === 'maint1' || stageId === 'maint2') && cycleIndex !== null) {
    const cIdx = Math.max(1, Math.min(Number(stage.cycleConfig?.totalCycles) || 8, Math.round(Number(cycleIndex))));
    const cDays = Number(stage.cycleConfig?.cycleDays) || (stageId === 'maint1' ? 28 : 56);
    const stageStart = addDays(inputDate, -(cIdx - 1) * cDays);
    newOpenEntry = {
      stageId,
      startDate: stageStart,
      endDate: null,
      subStarts: { [`c${cIdx}`]: inputDate },
      stageNotes: []
    };
  } else {
    newOpenEntry = {
      stageId,
      startDate: inputDate,
      endDate: null,
      stageNotes: []
    };
  }

  if (next.birthDate && newOpenEntry.startDate < next.birthDate) {
    throw new Error(`换算后的阶段开始日期（${newOpenEntry.startDate}）早于患儿出生日期（${next.birthDate}）`);
  }

  // 同步更新 randomized / arm（docs/02 v4.0 3）
  if (stageId.startsWith('a_')) {
    next.randomized = true;
    next.arm = 'A';
  } else if (stageId.startsWith('b_')) {
    next.randomized = true;
    next.arm = 'B';
  } else if (stageId === 'cat_ind') {
    next.randomized = true;
    next.arm = (catArm === 'A' || catArm === 'B') ? catArm : null;
  } else if (stageId === 'minicvd' || stageId === 'cat_early' || stageId.startsWith('nr_')) {
    next.randomized = false;
    next.arm = null;
  } else if (stageId === 'pvdl') {
    if (pvdlClearBranch) {
      next.randomized = null;
      next.arm = null;
    }
  } else {
    const bKey = sharedBranch === 'B' ? 'B' : (sharedBranch === 'nonrandom' ? 'nonrandom' : 'A');
    next.randomized = bKey !== 'nonrandom';
    next.arm = bKey === 'nonrandom' ? null : bKey;
  }

  // 处理原开放阶段笔记保留与前序闭合阶段不变量维护
  const prevOpen = (next.stageHistory || []).find((s) => s && isOpenDate(s.endDate));
  if (prevOpen && prevOpen.stageId === stageId && Array.isArray(prevOpen.stageNotes) && prevOpen.stageNotes.length > 0) {
    newOpenEntry.stageNotes = [...prevOpen.stageNotes];
  } else if (prevOpen && Array.isArray(prevOpen.stageNotes) && prevOpen.stageNotes.length > 0) {
    // 若原开放阶段已有按日笔记，保留至新当前阶段以免误删
    newOpenEntry.stageNotes = [...prevOpen.stageNotes];
  }

  // 过滤掉旧开放阶段、非目标阶段合法 DAG 前驱的后置阶段、以及开始日不早于新开放阶段开始日的阶段
  const validAncestors = getValidAncestorStageIds(stageId, protocol);
  const keptClosed = [];
  for (const sh of next.stageHistory || []) {
    if (!sh || isOpenDate(sh.endDate)) continue;
    if (sh.stageId === stageId) continue;
    if (!validAncestors.has(sh.stageId)) continue;
    if (diffDays(sh.startDate, newOpenEntry.startDate) <= 0) continue;
    // 确保历史阶段与所选分支不冲突
    if (next.randomized === false && (sh.stageId === 'cat_ind' || sh.stageId.startsWith('a_') || sh.stageId.startsWith('b_'))) continue;
    if (next.randomized === true && (sh.stageId === 'minicvd' || sh.stageId === 'cat_early' || sh.stageId.startsWith('nr_'))) continue;
    if (next.arm === 'A' && sh.stageId.startsWith('b_')) continue;
    if (next.arm === 'B' && sh.stageId.startsWith('a_')) continue;

    const maxAllowedEnd = addDays(newOpenEntry.startDate, -1);
    const nextEnd = diffDays(sh.endDate, maxAllowedEnd) < 0 ? maxAllowedEnd : sh.endDate;
    const clampedEnd = diffDays(sh.startDate, nextEnd) >= 0 ? nextEnd : sh.startDate;
    const copy = { ...sh, endDate: clampedEnd };
    if (copy.subStarts && typeof copy.subStarts === 'object') {
      const cleanedSubs = {};
      for (const [k, d] of Object.entries(copy.subStarts)) {
        if (parseYMD(d) && diffDays(copy.startDate, d) >= 0 && diffDays(d, copy.endDate) >= 0) {
          cleanedSubs[k] = d;
        }
      }
      if (Object.keys(cleanedSubs).length > 0) copy.subStarts = cleanedSubs;
      else delete copy.subStarts;
    }
    keptClosed.push(copy);
  }

  next.stageHistory = sortStageHistory([...keptClosed, newOpenEntry]);
  if (next.stageHistory[0].startDate < next.enrollDate) {
    next.enrollDate = next.stageHistory[0].startDate;
  }

  // 同步化疗执行矩阵（若勾选重建且旧表无已执行项，替换旧开放阶段未执行表并为新阶段生成初始矩阵）
  next.chemoPlans = Array.isArray(next.chemoPlans) ? next.chemoPlans : [];
  if (rebuildChemoPlan) {
    if (prevOpen && prevOpen.stageId !== stageId) {
      next.chemoPlans = next.chemoPlans.filter((cp) => {
        if (!cp || cp.stageId !== prevOpen.stageId) return true;
        const anyDone = (cp.cells || []).some((cell) => cell.status === 'done');
        return anyDone;
      });
    }
    const targetCycleKey = getDefaultCycleKeyForStage(newOpenEntry, stage, today);
    const existingIdx = next.chemoPlans.findIndex(
      (cp) => cp && cp.stageId === stageId && (cp.cycleKey || null) === (targetCycleKey || null)
    );
    if (existingIdx === -1) {
      const freshPlan = generateChemoPlanForStage(next, newOpenEntry, stage, protocol, targetCycleKey, today);
      if (freshPlan) next.chemoPlans.push(freshPlan);
    } else {
      const anyDone = (next.chemoPlans[existingIdx].cells || []).some((c) => c.status === 'done');
      if (!anyDone) {
        const freshPlan = generateChemoPlanForStage(next, newOpenEntry, stage, protocol, targetCycleKey, today);
        if (freshPlan) next.chemoPlans[existingIdx] = freshPlan;
      } else {
        syncOpenChemoPlansWithMeasurements(next, protocol, today);
      }
    }
  }

  next.updatedAt = nowISO();
  return next;
}

/**
 * 构建指定阶段（尤指已完成历史阶段）完整打包档案快照（docs/02 v4.0 第 3 节 buildStageArchiveSnapshot）
 */
export function buildStageArchiveSnapshot(patient, protocol, historyIndex, today = todayStr()) {
  if (!patient) return null;
  const sortedHistory = sortStageHistory(patient.stageHistory || []);
  const stageEntry = sortedHistory[historyIndex];
  if (!stageEntry) return null;

  const stage = protocol?.stagesById?.[stageEntry.stageId] || { id: stageEntry.stageId, name: stageEntry.stageId, durationDays: 0 };
  const isOpen = isOpenDate(stageEntry.endDate);
  const effectiveEnd = isOpen ? today : stageEntry.endDate;
  const rawSpan = diffDays(stageEntry.startDate, effectiveEnd);
  const durationDays = rawSpan !== null ? rawSpan + 1 : null;

  const stageNotes = [...(stageEntry.stageNotes || [])]
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const chemoPlans = (patient.chemoPlans || [])
    .filter((cp) => cp && cp.stageId === stageEntry.stageId)
    .sort((a, b) => String(a.cycleKey || '').localeCompare(String(b.cycleKey || ''), 'zh-CN', { numeric: true }));

  let totalCells = 0;
  let doneCells = 0;
  const drugNames = new Set();
  for (const cp of chemoPlans) {
    for (const col of cp.columns || []) {
      if (col?.drug) drugNames.add(col.drug);
    }
    for (const cell of cp.cells || []) {
      totalCells += 1;
      if (cell.status === 'done') doneCells += 1;
    }
  }

  const evalResults = (patient.evalResults || [])
    .filter((er) => er && er.stageId === stageEntry.stageId)
    .sort((a, b) => String(a.doneDate || '').localeCompare(String(b.doneDate || '')));

  const labs = getStageLabs(patient, stageEntry);

  const complications = (patient.complications || [])
    .filter((c) => c && c.stageId === stageEntry.stageId)
    .sort((a, b) => String(a.onsetDate || '').localeCompare(String(b.onsetDate || '')));

  return {
    historyIndex,
    stageEntry,
    stage,
    stageId: stageEntry.stageId,
    stageName: stage.name,
    startDate: stageEntry.startDate,
    endDate: stageEntry.endDate,
    isOpen,
    durationDays,
    stdDurationDays: Number(stage.durationDays) || null,
    stageNotes,
    chemoPlans,
    chemoStats: {
      planCount: chemoPlans.length,
      totalCells,
      doneCells,
      drugsList: [...drugNames]
    },
    evalResults,
    labs,
    complications
  };
}

/**
 * 生成脱敏患者查房摘要纯文本（仅含姓名缩写，docs/02 v4.0 第 3 节 & docs/03 T5）
 */
export function formatPatientSummaryText(dp, protocol, today = todayStr()) {
  if (!dp) return '';
  const p = dp.patient;
  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const locText = dp.status === 'inpatient'
    ? `${dp.currentBed || '待分'}床（在院）`
    : (dp.status === 'archived' ? '已结疗' : '院外随访');
  const risk = p.diagnosis?.riskGroup ? ` · ${p.diagnosis.riskGroup}` : '';
  const fusion = p.diagnosis?.fusionGenes ? `（${p.diagnosis.fusionGenes}）` : '';

  let stageLine = '阶段异常';
  if (dp.status === 'archived') {
    stageLine = `已完成全部疗程（结疗于 ${dp.lastStageEntry?.endDate || '—'}）`;
  } else if (dp.currentStage) {
    stageLine = `${dp.currentStage.name} · D${dp.stageDay ?? '—'}${dp.stageProgress ? `（${dp.stageProgress.detailLabel}）` : ''}`;
  }

  const m = dp.latestMeasurement;
  const hwLine = m
    ? `身高 ${m.heightCm ?? '—'} cm / 体重 ${m.weightKg ?? '—'} kg / BSA ${dp.bsaText || '—'} m²（${m.date}）`
    : '未录身高体重';

  const lab = dp.latestLab;
  const labLine = lab
    ? `WBC ${lab.wbc ?? '—'} / ANC ${lab.anc ?? '—'} / Hb ${lab.hb ?? '—'} / PLT ${lab.plt ?? '—'}${lab.alt != null ? ` / ALT ${lab.alt}` : ''}${lab.tbil != null ? ` / TBil ${lab.tbil}` : ''}（${lab.date}）`
    : '暂无近期化验';

  const sortedMrd = [...(p.mrd || [])].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const mrdLine = sortedMrd.length > 0
    ? `${sortedMrd[0].value} [${MRD_METHOD_SHORT[sortedMrd[0].method] || '流式'}，${sortedMrd[0].date}]`
    : '未录';

  const curNotes = [...(dp.currentStageEntry?.stageNotes || [])]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const noteLine = curNotes.length > 0
    ? `${curNotes[0].date}：${curNotes[0].text}`
    : '无';

  const compLine = dp.activeComplications.length > 0
    ? dp.activeComplications.map((c) => `${c.title || c.category}${c.grade ? `(G${c.grade})` : ''}`).join('；')
    : '平稳无活动并发症';

  const nextLine = dp.nextMilestone
    ? `${dp.nextMilestone.name} · ${dp.nextMilestone.date}（${dp.nextMilestone.relativeText}）`
    : '无待办节点';

  return [
    `【ALL查房摘要 · ${today}】`,
    `患儿：${p.initials}（${sexLabel}，${dp.ageText}，${locText}，${dp.branchLabel}${risk}${fusion}）`,
    `阶段：${stageLine}`,
    `体格：${hwLine} · DNR累积 ${dp.dnrSummary.executedMgM2}/${dp.dnrSummary.limitMgM2} mg/m²`,
    `血象：${labLine}`,
    `最新MRD：${mrdLine}`,
    `并发症：${compLine}`,
    `阶段笔记：${noteLine}`,
    `下一节点：${nextLine}`
  ].join('\n');
}

/**
 * 生成已完成阶段小结脱敏纯文本（docs/02 v4.0 第 3 节 & docs/03 T2）
 */
export function formatStageSummaryText(patient, snapshot) {
  if (!patient || !snapshot) return '';
  const spanStr = snapshot.isOpen
    ? `${snapshot.startDate} ~ 进行中（已 ${snapshot.durationDays ?? '—'} 天 / 标准 ${snapshot.stdDurationDays ?? '—'} 天）`
    : `${snapshot.startDate} ~ ${snapshot.endDate}（实际 ${snapshot.durationDays ?? '—'} 天 / 标准 ${snapshot.stdDurationDays ?? '—'} 天）`;

  const chemoStr = snapshot.chemoStats.planCount > 0
    ? `共 ${snapshot.chemoStats.planCount} 张执行表，已执行 ${snapshot.chemoStats.doneCells}/${snapshot.chemoStats.totalCells} 格（药物：${snapshot.chemoStats.drugsList.join('、') || '—'}）`
    : '未生成化疗矩阵记录';

  const evalStr = snapshot.evalResults.length > 0
    ? snapshot.evalResults.map((er) => `${er.doneDate} ${er.evalName}：${er.summary}`).join('；')
    : '无已登记评估结果';

  const minAnc = snapshot.labs
    .map((l) => l.anc)
    .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
  const minPlt = snapshot.labs
    .map((l) => l.plt)
    .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
  const labStr = snapshot.labs.length > 0
    ? `共记录 ${snapshot.labs.length} 次化验${minAnc.length > 0 ? `，最低 ANC ${Math.min(...minAnc.map(Number))}` : ''}${minPlt.length > 0 ? `，最低 PLT ${Math.min(...minPlt.map(Number))}` : ''}`
    : '无本阶段化验记录';

  const compStr = snapshot.complications.length > 0
    ? snapshot.complications.map((c) => `${c.onsetDate} ${c.title || c.category}${c.grade ? `(G${c.grade})` : ''}`).join('；')
    : '本阶段无并发症';

  const notesStr = snapshot.stageNotes.length > 0
    ? snapshot.stageNotes.map((n) => `  - ${n.date}：${n.text}`).join('\n')
    : '  - 无阶段笔记';

  return [
    `【ALL阶段小结】${patient.initials} · ${snapshot.stageName}`,
    `时间：${spanStr}`,
    `化疗执行：${chemoStr}`,
    `评估结果：${evalStr}`,
    `化验概况：${labStr}`,
    `并发症：${compStr}`,
    `阶段按日笔记：\n${notesStr}`
  ].join('\n');
}

/**
 * 校验备份 JSON 数据（自动无损迁移 v1/v2/v3 备份至 v4 结构，严格校验不变量 1–4 与 v4 字段）
 */
export function validateBackupPayload(parsed, rawProtocol) {
  const rawPatients = Array.isArray(parsed) ? parsed : parsed?.patients;
  if (!Array.isArray(rawPatients)) {
    return { ok: false, error: '备份文件格式无效：未找到患者列表数组' };
  }

  const validStageIds = new Set((rawProtocol?.stages || []).map((s) => s.id));
  const seenIds = new Set();
  const migratedPatients = [];

  for (let i = 0; i < rawPatients.length; i++) {
    const { patient: p } = migratePatientToV4(rawPatients[i], rawProtocol);
    const tag = `第 ${i + 1} 条患者${p?.initials ? `（${p.initials}）` : ''}`;
    if (!p || typeof p !== 'object') {
      return { ok: false, error: `${tag}：记录不是有效对象` };
    }
    if (typeof p.id !== 'string' || !p.id.trim()) {
      return { ok: false, error: `${tag}：缺少有效的字符串 id` };
    }
    if (seenIds.has(p.id)) {
      return { ok: false, error: `${tag}：存在重复的患者 id "${p.id}"` };
    }
    seenIds.add(p.id);

    if (typeof p.initials !== 'string' || !p.initials.trim()) {
      return { ok: false, error: `${tag}：缺少姓名缩写 initials` };
    }
    if (typeof p.mrn !== 'string' || !p.mrn.trim()) {
      return { ok: false, error: `${tag}：缺少住院号 mrn` };
    }
    if (p.sex !== 'M' && p.sex !== 'F') {
      return { ok: false, error: `${tag}：性别 sex 必须为 M 或 F` };
    }
    if (!parseYMD(p.birthDate)) {
      return { ok: false, error: `${tag}：出生日期 birthDate 非法（${p.birthDate}）` };
    }
    if (!parseYMD(p.enrollDate)) {
      return { ok: false, error: `${tag}：入组日期 enrollDate 非法（${p.enrollDate}）` };
    }
    if (typeof p.archived !== 'boolean') {
      return { ok: false, error: `${tag}：archived 必须为布尔值` };
    }
    if (p.randomized !== true && p.randomized !== false && p.randomized !== null) {
      return { ok: false, error: `${tag}：randomized 取值非法` };
    }
    if (p.arm !== 'A' && p.arm !== 'B' && p.arm !== null) {
      return { ok: false, error: `${tag}：arm 取值非法` };
    }

    const arrayKeys = ['stageHistory', 'admissions', 'measurements', 'mrd', 'bmAssessments', 'labs', 'todos', 'complications', 'chemoPlans', 'evalResults'];
    for (const ak of arrayKeys) {
      if (!Array.isArray(p[ak])) {
        return { ok: false, error: `${tag}：字段 ${ak} 必须为数组` };
      }
    }
    if (!p.diagnosis || typeof p.diagnosis !== 'object') {
      return { ok: false, error: `${tag}：字段 diagnosis 必须为对象` };
    }
    if (p.stageHistory.length === 0) {
      return { ok: false, error: `${tag}：stageHistory 不能为空` };
    }

    let openStageCount = 0;
    let prevStart = null;
    for (let si = 0; si < p.stageHistory.length; si++) {
      const sh = p.stageHistory[si];
      if (!sh || typeof sh.stageId !== 'string' || (validStageIds.size > 0 && !validStageIds.has(sh.stageId))) {
        return { ok: false, error: `${tag}：未知的阶段 ID "${sh?.stageId}"` };
      }
      if (!parseYMD(sh.startDate)) {
        return { ok: false, error: `${tag}：阶段开始日期非法（${sh.startDate}）` };
      }
      if (prevStart && diffDays(prevStart, sh.startDate) < 0) {
        return { ok: false, error: `${tag}：stageHistory 未按 startDate 升序排列` };
      }
      prevStart = sh.startDate;

      if (sh.subStarts !== undefined && sh.subStarts !== null) {
        if (typeof sh.subStarts !== 'object' || Array.isArray(sh.subStarts)) {
          return { ok: false, error: `${tag}：subStarts 必须为对象` };
        }
        for (const [subK, subD] of Object.entries(sh.subStarts)) {
          if (!parseYMD(subD)) {
            return { ok: false, error: `${tag}：subStarts.${subK} 日期非法（${subD}）` };
          }
          if (diffDays(sh.startDate, subD) < 0) {
            return { ok: false, error: `${tag}：subStarts.${subK} 早于阶段开始日期（${sh.startDate}）` };
          }
          if (!isOpenDate(sh.endDate) && parseYMD(sh.endDate) && diffDays(subD, sh.endDate) < 0) {
            return { ok: false, error: `${tag}：subStarts.${subK} 晚于阶段结束日期（${sh.endDate}）` };
          }
        }
      }

      if (isOpenDate(sh.endDate)) {
        openStageCount += 1;
      } else {
        if (!parseYMD(sh.endDate)) {
          return { ok: false, error: `${tag}：阶段结束日期非法（${sh.endDate}）` };
        }
        if (diffDays(sh.startDate, sh.endDate) < 0) {
          return { ok: false, error: `${tag}：阶段结束日期早于开始日期` };
        }
      }
    }

    if (p.archived && openStageCount !== 0) {
      return { ok: false, error: `${tag}：已归档患者存在未闭合的治疗阶段` };
    }
    if (!p.archived && openStageCount !== 1) {
      return { ok: false, error: `${tag}：在治患者必须恰好有 1 条进行中阶段（实际 ${openStageCount} 条）` };
    }

    let openAdmCount = 0;
    for (let ai = 0; ai < p.admissions.length; ai++) {
      const adm = p.admissions[ai];
      if (!adm || !parseYMD(adm.admitDate) || typeof adm.bed !== 'string' || !adm.bed.trim()) {
        return { ok: false, error: `${tag}：住院记录缺少有效入院日期或床号` };
      }
      if (isOpenDate(adm.dischargeDate)) {
        openAdmCount += 1;
      } else {
        if (!parseYMD(adm.dischargeDate) || diffDays(adm.admitDate, adm.dischargeDate) < 0) {
          return { ok: false, error: `${tag}：住院记录出院日期非法或早于入院日期` };
        }
      }
    }
    if (openAdmCount > 1) {
      return { ok: false, error: `${tag}：存在 ${openAdmCount} 条未出院记录（最多允许 1 条）` };
    }
    if (p.archived && openAdmCount > 0) {
      return { ok: false, error: `${tag}：已归档患者不能存在未出院住院记录` };
    }

    migratedPatients.push(p);
  }

  let protocolOverrides = undefined;
  if (!Array.isArray(parsed) && parsed?.protocolOverrides !== undefined) {
    const ov = parsed.protocolOverrides;
    if (isValidCompatibleProtocolOverrides(ov)) {
      for (const [sid, cfg] of Object.entries(ov.stages)) {
        if (validStageIds.size > 0 && !validStageIds.has(sid)) {
          return { ok: false, error: `protocolOverrides 含未知阶段 "${sid}"` };
        }
        if (!cfg || !Number.isInteger(Number(cfg.durationDays)) || Number(cfg.durationDays) < 1) {
          return { ok: false, error: `阶段 "${sid}" 的自定义时长非法` };
        }
      }
      protocolOverrides = {
        protocolVersion: PROTOCOL_VERSION,
        stages: { ...ov.stages }
      };
    } else {
      protocolOverrides = null;
    }
  }

  return { ok: true, patients: migratedPatients, protocolOverrides };
}

export function collectHomeReminders(derivedList, protocol, today = todayStr()) {
  const items = [];

  for (const dp of derivedList) {
    if (dp.status === 'archived') continue;
    const p = dp.patient;

    for (const td of p.todos || []) {
      if (!td || td.done || !td.date) continue;
      const daysAway = diffDays(today, td.date);
      if (daysAway !== null && daysAway <= 3) {
        const catMeta = TODO_CATEGORIES[td.category || 'check'];
        items.push({
          key: `todo_${p.id}_${td.id}`,
          kind: 'todo',
          category: td.category || 'check',
          categoryLabel: catMeta?.label || '待办',
          patientId: p.id,
          initials: p.initials,
          currentBed: dp.currentBed,
          status: dp.status,
          title: td.text,
          date: td.date,
          time: td.time || '',
          daysAway,
          overdue: daysAway < 0,
          relativeText: formatRelativeDays(daysAway)
        });
      }
    }

    if (dp.currentStageEntry && dp.currentStage) {
      const groupedEvals = computeGroupedStageEvaluations(dp.currentStageEntry, dp.currentStage, p);

      for (const grp of groupedEvals) {
        if (grp.allCompleted) continue;
        const daysAway = diffDays(today, grp.date);
        if (daysAway !== null && daysAway >= 0 && daysAway <= 3) {
          items.push({
            key: `eval_${p.id}_${grp.id}`,
            kind: 'evaluation',
            patientId: p.id,
            initials: p.initials,
            currentBed: dp.currentBed,
            status: dp.status,
            title: grp.pendingName,
            date: grp.date,
            time: '',
            daysAway,
            overdue: false,
            relativeText: formatRelativeDays(daysAway)
          });
        }
      }

      const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today);
      const endDaysAway = endDate ? diffDays(today, endDate) : null;
      if (endDaysAway !== null && endDaysAway <= 3) {
        items.push({
          key: `end_${p.id}_${dp.currentStage.id}`,
          kind: 'stage_end',
          patientId: p.id,
          initials: p.initials,
          currentBed: dp.currentBed,
          status: dp.status,
          title: `${dp.currentStage.short || dp.currentStage.name}预计结束`,
          date: endDate,
          time: '',
          daysAway: endDaysAway,
          overdue: endDaysAway < 0,
          relativeText: formatRelativeDays(endDaysAway)
        });
      }
    }
  }

  items.sort((a, b) => {
    if (a.daysAway !== b.daysAway) return a.daysAway - b.daysAway;
    if (a.status !== b.status) return a.status === 'inpatient' ? -1 : 1;
    return String(a.initials).localeCompare(String(b.initials));
  });

  return items;
}

/**
 * 全局日历事件收集（v4.0：聚合在治患者矩阵表中的注射/鞘注化疗项，可切换含口服药，docs/02 v4.0 3 & docs/03 G1）
 */
export function collectAllCalendarEvents(derivedList, today = todayStr(), options = {}) {
  const { includeOralChemo = false } = options;
  const byDate = {};
  const addEvent = (dateStr, ev) => {
    if (!dateStr) return;
    if (!byDate[dateStr]) byDate[dateStr] = [];
    byDate[dateStr].push(ev);
  };

  for (const dp of derivedList) {
    const p = dp.patient;
    if (dp.status === 'archived') continue;

    // 1. 化疗执行矩阵用药项（默认仅收集当前开放阶段或未归档患者各矩阵中的注射/鞘注项；可选含口服药）
    for (const cp of p.chemoPlans || []) {
      if (!cp || !Array.isArray(cp.columns) || !Array.isArray(cp.cells)) continue;
      const colMap = new Map(cp.columns.map((c) => [c.colId, c]));
      for (const cell of cp.cells) {
        if (!cell || !cell.date) continue;
        const col = colMap.get(cell.colId);
        if (!col) continue;
        const oral = isOralRoutineDrug(col);
        if (oral && !includeOralChemo) continue;

        const daysAway = diffDays(today, cell.date);
        const done = cell.status === 'done';
        addEvent(cell.date, {
          id: `cal_chemo_${p.id}_${cp.id}_${cell.id}`,
          icsUid: `chemo-${p.id}-${cp.id}-${cell.id}`,
          kind: 'chemo',
          planId: cp.id,
          cellId: cell.id,
          colId: cell.colId,
          isOralRoutine: oral,
          done,
          patientId: p.id,
          initials: p.initials,
          currentBed: dp.currentBed,
          status: dp.status,
          stageName: dp.currentStage?.name || cp.stageId,
          title: `${col.drug} · ${cell.dose}${col.route ? `（${col.route}）` : ''}`,
          date: cell.date,
          time: '09:00',
          daysAway,
          overdue: !done && daysAway !== null && daysAway < 0
        });
      }
    }

    // 2. 待办日程
    for (const td of p.todos || []) {
      if (!td || !td.date) continue;
      const daysAway = diffDays(today, td.date);
      const cat = td.category || 'check';
      addEvent(td.date, {
        id: `cal_todo_${p.id}_${td.id}`,
        icsUid: `todo-${p.id}-${td.id}`,
        kind: 'todo',
        category: cat,
        categoryLabel: TODO_CATEGORIES[cat]?.label || '待办',
        todoId: td.id,
        done: Boolean(td.done),
        patientId: p.id,
        initials: p.initials,
        currentBed: dp.currentBed,
        status: dp.status,
        stageName: dp.currentStage?.name || '',
        title: td.text,
        date: td.date,
        time: td.time || '',
        daysAway,
        overdue: !td.done && daysAway !== null && daysAway < 0
      });
    }

    // 3. 当前阶段评估节点与预计结束日
    if (dp.currentStageEntry && dp.currentStage) {
      const groupedEvals = computeGroupedStageEvaluations(dp.currentStageEntry, dp.currentStage, p);

      for (const grp of groupedEvals) {
        const daysAway = diffDays(today, grp.date);
        addEvent(grp.date, {
          id: `cal_eval_${p.id}_${grp.id}`,
          icsUid: `ms-${p.id}-${grp.id}-${grp.date}`,
          kind: 'evaluation',
          evalType: grp.evalType || 'OTHER',
          done: grp.allCompleted,
          patientId: p.id,
          initials: p.initials,
          currentBed: dp.currentBed,
          status: dp.status,
          stageName: dp.currentStage.name,
          title: `${grp.allCompleted ? grp.name : grp.pendingName}（${dp.currentStage.short || dp.currentStage.name}）`,
          date: grp.date,
          time: '08:00',
          daysAway,
          overdue: false
        });
      }

      const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today);
      if (endDate) {
        const daysAway = diffDays(today, endDate);
        addEvent(endDate, {
          id: `cal_end_${p.id}_${dp.currentStage.id}`,
          icsUid: `ms-${p.id}-${dp.currentStage.id}_end-${endDate}`,
          kind: 'stage_end',
          done: false,
          patientId: p.id,
          initials: p.initials,
          currentBed: dp.currentBed,
          status: dp.status,
          stageName: dp.currentStage.name,
          title: `${dp.currentStage.name} 预计结束`,
          date: endDate,
          time: '08:00',
          daysAway,
          overdue: daysAway !== null && daysAway < 0
        });
      }
    }
  }

  for (const d of Object.keys(byDate)) {
    byDate[d].sort((a, b) => {
      if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
      const order = { chemo: 1, evaluation: 2, todo: 3, stage_end: 4 };
      if ((order[a.kind] || 9) !== (order[b.kind] || 9)) return (order[a.kind] || 9) - (order[b.kind] || 9);
      return String(a.initials || '').localeCompare(String(b.initials || ''));
    });
  }

  return byDate;
}

/**
 * 收集单名患者的全部日程（todos + 当前阶段评估点 + 预计结束日），供治疗主页「患者小日历」消费
 */
export function collectSinglePatientSchedule(dp, today = todayStr()) {
  if (!dp) return { byDate: {}, upcoming: [], evalGroups: [] };
  const p = dp.patient;
  const byDate = {};
  const allList = [];
  const push = (ev) => {
    if (!ev.date) return;
    if (!byDate[ev.date]) byDate[ev.date] = [];
    byDate[ev.date].push(ev);
    allList.push(ev);
  };

  for (const td of p.todos || []) {
    if (!td || !td.date) continue;
    const daysAway = diffDays(today, td.date);
    const cat = td.category || 'check';
    push({
      id: `pt_todo_${td.id}`,
      icsUid: `todo-${p.id}-${td.id}`,
      kind: 'todo',
      category: cat,
      categoryLabel: TODO_CATEGORIES[cat]?.label || '检查',
      categoryBadge: TODO_CATEGORIES[cat]?.badgeClass || 'badge-inpatient',
      todoId: td.id,
      done: Boolean(td.done),
      title: td.text,
      date: td.date,
      time: td.time || '',
      daysAway,
      overdue: !td.done && daysAway !== null && daysAway < 0,
      relativeText: formatRelativeDays(daysAway)
    });
  }

  let evalGroups = [];
  if (dp.status !== 'archived' && dp.currentStageEntry && dp.currentStage) {
    evalGroups = computeGroupedStageEvaluations(dp.currentStageEntry, dp.currentStage, p);
    for (const grp of evalGroups) {
      const daysAway = diffDays(today, grp.date);
      push({
        id: `pt_eval_${grp.id}`,
        icsUid: `ms-${p.id}-${grp.id}-${grp.date}`,
        kind: 'evaluation',
        evalGroup: grp,
        category: grp.evalType === 'LP' ? 'lp' : (grp.evalType === 'BM' || grp.evalType === 'MRD' ? 'bm' : 'check'),
        categoryLabel: grp.allCompleted ? '已完成节点' : '方案节点',
        categoryBadge: grp.allCompleted ? 'badge-archived' : 'badge-inpatient',
        done: grp.allCompleted,
        title: grp.allCompleted ? grp.name : grp.pendingName,
        date: grp.date,
        time: '08:00',
        daysAway,
        overdue: false,
        relativeText: grp.allCompleted ? '已完成' : formatRelativeDays(daysAway)
      });
    }

    const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today);
    if (endDate) {
      const daysAway = diffDays(today, endDate);
      push({
        id: `pt_end_${dp.currentStage.id}`,
        icsUid: `ms-${p.id}-${dp.currentStage.id}_end-${endDate}`,
        kind: 'stage_end',
        category: 'other',
        categoryLabel: '阶段结束',
        categoryBadge: 'badge-archived',
        done: false,
        title: `${dp.currentStage.short || dp.currentStage.name}预计结束`,
        date: endDate,
        time: '08:00',
        daysAway,
        overdue: daysAway !== null && daysAway < 0,
        relativeText: formatRelativeDays(daysAway)
      });
    }
  }

  for (const d of Object.keys(byDate)) {
    byDate[d].sort((a, b) => String(a.time || '08:00').localeCompare(String(b.time || '08:00')));
  }

  const upcoming = allList
    .filter((ev) => {
      if (ev.kind === 'todo') {
        return !ev.done || (ev.daysAway !== null && ev.daysAway >= -3);
      }
      if (ev.kind === 'evaluation' && ev.done) {
        return false;
      }
      return ev.daysAway !== null && ev.daysAway >= -3;
    })
    .sort((a, b) => {
      if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
      const cmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (cmp !== 0) return cmp;
      return String(a.time || '08:00').localeCompare(String(b.time || '08:00'));
    });

  return { byDate, upcoming, allList, evalGroups };
}

/**
 * 「患者 → 出院」按回院紧迫度排序（docs/02 v4.0 第 3 节 & docs/03 G2）
 * - 超期（daysDiff < 0）置顶，且按超期天数降序（即 daysDiff 越小越靠前）
 * - 未超期按距离下一节点天数升序
 * - 无预计节点排最后
 */
export function getOutpatientUrgency(dp, today = todayStr()) {
  let minDays = Infinity;
  let reason = '';
  let date = null;
  let relativeText = '';

  if (dp.nextMilestone && dp.nextMilestone.daysAway !== null && dp.nextMilestone.daysAway !== undefined) {
    if (dp.nextMilestone.daysAway < minDays) {
      minDays = dp.nextMilestone.daysAway;
      reason = dp.nextMilestone.name;
      date = dp.nextMilestone.date || null;
      relativeText = dp.nextMilestone.relativeText || formatRelativeDays(minDays);
    }
  }

  for (const td of dp.patient?.todos || []) {
    if (!td || td.done || !td.date) continue;
    const d = diffDays(today, td.date);
    if (d !== null && d < minDays) {
      minDays = d;
      reason = td.text;
      date = td.date;
      relativeText = formatRelativeDays(d);
    }
  }

  if (dp.stageProgress?.overdueDays > 0 && -dp.stageProgress.overdueDays < minDays) {
    minDays = -dp.stageProgress.overdueDays;
    reason = `${dp.currentStage?.short || '当前阶段'}超期待推进`;
    date = null;
    relativeText = `已超期 ${dp.stageProgress.overdueDays} 天`;
  }

  return {
    daysDiff: minDays,
    hasNext: Number.isFinite(minDays),
    isOverdue: Number.isFinite(minDays) && minDays < 0,
    overdueDays: Number.isFinite(minDays) && minDays < 0 ? Math.abs(minDays) : 0,
    reason,
    date,
    relativeText
  };
}

export function sortOutpatientsByUrgency(outpatients = [], today = todayStr()) {
  return [...outpatients].sort((a, b) => {
    const ua = getOutpatientUrgency(a, today);
    const ub = getOutpatientUrgency(b, today);
    if (ua.daysDiff !== ub.daysDiff) {
      return ua.daysDiff - ub.daysDiff;
    }
    return String(a.patient?.initials || '').localeCompare(String(b.patient?.initials || ''));
  });
}

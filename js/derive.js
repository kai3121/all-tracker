// 派生字段计算、v1–v4→v5 无损迁移、三方案引擎、低危→中高危升级转入、二维化疗执行矩阵（含标准单量实时联动与 T-ALL VEN 5档）、阶段子周期评估过滤与日历/排序引擎（严格依据 docs/02_数据结构.md v5.0）
import {
  PROTOCOL_VERSION,
  IHR_PROTOCOL_ID,
  LR_PROTOCOL_ID,
  TALL_PROTOCOL_ID,
  DEFAULT_PROTOCOL_ID,
  PROTOCOL_META_BY_ID,
  DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL,
  DEFAULT_LR_UPGRADE_RULES,
  TALL_VEN_TIERS,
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
import {
  ensurePatientV5Fields,
  migrateProtocolOverridesToV5,
  isValidV5ProtocolOverrides
} from './db.js';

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

/**
 * 判断传入对象是否为多方案字典 Map（{ [protocolId]: protocolObj }）
 */
export function isProtocolsMap(protocolsOrSingle) {
  if (!protocolsOrSingle || typeof protocolsOrSingle !== 'object') return false;
  if (Array.isArray(protocolsOrSingle.stages) || protocolsOrSingle.stagesById) return false;
  return Boolean(
    protocolsOrSingle[IHR_PROTOCOL_ID] ||
    protocolsOrSingle[LR_PROTOCOL_ID] ||
    protocolsOrSingle[TALL_PROTOCOL_ID]
  );
}

/**
 * 解析患者当前绑定的合并后 Protocol 对象
 */
export function getPatientProtocol(patient, protocolsOrSingle) {
  if (!protocolsOrSingle) return null;
  if (isProtocolsMap(protocolsOrSingle)) {
    const pid = patient?.protocolId || DEFAULT_PROTOCOL_ID;
    return protocolsOrSingle[pid]
      || protocolsOrSingle[DEFAULT_PROTOCOL_ID]
      || Object.values(protocolsOrSingle)[0]
      || null;
  }
  return protocolsOrSingle;
}

/**
 * 跨方案安全解析某个 stageId 的阶段定义（优先 shProtocolId -> patient.protocolId -> 遍历全部方案 -> 回退快照名）
 */
export function resolveStageMeta(stageId, shProtocolId = null, patient = null, protocolsOrSingle = null, fallbackName = null) {
  if (!stageId) {
    return { id: '', name: fallbackName || '未知阶段', short: fallbackName || '未知', durationDays: 0 };
  }
  if (isProtocolsMap(protocolsOrSingle)) {
    if (shProtocolId && protocolsOrSingle[shProtocolId]?.stagesById?.[stageId]) {
      return protocolsOrSingle[shProtocolId].stagesById[stageId];
    }
    const pPid = patient?.protocolId || DEFAULT_PROTOCOL_ID;
    if (protocolsOrSingle[pPid]?.stagesById?.[stageId]) {
      return protocolsOrSingle[pPid].stagesById[stageId];
    }
    for (const proto of Object.values(protocolsOrSingle)) {
      if (proto?.stagesById?.[stageId]) {
        return proto.stagesById[stageId];
      }
    }
  } else if (protocolsOrSingle?.stagesById?.[stageId]) {
    return protocolsOrSingle.stagesById[stageId];
  } else if (Array.isArray(protocolsOrSingle?.stages)) {
    const hit = protocolsOrSingle.stages.find((s) => s.id === stageId);
    if (hit) return hit;
  }
  const name = fallbackName || stageId;
  return { id: stageId, name, short: name, durationDays: 0 };
}

function inferProtocolIdForMigration(patient) {
  if (patient?.protocolId && PROTOCOL_META_BY_ID[patient.protocolId]) {
    return patient.protocolId;
  }
  const firstSid = String(patient?.stageHistory?.[0]?.stageId || '');
  if (firstSid.startsWith('lr_')) return LR_PROTOCOL_ID;
  if (firstSid.startsWith('t_')) return TALL_PROTOCOL_ID;
  return DEFAULT_PROTOCOL_ID;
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
 * 判断某化疗药物模板/列是否为日常连续口服药（Pred / 口服或窗口DEX / 6-MP / 口服MTX / VEN / Dasatinib），用于全局日历默认过滤
 */
export function isOralRoutineDrug(tplOrCol) {
  if (!tplOrCol) return false;
  if (typeof tplOrCol.isOralRoutine === 'boolean') return tplOrCol.isOralRoutine;
  const tag = String(tplOrCol.drugTag || '');
  const drug = String(tplOrCol.drug || '');
  const route = String(tplOrCol.route || '');
  if (tag === '6MP' || tag === 'VEN' || tag === 'DAS') return true;
  if (tag === 'VCR' || tag === 'DNR' || tag === 'IT' || tag === 'BLINA' || tag === 'HDMTX' || tag === 'PEGASP' || tag === 'HHT') {
    return false;
  }
  if (/泼尼松|\bPred\b/i.test(drug)) return true;
  if (/地塞米松|\bDEX\b/i.test(drug) && !/预处理|静注/.test(route)) return true;
  if (/达沙替尼|\bDasatinib\b|\bDas\b/i.test(drug)) return true;
  if (/甲氨蝶呤|\bMTX\b/i.test(drug) && /口服/.test(route)) return true;
  if (/口服/.test(route) && !/静滴|静注|静推|肌注|皮下|鞘内|输注/.test(route)) return true;
  return false;
}

/**
 * MRD 字符串与数值解析（支持纯数字自动补 %、<0.01% / <0.0001% / 10^-6 检出限下标记）
 */
export function parseMrdNumeric(rawInput, forceBelowLimit = null) {
  const s = String(rawInput ?? '').trim();
  if (!s) {
    return { value: '', belowLimit: Boolean(forceBelowLimit), numericPct: null };
  }
  if (/^(?:阴性|neg|negative|未检出)$/i.test(s)) {
    return { value: '阴性', belowLimit: true, numericPct: 0 };
  }
  if (/^[<＜]?\s*10\s*(?:\^|-|⁻)\s*6$/i.test(s) || /<\s*10⁻⁶/.test(s)) {
    return { value: '<0.0001%', belowLimit: true, numericPct: 0.0001 };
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
    value: s,
    belowLimit: Boolean(forceBelowLimit || s.startsWith('<') || s.startsWith('＜')),
    numericPct: null
  };
}

/**
 * 中高危 B-ALL 方案 4.2 高危 MRD 自动提示判定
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
 * 按当前患者所属方案给出 MRD 录入实时临床预警（支持低危升级预警、中高危 HR 预警、T-ALL D46 分流提示）
 */
export function checkProtocolMrdClinicalAlert(protocolId, timepointOrContext = '', mrdInput = '', forceBelowLimit = null) {
  const parsed = typeof mrdInput === 'object' && mrdInput !== null
    ? mrdInput
    : parseMrdNumeric(mrdInput, forceBelowLimit);
  if (!parsed || parsed.belowLimit || parsed.numericPct === null || !Number.isFinite(parsed.numericPct)) {
    return null;
  }
  const pct = parsed.numericPct;
  const ctx = String(timepointOrContext || '');

  if (protocolId === LR_PROTOCOL_ID) {
    if (/d19|诱导中/i.test(ctx) && pct >= 1.0) {
      return `低危方案 4.2.3 / 5.4 升级提示：D19 MRD 为 ${parsed.value}（≥ 1%），达中高危升级阈值！保存后可点击治疗主页「转中高危方案」切换至 CCCG-I/HR-B-ALL-2025。`;
    }
    if (/d46|诱导末/i.test(ctx) && !/d60/i.test(ctx) && pct >= 0.01) {
      return `低危方案 5.4 升级提示：诱导末 D46 MRD 为 ${parsed.value}（≥ 0.01%），须升级转入 CCCG-I/HR-B-ALL-2025 巩固治疗！保存后可在治疗主页一键办理方案升级。`;
    }
    if (/d60|blina|巩固后/i.test(ctx) && pct >= 0.01) {
      return `低危方案 5.4 升级提示：Blina-14 后 D60 MRD 为 ${parsed.value}（≥ 0.01%），须转入 CCCG-I/HR-B-ALL-2025 B 组（5 g/m²×3 HD-MTX + Blina-14）！保存后可一键升级。`;
    }
    return null;
  }

  if (protocolId === TALL_PROTOCOL_ID) {
    if (/d46|诱导末/i.test(ctx) && pct >= 0.01) {
      return `T-ALL 方案分流提示：D46 MRD 为 ${parsed.value}（≥ 0.01%）；non-ETP 患者后续进入 HHT 随机组（A组 1 mg/m² vs B组 2 mg/m² + Ara-C + VP16），不再继续达沙替尼。`;
    }
    if (/4×hdmtx|再诱导前|巩固后/i.test(ctx) && pct >= 0.01) {
      return `T-ALL 方案高危提示：巩固后 MRD 仍为 ${parsed.value}（≥ 0.01%），建议评估异基因造血干细胞移植（allo-HSCT）指征。`;
    }
    return null;
  }

  return checkHighRiskMrdAlert(timepointOrContext, parsed, forceBelowLimit);
}

/**
 * 低危 B-ALL 患者专属：检测是否触发转入中高危 B-ALL 方案预警（严禁在 I/HR 或 T-ALL 患者上触发，docs/03 M4）
 */
export function checkLrUpgradeAlert(patient, lrProtocol = null) {
  if (!patient || patient.protocolId !== LR_PROTOCOL_ID || patient.archived) {
    return null;
  }
  const mrdList = Array.isArray(patient.mrd) ? [...patient.mrd] : [];
  if (mrdList.length === 0) return null;

  mrdList.sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));
  const rules = Array.isArray(lrProtocol?.upgradeRules) && lrProtocol.upgradeRules.length > 0
    ? lrProtocol.upgradeRules
    : DEFAULT_LR_UPGRADE_RULES;

  const findRule = (id) => rules.find((r) => r.id === id) || DEFAULT_LR_UPGRADE_RULES.find((r) => r.id === id);

  for (const m of mrdList) {
    if (!m) continue;
    const parsed = (typeof m.belowLimit === 'boolean' && m.numericPct !== undefined)
      ? { value: m.value, belowLimit: m.belowLimit, numericPct: m.numericPct }
      : parseMrdNumeric(m.value);
    if (parsed.belowLimit || parsed.numericPct === null || !Number.isFinite(parsed.numericPct)) {
      continue;
    }
    const pct = Number(parsed.numericPct);
    const tp = `${m.timepoint || ''} ${m.note || ''}`;

    if ((/(?:^|[^a-z0-9])d60(?:$|[^0-9])|blina.*后|巩固后/i.test(tp)) && pct >= 0.01) {
      const rule = findRule('lr_d60_mrd');
      return {
        ruleId: 'lr_d60_mrd',
        pathwayKey: 'd60',
        mrdRecord: m,
        timepoint: m.timepoint || 'D60',
        mrdValue: parsed.value,
        date: m.date,
        defaultTargetStageId: rule?.defaultTargetStageId || 'b_hdmtx1',
        targetChoices: rule?.targetChoices || ['b_hdmtx1'],
        defaultRandomized: true,
        defaultArm: 'B',
        title: `D60 MRD = ${parsed.value}（≥ 0.01%），建议转入中高危 B 组`,
        reasonText: `D60（Blina-14 后）MRD = ${parsed.value}（≥ 0.01%），按低危方案 5.4 转入 I/HR-2025 B 组（5 g/m²×3 HD-MTX + Blina-14）`,
        note: rule?.note || ''
      };
    }

    if ((/(?:^|[^a-z0-9])d46(?:$|[^0-9])|诱导末/i.test(tp)) && !/(?:^|[^a-z0-9])d60(?:$|[^0-9])/i.test(tp) && pct >= 0.01) {
      const rule = findRule('lr_d46_mrd');
      return {
        ruleId: 'lr_d46_mrd',
        pathwayKey: 'd46',
        mrdRecord: m,
        timepoint: m.timepoint || 'D46',
        mrdValue: parsed.value,
        date: m.date,
        defaultTargetStageId: rule?.defaultTargetStageId || 'a_blina28',
        targetChoices: rule?.targetChoices || ['a_blina28', 'b_blina14_1', 'cat_early'],
        defaultRandomized: true,
        defaultArm: 'A',
        title: `D46 MRD = ${parsed.value}（≥ 0.01%），建议升级至中高危巩固`,
        reasonText: `诱导末 D46 MRD = ${parsed.value}（≥ 0.01%），按低危方案 5.4 转入 I/HR-2025 巩固治疗`,
        note: rule?.note || ''
      };
    }

    if ((/(?:^|[^a-z0-9])d19(?:$|[^0-9])|诱导中/i.test(tp)) && pct >= 1.0) {
      const rule = findRule('lr_d19_mrd');
      return {
        ruleId: 'lr_d19_mrd',
        pathwayKey: 'd19',
        mrdRecord: m,
        timepoint: m.timepoint || 'D19',
        mrdValue: parsed.value,
        date: m.date,
        defaultTargetStageId: rule?.defaultTargetStageId || 'cat_ind',
        targetChoices: rule?.targetChoices || ['pvdl', 'cat_ind', 'minicvd'],
        defaultRandomized: true,
        defaultArm: null,
        title: `D19 MRD = ${parsed.value}（≥ 1%），建议升级至中高危方案`,
        reasonText: `诱导中 D19 MRD = ${parsed.value}（≥ 1%），按低危方案 4.2.3 / 5.4 升级转入 I/HR-2025 方案`,
        note: rule?.note || ''
      };
    }
  }

  return null;
}

/**
 * 判断该阶段是否按 cycleKey 拆分为多张周期化疗矩阵（如 interim/lr_interim/t_etp_interim/t_nonetp_interim 及各 maint1/maint2）
 */
export function isMultiCycleChemoStage(stage) {
  if (!stage) return false;
  if (stage.cycleConfig) return true;
  if (Array.isArray(stage.subCycles) && stage.subCycles.some((sc) => String(sc?.id || '').startsWith('c'))) {
    return true;
  }
  return false;
}

/**
 * 判断 T-ALL 患者是否属于 ETP / near-ETP 主线（同时兼容 protocolOptions.tSubtype 'ETP' 与 diagnosis.tSubtype 'etp' 及 stageHistory）
 */
export function isTallEtpPatient(patient) {
  if (!patient) return false;
  const shIds = (patient.stageHistory || []).map((s) => String(s?.stageId || ''));
  if (shIds.some((id) => id.startsWith('t_etp_'))) return true;
  if (shIds.some((id) => id.startsWith('t_nonetp_'))) return false;
  const rawSub = String(patient.protocolOptions?.tSubtype || patient.diagnosis?.tSubtype || '').trim();
  if (/^(?:etp|near[-_]?etp)$/i.test(rawSub)) return true;
  if (/non[-_]?etp/i.test(rawSub)) return false;
  const immuno = String(patient.diagnosis?.immunophenotype || '');
  if (/^(?:ETP|near-ETP)/i.test(immuno)) return true;
  return false;
}

/**
 * 判断 T-ALL 患者是否处于 non-ETP 达沙替尼（CAT+Das）支线
 */
export function isTallDasatinibPatient(patient) {
  if (!patient || isTallEtpPatient(patient)) return false;
  const shIds = (patient.stageHistory || []).map((s) => String(s?.stageId || ''));
  if (patient.protocolOptions?.tNonEtpD46Branch === 'das') return true;
  if (patient.protocolOptions?.tNonEtpD46Branch === 'hht_a' || patient.protocolOptions?.tNonEtpD46Branch === 'hht_b') {
    return false;
  }
  if (shIds.includes('t_nonetp_cat_das')) return true;
  if (shIds.includes('t_nonetp_hht_a') || shIds.includes('t_nonetp_hht_b')) return false;
  return false;
}

/**
 * 将旧版 v3 chemoPlan.items[] 转换为 v4/v5 二维矩阵 columns[] + cells[]
 */
function convertLegacyChemoItemsToMatrix(cp, stageStartDate, rawProtocol = null, patient = null) {
  const items = Array.isArray(cp?.items) ? cp.items : [];
  const stageDef = (rawProtocol?.stages || []).find((s) => s.id === cp?.stageId) || null;
  const tpls = stageDef ? resolveStageChemoTemplates(stageDef, cp?.cycleKey, patient) : [];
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
        hasRampDay: Boolean(tpl?.hasRampDay),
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

  return {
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
}

/**
 * v1 / v2 / v3 → v4 患者记录自动无损迁移
 */
export function migratePatientToV4(patient, rawProtocolOrMap = null) {
  if (!patient || typeof patient !== 'object') return { patient, migrated: false };
  const pid = inferProtocolIdForMigration(patient);
  const rawProtocol = isProtocolsMap(rawProtocolOrMap)
    ? (rawProtocolOrMap[pid] || rawProtocolOrMap[DEFAULT_PROTOCOL_ID])
    : rawProtocolOrMap;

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
    return convertLegacyChemoItemsToMatrix(cp, shEntry?.startDate || patient.enrollDate, rawProtocol, patient);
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

/**
 * v1 / v2 / v3 / v4 → v5 患者记录自动无损迁移（补齐 protocolId、phone、protocolTransitions、protocolOptions、labs[].customItems 等）
 */
export function migratePatientToV5(patient, rawProtocolsOrSingle = null) {
  if (!patient || typeof patient !== 'object') return { patient, migrated: false };
  const v4Res = migratePatientToV4(patient, rawProtocolsOrSingle);
  const v5Res = ensurePatientV5Fields(v4Res.patient);
  return {
    patient: v5Res.patient,
    migrated: Boolean(v4Res.migrated || v5Res.migrated)
  };
}

export const migratePatientToV3 = migratePatientToV5;
export const migratePatientV1ToV2 = migratePatientToV5;

/**
 * 判断与升级 settings.protocolOverrides（兼容 v2/v3/v4 单方案覆盖与 v5 多方案分桶覆盖）
 */
export function isValidCompatibleProtocolOverrides(protocolOverrides) {
  if (!protocolOverrides || typeof protocolOverrides !== 'object' || Array.isArray(protocolOverrides)) {
    return false;
  }
  if (isValidV5ProtocolOverrides(protocolOverrides)) {
    return true;
  }
  return Boolean(
    (protocolOverrides.protocolVersion === 2 ||
      protocolOverrides.protocolVersion === 3 ||
      protocolOverrides.protocolVersion === 4 ||
      protocolOverrides.protocolVersion === 5) &&
    protocolOverrides.stages &&
    typeof protocolOverrides.stages === 'object'
  );
}

export const isValidV4ProtocolOverrides = isValidV5ProtocolOverrides;
export const isValidV3ProtocolOverrides = isValidV5ProtocolOverrides;
export const isValidV2ProtocolOverrides = isValidCompatibleProtocolOverrides;
export const migrateProtocolOverridesToV4 = migrateProtocolOverridesToV5;
export const migrateProtocolOverridesToV3 = migrateProtocolOverridesToV5;
export { migrateProtocolOverridesToV5, isValidV5ProtocolOverrides };

function extractStageOverridesForProtocol(protocolId, protocolOverrides) {
  if (!protocolOverrides || typeof protocolOverrides !== 'object') return {};
  if (protocolOverrides.byProtocol && typeof protocolOverrides.byProtocol === 'object') {
    const bucket = protocolOverrides.byProtocol[protocolId];
    return (bucket && bucket.stages && typeof bucket.stages === 'object') ? bucket.stages : {};
  }
  if (protocolOverrides.stages && typeof protocolOverrides.stages === 'object') {
    if (!protocolId || protocolId === IHR_PROTOCOL_ID) {
      return protocolOverrides.stages;
    }
  }
  return {};
}

/**
 * 合并单个 protocol*.json（v5）与 settings.protocolOverrides
 */
export function mergeProtocol(rawProtocol, protocolOverrides = null) {
  if (!rawProtocol) return null;
  const pid = rawProtocol.id || DEFAULT_PROTOCOL_ID;
  const stageOverrides = extractStageOverridesForProtocol(pid, protocolOverrides);
  const regMeta = PROTOCOL_META_BY_ID[pid] || null;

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
        subCycleId: ev.subCycleId || null,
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
    id: pid,
    shortName: rawProtocol.shortName || regMeta?.shortName || rawProtocol.name || pid,
    tabLabel: rawProtocol.tabLabel || regMeta?.tabLabel || rawProtocol.shortName || '方案',
    accentColor: rawProtocol.accentColor || regMeta?.accentColor || '#007aff',
    canUpgradeTo: rawProtocol.canUpgradeTo !== undefined ? rawProtocol.canUpgradeTo : (pid === LR_PROTOCOL_ID ? IHR_PROTOCOL_ID : null),
    upgradeRules: Array.isArray(rawProtocol.upgradeRules)
      ? rawProtocol.upgradeRules
      : (pid === LR_PROTOCOL_ID ? DEFAULT_LR_UPGRADE_RULES : []),
    mrdTimepoints: Array.isArray(rawProtocol.mrdTimepoints) && rawProtocol.mrdTimepoints.length > 0
      ? rawProtocol.mrdTimepoints
      : (DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL[pid] || DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL[DEFAULT_PROTOCOL_ID]),
    protocolSummary: rawProtocol.protocolSummary || null,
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
 * 批量合并全部 3 套方案字典与分桶 protocolOverrides
 */
export function mergeAllProtocols(rawProtocolsMap, protocolOverrides = null) {
  const out = {};
  for (const [pid, rawProto] of Object.entries(rawProtocolsMap || {})) {
    if (rawProto) {
      out[pid] = mergeProtocol(rawProto, protocolOverrides);
    }
  }
  return out;
}

/**
 * 计算维持治疗阶段的实际周期配置（支持 T-ALL cycleSchedule [56,56,56,56,56,49,49,49,49] 与低危 lrMaint2Mode 减强 4 周期）
 */
export function getEffectiveCycleConfig(stage, patient = null) {
  if (!stage?.cycleConfig) return null;
  const cc = stage.cycleConfig;
  const isReducedLrMaint2 = stage.id === 'lr_maint2'
    && patient?.protocolOptions?.lrMaint2Mode === 'reduced'
    && Number(cc.reducedTotalCycles) > 0;

  const totalCycles = isReducedLrMaint2
    ? Number(cc.reducedTotalCycles)
    : (Number(cc.totalCycles) || 1);
  const scheduleArr = Array.isArray(cc.cycleSchedule) ? cc.cycleSchedule : null;
  const cycleDaysList = [];
  for (let i = 1; i <= totalCycles; i++) {
    let days;
    if (scheduleArr && Number(scheduleArr[i - 1]) > 0) {
      days = Number(scheduleArr[i - 1]);
    } else if (i === totalCycles) {
      days = Number(cc.lastCycleDays || cc.cycleDays) || 28;
    } else {
      days = Number(cc.cycleDays) || 28;
    }
    cycleDaysList.push(days);
  }
  const totalDays = cycleDaysList.reduce((acc, d) => acc + d, 0);
  return {
    totalCycles,
    isReducedLrMaint2,
    label: cc.label || '周期',
    cycleDaysList,
    totalDays,
    lastCycleNote: cc.lastCycleNote || cc.splitNote || (isReducedLrMaint2 ? (cc.reducedCondition || '减强维持 4 周期（32 周）') : '')
  };
}

/**
 * 计算阶段内各子周期的实际起始与结束日期（未填项按 startDate 或上一周期顺推）
 */
export function resolveSubCycleSchedule(stageEntry, stage, patient = null) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return [];
  const subStarts = stageEntry.subStarts && typeof stageEntry.subStarts === 'object'
    ? stageEntry.subStarts
    : {};

  let descriptors = [];
  if (Array.isArray(stage.subCycles) && stage.subCycles.length > 0) {
    const baseWeek = Array.isArray(stage.weekRange) && stage.weekRange.length >= 1
      ? Number(stage.weekRange[0])
      : Number(stage.subCycles[0]?.weekStart || 1);
    descriptors = stage.subCycles.map((sc) => {
      const stdStartOffset = (Number(sc.weekStart) - baseWeek) * 7 + 1;
      const days = Number(sc.days) || 7;
      return {
        ...sc,
        drugTag: sc.drugTag || sc.drug || '',
        days,
        stdStartOffset,
        stdEndOffset: stdStartOffset + days - 1
      };
    });
  } else if (stage.cycleConfig) {
    const eff = getEffectiveCycleConfig(stage, patient);
    let offset = 1;
    for (let i = 1; i <= eff.totalCycles; i++) {
      const days = eff.cycleDaysList[i - 1];
      descriptors.push({
        id: `c${i}`,
        cycleIndex: i,
        label: `第${i}${eff.label}`,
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
 * 新建/更改患者指定周次换算（支持全部三方案含 weekRange/subCycles 的阶段：interim, reind, lr_reind1, lr_interim, lr_reind2, t_etp_interim, t_etp_reind, t_nonetp_interim, t_nonetp_reind）
 */
export function buildStageEntryForWeek(stageId, weekNum, weekStartDate, protocol = null) {
  const w = Number(weekNum);
  if (!parseYMD(weekStartDate)) return null;

  const stage = protocol?.stagesById?.[stageId] || null;
  if (stage && Array.isArray(stage.weekRange) && stage.weekRange.length === 2) {
    const [wMin, wMax] = stage.weekRange.map(Number);
    const clampedW = Math.min(wMax, Math.max(wMin, Number.isFinite(w) ? Math.round(w) : wMin));
    const subCycles = Array.isArray(stage.subCycles) ? stage.subCycles : [];
    const cyc = subCycles.find((c) => clampedW >= Number(c.weekStart) && clampedW <= Number(c.weekEnd)) || subCycles[0] || null;
    const stageStart = addDays(weekStartDate, -(clampedW - wMin) * 7);
    const subStarts = cyc
      ? { [cyc.id]: addDays(weekStartDate, -(clampedW - Number(cyc.weekStart)) * 7) }
      : { [`w${clampedW}`]: weekStartDate };
    return {
      stageId,
      startDate: stageStart,
      endDate: null,
      subStarts,
      stageNotes: []
    };
  }

  if (stageId === 'interim') {
    const clampedW = Math.min(18, Math.max(1, Number.isFinite(w) ? Math.round(w) : 1));
    const fallbackSubs = [
      { id: 'c1', weekStart: 1, weekEnd: 3 },
      { id: 'c2', weekStart: 4, weekEnd: 6 },
      { id: 'c3', weekStart: 7, weekEnd: 9 },
      { id: 'c4', weekStart: 10, weekEnd: 12 },
      { id: 'c5', weekStart: 13, weekEnd: 15 },
      { id: 'c6', weekStart: 16, weekEnd: 18 }
    ];
    const cyc = fallbackSubs.find((c) => clampedW >= c.weekStart && clampedW <= c.weekEnd) || fallbackSubs[0];
    const cycleStart = addDays(weekStartDate, -(clampedW - cyc.weekStart) * 7);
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
 * 间期/再诱导当前周次与维持（1/2）当前周期派生（支持全部三方案 cycleSchedule 与 lrMaint2Mode）
 */
export function deriveStageProgress(stageEntry, stage, today = todayStr(), patient = null) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate) || !parseYMD(today)) {
    return null;
  }

  if (Array.isArray(stage.weekRange) && stage.weekRange.length === 2) {
    const [weekMin, weekMax] = stage.weekRange.map(Number);
    const subCycles = Array.isArray(stage.subCycles) ? stage.subCycles : [];
    const schedule = resolveSubCycleSchedule(stageEntry, stage, patient);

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
    const tagStr = activeCycle?.drugTag || activeCycle?.drug || '';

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
        : `第 ${clampedWeek} 周${tagStr ? ` · ${tagStr}` : ''}`
    };
  }

  if (stage.cycleConfig) {
    const eff = getEffectiveCycleConfig(stage, patient);
    const totalCycles = eff.totalCycles;
    const schedule = resolveSubCycleSchedule(stageEntry, stage, patient);
    const expectedEnd = schedule.length > 0
      ? schedule[schedule.length - 1].effectiveEndDate
      : addDays(stageEntry.startDate, eff.totalDays - 1);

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
    const reducedSuffix = eff.isReducedLrMaint2 ? '·减强' : '';

    return {
      kind: 'cycle',
      cycleIndex,
      totalCycles,
      isReducedLrMaint2: eff.isReducedLrMaint2,
      dayInCycle,
      overdueDays,
      expectedEnd,
      shortLabel: `第${cycleIndex}/${totalCycles}周期${reducedSuffix}`,
      chipLabel: `${cycleIndex}/${totalCycles}周期${reducedSuffix}`,
      detailLabel: `第 ${cycleIndex}/${totalCycles} 周期${reducedSuffix ? '（减强32周）' : ''}${overdueDays > 0 ? `（超期 ${overdueDays} 天）` : ''}`,
      lastCycleNote: cycleIndex === totalCycles ? eff.lastCycleNote : ''
    };
  }

  return null;
}

/**
 * 查找单个评估点在 patient.evalResults 中是否已有完成记录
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
 * 计算单个阶段内所有评估点的实际预计日期，支持附加 patient 的 evalResults 完成状态与 subCycleId 标记
 */
export function computeGroupedStageEvaluations(stageEntry, stage, patient = null) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return [];
  const evals = Array.isArray(stage.evaluations) ? stage.evaluations : [];
  if (evals.length === 0) return [];

  const schedule = resolveSubCycleSchedule(stageEntry, stage, patient);
  const effCc = stage.cycleConfig ? getEffectiveCycleConfig(stage, patient) : null;
  const maxAllowedCycleIdx = effCc ? effCc.totalCycles : Infinity;

  const subStarts = stageEntry.subStarts && typeof stageEntry.subStarts === 'object'
    ? stageEntry.subStarts
    : {};
  const hasCustomSubStarts = Object.values(subStarts).some((v) => v && parseYMD(v));
  const multiCycleChemo = isMultiCycleChemoStage(stage);

  const datedList = [];
  for (const ev of evals) {
    const offset = Number(ev.dayOffset);
    if (!Number.isFinite(offset) || offset < 0) continue;

    // 若低危维持2处于减强 4 周期模式，自动隐藏 c6/c8/c9 的超出周期评估项
    if (effCc?.isReducedLrMaint2 && ev.subCycleId) {
      const mCyc = /^c(\d+)$/i.exec(String(ev.subCycleId));
      if (mCyc && Number(mCyc[1]) > maxAllowedCycleIdx) {
        continue;
      }
    }

    const matchedCycle = (ev.subCycleId && schedule.find((sc) => sc.id === ev.subCycleId))
      || schedule.find((sc) => offset >= sc.stdStartOffset && offset <= sc.stdEndOffset)
      || null;

    if (effCc?.isReducedLrMaint2 && !matchedCycle && offset > effCc.totalDays) {
      continue;
    }

    const subCycleId = ev.subCycleId || (matchedCycle ? matchedCycle.id : null);
    const cycleKey = multiCycleChemo && matchedCycle ? matchedCycle.id : null;

    let date = null;
    if (offset === 0) {
      date = stageEntry.startDate;
    } else if ((hasCustomSubStarts || Array.isArray(stage.cycleConfig?.cycleSchedule)) && matchedCycle) {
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
        subCycleId,
        subCycleLabel: matchedCycle?.label || subCycleId || null,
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
    const subCycleIds = [...new Set(items.map((it) => it.subCycleId).filter(Boolean))];

    groups.push({
      id: fullMeta.id,
      date,
      dayOffset: minOffset,
      cycleKey: items[0]?.cycleKey || null,
      subCycleId: subCycleIds[0] || null,
      subCycleLabel: items[0]?.subCycleLabel || null,
      subCycleIds,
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

/**
 * 按当前活跃子周期拆分本阶段评估节点（docs/02 v5.0 第 3 节 17 & docs/03 C3）
 * - 对多子周期阶段（如 interim W1–W18、lr_interim、t_etp_interim、t_nonetp_interim、reind、maint1/2 等），默认仅在 activeEvals 返回当前活跃子周期的评估项，其余子周期放入 otherCycleEvals 供折叠栏展开查看。
 */
export function partitionStageEvaluationsBySubCycle(stageEntry, stage, patient = null, today = todayStr()) {
  const allGroups = computeGroupedStageEvaluations(stageEntry, stage, patient);
  const hasMultiSub = Boolean(
    stage &&
    ((Array.isArray(stage.subCycles) && stage.subCycles.length > 1) ||
      (stage.cycleConfig && (Number(stage.cycleConfig.totalCycles) || 1) > 1))
  );

  if (!hasMultiSub || allGroups.length === 0) {
    return {
      hasSubCycles: false,
      activeSubCycleId: null,
      activeSubCycleLabel: null,
      activeEvals: allGroups,
      otherCycleEvals: [],
      allGroups
    };
  }

  const prog = deriveStageProgress(stageEntry, stage, today, patient);
  let activeSubCycleId = null;
  let activeSubCycleLabel = null;
  if (prog?.kind === 'week' && prog.cycle?.id) {
    activeSubCycleId = prog.cycle.id;
    activeSubCycleLabel = prog.cycle.label || prog.shortLabel;
  } else if (prog?.kind === 'cycle' && prog.cycleIndex) {
    activeSubCycleId = `c${prog.cycleIndex}`;
    activeSubCycleLabel = prog.shortLabel;
  }

  if (!activeSubCycleId) {
    return {
      hasSubCycles: false,
      activeSubCycleId: null,
      activeSubCycleLabel: null,
      activeEvals: allGroups,
      otherCycleEvals: [],
      allGroups
    };
  }

  const activeEvals = [];
  const otherCycleEvals = [];
  for (const grp of allGroups) {
    if (!grp.subCycleIds || grp.subCycleIds.length === 0 || grp.subCycleIds.includes(activeSubCycleId)) {
      activeEvals.push(grp);
    } else {
      otherCycleEvals.push(grp);
    }
  }

  return {
    hasSubCycles: true,
    activeSubCycleId,
    activeSubCycleLabel,
    activeEvals,
    otherCycleEvals,
    allGroups
  };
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
 * 获取某阶段在化疗用药表中可切换的子周期列表（支持三方案全部按周期拆分阶段）
 */
export function getChemoCycleOptionsForStage(stage, stageEntry = null, patient = null) {
  if (!stage) return [];
  const schedule = stageEntry && parseYMD(stageEntry.startDate)
    ? resolveSubCycleSchedule(stageEntry, stage, patient)
    : [];

  if (Array.isArray(stage.subCycles) && stage.subCycles.some((sc) => String(sc?.id || '').startsWith('c'))) {
    return stage.subCycles.map((sc, i) => ({
      cycleKey: sc.id,
      label: sc.label || `第${i + 1}周期`,
      drugTag: sc.drugTag || sc.drug || '',
      startDate: schedule[i]?.effectiveStartDate || null,
      days: Number(sc.days) || 21
    }));
  }

  if (stage.cycleConfig) {
    const eff = getEffectiveCycleConfig(stage, patient);
    const out = [];
    for (let i = 1; i <= eff.totalCycles; i++) {
      const ck = `c${i}`;
      const days = eff.cycleDaysList[i - 1];
      let suffix = '';
      let drugTag = '';
      if (stage.id === 'maint2' && i === 8) {
        suffix = ' (42天·无IV)';
        drugTag = '无CTX/Ara-C';
      } else if (stage.id === 't_maint2') {
        suffix = i <= 5 ? ' (8周·含IV)' : ' (7周·纯口服)';
        drugTag = i <= 5 ? '含CTX/Ara-C' : '纯口服';
      } else if (eff.isReducedLrMaint2 && i === eff.totalCycles) {
        suffix = ' (减强结疗)';
      }
      out.push({
        cycleKey: ck,
        label: `第${i}/${eff.totalCycles}周期${suffix}`,
        drugTag,
        startDate: schedule[i - 1]?.effectiveStartDate || null,
        days
      });
    }
    return out;
  }

  return [];
}

/**
 * 解析阶段及指定 cycleKey 对应的 ChemoTemplate 数组（支持 I/HR、LR 与 T-ALL 全部变体）
 */
export function resolveStageChemoTemplates(stage, cycleKey = null, patient = null) {
  if (!stage) return [];
  const vMap = stage.chemoTemplatesByVariant;
  if (vMap && typeof vMap === 'object') {
    if (stage.id === 'interim' || stage.id === 't_etp_interim') {
      const isVen = cycleKey === 'c2' || cycleKey === 'c4' || cycleKey === 'c6';
      return vMap[isVen ? 'ven' : 'dnr'] || [];
    }
    if (stage.id === 'lr_interim') {
      const isPulse = cycleKey === 'c2' || cycleKey === 'c4';
      return vMap[isPulse ? 'pulse' : 'oral'] || [];
    }
    if (stage.id === 'maint2') {
      return vMap[cycleKey === 'c8' ? 'c8' : 'c1_7'] || [];
    }
    if (stage.id === 't_nonetp_interim') {
      return vMap[isTallDasatinibPatient(patient) ? 'das' : 'no_das'] || vMap.no_das || [];
    }
    if (stage.id === 't_nonetp_reind') {
      return vMap[isTallDasatinibPatient(patient) ? 'das' : 'hht'] || vMap.hht || [];
    }
    if (stage.id === 't_maint1') {
      return vMap[isTallDasatinibPatient(patient) ? 'das' : 'no_das'] || vMap.no_das || [];
    }
    if (stage.id === 't_maint2') {
      const cNum = Number(String(cycleKey || 'c1').replace(/^c/i, '')) || 1;
      const isLate = cNum >= 6;
      const isDas = isTallDasatinibPatient(patient);
      const exactKey = isLate ? (isDas ? 'c6_9_das' : 'c6_9') : (isDas ? 'c1_5_das' : 'c1_5');
      return vMap[exactKey] || vMap[isLate ? 'c6_9' : 'c1_5'] || [];
    }
    const firstKey = Object.keys(vMap)[0];
    if (firstKey) return vMap[firstKey] || [];
  }
  return Array.isArray(stage.chemoTemplates) ? stage.chemoTemplates : [];
}

export function getDefaultCycleKeyForStage(stageEntry, stage, today = todayStr(), patient = null) {
  if (!isMultiCycleChemoStage(stage)) {
    return null;
  }
  if (stageEntry && parseYMD(stageEntry.startDate)) {
    const prog = deriveStageProgress(stageEntry, stage, today, patient);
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

/**
 * T-ALL ETP/near-ETP 维奈克拉（表 4.3.1.2.3）体重/年龄 5 档分档计算
 */
export function computeTallVenTierDose(basis, hasRampDay = false) {
  const ageM = basis?.ageMonths;
  if (ageM === null || ageM === undefined) {
    return {
      ready: false,
      calcDose: '待录出生日期',
      rampDose: '待录出生日期',
      fullDose: '待录出生日期',
      extraNote: ''
    };
  }
  if (ageM < 24) {
    const tier = TALL_VEN_TIERS[0];
    const rampStr = `${tier.rampMg} mg`;
    const fullStr = `${tier.fullMg} mg`;
    return {
      ready: true,
      tier,
      calcDose: hasRampDay ? `${tier.rampMg}→${tier.fullMg} mg` : fullStr,
      rampDose: rampStr,
      fullDose: fullStr,
      extraNote: hasRampDay
        ? `适用${tier.label}档：首日爬坡 ${rampStr}，次日起全量 ${fullStr}`
        : `适用${tier.label}档：全量 ${fullStr}`
    };
  }
  const wKg = Number(basis?.weightKg);
  if (!(wKg > 0)) {
    return {
      ready: false,
      calcDose: '待录身高体重',
      rampDose: '待录身高体重',
      fullDose: '待录身高体重',
      extraNote: ''
    };
  }
  const tier = TALL_VEN_TIERS.slice(1).find((t) => !Number.isFinite(t.maxKgExclusive) || wKg < t.maxKgExclusive)
    || TALL_VEN_TIERS[TALL_VEN_TIERS.length - 1];
  const rampStr = `${tier.rampMg} mg`;
  const fullStr = `${tier.fullMg} mg`;
  return {
    ready: true,
    tier,
    calcDose: hasRampDay ? `${tier.rampMg}→${tier.fullMg} mg` : fullStr,
    rampDose: rampStr,
    fullDose: fullStr,
    extraNote: hasRampDay
      ? `适用${tier.label}档：首日爬坡 ${rampStr}，次日起全量 ${fullStr}`
      : `适用${tier.label}档：全量 ${fullStr}`
  };
}

export function computeSingleTemplateDose(tpl, basis = {}) {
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

  if (calcType === 'weight_age_ven_tall') {
    const venRes = computeTallVenTierDose(basis, Boolean(tpl.hasRampDay));
    return {
      calcDose: venRes.calcDose,
      rampDose: venRes.rampDose,
      fullDose: venRes.fullDose,
      extraNote: venRes.extraNote
    };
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
    if (tpl.maxDose !== null && tpl.maxDose !== undefined && raw > Number(tpl.maxDose)) {
      const capped = formatDoseNumber(Number(tpl.maxDose), unit);
      return { calcDose: `${capped}${unit ? ` ${unit}` : ''}`, extraNote: '已达极量' };
    }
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
  if ((calcType === 'bsa_cap' || (tpl.maxDose !== null && tpl.maxDose !== undefined)) && tpl.maxDose !== null && tpl.maxDose !== undefined && raw > Number(tpl.maxDose)) {
    const capped = formatDoseNumber(Number(tpl.maxDose), unit);
    return { calcDose: `${capped}${unit ? ` ${unit}` : ''}`, extraNote: '已达极量' };
  }
  return { calcDose: `${formatDoseNumber(raw, unit)}${unit ? ` ${unit}` : ''}`, extraNote: '' };
}

/**
 * 标准单量（unitDose）修改后的实时剂量预览与标准文案同步生成（docs/02 v5.0 第 3 节 16 & docs/03 C1）
 */
export function previewColumnDoseByUnitDose(col, newUnitDose, basis = {}) {
  const numUnit = Number(newUnitDose);
  if (!col || !Number.isFinite(numUnit) || numUnit <= 0) {
    return null;
  }
  const nextTpl = { ...col, unitDose: numUnit };
  const { calcDose, extraNote } = computeSingleTemplateDose(nextTpl, basis);

  let nextStandard = String(col.standard || '').trim();
  const unitLabel = col.unit || '';
  const perBasis = col.calcType === 'weight_kg' ? '/kg' : (col.calcType === 'fixed' ? '' : '/m²');
  if (nextStandard && /^[0-9]+(?:\.[0-9]+)?/.test(nextStandard)) {
    nextStandard = nextStandard.replace(/^[0-9]+(?:\.[0-9]+)?/, String(numUnit));
  } else {
    nextStandard = `${numUnit}${unitLabel ? ` ${unitLabel}` : ''}${perBasis}`;
  }

  return {
    unitDose: numUnit,
    standard: nextStandard,
    actualDose: calcDose,
    extraNote
  };
}

/**
 * 化疗矩阵列级「标准单量 (unitDose)」修改实时重算整列未执行剂量（docs/02 v5.0 第 3 节 16 & docs/03 C1）
 * - 更新 col.unitDose、col.standard、col.actualDose，并将 col.doseCustomized 置为 false（后续仍随身高体重自动联动）
 * - 自动更新该列所有 status === 'pending' && !customized 的单元格剂量；严格锁定 status === 'done' 与 customized === true 的单元格
 */
export function recalculateColumnByUnitDose(plan, colId, newUnitDose, options = {}) {
  if (!plan || !colId) return { plan, updatedCellCount: 0, preview: null };
  const targetCol = (plan.columns || []).find((c) => c.colId === colId);
  if (!targetCol) return { plan, updatedCellCount: 0, preview: null };

  const preview = previewColumnDoseByUnitDose(targetCol, newUnitDose, plan.basis || {});
  if (!preview) {
    throw new Error('请输入大于 0 的有效标准单量数值');
  }

  const finalStandard = options.newStandard && String(options.newStandard).trim()
    ? String(options.newStandard).trim()
    : preview.standard;

  const nextColumns = (plan.columns || []).map((c) => {
    if (c.colId !== colId) return c;
    const baseNote = options.note !== undefined ? String(options.note).trim() : (c.note || '');
    return {
      ...c,
      unitDose: preview.unitDose,
      standard: finalStandard,
      actualDose: preview.actualDose,
      doseCustomized: false,
      note: baseNote
    };
  });

  let updatedCellCount = 0;
  const nextCells = (plan.cells || []).map((cell) => {
    if (!cell || cell.colId !== colId) return cell;
    if (cell.status === 'done' || cell.customized) return cell;
    updatedCellCount += 1;
    return {
      ...cell,
      dose: preview.actualDose
    };
  });

  return {
    plan: {
      ...plan,
      generatedAt: nowISO(),
      columns: nextColumns,
      cells: nextCells
    },
    updatedCellCount,
    preview: {
      ...preview,
      standard: finalStandard
    }
  };
}

export function isHdMtxStage(stageId) {
  return /hdmtx\d+$/i.test(String(stageId || ''));
}

/**
 * HD-MTX 校正内生肌酐清除率计算器（支持 5 g/m² 与低危 3 g/m² 两种标准剂量提示）
 */
export function calcCorrectedCcr(rawCcr, bsa, stdDoseGPerM2 = 5) {
  const raw = Number(rawCcr);
  const b = Number(bsa);
  const stdG = Number(stdDoseGPerM2) > 0 ? Number(stdDoseGPerM2) : 5;
  if (!Number.isFinite(raw) || raw <= 0 || !Number.isFinite(b) || b <= 0) {
    return null;
  }
  const correctedCcr = Math.round(((raw * 1.73) / b) * 10) / 10;
  const fmtG = (r) => (stdG * r).toFixed(2);
  if (correctedCcr > 85) {
    return {
      rawCcr: raw,
      correctedCcr,
      suggestedPct: 100,
      suggestedLabel: '100%',
      ratio: 1.0,
      warn: false,
      danger: false,
      advice: `校正 CCR > 85 ml/min/1.73m²：肾功能正常，给 100% 标准剂量（${stdG} g/m²）`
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
      advice: `校正 CCR 70–85：按方案肾功调量表调整起始 HD-MTX 剂量为 80%（${fmtG(0.8)} g/m²）`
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
      advice: `校正 CCR 55–70：按方案肾功调量表调整起始 HD-MTX 剂量为 70%（${fmtG(0.7)} g/m²）`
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
      advice: `校正 CCR 40–55：按方案肾功调量表调整起始 HD-MTX 剂量为 50%（${fmtG(0.5)} g/m²）`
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
      advice: `校正 CCR 20–40：按方案肾功调量表调整起始 HD-MTX 剂量为 40%（${fmtG(0.4)} g/m²），12-16h早测浓度`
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
 * 计算某张矩阵用药表的参考起始日与标准天数
 */
export function resolveMatrixPlanDateBounds(stageEntry, stage, cycleKey = null, fallbackDate = todayStr(), patient = null) {
  const schedule = stageEntry && stage && parseYMD(stageEntry.startDate)
    ? resolveSubCycleSchedule(stageEntry, stage, patient)
    : [];
  let baseStartDate = stageEntry?.startDate || fallbackDate;
  let totalDays = Number(stage?.durationDays) || 14;

  if (cycleKey && schedule.length > 0) {
    const hit = schedule.find((sc) => sc.id === cycleKey);
    if (hit) {
      baseStartDate = hit.effectiveStartDate;
      totalDays = Number(hit.days) || totalDays;
    }
  } else if (stage?.cycleConfig) {
    const eff = getEffectiveCycleConfig(stage, patient);
    const cNum = Number(String(cycleKey || 'c1').replace(/^c/i, '')) || 1;
    totalDays = eff.cycleDaysList[Math.min(eff.cycleDaysList.length - 1, Math.max(0, cNum - 1))] || totalDays;
  } else if (Array.isArray(stage?.subCycles) && stage.subCycles.some((sc) => String(sc?.id || '').startsWith('c'))) {
    const hitSc = stage.subCycles.find((sc) => sc.id === cycleKey) || stage.subCycles[0];
    totalDays = Number(hitSc?.days) || 21;
  }

  return { baseStartDate, totalDays, schedule };
}

/**
 * 为指定阶段（及可选 cycleKey）自动生成 v5 化疗临床执行矩阵表（columns[] + cells[]）
 */
export function generateChemoPlanForStage(patient, stageEntry, stage, protocol, cycleKey = null, refDate = todayStr()) {
  if (!patient || !stage) return null;
  const effectiveCycleKey = isMultiCycleChemoStage(stage)
    ? (cycleKey || getDefaultCycleKeyForStage(stageEntry, stage, refDate, patient))
    : null;

  const templates = resolveStageChemoTemplates(stage, effectiveCycleKey, patient);
  const startFallback = stageEntry?.startDate || patient.enrollDate || refDate;
  const { baseStartDate, schedule } = resolveMatrixPlanDateBounds(stageEntry, stage, effectiveCycleKey, startFallback, patient);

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
    const doseRes = computeSingleTemplateDose(tpl, basis);
    const { calcDose, extraNote } = doseRes;
    const hasRampDay = Boolean(tpl.calcType === 'weight_age_ven_tall' && tpl.hasRampDay);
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
      hasRampDay,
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
        const isRampFirstDay = hasRampDay && dOff === sDay;
        const cellDose = hasRampDay
          ? (isRampFirstDay ? doseRes.rampDose : doseRes.fullDose)
          : calcDose;
        cells.push({
          id: genId('cell'),
          colId,
          date: cellDate,
          dayLabel: dOff === 0 ? 'D0' : `D${dOff}`,
          dose: cellDose,
          status: 'pending',
          customized: false,
          note: isRampFirstDay ? '首日半量爬坡' : ''
        });
      }
    } else {
      const daysArr = Array.isArray(tpl.days) ? tpl.days : [1];
      daysArr.forEach((rawOff, idx) => {
        const dOff = Number(rawOff);
        const cellDate = resolveOffsetDate(dOff);
        const isRampFirstDay = hasRampDay && idx === 0;
        const cellDose = hasRampDay
          ? (isRampFirstDay ? doseRes.rampDose : doseRes.fullDose)
          : calcDose;
        cells.push({
          id: genId('cell'),
          colId,
          date: cellDate,
          dayLabel: dOff === 0 ? 'D0' : `D${dOff}`,
          dose: cellDose,
          status: 'pending',
          customized: false,
          note: isRampFirstDay ? '首日半量爬坡' : ''
        });
      });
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
 * 按最新身高体重重算某张矩阵用药表中未执行且未手调的列与格（保留医生已修改的 col.unitDose，严格锁定 status==='done' 或 customized===true）
 */
export function recalculatePendingChemoItems(existingPlan, patient, stageEntry, stage, protocol, options = {}) {
  const { includeCustomized = false, refDate = todayStr() } = options;
  if (!existingPlan || !patient) return existingPlan;

  const basis = getChemoBasis(patient, refDate);
  const templates = stage ? resolveStageChemoTemplates(stage, existingPlan.cycleKey, patient) : [];
  const tplById = new Map(templates.map((t) => [t.id, t]));
  const tplByDrug = new Map(templates.map((t) => [t.drug, t]));
  const doseMetaByColId = new Map();

  const nextColumns = (existingPlan.columns || []).map((col) => {
    if (col.doseCustomized && !includeCustomized) {
      return col;
    }
    const baseTpl = tplById.get(col.colId) || tplByDrug.get(col.drug) || null;
    if (!baseTpl && col.calcType === 'fixed' && col.unitDose == null) {
      return col;
    }
    const tplSource = {
      ...(baseTpl || {}),
      ...col,
      unitDose: col.unitDose !== null && col.unitDose !== undefined ? col.unitDose : baseTpl?.unitDose,
      maxDose: col.maxDose !== undefined ? col.maxDose : baseTpl?.maxDose,
      hasRampDay: col.hasRampDay !== undefined ? Boolean(col.hasRampDay) : Boolean(baseTpl?.hasRampDay),
      blinaConfig: col.blinaConfig || baseTpl?.blinaConfig || null
    };
    const doseRes = computeSingleTemplateDose(tplSource, basis);
    doseMetaByColId.set(col.colId, { doseRes, hasRampDay: Boolean(tplSource.hasRampDay) });
    const nextNote = col.doseCustomized
      ? col.note
      : ([doseRes.extraNote, baseTpl?.note || col.note || ''].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('；'));
    return {
      ...col,
      hasRampDay: Boolean(tplSource.hasRampDay),
      actualDose: doseRes.calcDose,
      doseCustomized: false,
      note: nextNote
    };
  });

  // 定位含首日爬坡列的首个给药日单元格 ID
  const firstCellIdByColId = new Map();
  for (const cell of existingPlan.cells || []) {
    if (!cell?.colId) continue;
    if (!firstCellIdByColId.has(cell.colId)) {
      firstCellIdByColId.set(cell.colId, cell.id);
    }
  }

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
    const meta = doseMetaByColId.get(col.colId);
    let nextDose = col.actualDose;
    if (meta && col.calcType === 'weight_age_ven_tall' && meta.hasRampDay) {
      const isFirst = firstCellIdByColId.get(col.colId) === cell.id;
      nextDose = isFirst ? meta.doseRes.rampDose : meta.doseRes.fullDose;
    }
    return {
      ...cell,
      dose: nextDose,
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
 * 身高体重变更自动重算患者当前开放阶段的全部 chemoPlans
 */
export function syncOpenChemoPlansWithMeasurements(patient, protocolOrMap = null, refDate = todayStr()) {
  if (!patient || patient.archived) return { patient, updatedPlanCount: 0, updatedCellCount: 0 };
  const openEntry = deriveCurrentStageEntry(patient);
  if (!openEntry) return { patient, updatedPlanCount: 0, updatedCellCount: 0 };

  const protocol = getPatientProtocol(patient, protocolOrMap);
  const stage = protocol?.stagesById?.[openEntry.stageId] || null;
  let updatedPlanCount = 0;
  let updatedCellCount = 0;

  const nextPlans = (patient.chemoPlans || []).map((cp) => {
    if (!cp || cp.stageId !== openEntry.stageId) return cp;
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
 * 未用药顺延 N 天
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

export function ensureStageChemoPlan(patient, stageEntry, stage, protocol, refDate = todayStr()) {
  if (!patient || !stage) return patient;
  patient.chemoPlans = Array.isArray(patient.chemoPlans) ? patient.chemoPlans : [];
  const defaultCycleKey = getDefaultCycleKeyForStage(stageEntry, stage, refDate, patient);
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

export function stageHasVenOrVcr(protocolOrStage, stageIdOrPlan = null, cycleKey = null, maybeChemoPlan = null, patient = null) {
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
    const cycleTpls = resolveStageChemoTemplates(stage, effCycleKey, patient);
    for (const t of cycleTpls) {
      if (t.drugTag === 'VEN') hasVen = true;
      if (t.drugTag === 'VCR') hasVcr = true;
    }
  }

  return { hasVen, hasVcr, any: hasVen || hasVcr };
}

/**
 * 柔红霉素（DNR）累积剂量统计（跨方案汇总全部 chemoPlans 中的 dnrMgPerM2，含低危转入中高危前历史 DNR 累积）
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

export function computeCumulativeDnr(patient, protocolsOrSingle = null, today = todayStr()) {
  let executedMgM2 = 0;
  let plannedMgM2 = 0;
  const plannedStageIds = new Set();
  const plannedStageCycles = new Map();

  for (const cp of patient?.chemoPlans || []) {
    if (!cp) continue;
    plannedStageIds.add(cp.stageId);
    if (cp.cycleKey) {
      if (!plannedStageCycles.has(cp.stageId)) plannedStageCycles.set(cp.stageId, new Set());
      plannedStageCycles.get(cp.stageId).add(cp.cycleKey);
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
    const stDef = resolveStageMeta(sh.stageId, sh.protocolId, patient, protocolsOrSingle);
    const hasSingleDnr = Array.isArray(stDef?.chemoTemplates)
      && stDef.chemoTemplates.some((t) => Number(t?.dnrMgPerM2) > 0);

    if ((hasSingleDnr || sh.stageId === 'pvdl' || sh.stageId === 'lr_vdlp' || sh.stageId === 't_nonetp_ind') && !plannedStageIds.has(sh.stageId)) {
      hasUnplannedDnrHistory = true;
    } else if (sh.stageId === 'interim' || sh.stageId === 't_etp_interim') {
      const cycSet = plannedStageCycles.get(sh.stageId) || new Set();
      if (!isOpenDate(sh.endDate)) {
        for (const dnrCk of ['c1', 'c3', 'c5']) {
          if (!cycSet.has(dnrCk)) {
            hasUnplannedDnrHistory = true;
          }
        }
      } else {
        const interimDef = stDef?.subCycles ? stDef : FALLBACK_INTERIM_STAGE;
        const sched = resolveSubCycleSchedule(sh, interimDef, patient);
        for (const sc of sched) {
          if ((sc.id === 'c1' || sc.id === 'c3' || sc.id === 'c5') && parseYMD(sc.effectiveStartDate)) {
            const started = (diffDays(sc.effectiveStartDate, today) ?? -1) >= 0;
            if (started && !cycSet.has(sc.id)) {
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
 * 上一次 HD-MTX 浓度与调量结论自动带出（支持全部三方案 HD-MTX 及低危升级转入患者）
 */
export function getPreviousMtxMonitor(patient, currentStageId, protocolsOrSingle = null) {
  const mMatch = /^(.+_hdmtx)(\d+)$/i.exec(String(currentStageId || ''));
  if (!mMatch) return null;

  let candidatePlans = [];
  const curNum = Number(mMatch[2]);
  if (curNum > 1) {
    const prevStageId = `${mMatch[1]}${curNum - 1}`;
    candidatePlans = (patient?.chemoPlans || []).filter((cp) => cp && cp.stageId === prevStageId && cp.mtxMonitor);
  }
  if (candidatePlans.length === 0) {
    // 兼容低危转入中高危后首次 HD-MTX（如已有 lr_hdmtx1/2 记录）
    candidatePlans = (patient?.chemoPlans || []).filter(
      (cp) => cp && cp.stageId !== currentStageId && isHdMtxStage(cp.stageId) && cp.mtxMonitor
    );
  }
  if (candidatePlans.length === 0) return null;

  const prevPlan = candidatePlans[candidatePlans.length - 1];
  const m = prevPlan.mtxMonitor;
  const hasContent = m && (
    m.c20h != null ||
    m.c44h != null ||
    m.c68h != null ||
    m.cfDoses != null ||
    Boolean(String(m.nextAdjust || '').trim())
  );
  if (!hasContent) return null;
  const stMeta = resolveStageMeta(prevPlan.stageId, null, patient, protocolsOrSingle);
  return {
    stageId: prevPlan.stageId,
    stageName: stMeta?.name || prevPlan.stageId,
    mtxMonitor: m
  };
}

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

export function calcExpectedStageEndDate(stageEntry, stage, today = todayStr(), patient = null) {
  if (!stageEntry || !stage || !parseYMD(stageEntry.startDate)) return null;
  const prog = deriveStageProgress(stageEntry, stage, today, patient);
  if (prog && prog.expectedEnd) {
    return prog.expectedEnd;
  }
  return addDays(stageEntry.startDate, Number(stage.durationDays) - 1);
}

/**
 * 下一预计节点推导
 */
export function deriveNextNode(patient, protocolsOrSingle, today = todayStr()) {
  if (!patient || patient.archived === true) return null;
  const currentEntry = deriveCurrentStageEntry(patient);
  if (!currentEntry || !currentEntry.startDate) return null;
  const protocol = getPatientProtocol(patient, protocolsOrSingle);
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

  const endDate = calcExpectedStageEndDate(currentEntry, stage, today, patient);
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
  const pid = patient?.protocolId || DEFAULT_PROTOCOL_ID;

  if (pid === LR_PROTOCOL_ID) {
    const parts = ['低危主线'];
    if (patient?.protocolOptions?.lrDidSecondBlina === true) {
      parts.push('2×Blina14');
    }
    if (patient?.protocolOptions?.lrMaint2Mode === 'reduced') {
      parts.push('减强维持2');
    }
    return parts.join(' · ');
  }

  if (pid === TALL_PROTOCOL_ID) {
    const shIds = (patient?.stageHistory || []).map((s) => String(s?.stageId || ''));
    if (isTallEtpPatient(patient)) {
      return 'ETP/near-ETP线';
    }
    const br = patient?.protocolOptions?.tNonEtpD46Branch;
    if (br === 'das' || shIds.includes('t_nonetp_cat_das')) return 'non-ETP · CAT+Das';
    if (br === 'hht_a' || shIds.includes('t_nonetp_hht_a')) return 'non-ETP · HHT A组(1mg)';
    if (br === 'hht_b' || shIds.includes('t_nonetp_hht_b')) return 'non-ETP · HHT B组(2mg)';
    return 'non-ETP · 待D46分流';
  }

  // I/HR B-ALL
  const upgradedSuffix = Array.isArray(patient?.protocolTransitions) && patient.protocolTransitions.length > 0
    ? '（低危转入）'
    : '';
  if (patient?.randomized === true) {
    if (patient.arm === 'A') return `A组${upgradedSuffix}`;
    if (patient.arm === 'B') return `B组${upgradedSuffix}`;
    return `已随机·待分组${upgradedSuffix}`;
  }
  if (patient?.randomized === false) {
    return `非随机${upgradedSuffix}`;
  }
  return `待随机决策${upgradedSuffix}`;
}

export const BRANCH_STAGE_PATHS = {
  A: ['pvdl', 'cat_ind', 'a_blina28', 'a_hdmtx1', 'a_hdmtx2', 'a_hdmtx3', 'interim', 'reind', 'maint1', 'maint2'],
  B: ['pvdl', 'cat_ind', 'b_blina14_1', 'b_hdmtx1', 'b_hdmtx2', 'b_hdmtx3', 'b_blina14_2', 'interim', 'reind', 'maint1', 'maint2'],
  nonrandom: ['pvdl', 'minicvd', 'cat_early', 'nr_hdmtx1', 'nr_hdmtx2', 'nr_hdmtx3', 'nr_hdmtx4', 'interim', 'reind', 'maint1', 'maint2'],
  random_pending: ['pvdl', 'cat_ind', 'interim', 'reind', 'maint1', 'maint2'],
  undecided: ['pvdl', 'interim', 'reind', 'maint1', 'maint2'],
  lr_full: ['lr_vdlp', 'lr_cat', 'lr_blina14_1', 'lr_hdmtx1', 'lr_hdmtx2', 'lr_blina14_2', 'lr_reind1', 'lr_interim', 'lr_reind2', 'lr_maint1', 'lr_maint2'],
  lr_no_blina2: ['lr_vdlp', 'lr_cat', 'lr_blina14_1', 'lr_hdmtx1', 'lr_hdmtx2', 'lr_reind1', 'lr_interim', 'lr_reind2', 'lr_maint1', 'lr_maint2'],
  lr_omit_reind2: ['lr_vdlp', 'lr_cat', 'lr_blina14_1', 'lr_hdmtx1', 'lr_hdmtx2', 'lr_blina14_2', 'lr_reind1', 'lr_interim', 'lr_maint1', 'lr_maint2'],
  t_etp: ['t_etp_ind', 't_etp_cat_ind', 't_etp_cat_early', 't_etp_hdmtx1', 't_etp_hdmtx2', 't_etp_hdmtx3', 't_etp_hdmtx4', 't_etp_interim', 't_etp_reind', 't_maint1', 't_maint2'],
  t_nonetp_das: ['t_nonetp_ind', 't_nonetp_cat_ind', 't_nonetp_cat_das', 't_nonetp_hdmtx1', 't_nonetp_hdmtx2', 't_nonetp_hdmtx3', 't_nonetp_hdmtx4', 't_nonetp_interim', 't_nonetp_reind', 't_maint1', 't_maint2'],
  t_nonetp_hht_a: ['t_nonetp_ind', 't_nonetp_cat_ind', 't_nonetp_hht_a', 't_nonetp_hdmtx1', 't_nonetp_hdmtx2', 't_nonetp_hdmtx3', 't_nonetp_hdmtx4', 't_nonetp_interim', 't_nonetp_reind', 't_maint1', 't_maint2'],
  t_nonetp_hht_b: ['t_nonetp_ind', 't_nonetp_cat_ind', 't_nonetp_hht_b', 't_nonetp_hdmtx1', 't_nonetp_hdmtx2', 't_nonetp_hdmtx3', 't_nonetp_hdmtx4', 't_nonetp_interim', 't_nonetp_reind', 't_maint1', 't_maint2']
};

export function getPatientBranchKey(patient) {
  const pid = patient?.protocolId || DEFAULT_PROTOCOL_ID;
  const shIds = (patient?.stageHistory || []).map((s) => String(s?.stageId || ''));

  if (pid === LR_PROTOCOL_ID) {
    if (patient?.protocolOptions?.lrOmitReind2) return 'lr_omit_reind2';
    if (patient?.protocolOptions?.lrDidSecondBlina === false) return 'lr_no_blina2';
    return 'lr_full';
  }

  if (pid === TALL_PROTOCOL_ID) {
    if (isTallEtpPatient(patient)) {
      return 't_etp';
    }
    const br = patient?.protocolOptions?.tNonEtpD46Branch;
    if (br === 'hht_a' || shIds.includes('t_nonetp_hht_a')) return 't_nonetp_hht_a';
    if (br === 'hht_b' || shIds.includes('t_nonetp_hht_b')) return 't_nonetp_hht_b';
    return 't_nonetp_das';
  }

  if (patient?.arm === 'A' || shIds.some((id) => id.startsWith('a_'))) return 'A';
  if (patient?.arm === 'B' || shIds.some((id) => id.startsWith('b_'))) return 'B';
  if (patient?.randomized === false || shIds.some((id) => id === 'minicvd' || id === 'cat_early' || id.startsWith('nr_'))) {
    return 'nonrandom';
  }
  if (patient?.randomized === true || shIds.includes('cat_ind')) return 'random_pending';
  return 'undecided';
}

export function inferBranchFromStageSelection(stageId, chosenBranch = 'A', protocolId = DEFAULT_PROTOCOL_ID, extraOptions = {}) {
  if (protocolId === LR_PROTOCOL_ID || String(stageId || '').startsWith('lr_')) {
    const skipBlina2 = extraOptions.lrDidSecondBlina === false && stageId !== 'lr_blina14_2';
    const omitReind2 = extraOptions.lrOmitReind2 === true && stageId !== 'lr_reind2' && !skipBlina2;
    const key = omitReind2 ? 'lr_omit_reind2' : (skipBlina2 ? 'lr_no_blina2' : 'lr_full');
    const full = BRANCH_STAGE_PATHS[key];
    const idx = full.indexOf(stageId);
    return {
      branchKey: key,
      randomized: null,
      arm: null,
      tSubtype: null,
      tNonEtpD46Branch: null,
      path: idx !== -1 ? full.slice(0, idx + 1) : [stageId]
    };
  }

  if (protocolId === TALL_PROTOCOL_ID || String(stageId || '').startsWith('t_')) {
    if (String(stageId).startsWith('t_etp_')) {
      const full = BRANCH_STAGE_PATHS.t_etp;
      const idx = full.indexOf(stageId);
      return {
        branchKey: 't_etp',
        randomized: false,
        arm: null,
        tSubtype: 'etp',
        tNonEtpD46Branch: null,
        path: idx !== -1 ? full.slice(0, idx + 1) : [stageId]
      };
    }
    if (stageId === 't_nonetp_ind' || stageId === 't_nonetp_cat_ind') {
      const base = ['t_nonetp_ind', 't_nonetp_cat_ind'];
      return {
        branchKey: 't_nonetp_pending',
        randomized: null,
        arm: null,
        tSubtype: 'non_etp',
        tNonEtpD46Branch: null,
        path: base.slice(0, base.indexOf(stageId) + 1)
      };
    }
    if (stageId === 't_nonetp_hht_a') {
      const full = BRANCH_STAGE_PATHS.t_nonetp_hht_a;
      return {
        branchKey: 't_nonetp_hht_a',
        randomized: true,
        arm: 'A',
        tSubtype: 'non_etp',
        tNonEtpD46Branch: 'hht_a',
        path: full.slice(0, full.indexOf(stageId) + 1)
      };
    }
    if (stageId === 't_nonetp_hht_b') {
      const full = BRANCH_STAGE_PATHS.t_nonetp_hht_b;
      return {
        branchKey: 't_nonetp_hht_b',
        randomized: true,
        arm: 'B',
        tSubtype: 'non_etp',
        tNonEtpD46Branch: 'hht_b',
        path: full.slice(0, full.indexOf(stageId) + 1)
      };
    }
    if (stageId === 't_nonetp_cat_das') {
      const full = BRANCH_STAGE_PATHS.t_nonetp_das;
      return {
        branchKey: 't_nonetp_das',
        randomized: false,
        arm: null,
        tSubtype: 'non_etp',
        tNonEtpD46Branch: 'das',
        path: full.slice(0, full.indexOf(stageId) + 1)
      };
    }
    // t_nonetp_hdmtx1..4, t_nonetp_interim, t_nonetp_reind, t_maint1, t_maint2
    const tLine = extraOptions.tLine || chosenBranch || 't_nonetp_das';
    const isSharedMaint = stageId === 't_maint1' || stageId === 't_maint2';
    const effKey = isSharedMaint && tLine === 't_etp'
      ? 't_etp'
      : (tLine === 't_nonetp_hht_a' ? 't_nonetp_hht_a' : (tLine === 't_nonetp_hht_b' ? 't_nonetp_hht_b' : 't_nonetp_das'));
    const full = BRANCH_STAGE_PATHS[effKey];
    const idx = full.indexOf(stageId);
    return {
      branchKey: effKey,
      randomized: effKey === 't_nonetp_hht_a' || effKey === 't_nonetp_hht_b',
      arm: effKey === 't_nonetp_hht_a' ? 'A' : (effKey === 't_nonetp_hht_b' ? 'B' : null),
      tSubtype: effKey === 't_etp' ? 'etp' : 'non_etp',
      tNonEtpD46Branch: effKey === 't_etp' ? null : (effKey === 't_nonetp_hht_a' ? 'hht_a' : (effKey === 't_nonetp_hht_b' ? 'hht_b' : 'das')),
      path: idx !== -1 ? full.slice(0, idx + 1) : [stageId]
    };
  }

  // I/HR B-ALL
  if (stageId === 'pvdl') return { branchKey: 'undecided', randomized: null, arm: null, path: ['pvdl'] };
  if (stageId === 'cat_ind') return { branchKey: 'random_pending', randomized: true, arm: null, path: ['pvdl', 'cat_ind'] };
  if (String(stageId).startsWith('a_')) {
    const full = BRANCH_STAGE_PATHS.A;
    return { branchKey: 'A', randomized: true, arm: 'A', path: full.slice(0, full.indexOf(stageId) + 1) };
  }
  if (String(stageId).startsWith('b_')) {
    const full = BRANCH_STAGE_PATHS.B;
    return { branchKey: 'B', randomized: true, arm: 'B', path: full.slice(0, full.indexOf(stageId) + 1) };
  }
  if (stageId === 'minicvd' || stageId === 'cat_early' || String(stageId).startsWith('nr_')) {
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

export function derivePatient(patient, protocolsOrSingle, today = todayStr()) {
  const protocolId = patient?.protocolId || DEFAULT_PROTOCOL_ID;
  const protocol = getPatientProtocol(patient, protocolsOrSingle);
  const protoMeta = PROTOCOL_META_BY_ID[protocolId] || PROTOCOL_META_BY_ID[DEFAULT_PROTOCOL_ID];

  const status = deriveStatus(patient);
  const activeAdmission = getActiveAdmission(patient);
  const currentBed = status === 'inpatient' && activeAdmission?.bed ? String(activeAdmission.bed) : null;
  const currentStageEntry = deriveCurrentStageEntry(patient);
  const currentStage = currentStageEntry ? (protocol?.stagesById?.[currentStageEntry.stageId] || null) : null;

  const sortedHistory = sortStageHistory(Array.isArray(patient.stageHistory) ? patient.stageHistory : []);
  const lastStageEntry = sortedHistory.length > 0 ? sortedHistory[sortedHistory.length - 1] : null;
  const lastStage = lastStageEntry
    ? resolveStageMeta(lastStageEntry.stageId, lastStageEntry.protocolId, patient, protocolsOrSingle, lastStageEntry.stageName)
    : null;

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
    ? deriveStageProgress(currentStageEntry, currentStage, today, patient)
    : null;
  const nextMilestone = deriveNextNode(patient, protocolsOrSingle, today);

  const complications = Array.isArray(patient.complications) ? patient.complications : [];
  const activeComplications = complications.filter((c) => c && c.status !== 'resolved');
  const activeTriazoles = getActiveTriazoleTreatments(patient, today);
  const measurementStale = checkMeasurementStale(patient, today);
  const dnrSummary = computeCumulativeDnr(patient, protocolsOrSingle, today);

  const dueOrOverdueTodos = (patient.todos || [])
    .filter((td) => td && !td.done && td.date && (diffDays(today, td.date) ?? 99) <= 0)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const lrUpgradeAlert = protocolId === LR_PROTOCOL_ID
    ? checkLrUpgradeAlert(patient, protocol)
    : null;

  const hasUpgradedFromLr = Array.isArray(patient.protocolTransitions)
    && patient.protocolTransitions.length > 0;

  return {
    patient,
    id: patient.id,
    protocolId,
    protocol,
    protocolShortName: protocol?.shortName || protoMeta.shortName,
    protocolTabLabel: protocol?.tabLabel || protoMeta.tabLabel,
    protocolAccentColor: protocol?.accentColor || protoMeta.accentColor,
    canUpgradeToIhr: protocolId === LR_PROTOCOL_ID,
    lrUpgradeAlert,
    hasUpgradedFromLr,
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
  const next = typeof structuredClone === 'function' ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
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
  const next = typeof structuredClone === 'function' ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = false;
  next.stageHistory = sortStageHistory(Array.isArray(next.stageHistory) ? next.stageHistory : []);
  if (next.stageHistory.length === 0) {
    const defaultStage = next.protocolId === LR_PROTOCOL_ID
      ? 'lr_vdlp'
      : (next.protocolId === TALL_PROTOCOL_ID ? 't_nonetp_ind' : 'pvdl');
    next.stageHistory = [{ stageId: defaultStage, startDate: next.enrollDate || todayStr(), endDate: null, stageNotes: [] }];
  } else {
    const hasOpen = next.stageHistory.some((s) => s && isOpenDate(s.endDate));
    if (!hasOpen) {
      next.stageHistory[next.stageHistory.length - 1].endDate = null;
    }
  }
  next.updatedAt = nowISO();
  return next;
}

export function getAdvanceStagePlan(patient, protocolsOrSingle) {
  const protocol = getPatientProtocol(patient, protocolsOrSingle);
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

  // 低危 B-ALL：2×HD-MTX 后可选第 2 次 Blina-14 或直接进入再诱导 1
  if (stage.id === 'lr_hdmtx2' && Array.isArray(stage.next) && stage.next.length >= 2) {
    return {
      canAdvance: true,
      mode: 'decision_choice',
      decisionTitle: '选择是否开展第 2 次 Blina-14',
      decisionHint: '按低危方案：完成 2×HD-MTX 后可选择开展第 2 次 Blina-14，或直接进入再诱导治疗 1（注：未做第 2 次 Blina-14 者后续不可省略再诱导 2）。',
      currentStage: stage,
      currentEntry,
      presetNextStageId: patient?.protocolOptions?.lrDidSecondBlina === false ? 'lr_reind1' : 'lr_blina14_2',
      choices: [
        {
          stageId: 'lr_blina14_2',
          stage: protocol.stagesById.lr_blina14_2 || { id: 'lr_blina14_2', name: '第 2 次 Blina-14' },
          label: '开展第 2 次 Blina-14（14 天）',
          subLabel: '完成后进入再诱导治疗 1'
        },
        {
          stageId: 'lr_reind1',
          stage: protocol.stagesById.lr_reind1 || { id: 'lr_reind1', name: '再诱导治疗 1' },
          label: '不开展第 2 次 Blina-14，直接进入再诱导 1',
          subLabel: '注意：未做第 2 次 Blina-14 者后续不可省略再诱导 2'
        }
      ]
    };
  }

  // 低危 B-ALL：间期治疗后进入再诱导 2 或符合条件者省略再诱导 2 直接进入维持 1
  if (stage.id === 'lr_interim' && Array.isArray(stage.next) && stage.next.length >= 2) {
    const didBlina2 = patient?.protocolOptions?.lrDidSecondBlina !== false
      && (patient?.stageHistory || []).some((s) => s.stageId === 'lr_blina14_2');
    return {
      canAdvance: true,
      mode: 'decision_choice',
      decisionTitle: '选择进入再诱导 2 或直接维持 1',
      decisionHint: didBlina2
        ? '已完成 2 次 Blina-14：标准路径进入再诱导治疗 2；符合方案减强条件者可省略再诱导 2 直接进入维持治疗 1。'
        : '提示：该患儿未记录第 2 次 Blina-14，按方案规定不可省略再诱导治疗 2。',
      currentStage: stage,
      currentEntry,
      presetNextStageId: 'lr_reind2',
      choices: [
        {
          stageId: 'lr_reind2',
          stage: protocol.stagesById.lr_reind2 || { id: 'lr_reind2', name: '再诱导治疗 2' },
          label: '进入再诱导治疗 2（标准路径 · W14–W16）',
          subLabel: '完成后进入维持治疗 1'
        },
        {
          stageId: 'lr_maint1',
          stage: protocol.stagesById.lr_maint1 || { id: 'lr_maint1', name: '维持治疗 1' },
          label: '省略再诱导 2，直接进入维持治疗 1',
          subLabel: didBlina2 ? '仅限已完成 2×Blina-14 且符合减强指征者' : '⚠️ 未做第 2 次 Blina-14 者按方案不建议省略'
        }
      ]
    };
  }

  // T-ALL non-ETP：CAT 诱导后按 D46 MRD 三分流（CAT+Das vs HHT A 1mg vs HHT B 2mg）
  if (stage.id === 't_nonetp_cat_ind' && Array.isArray(stage.next) && stage.next.length >= 2) {
    const curBr = patient?.protocolOptions?.tNonEtpD46Branch;
    const presetId = curBr === 'hht_a'
      ? 't_nonetp_hht_a'
      : (curBr === 'hht_b' ? 't_nonetp_hht_b' : 't_nonetp_cat_das');
    return {
      canAdvance: true,
      mode: 'decision_choice',
      decisionTitle: '按 D46 MRD 选择早期强化分支',
      decisionHint: '按 CCCG-T-ALL-2025 方案：D46 MRD < 0.01% 进入早期强化 CAT+达沙替尼；D46 MRD ≥ 0.01% 进入 HHT 随机（A组 1 mg/m² vs B组 2 mg/m² + Ara-C + VP16）。',
      currentStage: stage,
      currentEntry,
      presetNextStageId: presetId,
      choices: [
        {
          stageId: 't_nonetp_cat_das',
          stage: protocol.stagesById.t_nonetp_cat_das || { id: 't_nonetp_cat_das', name: '早期强化 CAT+Das' },
          label: 'D46 MRD < 0.01%：早期强化 CAT + 达沙替尼',
          subLabel: '后续间期/再诱导/维持继续联用达沙替尼（HD-MTX 与 W16 暂停）'
        },
        {
          stageId: 't_nonetp_hht_a',
          stage: protocol.stagesById.t_nonetp_hht_a || { id: 't_nonetp_hht_a', name: 'HHT 随机 A 组 (1 mg/m²)' },
          label: 'D46 MRD ≥ 0.01% · 随机 A 组：HHT 1 mg/m² + Ara-C + VP16',
          subLabel: '停用达沙替尼，进入巩固前 HHT A 组强化'
        },
        {
          stageId: 't_nonetp_hht_b',
          stage: protocol.stagesById.t_nonetp_hht_b || { id: 't_nonetp_hht_b', name: 'HHT 随机 B 组 (2 mg/m²)' },
          label: 'D46 MRD ≥ 0.01% · 随机 B 组：HHT 2 mg/m² + Ara-C + VP16',
          subLabel: '停用达沙替尼，进入巩固前 HHT B 组强化'
        }
      ]
    };
  }

  if (stage.id === 'maint2' || stage.id === 'lr_maint2' || stage.id === 't_maint2' || !stage.next || stage.next.length === 0) {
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

export function applyAdvanceStage(patient, params, protocolsOrSingle) {
  const protocol = getPatientProtocol(patient, protocolsOrSingle);
  const plan = getAdvanceStagePlan(patient, protocol);
  if (!plan.canAdvance) {
    throw new Error(plan.reason || '无法推进阶段');
  }

  const { endDate, nextStartDate, randomized, arm, chosenNextStageId, archiveNow } = params;
  if (!parseYMD(endDate)) {
    throw new Error('请填写有效的当前阶段结束日期');
  }
  const stageDiff = diffDays(plan.currentEntry.startDate, endDate);
  if (stageDiff === null || stageDiff < 0) {
    throw new Error(`阶段结束日期不能早于阶段开始日期（${plan.currentEntry.startDate}）`);
  }

  if (plan.mode === 'finish_maint2') {
    if (archiveNow === false) {
      throw new Error('末段维持治疗推进完成即须结疗归档；若暂不归档请取消操作');
    }
    return applyArchivePatient(patient, endDate);
  }

  const nextPatient = typeof structuredClone === 'function' ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  nextPatient.protocolOptions = nextPatient.protocolOptions && typeof nextPatient.protocolOptions === 'object'
    ? { ...nextPatient.protocolOptions }
    : {};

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
  } else if (plan.mode === 'decision_choice') {
    const validChoiceIds = (plan.choices || []).map((c) => c.stageId);
    if (!chosenNextStageId || !validChoiceIds.includes(chosenNextStageId)) {
      throw new Error('请选择下一阶段分支');
    }
    nextStageId = chosenNextStageId;

    if (plan.currentStage.id === 'lr_hdmtx2') {
      nextPatient.protocolOptions.lrDidSecondBlina = chosenNextStageId === 'lr_blina14_2';
      if (chosenNextStageId !== 'lr_blina14_2') {
        nextPatient.protocolOptions.lrOmitReind2 = false;
      }
    } else if (plan.currentStage.id === 'lr_interim') {
      nextPatient.protocolOptions.lrOmitReind2 = chosenNextStageId === 'lr_maint1';
    } else if (plan.currentStage.id === 't_nonetp_cat_ind') {
      if (chosenNextStageId === 't_nonetp_cat_das') {
        nextPatient.protocolOptions.tNonEtpD46Branch = 'das';
        nextPatient.randomized = false;
        nextPatient.arm = null;
      } else if (chosenNextStageId === 't_nonetp_hht_a') {
        nextPatient.protocolOptions.tNonEtpD46Branch = 'hht_a';
        nextPatient.randomized = true;
        nextPatient.arm = 'A';
      } else if (chosenNextStageId === 't_nonetp_hht_b') {
        nextPatient.protocolOptions.tNonEtpD46Branch = 'hht_b';
        nextPatient.randomized = true;
        nextPatient.arm = 'B';
      }
    }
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

/**
 * 低危 B-ALL → 中高危 B-ALL 方案升级执行引擎（docs/02 v5.0 第 2.1, 2.2, 3 节 & docs/03 M4）
 * - 严格校验仅低危方案患者可调用
 * - 闭合当前低危开放阶段并为所有既有低危 stageHistory 打上 protocolId + stageName 快照
 * - 写入 protocolTransitions[]，切换 patient.protocolId = 'cccg-ihr-ball-2025-v1.2'
 * - 开启目标中高危阶段并自动生成初始化疗矩阵，100% 保留此前全部笔记、化验、MRD、评估、并发症与化疗矩阵
 */
export function upgradeLrPatientToIhr(patient, params, protocolsMap, today = todayStr()) {
  if (!patient || patient.protocolId !== LR_PROTOCOL_ID) {
    throw new Error('仅低危 B-ALL 方案患者可升级转入中高危 B-ALL 方案');
  }
  if (!isProtocolsMap(protocolsMap) || !protocolsMap[IHR_PROTOCOL_ID]) {
    throw new Error('未加载中高危 B-ALL 方案配置，无法执行方案升级');
  }

  const lrProto = protocolsMap[LR_PROTOCOL_ID] || null;
  const ihrProto = protocolsMap[IHR_PROTOCOL_ID];
  const {
    upgradeDate = today,
    reason = '',
    triggerMrdId = null,
    targetStageId,
    randomized = null,
    arm = null,
    riskGroup = 'IR'
  } = params || {};

  if (!parseYMD(upgradeDate)) {
    throw new Error('请填写有效的方案升级转入日期');
  }
  const targetStage = ihrProto.stagesById?.[targetStageId];
  if (!targetStage) {
    throw new Error('请选择有效的中高危 B-ALL 衔接目标阶段');
  }
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) {
    throw new Error('请填写方案升级临床原因（如 D60 MRD ≥ 0.01%）');
  }

  const next = typeof structuredClone === 'function' ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = false;
  next.stageHistory = sortStageHistory(Array.isArray(next.stageHistory) ? next.stageHistory : []);

  const openIdx = next.stageHistory.findIndex((s) => s && isOpenDate(s.endDate));
  const prevOpen = openIdx !== -1 ? next.stageHistory[openIdx] : next.stageHistory[next.stageHistory.length - 1];
  if (!prevOpen) {
    throw new Error('患者缺少低危阶段记录，无法执行升级');
  }
  if (diffDays(prevOpen.startDate, upgradeDate) < 0) {
    throw new Error(`升级日期（${upgradeDate}）不能早于当前低危阶段开始日期（${prevOpen.startDate}）`);
  }

  const fromStageId = prevOpen.stageId;
  const fromStageName = lrProto?.stagesById?.[fromStageId]?.name || prevOpen.stageName || fromStageId;

  // 为全部既有低危历史记录固化 protocolId 与 stageName 快照，并闭合原低危开放阶段
  const prevDay = addDays(upgradeDate, -1);
  next.stageHistory = next.stageHistory.map((sh, idx) => {
    const shProtoId = sh.protocolId || LR_PROTOCOL_ID;
    const shName = sh.stageName
      || (shProtoId === LR_PROTOCOL_ID ? lrProto?.stagesById?.[sh.stageId]?.name : ihrProto?.stagesById?.[sh.stageId]?.name)
      || sh.stageId;
    if (idx === openIdx || isOpenDate(sh.endDate)) {
      const closeDate = diffDays(sh.startDate, prevDay) >= 0 ? prevDay : sh.startDate;
      return {
        ...sh,
        protocolId: shProtoId,
        stageName: shName,
        endDate: closeDate
      };
    }
    return {
      ...sh,
      protocolId: shProtoId,
      stageName: shName
    };
  });

  // 同步更新中高危分组状态（randomized / arm）与危险度
  if (targetStageId.startsWith('a_')) {
    next.randomized = true;
    next.arm = 'A';
  } else if (targetStageId.startsWith('b_')) {
    next.randomized = true;
    next.arm = 'B';
  } else if (targetStageId === 'minicvd' || targetStageId === 'cat_early' || targetStageId.startsWith('nr_')) {
    next.randomized = false;
    next.arm = null;
  } else if (targetStageId === 'cat_ind') {
    next.randomized = true;
    next.arm = (arm === 'A' || arm === 'B') ? arm : null;
  } else if (targetStageId === 'pvdl') {
    next.randomized = null;
    next.arm = null;
  } else {
    next.randomized = typeof randomized === 'boolean' ? randomized : true;
    next.arm = (arm === 'A' || arm === 'B') ? arm : (next.randomized ? 'B' : null);
  }

  next.diagnosis = next.diagnosis && typeof next.diagnosis === 'object' ? { ...next.diagnosis } : {};
  if (riskGroup === 'HR' || riskGroup === 'IR') {
    next.diagnosis.riskGroup = riskGroup;
  } else if (!next.diagnosis.riskGroup || next.diagnosis.riskGroup === 'LR') {
    next.diagnosis.riskGroup = 'IR';
  }

  // 记录方案升级转换轨迹
  next.protocolTransitions = Array.isArray(next.protocolTransitions) ? [...next.protocolTransitions] : [];
  next.protocolTransitions.push({
    id: genId('ptr'),
    date: upgradeDate,
    fromProtocolId: LR_PROTOCOL_ID,
    toProtocolId: IHR_PROTOCOL_ID,
    fromStageId,
    toStageId: targetStageId,
    reason: trimmedReason,
    triggerMrdId: triggerMrdId || null
  });

  // 切换主方案并开启目标中高危阶段
  next.protocolId = IHR_PROTOCOL_ID;
  const transitionNote = {
    id: genId('sn'),
    date: upgradeDate,
    text: `【方案升级转入】由低危 B-ALL（${fromStageName}）转入中高危 B-ALL（${targetStage.name}）。原因：${trimmedReason}`,
    updatedAt: nowISO()
  };
  const newOpenEntry = {
    stageId: targetStageId,
    protocolId: IHR_PROTOCOL_ID,
    stageName: targetStage.name,
    startDate: upgradeDate,
    endDate: null,
    stageNotes: [transitionNote]
  };
  next.stageHistory = sortStageHistory([...next.stageHistory, newOpenEntry]);

  ensureStageChemoPlan(next, newOpenEntry, targetStage, ihrProto, today);
  next.updatedAt = nowISO();
  return next;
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
 * 更改当前阶段与进度（支持三方案全部阶段、周次/周期换算，并保留跨方案低危升级前历史记录）
 */
export function changeCurrentStage(patient, params, protocolsOrSingle, today = todayStr()) {
  const protocol = getPatientProtocol(patient, protocolsOrSingle);
  const pid = patient?.protocolId || protocol?.id || DEFAULT_PROTOCOL_ID;
  const {
    stageId,
    inputDate,
    weekNum = null,
    cycleIndex = null,
    sharedBranch = 'A',
    catArm = null,
    pvdlClearBranch = false,
    tLine = null,
    rebuildChemoPlan = true
  } = params || {};

  const stage = protocol?.stagesById?.[stageId];
  if (!stage) {
    throw new Error('请选择有效的目标治疗阶段');
  }
  if (!parseYMD(inputDate)) {
    throw new Error('请填写有效的阶段/周次/周期开始日期');
  }

  const next = typeof structuredClone === 'function' ? structuredClone(patient) : JSON.parse(JSON.stringify(patient));
  next.archived = false;
  next.protocolOptions = next.protocolOptions && typeof next.protocolOptions === 'object'
    ? { ...next.protocolOptions }
    : {};
  next.diagnosis = next.diagnosis && typeof next.diagnosis === 'object'
    ? { ...next.diagnosis }
    : {};

  let newOpenEntry;
  if (Array.isArray(stage.weekRange) && stage.weekRange.length === 2 && weekNum !== null) {
    newOpenEntry = buildStageEntryForWeek(stageId, weekNum, inputDate, protocol);
  } else if (stage.cycleConfig && cycleIndex !== null) {
    const eff = getEffectiveCycleConfig(stage, next);
    const cIdx = Math.max(1, Math.min(eff.totalCycles, Math.round(Number(cycleIndex))));
    let offsetDaysBefore = 0;
    for (let k = 0; k < cIdx - 1; k++) {
      offsetDaysBefore += eff.cycleDaysList[k];
    }
    const stageStart = addDays(inputDate, -offsetDaysBefore);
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

  // 按所属方案同步分支属性
  if (pid === LR_PROTOCOL_ID) {
    next.randomized = null;
    next.arm = null;
    if (stageId === 'lr_blina14_2') {
      next.protocolOptions.lrDidSecondBlina = true;
    } else if (stageId === 'lr_reind2') {
      next.protocolOptions.lrOmitReind2 = false;
    }
  } else if (pid === TALL_PROTOCOL_ID) {
    if (stageId.startsWith('t_etp_')) {
      next.diagnosis.tSubtype = 'etp';
      next.protocolOptions.tSubtype = 'ETP';
      next.protocolOptions.tNonEtpD46Branch = null;
      next.randomized = false;
      next.arm = null;
    } else if (stageId.startsWith('t_nonetp_')) {
      next.diagnosis.tSubtype = 'non_etp';
      next.protocolOptions.tSubtype = 'non-ETP';
      if (stageId === 't_nonetp_cat_das') {
        next.protocolOptions.tNonEtpD46Branch = 'das';
        next.randomized = false;
        next.arm = null;
      } else if (stageId === 't_nonetp_hht_a') {
        next.protocolOptions.tNonEtpD46Branch = 'hht_a';
        next.randomized = true;
        next.arm = 'A';
      } else if (stageId === 't_nonetp_hht_b') {
        next.protocolOptions.tNonEtpD46Branch = 'hht_b';
        next.randomized = true;
        next.arm = 'B';
      } else if (stageId !== 't_nonetp_ind' && stageId !== 't_nonetp_cat_ind' && tLine) {
        if (tLine === 't_nonetp_hht_a') {
          next.protocolOptions.tNonEtpD46Branch = 'hht_a';
          next.randomized = true;
          next.arm = 'A';
        } else if (tLine === 't_nonetp_hht_b') {
          next.protocolOptions.tNonEtpD46Branch = 'hht_b';
          next.randomized = true;
          next.arm = 'B';
        } else {
          next.protocolOptions.tNonEtpD46Branch = 'das';
          next.randomized = false;
          next.arm = null;
        }
      }
    } else if ((stageId === 't_maint1' || stageId === 't_maint2') && tLine) {
      if (tLine === 't_etp') {
        next.diagnosis.tSubtype = 'etp';
        next.protocolOptions.tSubtype = 'ETP';
        next.protocolOptions.tNonEtpD46Branch = null;
        next.randomized = false;
        next.arm = null;
      } else if (tLine === 't_nonetp_hht_a') {
        next.diagnosis.tSubtype = 'non_etp';
        next.protocolOptions.tSubtype = 'non-ETP';
        next.protocolOptions.tNonEtpD46Branch = 'hht_a';
        next.randomized = true;
        next.arm = 'A';
      } else if (tLine === 't_nonetp_hht_b') {
        next.diagnosis.tSubtype = 'non_etp';
        next.protocolOptions.tSubtype = 'non-ETP';
        next.protocolOptions.tNonEtpD46Branch = 'hht_b';
        next.randomized = true;
        next.arm = 'B';
      } else {
        next.diagnosis.tSubtype = 'non_etp';
        next.protocolOptions.tSubtype = 'non-ETP';
        next.protocolOptions.tNonEtpD46Branch = 'das';
        next.randomized = false;
        next.arm = null;
      }
    }
  } else {
    // I/HR B-ALL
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
  }

  const prevOpen = (next.stageHistory || []).find((s) => s && isOpenDate(s.endDate));
  if (prevOpen && Array.isArray(prevOpen.stageNotes) && prevOpen.stageNotes.length > 0) {
    newOpenEntry.stageNotes = [...prevOpen.stageNotes];
  }

  const validAncestors = getValidAncestorStageIds(stageId, protocol);
  const keptClosed = [];
  for (const sh of next.stageHistory || []) {
    if (!sh || isOpenDate(sh.endDate)) continue;
    if (sh.stageId === stageId) continue;
    if (diffDays(sh.startDate, newOpenEntry.startDate) <= 0) continue;

    const isCrossProtocolHistory = Boolean(sh.protocolId && sh.protocolId !== pid);
    if (!isCrossProtocolHistory) {
      if (!validAncestors.has(sh.stageId)) continue;
      if (pid === IHR_PROTOCOL_ID) {
        if (next.randomized === false && (sh.stageId === 'cat_ind' || sh.stageId.startsWith('a_') || sh.stageId.startsWith('b_'))) continue;
        if (next.randomized === true && (sh.stageId === 'minicvd' || sh.stageId === 'cat_early' || sh.stageId.startsWith('nr_'))) continue;
        if (next.arm === 'A' && sh.stageId.startsWith('b_')) continue;
        if (next.arm === 'B' && sh.stageId.startsWith('a_')) continue;
      } else if (pid === TALL_PROTOCOL_ID) {
        if (isTallEtpPatient(next) && sh.stageId.startsWith('t_nonetp_')) continue;
        if (!isTallEtpPatient(next) && sh.stageId.startsWith('t_etp_')) continue;
        const tBr = next.protocolOptions?.tNonEtpD46Branch;
        if (tBr === 'das' && (sh.stageId === 't_nonetp_hht_a' || sh.stageId === 't_nonetp_hht_b')) continue;
        if (tBr === 'hht_a' && (sh.stageId === 't_nonetp_cat_das' || sh.stageId === 't_nonetp_hht_b')) continue;
        if (tBr === 'hht_b' && (sh.stageId === 't_nonetp_cat_das' || sh.stageId === 't_nonetp_hht_a')) continue;
      }
    }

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

  next.chemoPlans = Array.isArray(next.chemoPlans) ? next.chemoPlans : [];
  if (rebuildChemoPlan) {
    if (prevOpen && prevOpen.stageId !== stageId) {
      next.chemoPlans = next.chemoPlans.filter((cp) => {
        if (!cp || cp.stageId !== prevOpen.stageId) return true;
        return (cp.cells || []).some((cell) => cell.status === 'done');
      });
    }
    const targetCycleKey = getDefaultCycleKeyForStage(newOpenEntry, stage, today, next);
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
 * 构建指定阶段完整打包档案快照（支持跨方案查询低危转入患者升级前的低危历史阶段快照）
 */
export function buildStageArchiveSnapshot(patient, protocolsOrSingle, historyIndex, today = todayStr()) {
  if (!patient) return null;
  const sortedHistory = sortStageHistory(patient.stageHistory || []);
  const stageEntry = sortedHistory[historyIndex];
  if (!stageEntry) return null;

  const stage = resolveStageMeta(
    stageEntry.stageId,
    stageEntry.protocolId,
    patient,
    protocolsOrSingle,
    stageEntry.stageName
  );
  const shProtoId = stageEntry.protocolId || (String(stageEntry.stageId || '').startsWith('lr_') ? LR_PROTOCOL_ID : patient.protocolId);
  const shProtoMeta = PROTOCOL_META_BY_ID[shProtoId] || null;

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
    stageName: stageEntry.stageName || stage.name,
    protocolId: shProtoId,
    protocolShortName: shProtoMeta?.shortName || null,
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
 * 生成脱敏患者查房摘要纯文本（仅含姓名缩写与方案简称，严禁输出完整手机号 p.phone，docs/03 R2）
 */
export function formatPatientSummaryText(dp, protocol = null, today = todayStr()) {
  if (!dp) return '';
  const p = dp.patient;
  const sexLabel = p.sex === 'M' ? '男' : (p.sex === 'F' ? '女' : '—');
  const locText = dp.status === 'inpatient'
    ? `${dp.currentBed || '待分'}床（在院）`
    : (dp.status === 'archived' ? '已结疗' : '院外随访');
  const risk = p.diagnosis?.riskGroup ? ` · ${p.diagnosis.riskGroup}` : '';
  const fusion = p.diagnosis?.fusionGenes ? `（${p.diagnosis.fusionGenes}）` : '';
  const protoShort = dp.protocolShortName || protocol?.shortName || '中高危 B-ALL';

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
  const extParts = [];
  if (lab) {
    if (lab.alt != null) extParts.push(`ALT ${lab.alt}`);
    if (lab.tbil != null) extParts.push(`TBil ${lab.tbil}`);
    if (lab.crp != null) extParts.push(`CRP ${lab.crp}`);
    if (lab.pct != null) extParts.push(`PCT ${lab.pct}`);
    if (lab.fib != null) extParts.push(`Fib ${lab.fib}`);
  }
  const labLine = lab
    ? `WBC ${lab.wbc ?? '—'} / ANC ${lab.anc ?? '—'} / Hb ${lab.hb ?? '—'} / PLT ${lab.plt ?? '—'}${extParts.length > 0 ? ` / ${extParts.join(' / ')}` : ''}（${lab.date}）`
    : '暂无近期化验';

  const sortedMrd = [...(p.mrd || [])].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const mrdLine = sortedMrd.length > 0
    ? `${sortedMrd[0].timepoint ? `${sortedMrd[0].timepoint} ` : ''}${sortedMrd[0].value} [${MRD_METHOD_SHORT[sortedMrd[0].method] || '流式'}，${sortedMrd[0].date}]`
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
    `【ALL查房摘要 · ${protoShort} · ${today}】`,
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

  const protoPrefix = snapshot.protocolShortName ? `[${snapshot.protocolShortName}] ` : '';

  return [
    `【ALL阶段小结】${patient.initials} · ${protoPrefix}${snapshot.stageName}`,
    `时间：${spanStr}`,
    `化疗执行：${chemoStr}`,
    `评估结果：${evalStr}`,
    `化验概况：${labStr}`,
    `并发症：${compStr}`,
    `阶段按日笔记：\n${notesStr}`
  ].join('\n');
}

/**
 * 校验备份 JSON 数据（自动无损迁移 v1–v4 备份至 v5 结构，支持三方案及跨方案升级历史校验）
 */
export function validateBackupPayload(parsed, rawProtocolsOrSingle) {
  const rawPatients = Array.isArray(parsed) ? parsed : parsed?.patients;
  if (!Array.isArray(rawPatients)) {
    return { ok: false, error: '备份文件格式无效：未找到患者列表数组' };
  }

  const allValidStageIds = new Set();
  const stageIdsByProtocol = {};
  if (isProtocolsMap(rawProtocolsOrSingle)) {
    for (const [pid, rp] of Object.entries(rawProtocolsOrSingle)) {
      const sSet = new Set((rp?.stages || []).map((s) => s.id));
      stageIdsByProtocol[pid] = sSet;
      for (const sid of sSet) allValidStageIds.add(sid);
    }
  } else if (rawProtocolsOrSingle?.stages) {
    for (const st of rawProtocolsOrSingle.stages) {
      allValidStageIds.add(st.id);
    }
  }

  const seenIds = new Set();
  const migratedPatients = [];

  for (let i = 0; i < rawPatients.length; i++) {
    const { patient: p } = migratePatientToV5(rawPatients[i], rawProtocolsOrSingle);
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

    if (!PROTOCOL_META_BY_ID[p.protocolId]) {
      return { ok: false, error: `${tag}：未知的方案 ID "${p.protocolId}"` };
    }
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

    const arrayKeys = ['stageHistory', 'admissions', 'measurements', 'mrd', 'bmAssessments', 'labs', 'todos', 'complications', 'chemoPlans', 'evalResults', 'protocolTransitions'];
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
      if (!sh || typeof sh.stageId !== 'string' || (allValidStageIds.size > 0 && !allValidStageIds.has(sh.stageId))) {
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
        const pStageSet = stageIdsByProtocol[p.protocolId];
        if (pStageSet && pStageSet.size > 0 && !pStageSet.has(sh.stageId)) {
          return { ok: false, error: `${tag}：当前开放阶段 "${sh.stageId}" 不属于患者当前方案 "${p.protocolId}"` };
        }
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
    const ovRes = migrateProtocolOverridesToV5(parsed.protocolOverrides);
    const v5Ov = ovRes.overrides;
    let hasAnyStages = false;
    for (const [pid, bucket] of Object.entries(v5Ov.byProtocol || {})) {
      const pSet = stageIdsByProtocol[pid] || allValidStageIds;
      for (const [sid, cfg] of Object.entries(bucket?.stages || {})) {
        hasAnyStages = true;
        if (pSet.size > 0 && !pSet.has(sid)) {
          return { ok: false, error: `protocolOverrides (${pid}) 含未知阶段 "${sid}"` };
        }
        if (!cfg || !Number.isInteger(Number(cfg.durationDays)) || Number(cfg.durationDays) < 1) {
          return { ok: false, error: `阶段 "${sid}" 的自定义时长非法` };
        }
      }
    }
    protocolOverrides = hasAnyStages ? v5Ov : null;
  }

  return { ok: true, patients: migratedPatients, protocolOverrides };
}

export function collectHomeReminders(derivedList, protocol = null, today = todayStr()) {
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
          protocolShortName: dp.protocolShortName,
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
            protocolShortName: dp.protocolShortName,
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

      const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today, p);
      const endDaysAway = endDate ? diffDays(today, endDate) : null;
      if (endDaysAway !== null && endDaysAway <= 3) {
        items.push({
          key: `end_${p.id}_${dp.currentStage.id}`,
          kind: 'stage_end',
          patientId: p.id,
          initials: p.initials,
          protocolShortName: dp.protocolShortName,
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
 * 全局日历事件收集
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
          protocolId: dp.protocolId,
          protocolTabLabel: dp.protocolTabLabel,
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
        protocolId: dp.protocolId,
        protocolTabLabel: dp.protocolTabLabel,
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
          protocolId: dp.protocolId,
          protocolTabLabel: dp.protocolTabLabel,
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

      const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today, p);
      if (endDate) {
        const daysAway = diffDays(today, endDate);
        addEvent(endDate, {
          id: `cal_end_${p.id}_${dp.currentStage.id}`,
          icsUid: `ms-${p.id}-${dp.currentStage.id}_end-${endDate}`,
          kind: 'stage_end',
          done: false,
          patientId: p.id,
          protocolId: dp.protocolId,
          protocolTabLabel: dp.protocolTabLabel,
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

    const endDate = calcExpectedStageEndDate(dp.currentStageEntry, dp.currentStage, today, p);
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

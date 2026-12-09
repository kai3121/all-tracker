// 常量、三套 CCCG-2025 方案注册表、迁移映射、T-ALL VEN 5档表、鞘注档位、并发症预设与 17 项化验阈值（v5.0）

export const DB_NAME = 'all-tracker';
export const DB_VERSION = 1;
export const PROTOCOL_VERSION = 5;
export const DNR_LIMIT_MG_M2 = 125;

export const IHR_PROTOCOL_ID = 'cccg-ihr-ball-2025-v1.2';
export const LR_PROTOCOL_ID = 'cccg-lr-ball-2025-v1.0';
export const TALL_PROTOCOL_ID = 'cccg-t-all-2025-v1.0';
export const DEFAULT_PROTOCOL_ID = IHR_PROTOCOL_ID;

export const PROTOCOL_REGISTRY = [
  {
    id: IHR_PROTOCOL_ID,
    url: './data/protocol.json',
    name: 'CCCG-I/HR-B-ALL-2025',
    shortName: '中高危 B-ALL',
    tabLabel: '中高危B',
    accentColor: '#007AFF',
    canUpgradeTo: null
  },
  {
    id: LR_PROTOCOL_ID,
    url: './data/protocol-lr.json',
    name: 'CCCG-LR-B-ALL-2025',
    shortName: '低危 B-ALL',
    tabLabel: '低危B',
    accentColor: '#059669',
    canUpgradeTo: IHR_PROTOCOL_ID
  },
  {
    id: TALL_PROTOCOL_ID,
    url: './data/protocol-t.json',
    name: 'CCCG-T-ALL-2025',
    shortName: 'T-ALL',
    tabLabel: 'T-ALL',
    accentColor: '#7C3AED',
    canUpgradeTo: null
  }
];

export const PROTOCOL_META_BY_ID = Object.fromEntries(
  PROTOCOL_REGISTRY.map((item) => [item.id, item])
);

export const DEFAULT_MRD_TIMEPOINTS_BY_PROTOCOL = {
  [IHR_PROTOCOL_ID]: ['D19', 'D46', 'D60', 'D74', 'D124', '间期', '再诱导前', '结疗前'],
  [LR_PROTOCOL_ID]: ['D19', 'D46', 'D60', '巩固后', '再诱导前', '结疗前'],
  [TALL_PROTOCOL_ID]: ['D19', 'D46', '早期强化后', '2×HD-MTX后', '4×HD-MTX后', '再诱导前', '结疗前']
};

export const DEFAULT_LR_UPGRADE_RULES = [
  {
    id: 'lr_d19_mrd',
    label: '诱导中升级（D19 MRD ≥ 1% / 高危基因）',
    triggerTimepoint: 'D19',
    triggerThresholdPct: 1.0,
    defaultTargetStageId: 'cat_ind',
    targetChoices: ['pvdl', 'cat_ind', 'minicvd'],
    defaultRandomized: true,
    defaultArm: null,
    note: '方案 4.2.3/5.4：D19 MRD ≥ 1% 或检出低危排除基因者转入 I/HR-B-ALL 方案'
  },
  {
    id: 'lr_d46_mrd',
    label: '诱导末升级（D46 MRD ≥ 0.01%）',
    triggerTimepoint: 'D46',
    triggerThresholdPct: 0.01,
    defaultTargetStageId: 'a_blina28',
    targetChoices: ['a_blina28', 'b_blina14_1', 'cat_early'],
    defaultRandomized: true,
    defaultArm: 'A',
    note: '方案 5.4：D46 MRD ≥ 0.01% 者转入 I/HR-B-ALL 巩固治疗'
  },
  {
    id: 'lr_d60_mrd',
    label: 'Blina-14 后升级（D60 MRD ≥ 0.01% → I/HR B 组）',
    triggerTimepoint: 'D60',
    triggerThresholdPct: 0.01,
    defaultTargetStageId: 'b_hdmtx1',
    targetChoices: ['b_hdmtx1'],
    defaultRandomized: true,
    defaultArm: 'B',
    note: '方案 5.4：D60（Blina-14 后）MRD ≥ 0.01% 转入 I/HR-2025 B 组，予 5 g/m²×3 HD-MTX + Blina-14 及后续 I/HR 巩固'
  }
];

// T-ALL 方案 4.3.1.2.3 维奈克拉（VEN）按年龄/体重 5 档给药表
export const TALL_VEN_TIERS = [
  { id: 'age_lt2', label: '1–<2岁（<24月龄）', rampMg: 75, fullMg: 150 },
  { id: 'w_10_20', label: '≥2岁 且 10–<20 kg', minKg: 0, maxKgExclusive: 20, rampMg: 100, fullMg: 200 },
  { id: 'w_20_30', label: '≥2岁 且 20–<30 kg', minKg: 20, maxKgExclusive: 30, rampMg: 125, fullMg: 250 },
  { id: 'w_30_45', label: '≥2岁 且 30–<45 kg', minKg: 30, maxKgExclusive: 45, rampMg: 150, fullMg: 300 },
  { id: 'w_ge45', label: '≥2岁 且 ≥45 kg', minKg: 45, maxKgExclusive: Infinity, rampMg: 200, fullMg: 400 }
];

export const V1_STAGE_MIGRATION_MAP = {
  blina_a: 'a_blina28',
  blina_b: 'b_blina14_1',
  hdmtx4: 'nr_hdmtx1'
};

export const EVAL_TYPES = {
  MRD: 'MRD',
  BM: '骨髓评估',
  LP: '三联鞘注(IT)',
  OTHER: '检查/其他'
};

export const EVAL_TYPE_SHORT = {
  MRD: 'MRD',
  BM: '骨髓',
  LP: '鞘注',
  OTHER: '其他'
};

export const MRD_METHODS = {
  MFC: { label: '流式 MRD (MFC)', short: '流式' },
  NGS: { label: 'Ig/TCR NGS MRD', short: 'Ig-NGS' },
  PCR: { label: '定量 PCR', short: 'PCR' }
};

export const MRD_METHOD_SHORT = {
  MFC: '流式',
  NGS: 'Ig-NGS',
  PCR: 'PCR'
};

export const DEFAULT_FORM_OPTIONS = {
  immunophenotype: ['Common B-ALL', 'Pre-B-ALL', 'Pro-B-ALL', 'Mature B-ALL', 'B-ALL (NOS)', 'ETP-ALL', 'near-ETP-ALL', 'non-ETP T-ALL'],
  riskGroup: [
    { value: 'IR', label: '中危 (IR)' },
    { value: 'HR', label: '高危 (HR)' },
    { value: 'LR', label: '低危 (LR)' }
  ],
  cnsStatus: ['CNS1', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'],
  fusionGenes: ['阴性', 'ETV6-RUNX1', 'TCF3-PBX1', 'MLLr / KMT2A', 'Ph-like', 'MEF2D重排', 'ZNF384重排', 'DUX4重排', 'PAX5变异', 'SIL-TAL1', 'NOTCH1/FBXW7突变'],
  karyotype: ['正常核型', '高二倍体 (>50)', '低二倍体 (<44)', 't(1;19)', 't(12;21)', '11q23重排', 'iAMP21']
};

export const TODO_CATEGORIES = {
  check: { label: '检查', badgeClass: 'badge-inpatient' },
  treatment: { label: '治疗', badgeClass: 'badge-placeholder' },
  lp: { label: '鞘注', badgeClass: 'badge-archived' },
  bm: { label: '骨穿', badgeClass: 'badge-overdue' },
  other: { label: '其他', badgeClass: 'badge-outpatient' }
};

export const STATUS_META = {
  inpatient: { label: '在院', badgeClass: 'badge-inpatient' },
  outpatient: { label: '出院', badgeClass: 'badge-outpatient' },
  archived: { label: '已结疗', badgeClass: 'badge-archived' }
};

export const COMPLICATION_STATUS_META = {
  active: { label: '治疗中', badgeClass: 'badge-overdue' },
  observing: { label: '观察中', badgeClass: 'badge-placeholder' },
  resolved: { label: '已缓解', badgeClass: 'badge-archived' }
};

export const CHEMO_IMPACT_META = {
  none: { label: '未影响化疗', badgeClass: 'badge-outpatient' },
  delayed: { label: '推迟化疗', badgeClass: 'badge-placeholder' },
  held: { label: '暂停化疗', badgeClass: 'badge-overdue' }
};

export const LANE_LABELS = {
  common: '主干疗程',
  main: '主干疗程',
  optional: '可选阶段',
  random: '随机分支',
  randomA: '随机 A组',
  randomB: '随机 B组',
  nonrandom: '非随机分支',
  etp: 'ETP / near-ETP',
  non_etp: 'non-ETP 主线',
  non_etp_das: 'non-ETP (D46<0.01%+Das)',
  non_etp_hht_a: 'non-ETP (HHT A组 1mg)',
  non_etp_hht_b: 'non-ETP (HHT B组 2mg)'
};

export const IT_DOSE_TIERS = [
  { index: 0, band: '<12月', minMonths: 0, maxMonthsExclusive: 12, mtx: '6 mg', arac: '15 mg', dex: '2.5 mg', ns: '6 ml', compact: 'MTX 6mg + Ara-C 15mg + DEX 2.5mg (NS 6ml)' },
  { index: 1, band: '12-36月', minMonths: 12, maxMonthsExclusive: 36, mtx: '9 mg', arac: '25 mg', dex: '2.5 mg', ns: '6 ml', compact: 'MTX 9mg + Ara-C 25mg + DEX 2.5mg (NS 6ml)' },
  { index: 2, band: '≥36月', minMonths: 36, maxMonthsExclusive: Infinity, mtx: '12.5 mg', arac: '35 mg', dex: '5 mg', ns: '10 ml', compact: 'MTX 12.5mg + Ara-C 35mg + DEX 5mg (NS 10ml)' }
];

export const TRIAZOLE_DRUG_REGEX = /泊沙康唑|伏立康唑|伊曲康唑|氟康唑|艾沙康唑|三唑|posaconazole|voriconazole|itraconazole|fluconazole|isavuconazole/i;

export const DEFAULT_COMPLICATION_TEMPLATES = [
  {
    id: 'FN',
    label: '化疗后粒缺伴发热 (FN)',
    suggestedTests: ['最高体温', 'ANC', 'CRP', 'PCT', '血培养', 'G/GM试验'],
    suggestedDrugs: ['美罗培南', '头孢吡肟', '哌拉西林他唑巴坦', '万古霉素', '伏立康唑(三唑)', '泊沙康唑(三唑)', '卡泊芬净', 'G-CSF']
  },
  {
    id: 'pneumonia',
    label: '肺部感染 / 肺炎',
    suggestedTests: ['最高体温', 'SpO₂', '胸部CT', 'CRP', '病原学NGS/痰培养', 'G/GM试验'],
    suggestedDrugs: ['美罗培南', '伏立康唑(三唑)', '泊沙康唑(三唑)', '卡泊芬净', '两性霉素B脂质体', '复方新诺明(治疗量)', '阿奇霉素']
  },
  {
    id: 'sepsis',
    label: '血流感染 / 脓毒症',
    suggestedTests: ['血培养(双侧)', 'PCT', 'CRP', '乳酸', '血压', 'ANC'],
    suggestedDrugs: ['美罗培南', '万古霉素', '利奈唑胺', '阿米卡星', '去甲肾上腺素', 'IVIG']
  },
  {
    id: 'mucositis',
    label: '口腔 / 消化道黏膜炎',
    suggestedTests: ['口腔黏膜分级', '腹痛/腹泻评估', 'ANC', 'CRP', '腹部超声(排查回盲部炎)'],
    suggestedDrugs: ['口腔护理含漱液', '美罗培南', '甲硝唑', '静脉营养支持', '镇痛处理']
  },
  {
    id: 'pancreatitis',
    label: '门冬酰胺酶相关胰腺炎',
    suggestedTests: ['血淀粉酶', '血脂肪酶', '腹部超声', '腹部增强CT', '血糖/血钙'],
    suggestedDrugs: ['奥曲肽', '禁食胃肠减压', '生长抑素', '静脉补液支持', '乌司他丁']
  },
  {
    id: 'crs_icans',
    label: '贝林妥欧 CRS / ICANS',
    suggestedTests: ['最高体温', '血压/氧合', '儿童CAPD评分', 'IL-6/铁蛋白', '头颅MRI/脑电图'],
    suggestedDrugs: ['对乙酰氨基酚(禁NSAIDs)', '地塞米松(DEX)', '托珠单抗', '左乙拉西坦']
  },
  {
    id: 'mtx_delay',
    label: 'HD-MTX 排泄延迟 / 肾损',
    suggestedTests: ['20h MTX浓度', '44h MTX浓度', '68h MTX浓度', '血肌酐(Cr)', '尿pH', '校正CCR'],
    suggestedDrugs: ['亚叶酸钙(CF)加量解救', '5%碳酸氢钠碱化', '乙酰唑胺(禁速尿)', '高通量水化', 'CRRT+血浆置换']
  },
  {
    id: 'hepatotox',
    label: '肝功能损害 / 高胆红素血症',
    suggestedTests: ['ALT', 'AST', '总胆红素(TBil)', '直接胆红素(DBil)', '白蛋白(ALB)', '凝血功能'],
    suggestedDrugs: ['丁二磺酸腺苷蛋氨酸', '熊去氧胆酸', '复方甘草酸苷', '暂停肝毒性化疗药']
  },
  {
    id: 'neurotox',
    label: 'VCR / Ara-C 神经毒性',
    suggestedTests: ['肌力/步态评估', '血钠(排查SIADH)', '头颅MRI', '眼震/共济检查'],
    suggestedDrugs: ['甲钴胺/维生素B族', '乳果糖(VCR便秘)', '左乙拉西坦', '改长春地辛']
  },
  {
    id: 'other',
    label: '其他并发症 / 不良事件',
    suggestedTests: ['生命体征', '血常规', '生化指标', '影像学检查'],
    suggestedDrugs: ['对症支持治疗']
  }
];

// v5.0 扩充至 17 项标准临床化验指标（分 4 组，满足 docs/02 §2.2 与 docs/03 L1）
export const LAB_GROUPS = [
  { id: 'cbc', label: '血常规（核心四项）', title: '血常规（核心四项）', defaultOpen: true },
  { id: 'biochem', label: '肝肾功能与白蛋白', title: '肝肾功能与白蛋白', defaultOpen: true },
  { id: 'electrolyte', label: '电解质（K / Na / Ca / Mg）', title: '电解质（K / Na / Ca / Mg）', defaultOpen: false },
  { id: 'inf_coag', label: '感染与凝血（CRP / PCT / Fib / D-D）', title: '感染与凝血（CRP / PCT / Fib / D-D）', defaultOpen: false }
];

export const LAB_FIELDS = [
  { key: 'wbc', group: 'cbc', short: 'WBC', label: 'WBC', fullLabel: '白细胞（WBC）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '0.01', placeholder: '如 3.50' },
  { key: 'anc', group: 'cbc', short: 'ANC', label: 'ANC', fullLabel: '中性粒细胞（ANC/NEU）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '0.01', placeholder: '如 1.20' },
  { key: 'hb', group: 'cbc', short: 'Hb', label: 'Hb', fullLabel: '血红蛋白（Hb/HGB）', unit: 'g/L', shortUnit: 'g/L', step: '1', placeholder: '如 105' },
  { key: 'plt', group: 'cbc', short: 'PLT', label: 'PLT', fullLabel: '血小板（PLT）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '1', placeholder: '如 150' },

  { key: 'alt', group: 'biochem', short: 'ALT', label: 'ALT', fullLabel: '谷丙转氨酶（ALT）', unit: 'U/L', shortUnit: 'U/L', step: '1', placeholder: '如 32' },
  { key: 'ast', group: 'biochem', short: 'AST', label: 'AST', fullLabel: '谷草转氨酶（AST）', unit: 'U/L', shortUnit: 'U/L', step: '1', placeholder: '如 28' },
  { key: 'tbil', group: 'biochem', short: 'TBil', label: 'TBil', fullLabel: '总胆红素（TBil）', unit: 'μmol/L', shortUnit: 'μmol/L', step: '0.1', placeholder: '如 10.5' },
  { key: 'cr', group: 'biochem', short: 'Cr', label: 'Cr', fullLabel: '血肌酐（Cr）', unit: 'μmol/L', shortUnit: 'μmol/L', step: '0.1', placeholder: '如 38.0' },
  { key: 'alb', group: 'biochem', short: 'Alb', label: 'Alb', fullLabel: '白蛋白（Alb）', unit: 'g/L', shortUnit: 'g/L', step: '0.1', placeholder: '如 38.5' },

  { key: 'k', group: 'electrolyte', short: 'K', label: 'K', fullLabel: '血钾（K⁺）', unit: 'mmol/L', shortUnit: 'mmol/L', step: '0.01', placeholder: '如 3.85' },
  { key: 'na', group: 'electrolyte', short: 'Na', label: 'Na', fullLabel: '血钠（Na⁺）', unit: 'mmol/L', shortUnit: 'mmol/L', step: '0.1', placeholder: '如 139' },
  { key: 'ca', group: 'electrolyte', short: 'Ca', label: 'Ca', fullLabel: '血钙（Ca²⁺）', unit: 'mmol/L', shortUnit: 'mmol/L', step: '0.01', placeholder: '如 2.24' },
  { key: 'mg', group: 'electrolyte', short: 'Mg', label: 'Mg', fullLabel: '血镁（Mg²⁺）', unit: 'mmol/L', shortUnit: 'mmol/L', step: '0.01', placeholder: '如 0.86' },

  { key: 'crp', group: 'inf_coag', short: 'CRP', label: 'CRP', fullLabel: 'C反应蛋白（CRP）', unit: 'mg/L', shortUnit: 'mg/L', step: '0.1', placeholder: '如 5.0' },
  { key: 'pct', group: 'inf_coag', short: 'PCT', label: 'PCT', fullLabel: '降钙素原（感染PCT）', unit: 'ng/mL', shortUnit: 'ng/mL', step: '0.01', placeholder: '如 0.15' },
  { key: 'fib', group: 'inf_coag', short: 'Fib', label: 'Fib', fullLabel: '纤维蛋白原（Fib）', unit: 'g/L', shortUnit: 'g/L', step: '0.01', placeholder: '如 2.15' },
  { key: 'dd', group: 'inf_coag', short: 'D-D', label: 'D-D', fullLabel: 'D-二聚体（D-D）', unit: 'mg/L', shortUnit: 'mg/L', step: '0.01', placeholder: '如 0.45' }
];

export const LAB_FIELD_BY_KEY = Object.fromEntries(LAB_FIELDS.map((f) => [f.key, f]));

export const CORE_LAB_KEYS = ['wbc', 'anc', 'hb', 'plt', 'alt', 'tbil', 'cr'];
export const EXTENDED_LAB_KEYS = ['ast', 'alb', 'k', 'na', 'ca', 'mg', 'crp', 'pct', 'fib', 'dd'];
export const ALL_STANDARD_LAB_KEYS = LAB_FIELDS.map((f) => f.key);

export const LAB_THRESHOLDS = {
  anc: { criticalMin: 0.5, warnMin: 1.0, label: 'ANC < 0.5（警示 < 1.0）' },
  plt: { criticalMin: 20, warnMin: 50, label: 'PLT < 20（警示 < 50）' },
  hb: { criticalMin: 60, warnMin: 80, label: 'Hb < 60（警示 < 80）' },
  alt: { criticalMax: 200, warnMax: 100, label: 'ALT > 200（警示 > 100）' },
  ast: { criticalMax: 200, warnMax: 100, label: 'AST > 200（警示 > 100）' },
  tbil: { criticalMax: 51, warnMax: 25, label: 'TBil > 51（警示 > 25）' },
  cr: { criticalMax: 88, warnMax: 60, label: 'Cr > 88（警示 > 60）' },
  alb: { criticalMin: 25, warnMin: 32, label: 'Alb < 25（警示 < 32）' },
  k: { criticalMin: 3.0, warnMin: 3.5, warnMax: 5.5, criticalMax: 6.0, label: 'K < 3.0 或 > 6.0' },
  na: { criticalMin: 125, warnMin: 133, warnMax: 148, criticalMax: 155, label: 'Na < 125 或 > 155' },
  ca: { criticalMin: 1.75, warnMin: 2.0, warnMax: 2.65, criticalMax: 2.85, label: 'Ca < 1.75 或 > 2.85' },
  mg: { criticalMin: 0.5, warnMin: 0.7, warnMax: 1.15, criticalMax: 1.5, label: 'Mg < 0.5' },
  crp: { criticalMax: 50, warnMax: 10, label: 'CRP > 50（警示 > 10）' },
  pct: { criticalMax: 2.0, warnMax: 0.5, label: 'PCT > 2.0（警示 > 0.5）' },
  fib: { criticalMin: 1.0, warnMin: 1.5, warnMax: 4.5, label: 'Fib < 1.0（门冬/凝血警戒）' },
  dd: { criticalMax: 5.0, warnMax: 0.55, label: 'D-D > 5.0（警示 > 0.55）' }
};

export function checkLabAbnormal(key, rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') {
    return { abnormal: false, level: null, arrow: '', reason: '' };
  }
  const val = Number(rawVal);
  if (!Number.isFinite(val)) {
    return { abnormal: false, level: null, arrow: '', reason: '' };
  }
  const rule = LAB_THRESHOLDS[key];
  if (!rule) return { abnormal: false, level: null, arrow: '', reason: '' };

  if (rule.criticalMin !== undefined && val < rule.criticalMin) {
    return { abnormal: true, level: 'critical', arrow: '↓', reason: `${key.toUpperCase()} < ${rule.criticalMin}` };
  }
  if (rule.criticalMax !== undefined && val > rule.criticalMax) {
    return { abnormal: true, level: 'critical', arrow: '↑', reason: `${key.toUpperCase()} > ${rule.criticalMax}` };
  }
  if (rule.warnMin !== undefined && val < rule.warnMin) {
    return { abnormal: true, level: 'warn', arrow: '↓', reason: `${key.toUpperCase()} < ${rule.warnMin}` };
  }
  if (rule.warnMax !== undefined && val > rule.warnMax) {
    return { abnormal: true, level: 'warn', arrow: '↑', reason: `${key.toUpperCase()} > ${rule.warnMax}` };
  }
  return { abnormal: false, level: null, arrow: '', reason: '' };
}

export function genId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36).slice(-5);
  return `${prefix}_${ts}${rand}`;
}

export function nowISO() {
  return new Date().toISOString();
}

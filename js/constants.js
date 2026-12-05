// 常量、v1/v2/v3→v4 迁移映射、表单快捷选项、鞘注剂量档位、并发症预设与化验阈值（v4.0）

export const DB_NAME = 'all-tracker';
export const DB_VERSION = 1;
export const PROTOCOL_VERSION = 4;
export const DNR_LIMIT_MG_M2 = 125;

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
  MFC: '流式 MRD (MFC)',
  NGS: 'Ig NGS MRD',
  PCR: '定量 PCR'
};

export const MRD_METHOD_SHORT = {
  MFC: '流式',
  NGS: 'Ig-NGS',
  PCR: 'PCR'
};

// v4.0 基本信息与诊断表单快捷选项兜底（优先使用 protocol.json 中的 formOptions）
export const DEFAULT_FORM_OPTIONS = {
  immunophenotype: ['Common B-ALL', 'Pre-B-ALL', 'Pro-B-ALL', 'Mature B-ALL', 'B-ALL (NOS)'],
  riskGroup: [
    { value: 'IR', label: '中危 (IR)' },
    { value: 'HR', label: '高危 (HR)' },
    { value: 'LR', label: '低危 (LR)' }
  ],
  cnsStatus: ['CNS1', 'CNS2', 'CNS3', 'TLP+ (损伤伴幼稚)', 'TLP- (损伤阴性)'],
  fusionGenes: ['阴性', 'ETV6-RUNX1', 'TCF3-PBX1', 'MLLr / KMT2A', 'Ph-like', 'MEF2D重排', 'ZNF384重排', 'DUX4重排', 'PAX5变异'],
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
  random: '随机分支',
  randomA: '随机 A组',
  randomB: '随机 B组',
  nonrandom: '非随机分支'
};

// 表 5.6.4 三联鞘注按月龄给药标准档位（CCCG-I/HR-B-ALL-2025 V1.2 第 27 页）
export const IT_DOSE_TIERS = [
  { index: 0, band: '<12月', minMonths: 0, maxMonthsExclusive: 12, mtx: '6 mg', arac: '15 mg', dex: '2.5 mg', ns: '6 ml', compact: 'MTX 6mg + Ara-C 15mg + DEX 2.5mg (NS 6ml)' },
  { index: 1, band: '12-36月', minMonths: 12, maxMonthsExclusive: 36, mtx: '9 mg', arac: '25 mg', dex: '2.5 mg', ns: '6 ml', compact: 'MTX 9mg + Ara-C 25mg + DEX 2.5mg (NS 6ml)' },
  { index: 2, band: '≥36月', minMonths: 36, maxMonthsExclusive: Infinity, mtx: '12.5 mg', arac: '35 mg', dex: '5 mg', ns: '10 ml', compact: 'MTX 12.5mg + Ara-C 35mg + DEX 5mg (NS 10ml)' }
];

// 三唑类抗真菌药名称匹配规则（docs/02 v3.0 第 3 节）
export const TRIAZOLE_DRUG_REGEX = /泊沙康唑|伏立康唑|伊曲康唑|氟康唑|艾沙康唑|三唑|posaconazole|voriconazole|itraconazole|fluconazole|isavuconazole/i;

// 10 类儿科血液常见并发症兜底预设模板（优先使用 protocol.json 中的 complicationTemplates）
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

export const LAB_FIELDS = [
  { key: 'wbc', label: 'WBC', fullLabel: '白细胞（WBC）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '0.01', placeholder: '如 3.50（可留空）' },
  { key: 'anc', label: 'ANC', fullLabel: '中性粒细胞（ANC）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '0.01', placeholder: '如 1.20（可留空）' },
  { key: 'hb', label: 'Hb', fullLabel: '血红蛋白（Hb）', unit: 'g/L', shortUnit: 'g/L', step: '1', placeholder: '如 105（可留空）' },
  { key: 'plt', label: 'PLT', fullLabel: '血小板（PLT）', unit: '×10⁹/L', shortUnit: '10⁹/L', step: '1', placeholder: '如 150（可留空）' },
  { key: 'alt', label: 'ALT', fullLabel: '谷丙转氨酶（ALT）', unit: 'U/L', shortUnit: 'U/L', step: '1', placeholder: '如 32（可留空）' },
  { key: 'ast', label: 'AST', fullLabel: '谷草转氨酶（AST）', unit: 'U/L', shortUnit: 'U/L', step: '1', placeholder: '如 28（可留空）' },
  { key: 'tbil', label: 'TBil', fullLabel: '总胆红素（TBil）', unit: 'μmol/L', shortUnit: 'μmol/L', step: '0.1', placeholder: '如 10.5（可留空）' },
  { key: 'cr', label: 'Cr', fullLabel: '血肌酐（Cr）', unit: 'μmol/L', shortUnit: 'μmol/L', step: '0.1', placeholder: '如 38.0（可留空）' }
];

export const LAB_THRESHOLDS = {
  anc: { criticalMin: 0.5, warnMin: 1.0, label: 'ANC < 0.5（警示 < 1.0）' },
  plt: { criticalMin: 20, warnMin: 50, label: 'PLT < 20（警示 < 50）' },
  hb: { criticalMin: 60, warnMin: 80, label: 'Hb < 60（警示 < 80）' },
  alt: { criticalMax: 200, warnMax: 100, label: 'ALT > 200（警示 > 100）' },
  ast: { criticalMax: 200, warnMax: 100, label: 'AST > 200（警示 > 100）' },
  tbil: { criticalMax: 51, warnMax: 25, label: 'TBil > 51（警示 > 25）' },
  cr: { criticalMax: 88, warnMax: 60, label: 'Cr > 88（警示 > 60）' }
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

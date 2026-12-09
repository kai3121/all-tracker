// 纯离线本地智能化验文本 / 医院截屏 OCR 解析器（满足 docs/02 §3 与 docs/03 L2）
// 同时兼容：
// 1) iPhone 实况文本 / 快捷指令从医院查房 APP 截屏提取的 6 列表格文本（含项目名/单位跨行折行、空单位列、异常箭头与参考区间）
// 2) 医生手输或语音听写的临床速记（如 "WBC 2.76 NEU 1.48 HGB 116 PLT 273 K 3.8 CRP 15 LDH 335"、"WBC2.76 血钾3.8"）

const HEADER_NOISE_RE = /^(?:项目名称|检验项目|缩写|英文缩写|结果|检测结果|单位|异常提示|提示|状态|参考范围|参考区间|参考值)$/i;

// 血常规红细胞/白细胞分类比例/血小板体积等无需导入的衍生形态指标（避免污染自定义项）
const SKIP_CBC_DERIVED_CODES = new Set([
  'HCT', 'MCV', 'MCH', 'MCHC', 'RDW', 'RDW-SD', 'RDW-CV',
  'MPV', 'PDW', 'PDW-SD', 'PDW-CV', 'P-LCR', 'PLCR',
  'RBC', 'LYM', 'MONO', 'EOS', 'BASO',
  'LYM%', 'NEU%', 'MONO%', 'EOS%', 'BASO%',
  'LYMPH%', 'NEUT%', 'EO%', 'BA%', 'IG', 'IG%', 'NRBC', 'NRBC%',
  'PT-R', 'PTR'
]);

const SKIP_CBC_DERIVED_CN_RE = /^(?:红细胞计数|红细胞比积测定|红细胞压积|平均红细胞体积|平均红细胞血红蛋白量|平均RBC血红蛋白浓度|平均红细胞血红蛋白浓度|红细胞分布宽度[-A-Z]*|平均血小板体积|血小板分布宽度[-A-Z]*|大型血小板比值|大血小板比率|淋巴细胞总数|单核细胞总数|嗜酸性粒细胞总数|嗜碱性粒细胞总数|.*百分数|.*百分比|.*比率|凝血酶原时间比率)$/i;

// 自动归入 customItems 的常见临床指标映射表
const CUSTOM_ITEM_SPECS = [
  { canonical: 'PT-INR', defaultUnit: '', patterns: [/^(?:PT[-_]?INR|INR|国际标准比率|国际标准化比值)$/i] },
  { canonical: 'PT%', defaultUnit: '%', patterns: [/^(?:PT%|凝血酶原活动度)$/i] },
  { canonical: 'PT', defaultUnit: 'sec.', patterns: [/^(?:PT|凝血酶原时间)$/i] },
  { canonical: 'APTT', defaultUnit: 'sec.', patterns: [/^(?:APTT|活化部分凝血活酶时间)$/i] },
  { canonical: 'TT', defaultUnit: 'sec.', patterns: [/^(?:TT|凝血酶时间)$/i] },
  { canonical: 'LDH', defaultUnit: 'U/L', patterns: [/^(?:LDH|乳酸脱氢酶)$/i] },
  { canonical: 'HBDH', defaultUnit: 'U/L', patterns: [/^(?:HBDH|[aα]-?羟丁酸脱氢酶)$/i] },
  { canonical: 'CK_MB', defaultUnit: 'U/L', patterns: [/^(?:CK[-_]?MB|心型肌酸激酶|肌酸激酶同工酶)$/i] },
  { canonical: 'CK', defaultUnit: 'U/L', patterns: [/^(?:CK|肌酸激酶)$/i] },
  { canonical: 'TG', defaultUnit: 'mmol/L', patterns: [/^(?:TG|甘油三酯)$/i] },
  { canonical: 'AMY', defaultUnit: 'U/L', patterns: [/^(?:AMY|血?淀粉酶)$/i] },
  { canonical: 'LIP', defaultUnit: 'U/L', patterns: [/^(?:LIP|LIPA|血?脂肪酶)$/i] },
  { canonical: 'DBIL', defaultUnit: 'μmol/L', patterns: [/^(?:DBIL|D-BIL|直接胆红素)$/i] },
  { canonical: 'GGT', defaultUnit: 'U/L', patterns: [/^(?:GGT|[γr]-?谷氨酰转移酶)$/i] },
  { canonical: 'BUN', defaultUnit: 'mmol/L', patterns: [/^(?:BUN|UREA|尿素|尿素氮)$/i] },
  { canonical: 'UA', defaultUnit: 'μmol/L', patterns: [/^(?:UA|尿酸)$/i] },
  { canonical: 'FER', defaultUnit: 'ng/mL', patterns: [/^(?:FER|FERR|铁蛋白|血清铁蛋白)$/i] },
  { canonical: 'GLU', defaultUnit: 'mmol/L', patterns: [/^(?:GLU|FBG|血糖|空腹血糖)$/i] }
];

// 17 项标准字段（不含需特殊防呆隔离的 PCT 与 ANC）
const STANDARD_TOKEN_MAP = [
  { key: 'wbc', patterns: [/^(?:WBC|白细胞计数|白细胞)$/i] },
  { key: 'hb', patterns: [/^(?:HGB|HB|血红蛋白测定|血红蛋白)$/i] },
  { key: 'plt', patterns: [/^(?:PLT|血小板计数|血小板)$/i] },
  { key: 'alt', patterns: [/^(?:ALT|GPT|谷丙转氨酶|丙氨酸氨基转移酶)$/i] },
  { key: 'ast', patterns: [/^(?:AST|GOT|谷草转氨酶|天冬氨酸氨基转移酶)$/i] },
  { key: 'tbil', patterns: [/^(?:TBIL|T-BIL|总胆红素)$/i] },
  { key: 'cr', patterns: [/^(?:CR|CREA|CRE|血?肌酐)$/i] },
  { key: 'alb', patterns: [/^(?:ALB|白蛋白|血清白蛋白)$/i] },
  { key: 'k', patterns: [/^(?:K\+?|血钾|钾|血清钾)$/i] },
  { key: 'na', patterns: [/^(?:NA\+?|血钠|钠|血清钠)$/i] },
  { key: 'ca', patterns: [/^(?:CA(?:2\+|\+\+)?|血钙|钙|血清钙)$/i] },
  { key: 'mg', patterns: [/^(?:MG(?:2\+|\+\+)?|血镁|镁|血清镁)$/i] },
  { key: 'crp', patterns: [/^(?:CRP|HS-?CRP|C-?反应蛋白|超敏CRP|超敏C反应蛋白)$/i] },
  { key: 'fib', patterns: [/^(?:FIB|FBG-C|纤维蛋白原)$/i] },
  { key: 'dd', patterns: [/^(?:D-?D|D-?DIMER|DDIMER|D-?二聚体)$/i] }
];

function extractReportDate(text) {
  const m = /(?:^|[^\d.])(20\d{2})\s*[-/.年]\s*(1[0-2]|0?[1-9])\s*[-/.月]\s*(3[01]|[12]\d|0?[1-9])(?!\d)\s*日?/.exec(text);
  if (!m) return null;
  const y = m[1];
  const mo = String(Number(m[2])).padStart(2, '0');
  const d = String(Number(m[3])).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/**
 * 预处理 OCR 文本：
 * 1. 清除水印（如 "元凯 DQK1"）与制表符
 * 2. 合并跨行折断的科学计数法单位（如 "×10~9/\nL"、"×10~12\n/L"）
 * 3. 合并跨行折断的中文项目名与连字符缩写（如 "嗜酸性粒细胞\n百分数"、"平均红细胞血红蛋\n白量"、"PDW-\nSD"）
 */
function normalizeOcrText(rawText) {
  let s = String(rawText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/元凯\s*DQK\d*/gi, ' ')
    .replace(/[×✕✖xX＊*]\s*10\s*[~～^ˆ]?\s*(9|12)\s*\/\s*\n\s*L/gi, '×10~$1/L')
    .replace(/[×✕✖xX＊*]\s*10\s*[~～^ˆ]?\s*(9|12)\s*\n\s*\/\s*L/gi, '×10~$1/L')
    .replace(/([A-Za-z]{2,6}-)\s*\n\s*([A-Za-z]{1,4})\b/g, '$1$2')
    .replace(/([\u4e00-\u9fa5]{2,}-)\s*\n\s*([A-Za-z]{2,4})\b/g, '$1$2')
    .replace(/([\u4e00-\u9fa5]{3,})\n\s*(百分数|百分比|白量|浓度|比率|测定|宽度|体积|计数)/g, '$1$2');

  // 将科学计数单位统一替换为无数字占位符，防止误把 10~9 当成检测结果数值
  s = s.replace(/[×✕✖xX＊*]?\s*10\s*[~～^ˆ]\s*9\s*\/\s*L/gi, 'UNIT_E9L');
  s = s.replace(/[×✕✖xX＊*]?\s*10\s*[~～^ˆ]\s*12\s*\/\s*L/gi, 'UNIT_E12L');
  return s;
}

function restoreUnitToken(u) {
  if (!u) return '';
  if (/^UNIT_E9L$/i.test(u)) return '×10⁹/L';
  if (/^UNIT_E12L$/i.test(u)) return '×10¹²/L';
  return u;
}

function isUnitToken(tok) {
  if (!tok) return false;
  return /^(?:UNIT_E9L|UNIT_E12L|g\/L|mg\/L|ng\/mL|ug\/L|μg\/L|pg\/mL|mL\/L|ml\/L|L\/L|fL|pg|%|U\/L|IU\/L|mmol\/L|umol\/L|μmol\/L|sec\.?|秒|s)$/i.test(tok);
}

function isFlagToken(tok) {
  if (!tok) return false;
  return /^(?:↑|↓|⬆|⬇|H|L|N|正常|偏高|偏低|\+|-)$/i.test(tok);
}

function normalizeFlag(tok) {
  if (!tok) return '';
  if (/^(?:↑|⬆|H|偏高)$/i.test(tok)) return '↑';
  if (/^(?:↓|⬇|L|偏低)$/i.test(tok)) return '↓';
  return '';
}

function isHyphenRangeToken(tok) {
  if (!tok) return false;
  return /^\d+(?:\.\d+)?\s*[-~～—]\s*\d+(?:\.\d+)?$/.test(tok);
}

function isRefRangeToken(tok) {
  if (!tok) return false;
  return isHyphenRangeToken(tok) || /^[<>≤≥]\s*\d+(?:\.\d+)?$/.test(tok);
}

function parseNumericToken(tok) {
  if (!tok || isHyphenRangeToken(tok)) return null;
  const rawStr = String(tok).trim();
  const hasIneq = /^[<>≤≥]/.test(rawStr);
  const cleaned = rawStr.replace(/^[<>≤≥]\s*/, '').replace(/[↑↓⬆⬇]+$/, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n)
    ? {
        num: n,
        raw: hasIneq ? `${rawStr[0]}${cleaned}` : cleaned,
        trailingArrow: /[↑⬆]$/.test(rawStr) ? '↑' : (/[↓⬇]$/.test(rawStr) ? '↓' : '')
      }
    : null;
}

/**
 * 判断某个词元属于哪类检验指标
 */
function classifyLabelToken(rawTok) {
  if (!rawTok) return null;
  const tok = String(rawTok).trim().replace(/^[,;，；、:：=]+|[,;，；、:：=]+$/g, '');
  if (!tok || HEADER_NOISE_RE.test(tok)) return { kind: 'noise' };

  const upper = tok.toUpperCase();

  // 1. 优先拦截百分比/衍生形态学指标（绝不可让 NEU% 落入 ANC！）
  if (SKIP_CBC_DERIVED_CODES.has(upper) || SKIP_CBC_DERIVED_CN_RE.test(tok)) {
    return { kind: 'skip_cbc', code: upper };
  }

  // 2. P0 安全规则：明确识别血小板比积/压积中文名
  if (/^(?:血小板比积测定|血小板比积|血小板压积测定|血小板压积)$/i.test(tok)) {
    return { kind: 'plateletcrit_cn', label: tok };
  }

  // 3. 明确识别降钙素原中文名
  if (/^(?:降钙素原|降钙素原测定|血清降钙素原)$/i.test(tok)) {
    return { kind: 'procalcitonin_cn', label: tok };
  }

  // 4. 独立 PCT 缩写（需结合上下文与单位二次判定是血小板比积还是降钙素原！）
  if (upper === 'PCT') {
    return { kind: 'pct_ambiguous', label: tok };
  }

  // 5. ANC / NEU（严格排除任何带 % 或 百分/比例 的词元）
  if (
    /^(?:ANC|NEU|NEUT|NEUT#|NEU#|中性粒细胞总数|中性粒细胞绝对值|中性粒细胞计数|中性粒)$/i.test(tok) &&
    !tok.includes('%') &&
    !/百分|比例|比率/.test(tok)
  ) {
    return { kind: 'standard', key: 'anc' };
  }

  // 6. 其余 15 项标准字段（兼容末尾带"测定"的中文全称，如"总胆红素测定"、"天门冬氨酸氨基转移酶测定"）
  const baseCn = tok.replace(/测定$/, '').replace(/^天门冬氨酸/, '天冬氨酸');
  for (const spec of STANDARD_TOKEN_MAP) {
    if (spec.patterns.some((re) => re.test(tok) || (baseCn !== tok && re.test(baseCn)))) {
      return { kind: 'standard', key: spec.key };
    }
  }

  // 7. 自动收入 customItems 的常用指标（注意 PT% 在 PT 之前匹配）
  for (const cspec of CUSTOM_ITEM_SPECS) {
    if (cspec.patterns.some((re) => re.test(tok) || (baseCn !== tok && re.test(baseCn)))) {
      return { kind: 'custom', canonical: cspec.canonical, defaultUnit: cspec.defaultUnit };
    }
  }

  return null;
}

/**
 * 将自由手输连写（如 "WBC2.76"、"血钾3.85"、"D-D:0.6"、"PT-INR=1.14"）拆解为独立词元序列
 */
function tokenizeNormalizedText(normText) {
  // 先保护带连字符的专有词（PT-INR, PT-R, D-D, D-Dimer, CK-MB, RDW-SD, RDW-CV, PDW-SD, P-LCR, HS-CRP, a-羟丁酸脱氢酶）及参考区间（9.8-12.1）
  const lines = normText.split('\n');
  const tokens = [];

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;

    // 分离冒号、等号、逗号、分号（保留小数点与参考范围短横线）
    line = line
      .replace(/[：:=，,;；|｜\t]+/g, ' ')
      // 拆分中文/英文指标名与紧邻数值（避免拆开 K2+ / Ca2+ / ×10 / D-D / PT-INR / CK_MB / UNIT_E9L）
      .replace(/([\u4e00-\u9fa5])(\d+(?:\.\d+)?)/g, '$1 $2')
      .replace(/\b(WBC|ANC|NEU|NEUT|HGB|HB|PLT|ALT|AST|TBIL|CR|CREA|ALB|CRP|PCT|FIB|DD|PT|APTT|TT|LDH|HBDH|CK_MB|CK|TG|AMY|LIP|DBIL|GGT|BUN|UA|FER|GLU)(\d+(?:\.\d+)?)/gi, '$1 $2')
      .replace(/\b([K]|Na|Ca|Mg)(\d+(?:\.\d+)?)\b/gi, '$1 $2');

    for (const part of line.split(/\s+/)) {
      if (part) tokens.push(part);
    }
  }
  return tokens;
}

/**
 * 解析化验文本（医院截屏实况文本 OCR 或医生手输临床速记）
 */
export function parseLabText(rawText) {
  const result = {
    date: null,
    fields: {},
    customItems: [],
    warnings: [],
    unmatchedCount: 0
  };

  if (!rawText || !String(rawText).trim()) {
    return result;
  }

  result.date = extractReportDate(rawText);
  const normText = normalizeOcrText(rawText);
  const tokens = tokenizeNormalizedText(normText);

  const customByCode = new Map();
  let warnedPlateletcrit = false;
  let lastContextTag = null; // 'plateletcrit_cn' | 'procalcitonin_cn' | 'plt_cbc' | null

  const skipPostMeta = (startIdx) => {
    let cur = startIdx;
    for (let step = 0; step < 3 && cur < tokens.length; step++) {
      if (isUnitToken(tokens[cur]) || isFlagToken(tokens[cur]) || isRefRangeToken(tokens[cur])) {
        cur += 1;
      } else {
        break;
      }
    }
    return cur;
  };

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    const cls = classifyLabelToken(tok);

    if (!cls) {
      i += 1;
      continue;
    }

    if (cls.kind === 'noise') {
      i += 1;
      continue;
    }

    // 血小板比积中文标签：若紧随其后是缩写 "PCT"，合并为一个血小板比积条目并吞掉后续数值以防误读
    if (cls.kind === 'plateletcrit_cn') {
      lastContextTag = 'plateletcrit_cn';
      if (i + 1 < tokens.length && tokens[i + 1].toUpperCase() === 'PCT') {
        i += 2;
      } else {
        i += 1;
      }
      if (i < tokens.length && parseNumericToken(tokens[i])) {
        i = skipPostMeta(i + 1);
      }
      if (!warnedPlateletcrit) {
        result.warnings.push('已自动忽略血常规「血小板比积测定 PCT (mL/L)」，避免误导入为感染指标降钙素原');
        warnedPlateletcrit = true;
      }
      continue;
    }

    if (cls.kind === 'procalcitonin_cn') {
      lastContextTag = 'procalcitonin_cn';
      if (i + 1 < tokens.length && tokens[i + 1].toUpperCase() === 'PCT') {
        i += 1; // 让下一步处理 PCT 并在 procalcitonin_cn 上下文下安全采纳
      } else {
        // 直接跟数值（如 "降钙素原 0.45"）
        const numInfo = i + 1 < tokens.length ? parseNumericToken(tokens[i + 1]) : null;
        if (numInfo) {
          result.fields.pct = numInfo.num;
          i = skipPostMeta(i + 2);
          lastContextTag = null;
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (cls.kind === 'skip_cbc') {
      i += 1;
      // 若中文名后面紧跟英文缩写（如 "红细胞比积测定 HCT 0.334"），连同缩写及数值行一并跳过
      if (i < tokens.length) {
        const nextCls = classifyLabelToken(tokens[i]);
        if (nextCls && nextCls.kind === 'skip_cbc') i += 1;
      }
      if (i < tokens.length && parseNumericToken(tokens[i])) {
        i = skipPostMeta(i + 1);
      }
      continue;
    }

    // 若当前是中文名且下一个词元是同一指标的英文缩写（如 "白细胞计数 WBC 2.76"、"凝血酶原时间 PT 13.3"），推进到缩写词元统一取数
    let activeCls = cls;
    if (i + 1 < tokens.length) {
      const nextCls = classifyLabelToken(tokens[i + 1]);
      if (
        nextCls &&
        ((activeCls.kind === 'standard' && nextCls.kind === 'standard' && activeCls.key === nextCls.key) ||
          (activeCls.kind === 'custom' && nextCls.kind === 'custom' && activeCls.canonical === nextCls.canonical))
      ) {
        i += 1;
        activeCls = nextCls;
      }
    }

    // 读取紧随其后的数值、可选单位、可选异常箭头、可选参考范围
    const numInfo = i + 1 < tokens.length ? parseNumericToken(tokens[i + 1]) : null;
    if (!numInfo) {
      i += 1;
      continue;
    }

    let cursor = i + 2;
    let unitRaw = '';
    let flagStr = numInfo.trailingArrow || '';
    let seenRef = false;

    // 兼容两种常见医院列序：(结果→单位→异常提示→参考区间) 与 (结果→标志→参考区间→单位)
    for (let step = 0; step < 4 && cursor < tokens.length; step++) {
      const cand = tokens[cursor];
      if (!unitRaw && isUnitToken(cand)) {
        unitRaw = restoreUnitToken(cand);
        cursor += 1;
        continue;
      }
      if (!flagStr && isFlagToken(cand)) {
        const f = normalizeFlag(cand);
        if (f) flagStr = f;
        cursor += 1;
        continue;
      }
      if (!seenRef && isRefRangeToken(cand)) {
        seenRef = true;
        cursor += 1;
        continue;
      }
      // D-Dimer 常见复合单位 "mg/L FEU" 或 "μg/mL FEU"
      if (unitRaw && /^FEU|DDU$/i.test(cand)) {
        unitRaw = `${unitRaw} ${cand.toUpperCase()}`;
        cursor += 1;
        continue;
      }
      break;
    }

    // 处理独立 PCT 的安全隔离判定（P0 安全规则）
    if (activeCls.kind === 'pct_ambiguous') {
      const nextAfter = cursor < tokens.length ? tokens[cursor].toUpperCase() : '';
      const isPlateletcritUnit = /^(?:mL\/L|ml\/L|%|L\/L)$/i.test(unitRaw);
      const isCbcNeighbor = lastContextTag === 'plateletcrit_cn' || (
        lastContextTag === 'plt_cbc' &&
        !/^(?:ng\/mL|ug\/L|μg\/L)$/i.test(unitRaw) &&
        (isPlateletcritUnit || /^(?:MPV|PDW|PDW-SD|平均血小板体积|血小板分布宽度)$/i.test(nextAfter))
      );

      if (isPlateletcritUnit || isCbcNeighbor) {
        if (!warnedPlateletcrit) {
          result.warnings.push('已自动忽略血常规「血小板比积测定 PCT (mL/L)」，避免误导入为感染指标降钙素原');
          warnedPlateletcrit = true;
        }
        lastContextTag = null;
        i = cursor;
        continue;
      }
      result.fields.pct = numInfo.num;
      lastContextTag = null;
      i = cursor;
      continue;
    }

    // ANC 二次防呆：若单位意外为 %，绝不写入 anc！
    if (activeCls.kind === 'standard' && activeCls.key === 'anc' && unitRaw === '%') {
      i = cursor;
      continue;
    }

    if (activeCls.kind === 'standard') {
      result.fields[activeCls.key] = numInfo.num;
      lastContextTag = activeCls.key === 'plt' ? 'plt_cbc' : null;
    } else if (activeCls.kind === 'custom') {
      customByCode.set(activeCls.canonical, {
        name: activeCls.canonical,
        value: numInfo.raw,
        unit: unitRaw || activeCls.defaultUnit || '',
        flag: flagStr,
        selected: true
      });
      lastContextTag = null;
    }

    i = cursor;
  }

  result.customItems = [...customByCode.values()];
  return result;
}

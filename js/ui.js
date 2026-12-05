// 通用 iOS 风格 UI 工具：HTML 转义、剪贴板复制、底部面板、确认弹窗、轻提示、纯原生 SVG 血象折线图与 MRD 转阴趋势条
import { MRD_METHOD_SHORT } from './constants.js';

export function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function showToast(message, duration = 2200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, duration);
}

export async function copyTextToClipboard(text) {
  const content = String(text || '');
  if (!content) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch (_) {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = content;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, content.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch (_) {
    return false;
  }
}

export function closeOverlay() {
  const root = document.getElementById('overlay-root');
  if (root) root.innerHTML = '';
}

/**
 * 打开底部面板 Bottom Sheet
 */
export function openSheet({ title, bodyHTML, rightActionText = '', onRightAction = null, onMount = null }) {
  const root = document.getElementById('overlay-root');
  if (!root) return;

  root.innerHTML = `
    <div class="overlay-backdrop" id="sheet-backdrop">
      <div class="bottom-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <button type="button" class="nav-btn" id="sheet-cancel-btn">关闭</button>
          <div class="sheet-title">${esc(title)}</div>
          ${rightActionText
            ? `<button type="button" class="nav-btn" id="sheet-right-btn" style="font-weight:650">${esc(rightActionText)}</button>`
            : `<span style="min-width:40px"></span>`
          }
        </div>
        <div class="sheet-body" id="sheet-body-container">
          ${bodyHTML}
        </div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById('sheet-backdrop');
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeOverlay();
  });
  document.getElementById('sheet-cancel-btn')?.addEventListener('click', closeOverlay);

  if (rightActionText && onRightAction) {
    document.getElementById('sheet-right-btn')?.addEventListener('click', () => {
      onRightAction(document.getElementById('sheet-body-container'));
    });
  }

  if (onMount) {
    onMount(document.getElementById('sheet-body-container'));
  }
}

/**
 * iOS 风格确认对话框（支持危险操作二次确认）
 */
export function confirmDialog({
  title,
  message,
  confirmText = '确定',
  cancelText = '取消',
  danger = false
}) {
  return new Promise((resolve) => {
    const root = document.getElementById('overlay-root');
    if (!root) {
      resolve(false);
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'overlay-backdrop center-dialog';
    wrapper.innerHTML = `
      <div class="dialog-box" role="alertdialog" aria-modal="true">
        <div class="dialog-content">
          <div class="dialog-title">${esc(title)}</div>
          <div class="dialog-msg">${esc(message)}</div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="dialog-btn" data-act="cancel">${esc(cancelText)}</button>
          <button type="button" class="dialog-btn ${danger ? 'danger' : ''}" data-act="confirm">${esc(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = (val) => {
      wrapper.remove();
      resolve(val);
    };

    wrapper.addEventListener('click', (e) => {
      if (e.target === wrapper) cleanup(false);
    });
    wrapper.querySelector('[data-act="cancel"]').addEventListener('click', () => cleanup(false));
    wrapper.querySelector('[data-act="confirm"]').addEventListener('click', () => cleanup(true));

    root.appendChild(wrapper);
  });
}

function buildSingleMetricSparkSvg({ points, threshold, unitLabel, title, lineColor, decimals = 2 }) {
  if (!points || points.length === 0) {
    return `
      <div class="svg-spark-panel">
        <div class="svg-spark-hdr">
          <span class="svg-spark-title">${esc(title)}</span>
          <span class="svg-spark-sub">${esc(unitLabel)}</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-tertiary);padding:14px 4px;text-align:center">暂无数据</div>
      </div>
    `;
  }

  const W = 166;
  const H = 92;
  const padL = 16;
  const padR = 14;
  const padT = 18;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = points.map((p) => p.val);
  const rawMax = Math.max(...vals, threshold * 2.2);
  const yMax = rawMax > 0 ? rawMax * 1.12 : 1;
  const yMin = 0;

  const xAt = (i) => (points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);
  const yAt = (v) => padT + plotH - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * plotH;

  const thY = Number(yAt(threshold).toFixed(1));
  const polyPts = points.map((pt, i) => `${xAt(i).toFixed(1)},${yAt(pt.val).toFixed(1)}`).join(' ');
  const latest = points[points.length - 1];
  const latestDanger = latest.val < threshold;

  const circlesAndLabels = points.map((pt, i) => {
    const cx = xAt(i).toFixed(1);
    const cy = yAt(pt.val).toFixed(1);
    const isLow = pt.val < threshold;
    const valStr = decimals === 0 ? String(Math.round(pt.val)) : String(Number(pt.val.toFixed(decimals)));
    const showVal = points.length <= 5 || i === 0 || i === points.length - 1 || isLow;
    const showDate = points.length <= 4 || i === 0 || i === points.length - 1 || i === Math.floor(points.length / 2);
    return `
      <circle cx="${cx}" cy="${cy}" r="${isLow ? '3.5' : '2.8'}" fill="${isLow ? 'var(--red)' : lineColor}" />
      ${showVal ? `<text x="${cx}" y="${Math.max(10, Number(cy) - 5.5).toFixed(1)}" text-anchor="middle" font-size="8.8" font-weight="${isLow ? '700' : '600'}" fill="${isLow ? 'var(--red)' : 'var(--text-primary)'}">${esc(valStr)}</text>` : ''}
      ${showDate ? `<text x="${cx}" y="${H - 4}" text-anchor="middle" font-size="8.2" fill="var(--text-tertiary)">${esc(pt.date.slice(5))}</text>` : ''}
    `;
  }).join('');

  return `
    <div class="svg-spark-panel">
      <div class="svg-spark-hdr">
        <span class="svg-spark-title">${esc(title)}</span>
        <span class="svg-spark-latest ${latestDanger ? 'is-danger' : ''}">
          ${decimals === 0 ? Math.round(latest.val) : Number(latest.val.toFixed(decimals))}
        </span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" class="svg-spark-canvas" role="img" aria-label="${esc(title)}趋势图">
        <line x1="${padL - 4}" y1="${thY}" x2="${W - padR + 4}" y2="${thY}" stroke="var(--red)" stroke-width="1" stroke-dasharray="3,2.5" opacity="0.78" />
        <text x="${W - padR + 3}" y="${Math.max(10, thY - 2)}" text-anchor="end" font-size="7.8" font-weight="700" fill="var(--red)">警戒 ${threshold}</text>
        ${points.length >= 2 ? `<polyline fill="none" stroke="${lineColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${polyPts}" />` : ''}
        ${circlesAndLabels}
      </svg>
    </div>
  `;
}

/**
 * 渲染纯原生内联 SVG 血象趋势图（ANC 0.5 红虚线 + PLT 20 红虚线，满足 T3）
 */
export function renderAncPltTrendSvgHTML(labs = [], options = {}) {
  const { maxPoints = 7 } = options;
  const chronological = [...(labs || [])]
    .filter((l) => l && l.date && (l.anc != null || l.plt != null))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .slice(-maxPoints);

  if (chronological.length === 0) return '';

  const ancPts = chronological
    .filter((l) => l.anc !== null && l.anc !== undefined && Number.isFinite(Number(l.anc)))
    .map((l) => ({ date: l.date, val: Number(l.anc) }));

  const pltPts = chronological
    .filter((l) => l.plt !== null && l.plt !== undefined && Number.isFinite(Number(l.plt)))
    .map((l) => ({ date: l.date, val: Number(l.plt) }));

  if (ancPts.length === 0 && pltPts.length === 0) return '';

  return `
    <div class="svg-trend-grid" aria-label="ANC与PLT迷你折线趋势图">
      ${buildSingleMetricSparkSvg({
        points: ancPts,
        threshold: 0.5,
        unitLabel: '×10⁹/L',
        title: 'ANC 中性粒',
        lineColor: 'var(--accent)',
        decimals: 2
      })}
      ${buildSingleMetricSparkSvg({
        points: pltPts,
        threshold: 20,
        unitLabel: '×10⁹/L',
        title: 'PLT 血小板',
        lineColor: 'var(--green)',
        decimals: 0
      })}
    </div>
  `;
}

/**
 * 渲染 MRD 转阴趋势条（D19 → D46 → 巩固中 → D124 / 实测时点，满足 T3）
 */
export function renderMrdTrendStripHTML(mrdList = [], protocol = null) {
  if (!Array.isArray(mrdList) || mrdList.length === 0) {
    return `<div style="font-size:12px;color:var(--text-tertiary);margin-bottom:6px">录入 D19 / D46 / D124 等节点 MRD 后将自动生成全程转阴趋势条</div>`;
  }

  const labelForTp = (tp) => {
    if (!tp) return 'MRD';
    if (/d19/i.test(tp)) return 'D19';
    if (/d46/i.test(tp)) return 'D46';
    if (/d60/i.test(tp)) return 'D60';
    if (/d74/i.test(tp)) return 'D74';
    if (/d124/i.test(tp)) return 'D124';
    for (const st of protocol?.stages || []) {
      for (const ev of st.evaluations || []) {
        if (ev.id === tp) return ev.name.replace(/（.*?）/g, '').slice(0, 8);
      }
    }
    return String(tp).slice(0, 8);
  };

  const sorted = [...mrdList].sort((a, b) => {
    const cmp = String(a.date || '').localeCompare(String(b.date || ''));
    if (cmp !== 0) return cmp;
    return String(a.method || '').localeCompare(String(b.method || ''));
  });

  // 同一日期同一时点合并展示（如 D19 同时有 MFC <0.01% 与 NGS <0.0001%）
  const groups = [];
  for (const m of sorted) {
    const key = `${m.date}__${m.timepoint || ''}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(m);
    } else {
      groups.push({
        key,
        date: m.date || '',
        tpLabel: labelForTp(m.timepoint),
        items: [m]
      });
    }
  }

  const nodesHTML = groups.map((g, idx) => {
    let worstState = 'neg';
    for (const it of g.items) {
      const valStr = String(it.value || '').trim();
      const isBelow = it.belowLimit === true || valStr.startsWith('<') || valStr === '阴性' || valStr === '0%';
      const num = typeof it.numericPct === 'number' ? it.numericPct : parseFloat(valStr.replace(/^</, ''));
      if (!isBelow) {
        if (Number.isFinite(num) && num >= 1) worstState = 'high';
        else if (Number.isFinite(num) && num >= 0.01 && worstState !== 'high') worstState = 'pos';
        else if (Number.isFinite(num) && num > 0 && worstState === 'neg') worstState = 'trace';
      }
    }

    const lines = g.items.map((it) => {
      const mShort = MRD_METHOD_SHORT[it.method] || it.method || '流式';
      return `<div class="mrd-node-val"><span>${esc(mShort)}</span> <strong>${esc(it.value)}</strong></div>`;
    }).join('');

    const stateCls = worstState === 'high'
      ? 'is-high'
      : (worstState === 'pos' ? 'is-pos' : (worstState === 'trace' ? 'is-trace' : 'is-neg'));
    const stateTag = worstState === 'neg' ? '✓ 阴性' : (worstState === 'high' ? '≥1%' : '阳性');

    return `
      ${idx > 0 ? '<div class="mrd-trend-arrow">→</div>' : ''}
      <div class="mrd-trend-node ${stateCls}">
        <div class="mrd-node-top">
          <span class="mrd-node-tp">${esc(g.tpLabel)}</span>
          <span class="mrd-node-badge">${esc(stateTag)}</span>
        </div>
        ${lines}
        <div class="mrd-node-date nowrap-date">${esc(g.date.slice(5))}</div>
      </div>
    `;
  }).join('');

  return `
    <div class="mrd-trend-strip" role="region" aria-label="MRD转阴趋势条">
      ${nodesHTML}
    </div>
  `;
}

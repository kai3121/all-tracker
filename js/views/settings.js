// 设置页：14天备份提醒、按当前激活方案分桶编辑阶段标准时长与评估点（保留 subCycleId）、三方案演示数据、清空数据、v1–v5 JSON 完整校验原子恢复
import { EVAL_TYPES, LANE_LABELS, genId } from '../constants.js';
import { todayStr, validateBackupPayload } from '../derive.js';
import { esc, openSheet, closeOverlay, confirmDialog, showToast } from '../ui.js';

function getActiveProtocolStageOverrides(ctx) {
  const pid = ctx.protocol?.id;
  if (ctx.protocolOverrides?.byProtocol && pid) {
    return ctx.protocolOverrides.byProtocol[pid]?.stages || {};
  }
  return ctx.protocolOverrides?.stages || {};
}

function openEditStageProtocolModal(stage, ctx) {
  let draftEvals = (stage.evaluations || []).map((ev) => ({ ...ev }));
  const stageOverrides = getActiveProtocolStageOverrides(ctx);
  const hasStageOverride = Boolean(stageOverrides && stageOverrides[stage.id]);

  const renderModalContent = (container) => {
    const evalRowsHTML = draftEvals.length === 0
      ? `<div style="font-size:12.5px;color:var(--text-tertiary);padding:6px 0">当前无评估点，点击下方按钮添加</div>`
      : draftEvals.map((ev, idx) => `
          <div style="background:var(--bg-grouped);border-radius:9px;padding:8px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span style="font-size:12px;font-weight:650;color:var(--text-secondary)">
                评估点 #${idx + 1}${ev.subCycleId ? ` · <span class="badge badge-outpatient">${esc(ev.subCycleId)}</span>` : ''} ${ev.placeholder ? '<span class="badge badge-placeholder">待确认</span>' : ''}
              </span>
              <button type="button" style="color:var(--red);font-size:12px;font-weight:600" data-rm-ev="${idx}">删除</button>
            </div>
            <div class="form-group" style="margin-bottom:6px">
              <input class="form-input" type="text" data-ev-name="${idx}" placeholder="评估名称，如 D19 MRD" value="${esc(ev.name || '')}">
            </div>
            <div class="form-row-2">
              <div>
                <input class="form-input" type="number" min="0" step="1" inputmode="numeric" data-ev-day="${idx}" placeholder="第几天 (D0=首次前)" value="${esc(ev.dayOffset ?? 1)}">
              </div>
              <div>
                <select class="form-select" data-ev-type="${idx}">
                  ${Object.entries(EVAL_TYPES).map(([k, label]) => `<option value="${k}" ${ev.type === k ? 'selected' : ''}>${esc(label)} (${k})</option>`).join('')}
                </select>
              </div>
            </div>
          </div>
        `).join('');

    container.innerHTML = `
      <div id="st-err" class="form-error" style="display:none"></div>
      <div class="form-group">
        <label class="form-label">阶段名称（${esc(ctx.protocol?.shortName || '')} · 固定不可改）</label>
        <div style="padding:9px 11px;background:var(--bg-grouped);border-radius:9px;font-weight:650">${esc(stage.name)} <span style="font-weight:400;font-size:12px;color:var(--text-secondary)">(${esc(stage.id)})</span></div>
      </div>
      <div class="form-group">
        <label class="form-label">标准时长（天）<span class="req">*</span></label>
        <input id="st-dur" class="form-input" type="number" min="1" max="1000" step="1" inputmode="numeric" value="${esc(stage.durationDays)}">
      </div>
      <div class="sub-header">
        <span>阶段内评估点（${draftEvals.length}）</span>
        <button type="button" class="btn btn-soft btn-xs" id="st-add-ev-btn">+ 添加评估点</button>
      </div>
      <div id="st-evals-box">${evalRowsHTML}</div>
      <button type="button" class="btn btn-primary" id="st-save-btn" style="width:100%;margin-top:8px">保存并确认为正式参数</button>
      ${hasStageOverride ? `
        <button type="button" class="btn btn-secondary" id="st-reset-single-btn" style="width:100%;margin-top:8px">恢复本阶段默认参数</button>
      ` : ''}
    `;

    const syncInputsToDraft = () => {
      container.querySelectorAll('[data-ev-name]').forEach((inp) => {
        const i = Number(inp.getAttribute('data-ev-name'));
        if (draftEvals[i]) draftEvals[i].name = inp.value.trim();
      });
      container.querySelectorAll('[data-ev-day]').forEach((inp) => {
        const i = Number(inp.getAttribute('data-ev-day'));
        if (draftEvals[i]) draftEvals[i].dayOffset = Number(inp.value);
      });
      container.querySelectorAll('[data-ev-type]').forEach((sel) => {
        const i = Number(sel.getAttribute('data-ev-type'));
        if (draftEvals[i]) draftEvals[i].type = sel.value;
      });
    };

    container.querySelector('#st-add-ev-btn')?.addEventListener('click', () => {
      syncInputsToDraft();
      const curDur = Number(container.querySelector('#st-dur')?.value) || stage.durationDays;
      stage.durationDays = curDur;
      draftEvals.push({
        id: genId(`${stage.id}_ev`),
        name: '',
        dayOffset: Math.min(15, curDur),
        type: 'MRD',
        subCycleId: null,
        placeholder: false
      });
      renderModalContent(container);
    });

    container.querySelectorAll('[data-rm-ev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncInputsToDraft();
        const curDur = Number(container.querySelector('#st-dur')?.value) || stage.durationDays;
        stage.durationDays = curDur;
        draftEvals.splice(Number(btn.getAttribute('data-rm-ev')), 1);
        renderModalContent(container);
      });
    });

    container.querySelector('#st-save-btn')?.addEventListener('click', async () => {
      syncInputsToDraft();
      const errBox = container.querySelector('#st-err');
      const dur = Number(container.querySelector('#st-dur').value);
      if (!Number.isInteger(dur) || dur < 1) {
        errBox.textContent = '标准时长必须为大于等于 1 的正整数';
        errBox.style.display = 'block';
        return;
      }
      for (let i = 0; i < draftEvals.length; i++) {
        const ev = draftEvals[i];
        if (!ev.name) {
          errBox.textContent = `请填写评估点 #${i + 1} 的名称`;
          errBox.style.display = 'block';
          return;
        }
        if (!Number.isInteger(ev.dayOffset) || ev.dayOffset < 0 || ev.dayOffset > dur) {
          errBox.textContent = `评估点「${ev.name}」的天数需在 0（首次输注前 D0）至 ${dur} 天之间`;
          errBox.style.display = 'block';
          return;
        }
      }

      const cleanedEvals = draftEvals
        .map((ev) => ({
          id: ev.id || genId(`${stage.id}_ev`),
          name: ev.name,
          dayOffset: ev.dayOffset,
          type: ev.type || 'OTHER',
          subCycleId: ev.subCycleId || null,
          placeholder: false
        }))
        .sort((a, b) => a.dayOffset - b.dayOffset);

      if (await ctx.saveStageOverride(stage.id, {
        durationDays: dur,
        placeholder: false,
        evaluations: cleanedEvals
      }, ctx.protocol.id)) {
        closeOverlay();
        showToast(`已保存「${stage.name}」参数`);
      }
    });

    container.querySelector('#st-reset-single-btn')?.addEventListener('click', async () => {
      if (await ctx.resetSingleStageOverride(stage.id, ctx.protocol.id)) {
        closeOverlay();
        showToast(`已恢复「${stage.name}」默认参数`);
      }
    });
  };

  openSheet({
    title: '编辑阶段参数',
    bodyHTML: '<div id="st-modal-inner"></div>',
    onMount: (c) => renderModalContent(c.querySelector('#st-modal-inner'))
  });
}

async function performExportJson(ctx) {
  const payload = await ctx.buildBackupPayload();
  const jsonStr = JSON.stringify(payload, null, 2);
  const filename = `all-tracker-backup-${todayStr()}.json`;
  const fileBlob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });

  if (typeof navigator.canShare === 'function' && typeof File === 'function') {
    try {
      const shareFile = new File([fileBlob], filename, { type: 'application/json' });
      if (navigator.canShare({ files: [shareFile] })) {
        await navigator.share({
          title: 'ALL追踪数据备份',
          files: [shareFile]
        });
        await ctx.markBackupExported();
        showToast('备份已分享并更新备份时间');
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(fileBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  await ctx.markBackupExported();
  showToast('备份 JSON 已导出');
}

export function renderSettingsView(container, ctx) {
  const { protocol, derivedPatients, theme, backupStatus } = ctx;
  const stageOverrides = getActiveProtocolStageOverrides(ctx);
  const hasPlaceholder = protocol.stages.some(
    (s) => s.placeholder || (s.evaluations || []).some((e) => e.placeholder)
  );

  const backupAlertHTML = backupStatus?.needReminder ? `
    <div class="backup-alert-banner">
      <div>
        <div style="font-weight:700;font-size:13.5px;color:var(--red)">
          ${backupStatus.neverBackedUp
            ? '尚未导出过本地数据备份'
            : `已超过 ${backupStatus.daysSince} 天未导出备份（上次：${esc(backupStatus.lastDate)}）`
          }
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">
          所有患者数据仅保存在本机浏览器中，建议定期导出 JSON 存至手机“文件”或 iCloud 以防丢失。
        </div>
      </div>
      <button type="button" class="btn btn-primary btn-xs" id="set-banner-backup-btn" style="flex-shrink:0">立即备份</button>
    </div>
  ` : (backupStatus?.lastDate ? `
    <div style="font-size:12px;color:var(--green);background:var(--green-soft);padding:8px 12px;border-radius:10px;margin-bottom:10px">
      ✓ 最近一次 JSON 备份日期：<strong>${esc(backupStatus.lastDate)}</strong>
    </div>
  ` : '');

  container.innerHTML = `
    ${backupAlertHTML}

    <div class="group-title">界面外观</div>
    <div class="group-card" style="padding:10px 12px">
      <div class="segmented-control" style="margin-bottom:0">
        <button type="button" class="seg-btn ${theme === 'system' ? 'active' : ''}" data-theme-opt="system">跟随系统</button>
        <button type="button" class="seg-btn ${theme === 'light' ? 'active' : ''}" data-theme-opt="light">浅色</button>
        <button type="button" class="seg-btn ${theme === 'dark' ? 'active' : ''}" data-theme-opt="dark">深色</button>
      </div>
    </div>

    <div class="group-title">数据管理与备份（本地离线存储 · 三方案共 ${derivedPatients.length} 人）</div>
    <div class="group-card">
      <button type="button" class="list-row" id="set-load-demo-btn">
        <div>
          <div style="font-weight:600;color:var(--accent)">载入三方案演示数据（100例）</div>
          <div style="font-size:12px;color:var(--text-secondary)">载入内置 v5.0 三方案虚构患儿数据（中高危 B-ALL 66 例含低危转入 · 低危 B-ALL 20 例 · T-ALL 14 例）</div>
        </div>
      </button>

      <button type="button" class="list-row" id="set-export-json-btn">
        <div>
          <div style="font-weight:600">备份为 JSON（导出 / iOS分享）</div>
          <div style="font-size:12px;color:var(--text-secondary)">导出全部三方案患者数据、化疗矩阵、17项+自定义化验与方案参数${backupStatus?.lastDate ? ` · 上次备份 ${esc(backupStatus.lastDate)}` : ''}</div>
        </div>
      </button>

      <button type="button" class="list-row" id="set-import-json-btn">
        <div>
          <div style="font-weight:600">从 JSON 备份恢复</div>
          <div style="font-size:12px;color:var(--text-secondary)">完整校验并原子恢复（自动无损兼容升级 v1/v2/v3/v4 旧版备份）</div>
        </div>
      </button>
      <input type="file" id="set-import-file-input" accept=".json,application/json" style="display:none">

      <button type="button" class="list-row" id="set-clear-all-btn">
        <div>
          <div style="font-weight:650;color:var(--red)">清空全部本地数据</div>
          <div style="font-size:12px;color:var(--text-secondary)">清除所有患者记录与参数修改（需二次确认）</div>
        </div>
      </button>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;margin:16px 4px 6px;gap:8px;flex-wrap:wrap">
      <span class="group-title" style="margin:0">${esc(protocol.shortName)} · 阶段标准时长与评估点（共 ${protocol.stages.length} 阶段）</span>
      <button type="button" style="font-size:12.5px;color:var(--accent);font-weight:600" id="set-reset-proto-btn">恢复本方案默认</button>
    </div>
    ${hasPlaceholder ? `
      <div style="background:var(--amber-soft);color:var(--amber);padding:8px 12px;border-radius:10px;font-size:12.5px;margin-bottom:10px">
        提示：带「待确认」标记的时长与评估点为临床参考占位值，点击任意阶段即可核定修改。
      </div>
    ` : ''}

    <div class="group-card">
      ${protocol.stages.map((st) => {
        const evList = st.evaluations || [];
        const hasPendingEv = evList.some((e) => e.placeholder);
        const isCustomized = Boolean(stageOverrides && stageOverrides[st.id]);
        return `
          <button type="button" class="list-row" data-edit-stage="${esc(st.id)}">
            <div style="min-width:0;flex:1">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span style="font-weight:650;font-size:14.5px">${esc(st.name)}</span>
                <span class="badge badge-outpatient">${esc(LANE_LABELS[st.lane] || st.lane)}</span>
                ${(st.placeholder || hasPendingEv)
                  ? '<span class="badge badge-placeholder">待确认</span>'
                  : (isCustomized ? '<span class="badge badge-inpatient">已核定</span>' : '')
                }
              </div>
              <div style="font-size:12.5px;color:var(--text-secondary);margin-top:3px">
                标准时长：<strong>${st.durationDays} 天</strong> · 评估点 ${evList.length} 项
              </div>
              ${evList.length > 0 ? `
                <div style="font-size:11.5px;color:var(--text-tertiary);margin-top:2px;line-height:1.35">
                  ${evList.map((e) => `${esc(e.name)}(D${e.dayOffset})${e.placeholder ? '*' : ''}`).join('、')}
                </div>
              ` : ''}
            </div>
            <span style="color:var(--accent);font-size:13px;font-weight:600;flex-shrink:0">编辑 ›</span>
          </button>
        `;
      }).join('')}
    </div>
  `;

  container.querySelectorAll('[data-theme-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.setTheme(btn.getAttribute('data-theme-opt'));
    });
  });

  container.querySelector('#set-load-demo-btn')?.addEventListener('click', () => ctx.loadDemoData());
  container.querySelector('#set-banner-backup-btn')?.addEventListener('click', () => performExportJson(ctx));
  container.querySelector('#set-export-json-btn')?.addEventListener('click', () => performExportJson(ctx));

  const fileInput = container.querySelector('#set-import-file-input');
  container.querySelector('#set-import-json-btn')?.addEventListener('click', () => {
    fileInput?.click();
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;

    let parsed;
    try {
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch (_) {
      showToast('备份文件不是有效的 JSON 格式');
      return;
    }

    const check = validateBackupPayload(parsed, ctx.rawProtocols || ctx.rawProtocol);
    if (!check.ok) {
      showToast(`校验未通过：${check.error}`, 3600);
      return;
    }

    const ok = await confirmDialog({
      title: '确认覆盖当前数据？',
      message: `已通过完整性与不变量校验（共 ${check.patients.length} 位患者），恢复将替换当前本地保存的 ${derivedPatients.length} 位患者数据，是否继续？`,
      confirmText: '覆盖恢复',
      cancelText: '取消',
      danger: true
    });
    if (!ok) return;

    if (await ctx.restoreBackupPayload(check)) {
      showToast(`已原子恢复 ${check.patients.length} 位患者数据`);
    }
  });

  container.querySelector('#set-clear-all-btn')?.addEventListener('click', async () => {
    const step1 = await confirmDialog({
      title: '确认清空全部本地数据？',
      message: '此操作将删除手机本地保存的所有患者记录与自定义方案参数，且无法恢复。建议先导出 JSON 备份。',
      confirmText: '继续清空',
      cancelText: '取消',
      danger: true
    });
    if (!step1) return;

    const step2 = await confirmDialog({
      title: '最终确认：永久清空？',
      message: `即将彻底清除全部 ${derivedPatients.length} 位患者数据，确定立即执行吗？`,
      confirmText: '确认清空',
      cancelText: '取消',
      danger: true
    });
    if (!step2) return;

    if (await ctx.clearAll()) {
      showToast('已清空全部本地数据');
    }
  });

  container.querySelector('#set-reset-proto-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `恢复「${protocol.shortName}」默认参数？`,
      message: `将清除对「${protocol.shortName}」各阶段时长和评估点的自定义修改，恢复为官方方案初始值。`,
      confirmText: '恢复默认',
      cancelText: '取消'
    });
    if (!ok) return;
    if (await ctx.resetProtocolOverrides(protocol.id)) {
      showToast(`已恢复「${protocol.shortName}」默认参数`);
    }
  });

  container.querySelectorAll('[data-edit-stage]').forEach((row) => {
    row.addEventListener('click', () => {
      const sid = row.getAttribute('data-edit-stage');
      const st = protocol.stagesById[sid];
      if (st) {
        openEditStageProtocolModal({ ...st, evaluations: (st.evaluations || []).map((e) => ({ ...e })) }, ctx);
      }
    });
  });
}

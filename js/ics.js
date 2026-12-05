// RFC 5545 标准 .ics 日历文件生成与分享器（支持 iOS 独立窗口 PWA Web Share + Blob download 回落）
import { parseYMD } from './derive.js';

function escapeICSText(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/**
 * 按 RFC 5545 3.1 规则进行 75 UTF-8 字节折行（绝不截断多字节 UTF-8 字符）
 */
function foldLineRFC5545(line) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;

  const parts = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = 74;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts.join('\r\n ');
}

function formatUTCStamp(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function parseHHMM(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return { h: 8, m: 0 };
  const match = /^(\d{1,2}):(\d{2})/.exec(timeStr.trim());
  if (!match) return { h: 8, m: 0 };
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return { h, m };
}

function formatTriggerOffsetMinutes(offsetMinutes) {
  if (offsetMinutes === 0) return 'PT0S';
  const sign = offsetMinutes < 0 ? '-' : '';
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  let out = `${sign}PT`;
  if (hours > 0) out += `${hours}H`;
  if (mins > 0) out += `${mins}M`;
  if (hours === 0 && mins === 0) return 'PT0S';
  return out;
}

/**
 * 生成严格符合 RFC 5545 的 .ics 文本
 * - 若事件时间 >= 08:00：提前 1 天 08:00 + 当天 08:00 提醒
 * - 若待办时间早于 08:00（如 07:30）：当天提醒采用待办时间本身（PT0S）+ 提前 1 天（-P1D），不晚于事件开始
 */
export function buildICS({ uid, summary, description = '', date, time = '08:00' }) {
  const parsedDate = parseYMD(date);
  if (!parsedDate) {
    throw new Error(`无效的日程日期：${date}`);
  }

  const cleanDate = String(date).replace(/-/g, '');
  const { h, m } = parseHHMM(time || '08:00');
  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const dtStart = `${cleanDate}T${hh}${mm}00`;

  const endDt = new Date(Date.UTC(parsedDate.year, parsedDate.month - 1, parsedDate.day, h, m + 30, 0));
  const dtEnd = `${endDt.getUTCFullYear()}${String(endDt.getUTCMonth() + 1).padStart(2, '0')}${String(endDt.getUTCDate()).padStart(2, '0')}T${String(endDt.getUTCHours()).padStart(2, '0')}${String(endDt.getUTCMinutes()).padStart(2, '0')}00`;

  const eventMinutesFromMidnight = h * 60 + m;
  let sameDayTrigger;
  let prevDayTrigger;
  let sameDayDesc;

  if (eventMinutesFromMidnight < 480) {
    // 早于 08:00 的待办：直接使用待办自身时间提醒
    sameDayTrigger = 'PT0S';
    prevDayTrigger = '-P1D';
    sameDayDesc = `今日${hh}:${mm}提醒：${summary}`;
  } else {
    const eightAmOffset = 480 - eventMinutesFromMidnight;
    sameDayTrigger = formatTriggerOffsetMinutes(eightAmOffset);
    prevDayTrigger = eightAmOffset === 0 ? '-P1D' : formatTriggerOffsetMinutes(eightAmOffset - 1440);
    sameDayDesc = `今日08:00提醒：${summary}`;
  }

  const eventUid = `${uid || `evt-${Date.now()}`}@all-tracker.local`;
  const stamp = formatUTCStamp();

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ALL-Tracker//IHR-BALL-PWA//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${eventUid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeICSText(summary)}`,
    `DESCRIPTION:${escapeICSText(description)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeICSText(`提前1天提醒：${summary}`)}`,
    `TRIGGER:${prevDayTrigger}`,
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeICSText(sameDayDesc)}`,
    `TRIGGER:${sameDayTrigger}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ];

  return lines.map(foldLineRFC5545).join('\r\n') + '\r\n';
}

/**
 * 打开或分享 .ics 文件：
 * 优先使用 navigator.share({ files: [new File(..., 'xxx.ics', { type: 'text/calendar' })] })，
 * 不支持时回落 Blob URL + download 属性，确保 iOS Safari 与主屏幕独立窗口模式均可添加至系统日历。
 */
export async function openICSFile(spec) {
  const icsContent = buildICS(spec);
  const safeName = String(spec.filename || spec.summary || 'reminder')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .slice(0, 40) || 'reminder';
  const fullFilename = `${safeName}.ics`;

  if (typeof File === 'function' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([icsContent], fullFilename, { type: 'text/calendar' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: spec.summary || safeName
        });
        return { shared: true, icsContent };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { shared: false, aborted: true, icsContent };
      }
      // 其他错误回落到 Blob URL 下载
    }
  }

  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fullFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { shared: false, icsContent };
}

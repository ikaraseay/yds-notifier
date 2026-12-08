/**
 * 网站组通知汇总邮件：把一轮抓到的多条变化整理成一封「汇总简报」。
 *
 * 与 `mailShell`、`backend/yds/mailer.py` 共用同一套孟菲斯视觉系统：
 * 奶油纸底 / 墨色粗描边 / 黄·珊瑚·蓝撞色 / 硬阴影；不用 emoji、不用渐变、
 * 不用波点底纹，全部 table + 内联样式，国内邮箱与手机客户端都能降级显示。
 */

import { esc } from "../platform/security";
import type { Change } from "../groups/types";

const INK = "#2E2A33";
const PAPER = "#FFF4E4";
const YELLOW = "#FFD93D";
const CORAL = "#FF6B6B";
const BLUE = "#4D96FF";
const MUTED = "#5a6072";
const FAINT = "#8a90a2";

const MAX_ITEMS = 20;
const SECTION_COLORS = [CORAL, BLUE, YELLOW, INK, CORAL, BLUE];
const OTHER_SECTION = "其他通知";

export interface DigestInput {
  groupName: string;
  changes: Change[];
  dashboardUrl: string;
  frequency?: string;
  now?: number;
  sourceNames?: Record<string, string>;
  typeOrder?: string[];
  siteName?: string;
}

export interface DigestMail {
  subject: string;
  html: string;
  text: string;
}

function safeUrl(raw: unknown): string {
  if (typeof raw !== "string") return "#";
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "#";
  } catch {
    return "#";
  }
}

function dayText(now: number): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
  }).formatToParts(new Date(now));
  const month = parts.find(part => part.type === "month")?.value ?? "";
  const day = parts.find(part => part.type === "day")?.value ?? "";
  return `${month}月${day}日`;
}

function today(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date(now));
}

function titleOf(change: Change): string {
  return (change.title || change.summary || "未命名通知").slice(0, 120);
}

function linkOf(change: Change): string {
  return safeUrl(change.detailUrl || change.url);
}

function sourceName(change: Change, names: Record<string, string>): string {
  return names[change.url] || (() => {
    try { return new URL(change.url).hostname.replace(/^www\./, ""); } catch { return ""; }
  })();
}

/** 按内容去重：同一来源同一标题只保留一条，避免重复显示。 */
export function dedupeChanges(changes: Change[]): Change[] {
  const seen = new Set<string>();
  const out: Change[] = [];
  for (const change of changes) {
    const key = `${change.url}\n${change.title || ""}\n${change.summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(change);
  }
  return out;
}

interface Deadline { date: string; label: string; title: string; url: string; days: number }

function upcomingDeadlines(changes: Change[], now: number): Deadline[] {
  const start = Date.parse(`${today(now)}T00:00:00Z`);
  const out: Deadline[] = [];
  for (const change of changes) {
    for (const event of change.aiEvents || []) {
      if (event.kind !== "deadline") continue;
      const time = Date.parse(`${event.date}T00:00:00Z`);
      if (!Number.isFinite(time) || time < start) continue;
      const days = Math.round((time - start) / 86400000);
      if (days > 45) continue;
      out.push({
        date: event.date, label: event.label || "截止", title: titleOf(change),
        url: linkOf(change), days,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6);
}

function badge(text: string, background: string, color: string): string {
  return `<span style="display:inline-block;white-space:nowrap;padding:1px 7px;margin:2px 4px 2px 0;`
    + `background:${background};color:${color};border:1px solid ${INK};border-radius:4px;`
    + `font-size:11px;font-weight:700;">${esc(text)}</span>`;
}

function labelRow(title: string, labels: string[], background: string): string {
  if (!labels.length) return "";
  return `<div style="margin-top:6px;font-size:11px;color:${MUTED};">${esc(title)} `
    + labels.map(label => badge(label, background, INK)).join("") + `</div>`;
}

function noticeCard(change: Change, names: Record<string, string>): string {
  const flags = [
    change.aiUrgency === "critical" ? badge("重要", CORAL, "#ffffff") : "",
    change.aiUrgency === "high" ? badge("关注", YELLOW, INK) : "",
    change.changeKind === "changed" ? badge("更新", BLUE, "#ffffff") : "",
  ].join("");
  const roles = labelRow("适用人员", change.roles || [], "#EEF3FF");
  const types = labelRow("通知类型", change.types || [], PAPER);
  const summary = change.summary && change.summary !== change.title
    ? `<tr><td style="padding:10px 18px 0;font-size:13px;color:${MUTED};line-height:22px;">${esc(change.summary)}</td></tr>`
    : "";
  const action = change.action
    ? `<tr><td style="padding:10px 18px 0;"><div style="background:${PAPER};border-left:4px solid ${CORAL};`
      + `padding:8px 12px;font-size:12px;line-height:19px;color:${INK};">${esc(change.action)}</div></td></tr>`
    : "";
  const events = (change.aiEvents || []).length
    ? `<tr><td style="padding:10px 18px 0;">${(change.aiEvents || []).map(event =>
      `<div style="margin:3px 0;">${badge(event.label || (event.kind === "deadline" ? "截止" : "日程"),
        event.kind === "deadline" ? CORAL : YELLOW, event.kind === "deadline" ? "#ffffff" : INK)}`
      + `<span style="font-size:12px;color:${INK};">${esc(event.date)}`
      + `${event.location ? " · " + esc(event.location) : ""}</span></div>`).join("")}</td></tr>`
    : "";
  const attachments = (change.attachments || []).length
    ? `<tr><td style="padding:12px 18px 0;"><div style="background:${PAPER};border:2px dashed ${INK};`
      + `border-radius:6px;padding:10px 12px;">${(change.attachments || []).map(item =>
        `<div style="margin:4px 0;"><span style="display:inline-block;width:5px;height:5px;border-radius:50%;`
        + `background:${BLUE};margin-right:8px;vertical-align:middle;"></span>`
        + `<a href="${esc(safeUrl(item.url))}" style="color:${MUTED};text-decoration:none;font-size:12px;`
        + `line-height:18px;">${esc(item.name)}</a></div>`).join("")}</div></td></tr>`
    : "";
  const source = sourceName(change, names);
  return `<tr><td style="padding:0 0 14px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="background:#ffffff;border:3px solid ${INK};border-radius:8px;">
      <tr><td style="padding:16px 18px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="font-size:11px;color:${FAINT};letter-spacing:1px;">${esc(source)}</td>
          <td align="right" style="font-size:11px;color:${FAINT};white-space:nowrap;">${flags}</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:8px 18px 0;">
        <a href="${esc(linkOf(change))}" style="font-size:16px;line-height:25px;color:${INK};
           font-weight:700;text-decoration:none;">${esc(titleOf(change))}</a>
      </td></tr>
      ${roles || types ? `<tr><td style="padding:8px 18px 0;">${roles}${types}</td></tr>` : ""}
      ${summary}${action}${events}${attachments}
      <tr><td style="padding:14px 18px 16px;">
        <a href="${esc(linkOf(change))}" style="display:inline-block;padding:8px 20px;background:${YELLOW};
           color:${INK};border:2px solid ${INK};border-radius:6px;box-shadow:3px 3px 0 ${INK};
           font-size:12px;font-weight:700;text-decoration:none;">阅读原文</a>
      </td></tr>
    </table>
  </td></tr>`;
}

function sectionHeader(title: string, count: number, color: string): string {
  return `<tr><td style="padding:20px 0 10px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="font-size:15px;font-weight:800;color:${INK};">
        <span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${color};
               border:2px solid ${INK};margin-right:8px;vertical-align:middle;"></span>${esc(title)}
        <span style="color:${FAINT};font-weight:400;font-size:13px;">&nbsp;${count}</span>
      </td>
      <td align="right" style="font-size:11px;color:${INK};letter-spacing:3px;">- - - -</td>
    </tr></table>
  </td></tr>`;
}

function overviewBlock(changes: Change[], names: Record<string, string>): string {
  const count = (key: (change: Change) => string[]) => {
    const map = new Map<string, number>();
    for (const change of changes) {
      for (const label of [...new Set(key(change))]) map.set(label, (map.get(label) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  };
  const rows = (entries: [string, number][]) => entries.slice(0, 8).map(([label, total]) =>
    `<tr><td style="padding:6px 0;border-top:1px dashed #d8cfc0;font-size:12px;line-height:18px;color:${INK};">`
    + `<b>${esc(label)}</b><span style="color:${FAINT};">&nbsp;${total} 条</span></td></tr>`).join("");
  const typeRows = rows(count(change => change.types?.length ? change.types : [OTHER_SECTION]));
  const sourceRows = rows(count(change => [sourceName(change, names)]));
  return `<tr><td style="padding:14px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="background:#ffffff;border:3px solid ${INK};border-radius:8px;">
      <tr><td style="padding:15px 18px 12px;">
        <div style="font-size:12px;color:${FAINT};letter-spacing:1px;font-weight:700;">本期概览</div>
        ${typeRows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${typeRows}</table>` : ""}
        ${sourceRows ? `<div style="padding:12px 0 0;font-size:12px;color:${FAINT};letter-spacing:1px;font-weight:700;">监控来源</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${sourceRows}</table>` : ""}
      </td></tr>
    </table>
  </td></tr>`;
}

function deadlineBlock(deadlines: Deadline[]): string {
  if (!deadlines.length) return "";
  const rows = deadlines.map(item =>
    `<tr><td style="padding:7px 0;border-top:1px dashed #f0b4b4;font-size:12px;line-height:19px;color:${INK};">`
    + `<span style="display:inline-block;padding:1px 7px;background:${INK};color:#ffffff;border-radius:4px;`
    + `font-size:11px;font-weight:700;">${esc(item.date)}</span>&nbsp;`
    + `<b>${esc(item.label)}</b>`
    + `<span style="color:${MUTED};"> · ${item.days === 0 ? "就在今天" : `${item.days} 天后`}</span><br>`
    + `<a href="${esc(item.url)}" style="color:${MUTED};text-decoration:none;">${esc(item.title)}</a></td></tr>`).join("");
  return `<tr><td style="padding:14px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="background:#FFE9E4;border:3px solid ${INK};border-radius:8px;">
      <tr><td style="padding:15px 18px 12px;">
        <div style="font-size:12px;color:${INK};letter-spacing:1px;font-weight:700;">近期截止 · 别错过</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
      </td></tr>
    </table>
  </td></tr>`;
}

function sections(changes: Change[], names: Record<string, string>, typeOrder: string[]): string {
  const buckets = new Map<string, Change[]>();
  for (const change of changes) {
    const label = change.types?.length ? change.types[0] : OTHER_SECTION;
    const list = buckets.get(label) || [];
    list.push(change);
    buckets.set(label, list);
  }
  const order = [...typeOrder, OTHER_SECTION].filter(label => buckets.has(label));
  for (const label of buckets.keys()) if (!order.includes(label)) order.push(label);
  return order.map((label, index) =>
    sectionHeader(label, buckets.get(label)!.length, SECTION_COLORS[index % SECTION_COLORS.length])
    + buckets.get(label)!.map(change => noticeCard(change, names)).join("")).join("");
}

function buildText(input: DigestInput, changes: Change[], names: Record<string, string>): string {
  const lines = [`${input.groupName} · 共 ${changes.length} 条通知`, ""];
  changes.forEach((change, index) => {
    const flags = [
      change.aiUrgency === "critical" ? "【重要】" : "",
      change.changeKind === "changed" ? "【更新】" : "",
    ].join("");
    lines.push(`[${index + 1}] ${flags}${titleOf(change)}`);
    lines.push(`    来源：${sourceName(change, names)}`);
    if (change.roles?.length) lines.push(`    适用人员：${change.roles.join(" / ")}`);
    if (change.types?.length) lines.push(`    通知类型：${change.types.join(" / ")}`);
    if (change.summary && change.summary !== change.title) lines.push(`    ${change.summary}`);
    if (change.action) lines.push(`    下一步：${change.action}`);
    for (const event of change.aiEvents || []) {
      lines.push(`    ${event.label || (event.kind === "deadline" ? "截止" : "日程")}：${event.date}`
        + (event.location ? `（${event.location}）` : ""));
    }
    for (const item of change.attachments || []) lines.push(`    附件：${item.name} ${item.url}`);
    lines.push(`    原文：${linkOf(change)}`);
    lines.push("");
  });
  lines.push("--");
  lines.push("管理订阅 " + input.dashboardUrl);
  return lines.join("\n");
}

/** 渲染一封网站组汇总邮件；调用方负责过滤与权限，渲染器只做排版与转义。 */
export function buildGroupDigest(input: DigestInput): DigestMail {
  const now = input.now ?? Date.now();
  const names = input.sourceNames || {};
  const changes = dedupeChanges(input.changes).slice(0, MAX_ITEMS);
  const day = dayText(now);
  const subject = changes.length === 1
    ? `[MeoNotifier] ${input.groupName} · ${titleOf(changes[0])}`.slice(0, 120)
    : `[MeoNotifier] ${input.groupName} · 本期 ${changes.length} 条 · ${day}`.slice(0, 120);
  const frequency = input.frequency === "daily" ? "每日汇总" : input.frequency === "weekly" ? "每周汇总" : "即时推送";
  const deadlines = upcomingDeadlines(changes, now);
  const sources = new Set(changes.map(change => change.url)).size;
  const siteName = input.siteName || "MeoNotifier";
  const body = changes.map(change => noticeCard(change, names)).join("");
  const grouped = sections(changes, names, input.typeOrder || []);
  const overview = overviewBlock(changes, names);

  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:${PAPER};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="background:${PAPER};padding:22px 12px 30px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="max-width:600px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',
              'PingFang SC','Microsoft YaHei',sans-serif;">

  <tr><td style="padding:0 0 6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="background:${YELLOW};border:3px solid ${INK};border-radius:8px;padding:24px;">
      <tr>
        <td valign="top">
          <div style="font-size:12px;color:${INK};letter-spacing:1px;font-weight:700;">MeoNotifier · 非官方通知汇总</div>
          <div style="padding:10px 0 0;font-size:24px;font-weight:800;color:${INK};line-height:32px;">${esc(input.groupName)}</div>
          <div style="padding:8px 0 0;font-size:13px;color:${MUTED};line-height:22px;">
            ${esc(day)} · 本期 <b style="background:${CORAL};color:#ffffff;padding:1px 8px;border-radius:4px;">${changes.length}</b> 条通知
            · 来自 ${sources} 个监控来源
          </div>
        </td>
        <td align="right" valign="top" style="white-space:nowrap;">
          <span style="display:inline-block;width:12px;height:12px;background:${CORAL};border:2px solid ${INK};border-radius:2px;"></span>
          <span style="display:inline-block;width:10px;height:10px;background:${BLUE};border:2px solid ${INK};border-radius:50%;margin-left:6px;"></span>
          <span style="display:inline-block;width:8px;height:8px;background:${INK};border-radius:50%;margin-left:6px;"></span>
        </td>
      </tr>
    </table>
  </td></tr>

  <tr><td style="padding:14px 2px 12px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <span style="display:inline-block;width:20px;height:8px;background:${YELLOW};border:2px solid ${INK};border-radius:2px;vertical-align:middle;"></span>
        <span style="display:inline-block;width:12px;height:8px;background:${CORAL};border:2px solid ${INK};border-radius:2px;vertical-align:middle;margin-left:6px;"></span>
        <span style="display:inline-block;width:10px;height:10px;background:${BLUE};border:2px solid ${INK};border-radius:50%;vertical-align:middle;margin-left:6px;"></span>
      </td>
      <td align="right" style="font-size:11px;color:${INK};letter-spacing:3px;">- - - -</td>
    </tr></table>
  </td></tr>

  ${deadlineBlock(deadlines)}
  ${overview}

  ${grouped || body}

  <tr><td style="padding:10px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="background:#ffffff;border:3px solid ${INK};border-radius:8px;">
      <tr><td style="padding:22px 20px;">
        <div style="font-size:13px;color:${MUTED};line-height:22px;padding-bottom:16px;">
          以上内容由监控来源自动抓取整理，${esc(frequency)}。时间、地点与名单请以通知原文为准。
        </div>
        <a href="${esc(input.dashboardUrl)}"
           style="display:inline-block;padding:12px 28px;background:${YELLOW};color:${INK};
                  border:3px solid ${INK};border-radius:6px;box-shadow:4px 4px 0 ${INK};
                  font-size:14px;font-weight:700;text-decoration:none;">管理订阅与筛选</a>
      </td></tr>
    </table>
  </td></tr>

  <tr><td style="padding:16px 2px 0;font-size:11px;color:${FAINT};line-height:1.8;">
    按钮点不开时，复制此链接到浏览器打开：<br>
    <span style="color:${INK};word-break:break-all;">${esc(input.dashboardUrl)}</span>
  </td></tr>

  <tr><td align="center" style="padding:24px 0 0;font-size:11px;color:${FAINT};line-height:19px;">
    非官方项目「${esc(siteName)}」自动推送 · 请勿直接回复<br>
    请以通知原文为准
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  return { subject, html, text: buildText(input, changes, names) };
}

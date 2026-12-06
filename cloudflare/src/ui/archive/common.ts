/** 归档页共用的小工具：URL 改写、筛选 chip、日期与文案。 */

import { esc } from '../../platform/security';

/**
 * 在保留其它查询参数的前提下改一个值；空字符串表示删掉该参数。
 * 所有筛选、翻月、切换视图都靠它拼链接，因此筛选条件在切换时不会丢。
 */
export function archiveHref(url: URL, patch: Record<string, string>): string {
  const p = new URLSearchParams(url.searchParams.toString());
  for (const [k, v] of Object.entries(patch)) {
    if (!v) p.delete(k);
    else p.set(k, v);
  }
  const qs = p.toString();
  return qs ? `${url.pathname}?${qs}` : url.pathname;
}

/** 归档页内部链接：统一转义 `&`，否则 HTML 属性会被截断。 */
export function archiveLink(url: URL, patch: Record<string, string>): string {
  return esc(archiveHref(url, patch));
}

/** 单选筛选按钮（赛事 / 分类）。 */
export function chip(label: string, href: string, active: boolean): string {
  const cls = active ? 'fb act' : 'fb';
  return `<a class="${cls}" href="${esc(href)}"${active ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
}

export function filterLinks(url: URL, key: string, label: string, all: string, active: string, options: ReadonlyMap<string, string>, scroll = false): string {
  const links = [
    chip(all, archiveHref(url, { [key]: '' }), !active),
    ...Array.from(options, ([value, text]) => chip(text, archiveHref(url, { [key]: value }), value === active)),
  ].join('');
  return `<nav aria-label="${esc(label)}"><div class="fl">${esc(label)}</div>
    <div${scroll ? ' class="cscr"' : ''}><div class="fr">${links}</div></div></nav>`;
}

/** 双态开关（只看重要 / 参赛者视角）。 */
export function toggle(label: string, href: string, on: boolean): string {
  return `<a class="tw" href="${esc(href)}"${on ? ' aria-current="true"' : ''}><span>${esc(label)}</span>`
    + `<span class="tb${on ? ' on' : ''}" aria-hidden="true"></span></a>`;
}

export function renderMonitorSources(sources: ReadonlyArray<{ url: string; name: string }>): string {
  if (!sources.length) return '';
  return `<section id="monitor-sources" class="srcbar" aria-labelledby="monitor-sources-heading">
    <h2 id="monitor-sources-heading">监控来源</h2>
    <ul>${sources.map(({ url, name }) => `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)}<span class="source-new-window">（新窗口）</span></a></li>`).join('')}</ul>
  </section>`;
}

/** 站点面向国内用户，统一按北京时间取「今天」，避免 UTC 跨日出错。 */
export function todayCN(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** YYYY-MM-DD → 周几（用 UTC 解析，纯日期不受时区影响）。 */
export function weekdayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : WEEKDAYS[d.getUTCDay()];
}

/** 把来源名压缩到 6 个字内，日历格子放得下又不会两个赛事混在一起。 */
export function shortSource(source: string): string {
  const s = (source || '').split(/[·/／]/)[0].trim();
  return s.length > 6 ? `${s.slice(0, 6)}…` : s;
}

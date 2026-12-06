/**
 * 归档页组装：读取 → 筛选 → 统计 → 视图（列表 / 日历）→ 整页外壳。
 *
 * 只做「数据 → 结构」的编排，具体卡片与日历分别见 list.ts / calendar.ts，
 * 样式在 styles.css。这样改视觉不需要碰 handler，改抓取也不需要碰 HTML。
 */

import { AUDIENCE_LABELS, type ContestSchedule, type Notice } from '../../notices/types';
import { ISSUES_URL } from '../../platform/static';
import { esc } from '../../platform/security';
import { YDS_SOURCES, type MonitorSource } from '../../skills/catalog';
import { buildCalendarEvents, renderCalendar } from './calendar';
import { archiveHref, archiveLink, filterLinks, renderMonitorSources, toggle } from './common';
import { archivePage } from './layout';
import { contestCard, renderList, type NoticeCard } from './list';

export interface ArchiveData {
  notices: Notice[];
  schedule: ContestSchedule[];
  generatedAt?: string;
  url: URL;
}

type Dimension = {
  param: string;
  label: string;
  all: string;
  values: (card: NoticeCard) => string[];
  options?: ReadonlyMap<string, string>;
};

interface NoticeArchive {
  name: string;
  cards: NoticeCard[];
  url: URL;
  settings: string;
  sources: MonitorSource[];
  taxonomy?: { roles: string[]; types: string[] };
  schedule?: ContestSchedule[];
  generatedAt?: string;
  publicArchive?: boolean;
  rss?: string;
  calendar?: string;
}

const optionsFor = (values: string[]) => new Map(values.filter(Boolean).map(value => [value, value]));

function formatStamp(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}

export function renderArchive({ notices, schedule, generatedAt, url }: ArchiveData): Response {
  const cards = notices.map(contestCard);
  return renderNoticeArchive({ name: '研电赛', cards, schedule, generatedAt, url, sources: YDS_SOURCES,
    settings: '/skills/yds', publicArchive: true, rss: '/feed.xml', calendar: '/' });
}

export function renderNoticeArchive({ name, cards, url, settings, sources, taxonomy, schedule, generatedAt,
  publicArchive = false, rss, calendar }: NoticeArchive): Response {
  const all = [...cards].sort((left, right) => right.date.localeCompare(left.date));
  const contests = optionsFor(all.map(card => card.contest || ''));
  const dimensions: Dimension[] = [
    ...(schedule ? [{ param: 'contest', label: '赛事筛选', all: '全部赛事', values: (card: NoticeCard) => card.contest ? [card.contest] : [],
      options: optionsFor([...contests.keys(), ...schedule.map(item => item.contest)]) }] : []),
    { param: publicArchive ? 'category' : 'type', label: publicArchive ? '通知分类' : '通知类型', all: '全部类型', values: card => card.types ?? [],
      options: optionsFor([...(taxonomy?.types ?? []), ...all.flatMap(card => card.types ?? [])]) },
    { param: publicArchive ? 'audience' : 'role', label: '适用人员', all: '全部人员', values: card => (publicArchive ? card.audiences : card.roles) ?? [],
      options: publicArchive ? new Map(Object.entries(AUDIENCE_LABELS))
        : optionsFor([...(taxonomy?.roles ?? []), ...all.flatMap(card => card.roles ?? [])]) },
    { param: 'source', label: '通知来源', all: '全部来源', values: card => [card.sourceUrl || card.source || ''],
      options: new Map(all.filter(card => card.source).map(card => [card.sourceUrl || card.source!, card.source!])) },
  ];
  const groups = dimensions.map(dimension => ({
    ...dimension, active: (url.searchParams.get(dimension.param) || '').trim(),
  }));
  const important = url.searchParams.get('important') === '1';
  const calendarView = url.searchParams.get('view') === 'cal';
  const hasFilter = important || groups.some(group => group.active);
  const shown = all.filter(card => (!important || card.aiUrgency === 'high' || card.aiUrgency === 'critical')
    && groups.every(group => !group.active || group.values(card).includes(group.active)));
  const contest = groups.find(group => group.param === 'contest')?.active;
  const official = (schedule ?? []).filter(item => !contest || item.contest === contest);
  const stamp = formatStamp(generatedAt);
  const heading = publicArchive ? '通知' : '通知记录';
  const filters = groups.filter(group => group.options?.size || group.active).map(group =>
    filterLinks(url, group.param, group.label, group.all, group.active, group.options ?? new Map(), group.param === 'contest'));

  return archivePage({
    title: `${name} · ${publicArchive ? '通知归档' : heading}`,
    personal: !publicArchive,
    body: `<main class="container${publicArchive ? '' : ' notice-history'}">
      <header class="header">
        <h1>${esc(name)}${publicArchive ? '' : ' '}<span class="hl">${heading}</span></h1>
        ${publicArchive ? '<p class="sub">中国研究生创新实践系列大赛 · 官方通知聚合</p>' : ''}
        <nav class="nav" aria-label="归档导航">
          <a href="/skills">通知工作台</a><a href="${esc(settings)}">${publicArchive ? '通知与日历设置' : '返回设置'}</a>
          ${sources.length ? '<a href="#monitor-sources">监控来源</a>' : ''}
          ${hasFilter ? `<a href="${esc(url.pathname)}">清除筛选</a>` : ''}
        </nav>
      </header>
      <p class="stats">共 <strong>${all.length}</strong> 条通知${contests.size ? ` · <strong>${contests.size}</strong> 项赛事` : ''}${hasFilter ? ` · 筛选出 <strong>${shown.length}</strong> 条` : ''}${stamp ? ` · 最近更新 <strong>${stamp}</strong>` : ''}</p>
      <nav class="vtabs" aria-label="通知视图">
        <a class="vt${calendarView ? '' : ' act'}" href="${archiveLink(url, { view: '', m: '' })}"${calendarView ? '' : ' aria-current="page"'}>通知列表</a>
        <a class="vt${calendarView ? ' act' : ''}" href="${archiveLink(url, { view: 'cal' })}"${calendarView ? ' aria-current="page"' : ''}>日历视图</a>
      </nav>
      <div class="fsec">${filters.join('')}
        <div class="fr fgap">${toggle('只看重要', archiveHref(url, { important: important ? '' : '1' }), important)}
          ${publicArchive ? toggle('参赛者视角', archiveHref(url, { audience: url.searchParams.get('audience') === 'student' ? '' : 'student' }), url.searchParams.get('audience') === 'student') : ''}
        </div>
      </div>
      ${calendarView
        ? renderCalendar(buildCalendarEvents(shown, official), url.searchParams.get('m') || '', url, Boolean(schedule))
        : renderList(shown, hasFilter, publicArchive ? undefined : '当前接收范围内还没有通知。')}
      ${calendar || rss ? `<div class="ebar">
        ${calendar ? `<a class="ebtn" href="${esc(calendar)}">${publicArchive ? '个人日历（登录后复制）' : '打开个人日历订阅地址'}</a>` : ''}
        ${rss ? `<a class="ebtn" href="${esc(rss)}">订阅 RSS</a>` : ''}
      </div>` : ''}
      ${renderMonitorSources(sources)}
      ${publicArchive ? `<footer class="footer"><a href="${ISSUES_URL}" target="_blank" rel="noopener noreferrer">反馈归档问题</a></footer>` : ''}
    </main>`,
  });
}

/** 读 KV 或解析失败时的兜底页。 */
export function renderArchiveError(): Response {
  return archivePage(
    {
      title: '通知归档 · 研电赛',
      body: '<div class="container"><div class="empty">归档暂时无法加载，请稍后再试。</div></div>',
    },
    500,
  );
}

import { esc } from "../../platform/security";
import { filterLinks } from "./common";
import { archivePage } from "./layout";
import { renderList, type NoticeCard } from "./list";

const DIMENSIONS = [
  { key: "roles", param: "role", label: "适用人员", all: "全部人员" },
  { key: "types", param: "type", label: "通知类型", all: "全部类型" },
] as const;

export function renderHistory(name: string, cards: NoticeCard[], url: URL, settings: string): Response {
  const groups = DIMENSIONS.map(dimension => {
    const options = new Map(cards.flatMap(card => (card[dimension.key] ?? []).map(value => [value, value] as const)));
    const active = url.searchParams.get(dimension.param) || "";
    return { ...dimension, options, active };
  });
  const filtered = groups.some(group => group.active);
  const shown = cards.filter(card => groups.every(group => !group.active || card[group.key]?.includes(group.active)));
  const links = groups.filter(group => group.options.size || group.active).map(group =>
    filterLinks(url, group.param, group.label, group.all, group.active, group.options));

  return archivePage({
    title: `${name} · 通知记录`,
    personal: true,
    body: `<main class="container notice-history">
      <header class="header"><h1>${esc(name)} <span class="hl">通知记录</span></h1>
        <nav class="nav" aria-label="通知记录导航"><a href="${esc(settings)}">返回设置</a><a href="/skills">通知工作台</a>
          ${filtered ? `<a href="${esc(url.pathname)}">清除筛选</a>` : ""}</nav></header>
      <p class="stats">共 <strong>${cards.length}</strong> 条通知${filtered ? ` · 筛选出 <strong>${shown.length}</strong> 条` : ""}</p>
      ${links.length ? `<div class="fsec">${links.join("")}</div>` : ""}
      ${renderList(shown, filtered, "当前接收范围内还没有通知。")}
    </main>`,
  });
}

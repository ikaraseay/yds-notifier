import { getSession, getUser, readSessionToken } from "../accounts/auth";
import { loadGroup, parseConfig } from "../groups/repository";
import { AUDIENCES, AUDIENCE_LABELS, type Notice } from "../notices/types";
import { getConfig, type Env } from "../platform/env";
import { redirect } from "../platform/http";
import { page } from "../ui/layout";
import { renderNoticeArchive } from "../ui/archive/page";
import { contestCard } from "../ui/archive/list";
import { monitorSources, YDS_SOURCES } from "./catalog";
import { matches, matchSql, ydsPreference } from "./classification";
import { calendarIdentity, loadFeed, personalCalendarUrl, rssResponse } from "../notices/handler";
import type { Change } from "../groups/types";

type RecordRow = { id: string; recorded: number; payload: string; name: string };
const readRecord = ({ id, recorded, payload, name }: RecordRow) => ({ ...JSON.parse(payload) as Change, id, recorded, name });
type RecordedNotice = ReturnType<typeof readRecord>;

export function recordedNotice(record: RecordedNotice, source = record.name): Notice {
  const aiEvents = record.aiEvents?.length ? record.aiEvents : record.eventDate
    ? [{ date: record.eventDate, label: "原文日期", kind: "event", evidence: "", location: "", confidence: 1 }]
    : [];
  return { ...record, uid: `skill-${record.id}`, title: record.title || record.name, url: record.detailUrl || record.url,
    source, category: record.types?.join("、") || "网站更新", deadline: "", aiEvents, audiences: record.roles,
    date: new Date(record.recorded).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }) };
}

export async function personalHistory(db: D1Database, email: string, id = "") {
  const records = await db.prepare(`SELECT n.id,n.recorded,n.payload,
    json_extract(CASE n.shared WHEN 1 THEN g.published ELSE g.draft END,'$.name') AS name
    FROM skill_notices n JOIN notification_groups g ON g.id=n.group_id
    LEFT JOIN group_subscriptions s ON s.group_id=g.id AND s.email=?
    WHERE (n.shared=0 AND g.owner=? OR n.shared=1 AND s.email IS NOT NULL AND g.published IS NOT NULL)
    AND ${matchSql("CASE n.shared WHEN 1 THEN s.preference ELSE g.owner_preference END","n.payload")}
    AND (?='' OR g.id=?) ORDER BY n.recorded DESC,n.id LIMIT 500`).bind(email,email,id,id)
    .all<RecordRow>();
  return records.results.map(readRecord);
}

export async function accessibleGroup(db: D1Database, id: string, email: string) {
  const group = await loadGroup(db, id);
  if (!group) return null;
  if (group.owner === email) return { own: true, config: parseConfig(group.draft) };
  if (!group.published || !await db.prepare("SELECT 1 FROM group_subscriptions WHERE group_id=? AND email=?").bind(id, email).first()) return null;
  return { own: false, config: parseConfig(group.published) };
}

export async function skillFeed(req: Request, env: Env, id: string) {
  const identity = await calendarIdentity(env, new URL(req.url), id);
  if (!identity) return new Response("需要有效的个人订阅地址。", { status: 401, headers: { "Cache-Control": "no-store" } });
  const db = env.GROUPS;
  const access = db && await accessibleGroup(db, id, identity.email);
  if (!db || !access) return new Response("未找到可订阅的通知组。", { status: 404, headers: { "Cache-Control": "no-store" } });
  const records = await personalHistory(db, identity.email, id);
  const link = `${getConfig(env).baseUrl}/api/skills/${encodeURIComponent(id)}/notices`;
  return rssResponse(access.config.name, link, records.slice(0, 200).map(record => recordedNotice(record)), true);
}

export async function noticeHistory(req: Request, env: Env, id: string) {
  const email = await getSession(env.SUBS, readSessionToken(req));
  const user = email && await getUser(env.SUBS, email);
  if (!email || !user || user.status === "pending") return redirect("/");
  const url = new URL(req.url);
  const calendar = await personalCalendarUrl(env, user, id);
  if (id === "yds") {
    const preference = ydsPreference(user.prefs);
    const [feed, group] = await Promise.all([loadFeed(env), env.GROUPS && loadGroup(env.GROUPS, id)]);
    const notices = feed.notices.filter(notice => (!notice.contest || !user.prefs.contests.length || user.prefs.contests.includes(notice.contest))
      && matches({ url:notice.url, summary:notice.summary, roles:notice.audiences?.length ? notice.audiences : AUDIENCES, types:[notice.category] }, preference));
    const cards = notices.map(notice => contestCard({
      ...notice, audiences: notice.audiences?.length ? notice.audiences : AUDIENCES,
    }));
    const draft = group ? parseConfig(group.draft) : undefined;
    return renderNoticeArchive({ name: "研电赛", cards, url, settings: "/skills/yds",
      schedule: feed.schedule.filter(item => !user.prefs.contests.length || user.prefs.contests.includes(item.contest)),
      sources: [...YDS_SOURCES, ...(draft?.enabled ? monitorSources(draft).filter(source =>
        draft.sources.some(configured => configured.url === source.url && configured.status === "ready")) : [])],
      taxonomy: { roles: AUDIENCES.map(role => AUDIENCE_LABELS[role]), types: draft?.taxonomy?.types ?? [] },
      generatedAt: feed.generatedAt, calendar, rss: "/feed.xml" });
  }
  const db = env.GROUPS;
  const access = db && await accessibleGroup(db, id, email);
  if (!db || !access) {
    return page({ title: "通知记录", heading: "通知记录", body: '<p>未找到可查看的通知记录。</p><a href="/skills">返回通知工作台</a>' }, 404);
  }
  const { config: parsed, own } = access;
  const sources = monitorSources(parsed);
  const names = new Map(sources.map(source => [source.url, source.name]));
  const records = await personalHistory(db, email, id);
  const cards = records.map(record => ({
    ...recordedNotice(record, names.get(record.url) || new URL(record.url).hostname),
    roles: record.roles, types: record.types, sourceUrl: record.url,
  }));
  const settings = own ? `/groups?view=mine&id=${encodeURIComponent(id)}` : "/groups?view=subscribed";
  return renderNoticeArchive({ name: parsed.name, cards, url, settings, sources, taxonomy: parsed.taxonomy,
    calendar,
    rss: calendar ? `/api/skills/${encodeURIComponent(id)}/feed.xml${new URL(calendar).search}` : undefined });
}

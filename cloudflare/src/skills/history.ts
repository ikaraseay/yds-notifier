import { getSession, getUser, readSessionToken } from "../accounts/auth";
import { loadGroup, parseConfig } from "../groups/repository";
import type { Change } from "../groups/types";
import type { Env } from "../platform/env";
import { redirect } from "../platform/http";
import { page } from "../ui/layout";
import { renderHistory } from "../ui/archive/history";
import { contestCard, sortByDateDesc } from "../ui/archive/list";
import { matches, matchSql, ydsPreference } from "./classification";
import { loadFeed } from "../notices/handler";
import { AUDIENCES } from "../notices/types";

export async function personalHistory(db: D1Database, email: string, id = "") {
  const records = await db.prepare(`SELECT n.id,n.recorded,n.payload,CASE n.shared WHEN 1 THEN s.preference ELSE g.owner_preference END AS preference,
    json_extract(CASE n.shared WHEN 1 THEN g.published ELSE g.draft END,'$.name') AS name
    FROM skill_notices n JOIN notification_groups g ON g.id=n.group_id
    LEFT JOIN group_subscriptions s ON s.group_id=g.id AND s.email=?
    WHERE (n.shared=0 AND g.owner=? OR n.shared=1 AND s.email IS NOT NULL AND g.published IS NOT NULL)
    AND ${matchSql("CASE n.shared WHEN 1 THEN s.preference ELSE g.owner_preference END","n.payload")}
    AND (?='' OR g.id=?) ORDER BY n.recorded DESC,n.id LIMIT 500`).bind(email,email,id,id)
    .all<{id:string; recorded:number; payload:string; preference:string|null; name:string}>();
  return records.results.map(record => {
    const change: Change = JSON.parse(record.payload);
    return { ...change, id: record.id, name: record.name, recorded: record.recorded };
  });
}

export async function noticeHistory(req: Request, env: Env, id: string) {
  const email = await getSession(env.SUBS, readSessionToken(req));
  const user = email && await getUser(env.SUBS, email);
  if (!email || !user || user.status === "pending") return redirect("/");
  const url = new URL(req.url);
  if (id === "yds") {
    const preference = ydsPreference(user.prefs);
    const feed = await loadFeed(env);
    const notices = feed.notices.filter(notice => (!notice.contest || !user.prefs.contests.length || user.prefs.contests.includes(notice.contest))
      && matches({ url:notice.url, summary:notice.summary, roles:notice.audiences?.length ? notice.audiences : AUDIENCES, types:[notice.category] }, preference));
    const cards = sortByDateDesc(notices).map(notice => contestCard({
      ...notice, audiences: notice.audiences?.length ? notice.audiences : AUDIENCES,
    }));
    return renderHistory("研电赛", cards, url, "/skills/yds");
  }
  const db = env.GROUPS;
  const group = db && await loadGroup(db, id);
  const own = group && group.owner === email;
  const config = group && (own ? group.draft : group.published && await db.prepare(
    "SELECT 1 FROM group_subscriptions WHERE group_id=? AND email=?"
  ).bind(id, email).first() && group.published);
  if (!db || !config) {
    return page({ title: "通知记录", heading: "通知记录", body: '<p>未找到可查看的通知记录。</p><a href="/skills">返回通知工作台</a>' }, 404);
  }
  const records = await personalHistory(db, email, id);
  const cards = records.map(record => ({
    ...record,
    title: record.name,
    date: new Date(record.recorded).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }),
    source: record.url,
  }));
  const settings = own ? `/groups?view=mine&id=${encodeURIComponent(id)}` : "/groups?view=subscribed";
  return renderHistory(parseConfig(config).name, cards, url, settings);
}

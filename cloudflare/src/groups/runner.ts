import { getSub, getUser, isConfirmed, isSuppressed, sha256 } from "../accounts/auth";
import { buildGroupDigest } from "../mail/digest";
import { sendMail } from "../mail/sender";
import { normalizeEvents } from "../notices/handler";
import { URGENCIES } from "../notices/types";
import { getConfig, groupRunnerToken, requireBaseUrl, type Env } from "../platform/env";
import { jsonResp } from "../platform/http";
import { safeEqual } from "../platform/security";
import { inputUrl } from "./handler";
import { loadGroup, parseConfig } from "./repository";
import type { Change, GroupConfig, Skill } from "./types";
import type { Preference } from "./types";
import { allNotices, labelsIn, matches, matchSql, mergeInferredTaxonomy, taxonomyPending } from "../skills/classification";
import { monitorSources } from "../skills/catalog";

const HOUR = 3600000;
const MAX_GROUPS_PER_RUN = 10;

function resultSources(before: GroupConfig, value: unknown): GroupConfig | null {
  if (!Array.isArray(value) || value.length !== before.sources.length) return null;
  const sources = before.sources.map((source, index) => {
    const result = value[index];
    if (!result || result.url !== source.url || !["ready", "blocked", "error"].includes(result.status) ||
        typeof result.detail !== "string" || typeof result.sample !== "string" ||
        typeof result.prompt !== "string" || typeof result.baseline !== "string" ||
        !/^(?:[a-f0-9]{64})?$/.test(result.baseline)) return null;
    return {
      ...source, status: result.status, detail: result.detail.slice(0, 240),
      sample: result.sample.slice(0, 1200), baseline: result.baseline,
      prompt: source.prompt || result.prompt.slice(0, 600),
      checked: result.checked === true ? Date.now() : source.checked,
    };
  });
  if (sources.some(source => source === null)) return null;
  return { ...before, sources: sources as GroupConfig["sources"] };
}

function noticeLink(source: string, value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const link = inputUrl(value);
    return new URL(link).origin === new URL(source).origin ? link : undefined;
  } catch {
    return undefined;
  }
}

function deliveryTime(now: number, freq: string): number {
  if (freq === "instant") return now;
  const day = 24 * HOUR;
  const morning = Math.floor((now - 2 * HOUR) / day) * day + 2 * HOUR;
  if (freq === "daily") return morning + day;
  const weekday = new Date(morning + 8 * HOUR).getUTCDay();
  return morning + ((8 - weekday) % 7 || 7) * day;
}

export async function handleGroupRunner(req: Request, env: Env): Promise<Response> {
  const db = env.GROUPS;
  if (!db || !groupRunnerToken(env)) return jsonResp({ message: "runner disabled" }, 503);
  const bearer = req.headers.get("Authorization") || "";
  if (!safeEqual(bearer, `Bearer ${groupRunnerToken(env)}`)) return jsonResp({ message: "unauthorized" }, 401);
  const now = Date.now();
  if (req.method === "GET") {
    if (new URL(req.url).searchParams.get("notices") === "yds") {
      const result = await db.prepare(`SELECT n.id,n.recorded,n.payload FROM skill_notices n JOIN notification_groups g ON g.id=n.group_id
        WHERE g.id='yds' AND json_extract(g.draft,'$.enabled')=1 AND EXISTS (SELECT 1 FROM json_each(g.draft,'$.sources') source
        WHERE json_extract(source.value,'$.url')=json_extract(n.payload,'$.url'))
        AND n.recorded>=? ORDER BY n.recorded DESC LIMIT 100`).bind(now - 7 * 24 * HOUR).all();
      return jsonResp({ notices: result.results });
    }
    await env.SUBS.put("meta:group-runner:last-seen", String(now), { expirationTtl: 86400 });
    const rows = await db.prepare(`SELECT id,revision,visibility,draft,published,skill
      FROM notification_groups WHERE next_check<=? AND (id!='yds' OR json_array_length(draft,'$.sources')>0)
      AND (published IS NOT NULL OR visibility='pending' OR json_extract(draft,'$.enabled')=1 OR
        (id!='yds' AND COALESCE(json_extract(draft,'$.taxonomyPending'),1)=1
          AND EXISTS (SELECT 1 FROM json_each(draft,'$.sources')
            WHERE json_extract(value,'$.status')='ready' AND json_extract(value,'$.sample')!='')) OR EXISTS (
        SELECT 1 FROM json_each(draft,'$.sources') WHERE json_extract(value,'$.status') IS NULL))
      ORDER BY next_check,id LIMIT ?`).bind(now, MAX_GROUPS_PER_RUN).all();
    return jsonResp({ groups: rows.results });
  }
  const reader = req.body?.getReader();
  if (!reader) return jsonResp({ message: "missing body" }, 400);
  const decoder = new TextDecoder();
  let bytes = 0;
  let input = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 200000) {
      await reader.cancel();
      return jsonResp({ message: "body too large" }, 413);
    }
    input += decoder.decode(value, { stream: true });
  }
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(input + decoder.decode()); } catch { body = null; }
  if (body?.action === "deliver") return deliverGroups(db, env, now);
  if (!body || typeof body.id !== "string" || !Number.isInteger(body.revision)) return jsonResp({ message: "bad result" }, 400);
  const row = await loadGroup(db, body.id);
  if (!row || row.revision !== body.revision) return jsonResp({ message: "stale revision" }, 409);
  const draft = resultSources(parseConfig(row.draft), body.draft);
  const published = row.published ? resultSources(parseConfig(row.published), body.published) : null;
  if (!draft || (row.published && !published)) return jsonResp({ message: "invalid sources" }, 400);
  if (row.id !== "yds" && taxonomyPending(draft) && draft.sources.some(source => source.status === "ready" && source.sample)) {
    const inferred = mergeInferredTaxonomy(body.taxonomy, draft.taxonomy);
    if (inferred) {
      draft.taxonomy = inferred;
      draft.taxonomyPending = false;
    }
  }
  const statements: D1PreparedStatement[] = [];
  let publicChanges = false;
  for (const [config, raw, shared] of [[draft, body.privateChanges, false], [published, body.publicChanges, true]] as const) {
    if (!config?.enabled || !Array.isArray(raw) || !raw.length) continue;
    const changes: Change[] = raw.filter((item): item is Change => item && typeof item.summary === "string" &&
      config.sources.some(source => source.url === item.url && source.status === "ready")).slice(0, 10);
    if (!changes.length) continue;
    const classified: Change[] = changes.map(c => {
      const title = typeof c.title === "string" ? c.title.trim().slice(0, 300) : undefined;
      const detailUrl = noticeLink(c.url, c.detailUrl);
      const aiEvents = normalizeEvents(c.aiEvents).filter(event => event.kind === "event" || event.kind === "deadline");
      const attachments = Array.isArray(c.attachments) ? c.attachments.slice(0, 5).flatMap(item => {
        const url = noticeLink(c.url, item?.url);
        return typeof item?.name === "string" && item.name.trim() && url ? [{ name: item.name.trim().slice(0, 200), url }] : [];
      }) : [];
      return { url: c.url, summary: c.summary.slice(0, 800), title, detailUrl,
        action: typeof c.action === "string" ? c.action.trim().slice(0, 240) : undefined,
        aiUrgency: c.aiUrgency && URGENCIES.includes(c.aiUrgency) ? c.aiUrgency : undefined,
        changeKind: c.changeKind === "changed" ? c.changeKind : undefined,
        aiEvents: aiEvents.length ? aiEvents : undefined, attachments: attachments.length ? attachments : undefined,
        roles: labelsIn(c.roles, config.taxonomy?.roles || []), types: labelsIn(c.types, config.taxonomy?.types || []) };
    });
    for (const [index, change] of changes.entries()) {
      const day = change.eventDate;
      if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
        && new Date(day).toISOString().startsWith(day) && config.sources.some(s => s.url === change.url && s.sample?.includes(day))) {
        classified[index].eventDate = day;
      }
    }
    const message = JSON.stringify(classified);
    for (const change of classified) {
      // 按内容去重：配置修订号变化不应把同一条变化再次推送。
      const item = change.detailUrl || change.title || change.aiEvents?.length
        ? JSON.stringify([change.detailUrl, change.title, change.summary, change.aiEvents])
        : change.summary;
      const noticeId = await sha256(`${row.id}:${Number(shared)}:${change.url}:${item}`);
      statements.push(db.prepare(`INSERT OR IGNORE INTO skill_notices SELECT ?,id,?,?,? FROM notification_groups
        WHERE id=? AND revision=?`).bind(noticeId, Number(shared), now, JSON.stringify(change), row.id, row.revision));
    }
    if (row.id === "yds") continue;
    const hash = await sha256(`${row.id}:${row.revision}:${Number(shared)}`);
    const subject = `[MeoNotifier] ${config.name} · 网站更新`;
    if (shared) {
      publicChanges = true;
      statements.push(db.prepare(`INSERT INTO group_deliveries(id,group_id,email,subject,body,due,shared)
        SELECT CASE WHEN s.frequency='instant' THEN ?||':'||s.email
          ELSE g.id||':'||s.email||':'||s.frequency||':'||CASE s.frequency WHEN 'daily' THEN ? ELSE ? END END,
          g.id,s.email,?,json_group_array(json(item.value)),CASE s.frequency WHEN 'daily' THEN ? WHEN 'weekly' THEN ? ELSE ? END,1
        FROM group_subscriptions s JOIN notification_groups g ON g.id=s.group_id
        JOIN json_each(?) item WHERE g.id=? AND g.revision=? AND g.published IS NOT NULL
        AND ${matchSql("s.preference","item.value")} GROUP BY s.email
        ON CONFLICT(id) DO UPDATE SET body=json_insert(group_deliveries.body,'$[#]',json(excluded.body))
          WHERE group_deliveries.sent IS NULL AND group_deliveries.attempt_until=0`)
        .bind(hash, deliveryTime(now, "daily"), deliveryTime(now, "weekly"), subject,
          deliveryTime(now, "daily"), deliveryTime(now, "weekly"), now, message, row.id, row.revision));
    } else {
      const frequency = draft.frequency || "instant";
      const ownerPreference = JSON.parse(row.owner_preference || JSON.stringify(allNotices));
      const ownerChanges = classified.filter(change => matches(change,ownerPreference));
      if (!ownerChanges.length) continue;
      const due = deliveryTime(now, frequency);
      const deliveryId = frequency === "instant" ? hash : `${row.id}:${row.owner}:${frequency}:${due}`;
      statements.push(db.prepare(`INSERT INTO group_deliveries(id,group_id,email,subject,body,due)
        SELECT ?,id,owner,?,?,? FROM notification_groups WHERE id=? AND revision=?
        ON CONFLICT(id) DO UPDATE SET body=json_insert(group_deliveries.body,'$[#]',json(excluded.body))
          WHERE group_deliveries.sent IS NULL AND group_deliveries.attempt_until=0`)
        .bind(deliveryId, subject, JSON.stringify(ownerChanges), due, row.id, row.revision));
    }
  }
  let skill = row.skill;
  if (skill && publicChanges && body.evaluated === true) {
    const current = JSON.parse(skill) as Skill;
    current.evaluated = (current.evaluated || 0) + 1;
    const candidate = typeof body.candidate === "string" ? body.candidate.trim() : "";
    const evidence = typeof body.evidence === "string" ? body.evidence.trim() : "";
    if (candidate && candidate.length <= 600 && candidate !== current.guidance && evidence) {
      current.candidate = candidate;
      current.evidence = evidence.slice(0, 1000);
    }
    skill = JSON.stringify(current);
  }
  const wait = Math.max(1, getConfig(env).groupCheckHours) * HOUR;
  statements.push(db.prepare(`UPDATE notification_groups SET draft=?,published=?,skill=?,revision=revision+1,next_check=?
    WHERE id=? AND revision=?`).bind(JSON.stringify(draft), published ? JSON.stringify(published) : null, skill, now + wait, row.id, row.revision));
  const results = await db.batch(statements);
  return results.at(-1)?.meta.changes ? jsonResp({ ok: true }) : jsonResp({ message: "stale revision" }, 409);
}

async function deliverGroups(db: D1Database, env: Env, now: number): Promise<Response> {
  type Delivery = { id: string; group_id: string; email: string; subject: string; body: string; shared: number };
  const deliveries = await db.prepare(`SELECT id,group_id,email,subject,body,shared FROM group_deliveries
    WHERE sent IS NULL AND due<=? AND attempt_until<=? ORDER BY due LIMIT 25`).bind(now, now).all<Delivery>();
  const dashboard = requireBaseUrl(env) + "/groups";
  let sent = 0;
  let failures = 0;
  for (const delivery of deliveries.results) {
    const claim = await db.prepare("UPDATE group_deliveries SET attempt_until=? WHERE id=? AND sent IS NULL AND attempt_until<=?")
      .bind(now + 600000, delivery.id, now).run();
    if (!claim.meta.changes) continue;
    const row = await loadGroup(db, delivery.group_id);
    const active = delivery.shared ? row?.published : row?.draft;
    const subscription = delivery.shared ? await db.prepare("SELECT preference,frequency FROM group_subscriptions WHERE group_id=? AND email=?")
      .bind(delivery.group_id, delivery.email).first<{ preference: string; frequency: string }>() : null;
    const subscribed = delivery.shared ? subscription?.preference : row?.owner_preference || JSON.stringify(allNotices);
    if (!active || !row || !await getUser(env.SUBS, row.owner) || !subscribed || !parseConfig(active).enabled || !await getUser(env.SUBS, delivery.email) ||
        !isConfirmed(await getSub(env.SUBS, delivery.email)) || await isSuppressed(env.SUBS, delivery.email)) {
      await db.prepare("DELETE FROM group_deliveries WHERE id=?").bind(delivery.id).run();
      continue;
    }
    const config = parseConfig(active);
    const allowed = new Set(config.sources.filter(source => source.status === "ready").map(source => source.url));
    const preference = JSON.parse(subscribed) as Preference;
    const changes = (JSON.parse(delivery.body) as (Change | Change[])[]).flat()
      .filter(change => allowed.has(change.url) && matches(change, preference));
    if (!changes.length) {
      await db.prepare("DELETE FROM group_deliveries WHERE id=?").bind(delivery.id).run();
      continue;
    }
    const digest = buildGroupDigest({
      groupName: config.name, changes, dashboardUrl: dashboard,
      frequency: delivery.shared ? subscription?.frequency : config.frequency,
      sourceNames: Object.fromEntries(monitorSources(config).map(source => [source.url, source.name])),
      typeOrder: config.taxonomy?.types || [],
    });
    const outcome = await sendMail(env, delivery.email, digest.subject, digest.html, digest.text, {},
      await sha256(delivery.id));
    if (outcome.ok) {
      await db.prepare("UPDATE group_deliveries SET sent=? WHERE id=?").bind(now, delivery.id).run();
      sent++;
    } else failures++;
  }
  await db.prepare("DELETE FROM group_deliveries WHERE sent<?").bind(now - 30 * 24 * HOUR).run();
  return jsonResp({ sent, failures }, failures ? 502 : 200);
}

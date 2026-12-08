import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../dist/worker.test.mjs";

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../group-migrations/0001_groups.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../group-migrations/0002_skill_preferences.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    const statement = sqlite.prepare(sql);
    function bind(...args) {
      return {
        async first(field) {
          const row = statement.get(...args);
          return field ? row?.[field] ?? null : row ?? null;
        },
        async all() { return { results: statement.all(...args) }; },
        async run() { return { meta: statement.run(...args) }; },
      };
    }
    return { bind, ...bind() };
  },
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};
const hash = (value) => createHash("sha256").update(value).digest("hex");
const users = ["owner@domain.net", "reader@domain.net"];
const kv = new Map();
const limits = new Map();
const expires = Math.floor(Date.now() / 1000) + 3600;
const env = {
  GROUPS: db,
  GROUP_RUNNER_TOKEN: "runner-secret",
  ADMIN_PASSWORD_HASH: hash("admin password"),
  ADMIN_SESSION_SECRET: "test-session-secret-at-least-32-chars",
  PUBLIC_BASE_URL: "https://notify.example.org",
  MAIL_FROM_ADDRESS: "notices@domain.net",
  RESEND_API_KEY: "test",
  UNSUB_SECRET: "test-unsubscribe-signing-key",
  SUBS: { get: async key => kv.get(key) ?? null, put: async (key, value) => { kv.set(key, value); }, delete: async key => { kv.delete(key); } },
  RATE: {
    idFromName: name => name,
    get: key => ({ async fetch(url) {
      const count = (limits.get(key) || 0) + 1;
      limits.set(key, count);
      return Response.json({ allowed: count <= Number(new URL(url).searchParams.get("limit")) });
    } }),
  },
};
const signature = createHmac("sha256", env.ADMIN_SESSION_SECRET)
  .update(`admin:${env.ADMIN_PASSWORD_HASH}:${expires}`).digest("hex");
const admin = `__Host-yds_admin=${expires}.${signature}`;
for (const email of users) {
  kv.set(`session:${hash(email)}`, JSON.stringify({ email, exp: expires * 1000 }));
  kv.set(`user:${email}`, JSON.stringify({ email, status: "confirmed", createdAt: "2025-01-01T00:00:00.000Z" }));
  kv.set(`sub:${email}`, JSON.stringify({ email, status: "confirmed" }));
}
const mail = [];
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://api.resend.com/emails");
  assert.ok(init.headers["Idempotency-Key"]);
  mail.push(JSON.parse(init.body));
  return new Response("{}");
};

function call(path, { actor, form, result, token } = {}) {
  const headers = new Headers({ Origin: env.PUBLIC_BASE_URL });
  if (actor) headers.set("Cookie", actor === admin ? admin : `yds_sid=${actor}`);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (result) headers.set("Content-Type", "application/json");
  return worker.fetch(new Request(env.PUBLIC_BASE_URL + path, {
    headers, method: form || result ? "POST" : "GET",
    body: form ? new URLSearchParams(form) : result ? JSON.stringify(result) : undefined,
  }), env);
}

const [owner, reader] = users;
const group = (actor, form) => call("/groups", { actor, form });
const manage = form => call("/admin/groups", { actor: admin, form });
const runner = result => call("/api/group-runner", { token: env.GROUP_RUNNER_TOKEN, result });
const stored = () => sqlite.prepare("SELECT * FROM notification_groups WHERE id != 'yds'").get();
const ownerAction = (action, values = {}) => {
  const { id, revision } = stored();
  return group(owner, { action, id, revision: String(revision), ...values });
};
const review = action => {
  const { id, revision } = stored();
  return manage({ action, id, revision: String(revision) });
};
const save = (updates = {}) => {
  const { id, revision, draft, published } = stored();
  return runner({ id, revision, draft: JSON.parse(draft).sources, published: JSON.parse(published || "null")?.sources, ...updates });
};

assert.equal((await group(owner, { action: "create", name: "校园公告" })).status, 403);
assert.equal((await call("/admin/groups", { actor: owner, form: { action: "grant", email: owner } })).status, 302);
assert.equal((await manage({ action: "grant", email: owner })).status, 303);
const permissions = await (await call("/admin/groups?view=permissions&q=OWNER", { actor: admin })).text();
assert.match(permissions, /owner@domain\.net/);
assert.equal((await manage({ action: "revoke", email: owner })).status, 400);
const created = await group(owner, { action: "create", name: "校园公告" });
assert.equal(created.status, 303);
const editor = created.headers.get("Location");
assert.match(editor, /view=mine&done=create&id=/);
const editorHtml = await (await call(editor, { actor: owner })).text();
assert.match(editorHtml, /class="workspace-main settings-workspace"/);
assert.doesNotMatch(editorHtml, /radial-gradient\(/);
assert.match(editorHtml, /添加并试抓/);
assert.match(editorHtml, /自动生成分类/);
assert.doesNotMatch(await (await call(editor, { actor: reader })).text(), /校园公告/);
const invalidUrl = await ownerAction("add", { urls: "https://site.net/news\n没有协议的网址" });
assert.equal(invalidUrl.status, 400);
assert.match(await invalidUrl.text(), new RegExp(`/groups\\?view=mine&amp;id=${stored().id}`));
assert.equal((await ownerAction("add", { urls: "https://site.net/announcements\nhttps://site.net/feed" })).status, 303);
assert.equal(JSON.parse(stored().draft).sources.length, 2);
assert.ok(!(await (await group(reader)).text()).includes("校园公告"));
assert.equal((await group(reader, { action: "subscribe", id: stored().id })).status, 404);
assert.equal((await call("/api/group-runner", { token: "admin-secret" })).status, 401);
const tasks = (await (await runner()).json()).groups;
assert.equal(tasks.length, 1);
assert.ok(Number(kv.get("meta:group-runner:last-seen")) > 0);
assert.ok(!Object.hasOwn(tasks[0], "owner"));
const scanned = JSON.parse(stored().draft).sources.map((source, index) => ({
  ...source, status: "ready", detail: "通过", sample: "样本", prompt: `提示词 ${index}`, baseline: hash(String(index)), checked: true,
}));
assert.equal((await save({ draft: scanned, taxonomy: { roles: ["学生"], types: [""] } })).status, 200);
{
  const nextCheck = sqlite.prepare("SELECT next_check AS n FROM notification_groups WHERE id=?").get(stored().id).n;
  assert.ok(Math.abs(nextCheck - (Date.now() + 24 * 3600000)) < 5 * 60 * 1000, "默认检查间隔应为 24 小时");
}
assert.equal(JSON.parse(stored().draft).taxonomyPending, true);
assert.match(await (await call(editor, { actor: owner })).text(), /等待从网站样本生成分类/);
sqlite.prepare("UPDATE notification_groups SET next_check=0 WHERE id=?").run(stored().id);
assert.ok((await (await runner()).json()).groups.some(group => group.id === stored().id));
const generated = { roles: ["学生", "教师"], types: ["报名", "结果"] };
env.GROUP_CHECK_HOURS = "48";
assert.equal((await save({ taxonomy: generated })).status, 200);
{
  const nextCheck = sqlite.prepare("SELECT next_check AS n FROM notification_groups WHERE id=?").get(stored().id).n;
  assert.ok(Math.abs(nextCheck - (Date.now() + 48 * 3600000)) < 5 * 60 * 1000, "GROUP_CHECK_HOURS=48 应生效");
}
delete env.GROUP_CHECK_HOURS;
assert.deepEqual(JSON.parse(stored().draft).taxonomy, generated);
assert.equal(JSON.parse(stored().draft).taxonomyPending, false);
assert.match(await (await call(editor, { actor: owner })).text(), /value="学生"/);
assert.equal((await ownerAction("enable")).status, 303);
env.SUBSCRIBE_API_TOKEN = "shared-runner-secret";
assert.equal((await call("/api/group-runner", { token: env.SUBSCRIBE_API_TOKEN })).status, 401);
delete env.SUBSCRIBE_API_TOKEN;
const runnerToken = env.GROUP_RUNNER_TOKEN;
try {
  delete env.GROUP_RUNNER_TOKEN;
  env.SUBSCRIBE_API_TOKEN = "shared-runner-secret";
  assert.equal((await call("/api/group-runner", { token: env.SUBSCRIBE_API_TOKEN })).status, 200);
  assert.match(await (await call(editor, { actor: owner })).text(), /重新试抓/);
  delete env.SUBSCRIBE_API_TOKEN;
  const offline = await (await call(editor, { actor: owner })).text();
  assert.match(offline, /试抓服务尚未启用/);
  assert.doesNotMatch(offline, /申请公开<\/button>/);
  assert.equal((await ownerAction("request-public", { confirm: "yes" })).status, 503);
} finally {
  env.GROUP_RUNNER_TOKEN = runnerToken;
}
assert.equal((await ownerAction("request-public", { confirm: "yes" })).status, 303);
assert.equal((await review("approve")).status, 409);
const pendingUrl = "/admin/groups?view=pending&q=" + encodeURIComponent("校园公告");
const pending = await (await call(pendingUrl, { actor: admin })).text();
assert.match(pending, /提示词 0/);
assert.doesNotMatch(pending, /通过并公开/);
const blocked = scanned.map((source, index) => index ? source : { ...source, status: "blocked", detail: "robots.txt 禁止抓取", checked: false });
assert.equal((await save({ draft: blocked })).status, 200);
assert.match(await (await call(editor, { actor: owner })).text(), /网址复检未通过/);
assert.match(await (await call(pendingUrl, { actor: admin })).text(), /网址复检未通过/);
assert.equal((await save({ draft: scanned })).status, 200);
assert.match(await (await call(pendingUrl, { actor: admin })).text(), /通过并公开/);
assert.equal((await review("approve")).status, 303);
assert.equal((await ownerAction("rename", { name: "新版校园公告" })).status, 303);
assert.equal(JSON.parse(stored().draft).name, "新版校园公告");
const publicAdmin = await (await call("/admin/groups?view=public", { actor: admin })).text();
assert.match(publicAdmin, /校园公告/);
assert.doesNotMatch(publicAdmin, /新版校园公告/);
assert.equal((await review("unlist")).status, 400);
const directory = await (await group(reader)).text();
assert.ok(directory.includes(owner) && directory.includes("校园公告") && !directory.includes("提示词 0"));
assert.equal((await group(reader, { action: "subscribe", id: stored().id, mode:"selected", frequency:"instant" })).status,400);
assert.equal((await group(reader, { action: "subscribe", id: stored().id, mode:"selected", roles:"学生",types:"报名", frequency: "instant" })).status, 303);
const changes = [{ url: scanned[0].url, summary: "公告更新",roles:["学生"],types:["报名"] }];
await save({ publicChanges:[{url:scanned[0].url,summary:"教师报名",roles:["教师"],types:["报名"]}] });
await save({ publicChanges:[{url:scanned[0].url,summary:"学生获奖",roles:["学生"],types:["结果"]}] });
await runner({action:"deliver"});
assert.equal(mail.length,0);
assert.equal((await save({ publicChanges: changes, evaluated: true, candidate: "写明更新日期", evidence: "原文给出了新日期" })).status, 200);
assert.match(await (await call(editor, { actor: owner })).text(), /评估依据.*原文给出了新日期/);
assert.equal(JSON.parse(stored().skill).evaluated, 1);
assert.equal((await runner({ action: "deliver" })).status, 200);
assert.equal((await runner({ action: "deliver" })).status, 200);
assert.equal(mail.length, 1);
assert.deepEqual(mail[0].to, [reader]);
const historyPath = `/api/skills/${stored().id}/notices`;
const historyResponse = await call(historyPath, { actor: reader });
const history = await historyResponse.text();
assert.match(historyResponse.headers.get("Cache-Control"), /\bno-store\b/);
assert.match(history, /noindex,nofollow/);
assert.match(history, /aria-label="适用人员"/);
assert.match(history, /aria-label="通知类型"/);
assert.match(history, /<li class="nc">/);
assert.doesNotMatch(history, /radial-gradient/);
assert.match(history,/公告更新/);
assert.doesNotMatch(history,/教师报名|学生获奖/);
assert.equal((await call(historyPath)).status, 302);
assert.ok(mail[0].subject.startsWith("[MeoNotifier]"));
{
  const richDay = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const richDetail = new URL("/notice.htm", scanned[0].url).href;
  const richChanges = [
    { url: scanned[0].url, title: "国家奖学金申报启动", summary: "符合条件的硕士生可申报", detailUrl: richDetail,
      action: "按期提交申请表与成绩单", roles: ["学生"], types: ["报名"], aiUrgency: "critical",
      aiEvents: [{ date: richDay, kind: "deadline", label: "申报截止" }],
      attachments: [{ name: "申请表", url: new URL("/apply.pdf", scanned[0].url).href }] },
    { url: scanned[0].url, title: "国家奖学金申报启动", summary: "符合条件的硕士生可申报", detailUrl: richDetail,
      roles: ["学生"], types: ["报名"] },
    { url: scanned[1].url, title: "学位论文答辩安排", summary: "答辩时间与地点有调整", roles: ["学生"],
      types: ["报名"], changeKind: "changed" },
    { url: scanned[1].url, title: "教师事务", summary: "与学生无关", roles: ["教师"], types: ["结果"] },
  ];
  sqlite.prepare("INSERT INTO group_deliveries(id,group_id,email,subject,body,due,shared) VALUES (?,?,?,?,?,?,1)")
    .run("digest-rich", stored().id, reader, "[MeoNotifier] 校园公告 · 网站更新", JSON.stringify(richChanges), Date.now());
  assert.equal((await runner({ action: "deliver" })).status, 200);
  assert.equal(mail.length, 2);
  const digest = mail[1];
  assert.match(digest.subject, /^\[MeoNotifier\] 校园公告 · 本期 2 条 · \d+月\d+日$/);
  assert.match(digest.html, /非官方通知汇总/);
  assert.match(digest.html, /本期概览/);
  assert.match(digest.html, /监控来源/);
  assert.match(digest.html, /近期截止[\s\S]*申报截止[\s\S]*3 天后/);
  assert.match(digest.html, /适用人员[\s\S]*学生/);
  assert.match(digest.html, /通知类型[\s\S]*报名/);
  assert.match(digest.html, /notice\.htm[^>]*>国家奖学金申报启动/);
  assert.match(digest.html, /apply\.pdf[^>]*>申请表/);
  assert.match(digest.html, /按期提交申请表与成绩单/);
  assert.match(digest.html, /管理订阅与筛选/);
  assert.doesNotMatch(digest.html, /教师事务/);
  assert.equal((digest.html.match(/国家奖学金申报启动/g) || []).length, 2, "重复内容应合并为一条");
  assert.equal((digest.text.match(/^\[\d\] /gm) || []).length, 2);
  assert.match(digest.text, /管理订阅 /);
}
assert.equal((await ownerAction("apply-skill")).status, 303);
assert.equal(JSON.parse(stored().skill).version, 2);
assert.equal((await ownerAction("rollback-skill")).status, 303);
assert.equal(JSON.parse(stored().skill).guidance, "先写本轮发生的实质变化，再写原文明确给出的日期、对象或下一步行动。");
assert.equal((await group(reader, { action: "subscribe", id: stored().id, frequency: "daily" })).status, 303);
assert.match(await (await call("/groups?view=subscribed", { actor: reader })).text(), /value="daily" selected/);
const roleAndType = new URLSearchParams({ role: "学生", type: "报名" });
const filteredHistory = await (await call(`${historyPath}?${roleAndType}`, { actor: reader })).text();
assert.match(filteredHistory, /公告更新/);
assert.doesNotMatch(filteredHistory, /教师报名|学生获奖/);
assert.match(filteredHistory, /筛选出 <strong>1<\/strong>/);
assert.match(filteredHistory, /role=[^"]+" aria-current="true"/);
assert.match(filteredHistory, /type=[^"]+" aria-current="true"/);
const emptyFilter = new URLSearchParams({ role: "教师", type: "结果" });
assert.match(await (await call(`${historyPath}?${emptyFilter}`, { actor: reader })).text(), /没有符合筛选条件的通知/);
assert.equal((await save({ publicChanges: changes })).status, 200);
assert.equal((await save({ publicChanges: [{ ...changes[0], summary: "第二条公告" }] })).status, 200);
assert.equal(JSON.parse(stored().skill).evaluated, 1);
const digest = sqlite.prepare("SELECT body FROM group_deliveries WHERE sent IS NULL").all();
assert.equal(digest.length, 1);
assert.equal(JSON.parse(digest[0].body).flat().length, 2);
const unsubExpiry = Math.floor(Date.now() / 1000) + 3600;
const unsubSignature = createHmac("sha256", env.UNSUB_SECRET)
  .update(`unsub:${reader}:${unsubExpiry}`).digest("hex").slice(0, 32);
const unsubPath = `/unsubscribe?email=${encodeURIComponent(reader)}&token=${unsubExpiry}.${unsubSignature}`;
assert.equal((await call(unsubPath, { form: { action: "unsubscribe" } })).status, 200);
assert.equal(kv.has(`sub:${reader}`), false);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM group_subscriptions WHERE email=?").get(reader).n, 0);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM group_deliveries WHERE email=? AND sent IS NULL").get(reader).n, 0);
assert.equal((await group(reader, { action: "subscribe", id: stored().id })).status, 303);
assert.equal((await save({ publicChanges: changes })).status, 200);
assert.equal((await runner({ action: "deliver" })).status, 200);
assert.equal(mail.length, 2);
assert.equal((await ownerAction("withdraw")).status, 303);
const withdrawnHistory = await call(historyPath, { actor: reader });
assert.equal(withdrawnHistory.status, 404);
assert.doesNotMatch(await withdrawnHistory.text(), /校园公告|公告更新/);
assert.equal((await runner({ action: "deliver" })).status, 200);
assert.equal(mail.length, 2);
assert.ok(!(await (await group(reader)).text()).includes(owner));
assert.equal((await manage({ action: "revoke", email: owner, confirm: "yes" })).status, 303);
assert.equal((await group(owner, { action: "create", name: "其他通知" })).status, 403);
assert.match(await (await call(editor, { actor: owner })).text(), /新版校园公告/);
// A queued probe must preserve its baseline and be discoverable even while paused.
assert.equal((await ownerAction("pause")).status, 303);
const priorBaseline = JSON.parse(stored().draft).sources[0].baseline;
assert.equal((await ownerAction("probe", { index: "0" })).status, 303);
assert.equal(JSON.parse(stored().draft).sources[0].baseline, priorBaseline);
assert.equal(JSON.parse(stored().draft).sources[0].status, undefined);
assert.equal(JSON.parse(stored().draft).taxonomyPending, true);
assert.equal((await (await runner()).json()).groups.length, 1);
assert.equal((await ownerAction("probe", { index: "999" })).status, 400);
assert.equal((await save({ draft: scanned, taxonomy: { roles: ["学生", "管理人员"], types: ["申请"] } })).status, 200);
assert.deepEqual(JSON.parse(stored().draft).taxonomy, {
  roles: ["学生", "教师", "管理人员"], types: ["报名", "结果", "申请"],
});
assert.equal((await ownerAction("enable")).status, 303);
assert.equal((await ownerAction("settings", { frequency: "daily", guidance: "写明截止日期" })).status, 303);
assert.equal(JSON.parse(stored().draft).frequency, "daily");
assert.notEqual(JSON.parse(stored().draft).guidance, "写明截止日期");
assert.equal((await save({ privateChanges: changes })).status, 200);
assert.equal((await save({ privateChanges: [{ ...changes[0], summary: "新的截止日期" }] })).status, 200);
const ownerDigest = sqlite.prepare("SELECT body,due FROM group_deliveries WHERE email=? AND sent IS NULL").all(owner);
assert.equal(ownerDigest.length, 1);
assert.ok(ownerDigest[0].due > Date.now());
assert.equal(JSON.parse(ownerDigest[0].body).flat().length, 2);
assert.equal((await ownerAction("pause")).status, 303);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM group_deliveries WHERE email=? AND sent IS NULL").get(owner).n, 0);
assert.equal((await call("/skills")).status, 302);
const skills = await (await call("/skills", { actor: owner })).text();
assert.match(skills, /科研通知/);
assert.match(skills, /桂电研究生通知汇总/);
assert.match(skills, /新版校园公告/);
assert.match(skills, /href="\/skills\/yds"/);
assert.equal((await group(owner, { action: "create", template: "research", name: "科研通知" })).status, 403);
assert.equal((await manage({ action: "grant", email: owner })).status, 303);
assert.equal((await group(owner, { action: "create", template: "missing", name: "错误模板" })).status, 400);
assert.equal((await group(owner, { action: "create", template: "research", name: "科研通知" })).status, 303);
const research = sqlite.prepare("SELECT * FROM notification_groups WHERE json_extract(draft,'$.templateId')='research'").get();
const researchConfig = JSON.parse(research.draft);
assert.equal(researchConfig.sources.length, 6);
assert.ok(researchConfig.sources.every(source => source.prompt.includes("截止")));
assert.ok(researchConfig.sources.some(source => source.url.endsWith("/gra/6069/list.htm")));
assert.ok(researchConfig.sources.every(source => !source.url.includes("/jwc/")));
assert.equal(researchConfig.enabled, false);
assert.match(await (await call(`/groups?view=mine&id=${research.id}`, { actor: owner })).text(), /保存通知设置/);
assert.doesNotMatch(await (await call(`/groups?view=mine&id=${research.id}`, { actor: reader })).text(), /保存通知设置/);
const updatedEditor = await (await call(`/groups?view=mine&id=${research.id}`, { actor: owner })).text();
assert.doesNotMatch(updatedEditor, /radial-gradient/);
assert.equal((updatedEditor.match(/<main[ >]/g) || []).length, 1);
assert.equal((updatedEditor.match(/<h1>/g) || []).length, 1);
assert.equal((updatedEditor.match(/class="source-item"/g) || []).length, 6);
assert.match(updatedEditor, /data-guard/);
assert.match(updatedEditor, /查看监控规则和样本/);
const searchResult = await (await call("/skills?q=" + encodeURIComponent("科研"), { actor: owner })).text();
assert.ok(searchResult.includes(`id=${research.id}`));
assert.doesNotMatch(searchResult, /新版校园公告/);
const enabledOnly = await (await call("/skills?status=enabled", { actor: owner })).text();
assert.ok(!enabledOnly.includes(`id=${research.id}`));
const hostileQuery = '<script>alert(1)</script>';
assert.ok(!(await (await call("/skills?q=" + encodeURIComponent(hostileQuery), { actor: owner })).text()).includes(hostileQuery));
const returnToOverview = await group(owner, { action: "pause", id: research.id, revision: String(research.revision), return: "overview" });
assert.equal(returnToOverview.headers.get("Location"), "/skills?done=pause");
const liveResearch = sqlite.prepare("SELECT revision FROM notification_groups WHERE id=?").get(research.id);
const settingsBack = await group(owner, { action: "settings", id: research.id, revision: String(liveResearch.revision), frequency: "weekly", guidance: "写出日期" });
assert.ok(settingsBack.headers.get("Location").endsWith("#skill-delivery"));
const researchSources = researchConfig.sources.map(source => ({
  ...source, status: "ready", detail: "通过", sample: "科研申请样本", baseline: hash(source.url), checked: true,
}));
const researchRow = () => sqlite.prepare("SELECT * FROM notification_groups WHERE id=?").get(research.id);
assert.equal((await runner({ id: research.id, revision: researchRow().revision, draft: researchSources })).status, 200);
assert.equal((await group(owner, { action: "enable", id: research.id, revision: String(researchRow().revision) })).status, 303);
const researchSource = researchSources[0].url;
const detailUrl = new URL("/article.htm", researchSource).href;
assert.equal((await runner({ id: research.id, revision: researchRow().revision, draft: researchSources, privateChanges: [
  { url: researchSource, title: "科研项目申报", summary: "本年度项目开放申请", detailUrl, action: "提交申请书",
    roles: ["研究生"], types: ["项目申报"], aiUrgency: "high", changeKind: "changed",
    attachments: [{ name: "申请表", url: new URL("/application.pdf", researchSource).href }, { name: "外站链接", url: "https://other.test/a.pdf" }],
    aiEvents: [{ date: "2027-01-08", kind: "deadline", label: "申报截止" }, { date: "2027-01-12", kind: "event", label: "项目答辩" },
      { date: "2027-02-31", kind: "deadline", label: "无效日期" }] },
  { url: researchSources[1].url, title: "普通动态", summary: "学术活动的日常动态", aiUrgency: "normal" },
] })).status, 200);
const researchPath = `/api/skills/${research.id}`;
const researchArchive = await (await call(`${researchPath}/notices?important=1`, { actor: owner })).text();
assert.match(researchArchive, /监控来源[\s\S]*桂电科研院/);
assert.match(researchArchive, /通知来源/);
assert.match(researchArchive, /article\.htm[^>]*>科研项目申报/);
assert.match(researchArchive, /提交申请书[\s\S]*application\.pdf[^>]*>申请表/);
assert.doesNotMatch(researchArchive, /普通动态|external\.test|other\.test|无效日期/);
assert.match(researchArchive, /日历视图/);
const researchMonth = await (await call(`${researchPath}/notices?view=cal&m=2027-01`, { actor: owner })).text();
assert.match(researchMonth, /id="d-2027-01-08"/);
assert.match(researchMonth, /id="d-2027-01-12"/);
const readLink = pattern => new URL(researchArchive.match(pattern)[1].replaceAll("&amp;", "&"), env.PUBLIC_BASE_URL);
const rssLink = readLink(/href="([^"]+)"[^>]*>订阅 RSS/);
const calendarLink = readLink(/href="([^"]+)"[^>]*>打开个人日历订阅地址/);
assert.equal((await call(rssLink.pathname)).status, 401);
const researchRss = await call(rssLink.pathname + rssLink.search);
assert.match(researchRss.headers.get("Cache-Control"), /no-store/);
assert.match(await researchRss.text(), /<title>科研项目申报<\/title>/);
const researchIcs = await (await call(calendarLink.pathname + calendarLink.search)).text();
assert.match(researchIcs, /DTSTART;VALUE=DATE:20270108[\s\S]*TRIGGER:-P3D[\s\S]*DTSTART;VALUE=DATE:20270112/);
assert.doesNotMatch(researchIcs, /普通动态|UID:schedule:/);
calendarLink.searchParams.delete("skill");
assert.equal((await call(calendarLink.pathname + calendarLink.search)).status, 401);
assert.equal((await call(`${researchPath}/notices`, { actor: reader })).status, 404);
const ydsPath = "/api/skills/yds/sources";
kv.set("feed:notices", JSON.stringify({ notices: [
  { uid: "student-registration", title: "学生提交报名材料", date: "2026-11-25", category: "报名参赛", audiences: ["student"] },
  { uid: "advisor-registration", title: "导师确认参赛名单", date: "2026-11-26", category: "报名参赛", audiences: ["advisor"] },
] }));
const ydsFilter = new URLSearchParams({ role: "参赛学生", type: "报名参赛" });
const ydsHistory = await (await call(`/api/skills/yds/notices?${ydsFilter}`, { actor: reader })).text();
assert.match(ydsHistory, /<li class="nc">/);
assert.match(ydsHistory, /学生提交报名材料/);
assert.doesNotMatch(ydsHistory, /导师确认参赛名单/);
assert.equal((await call(ydsPath,{actor:reader,form:{revision:"0",urls:"https://example.org/"}})).status,403);
assert.equal((await call(ydsPath,{actor:admin,form:{revision:"0",urls:"https://example.org/"}})).status,303);
assert.match(await (await call(ydsPath,{actor:reader})).text(),/https:\/\/example.org/);
assert.equal((await call(ydsPath,{actor:admin,form:{revision:"0",urls:""}})).status,409);
const jobPath = "/api/skills/yds/suggestions";
assert.equal((await call(jobPath,{actor:reader})).status,403);
assert.equal((await call(jobPath,{actor:admin})).status,200);
const jobs = [];
env.SKILL_QUEUE = { send: async id => jobs.push(id) };
const proposed = "摘要中保留样本中明确给出的时间。";
env.AI = { run: async (_, input) => ({response:JSON.stringify(input.messages[0].content.includes("独立审查")
  ? {approved:true,quote:"样本"} : {candidate:proposed})}) };
const consume = id => worker.queue({messages:[{body:id,ack(){},retry(){throw new Error("unexpected retry");}}]},env);
const yds = () => sqlite.prepare("SELECT * FROM notification_groups WHERE id='yds'").get();
const samples = JSON.parse(yds().draft).sources.map(source => ({...source,status:"ready",detail:"通过",sample:"样本",prompt:"关注报名",baseline:hash("yds"),checked:true}));
const scannedYds = await runner({id:"yds",revision:yds().revision,draft:samples,taxonomy:generated,privateChanges:[{url:samples[0].url,summary:"报名开放",roles:["student"],types:["报名参赛"]}]});
assert.equal(scannedYds.status,200);
assert.deepEqual(JSON.parse(yds().draft).taxonomy.roles, ["student", "advisor", "admin", "organizer"]);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM group_deliveries WHERE group_id='yds'").get().n,0);
assert.equal((await (await call("/api/group-runner?notices=yds",{token:env.GROUP_RUNNER_TOKEN})).json()).notices.length,1);
const suggest = suggestion => call(jobPath,{actor:admin,form:{revision:String(yds().revision),suggestion}});
assert.equal((await suggest("摘要写出截止时间")).status,303);
assert.equal((await suggest("保留原文中的日期")).status,303);
await consume(jobs[0]);
const appliedRevision = yds().revision;
assert.equal(JSON.parse(yds().draft).guidance,proposed);
await consume(jobs[0]);
assert.equal(yds().revision,appliedRevision);
await consume(jobs[1]);
assert.equal(sqlite.prepare("SELECT status FROM skill_jobs WHERE id=?").get(jobs[1]).status,"stale");
assert.equal((await call(jobPath,{actor:admin,form:{revision:String(appliedRevision),rollback:jobs[0]}})).status,303);
assert.equal(JSON.parse(yds().draft).guidance,"");
assert.equal((await suggest("绕过网站限制")).status,303);
await consume(jobs[2]);
assert.equal(sqlite.prepare("SELECT status FROM skill_jobs WHERE id=?").get(jobs[2]).status,"rejected");
const liveRules = stored();
sqlite.prepare("UPDATE notification_groups SET published=draft,visibility='public' WHERE id=?").run(liveRules.id);
const groupJobPath = `/api/skills/${liveRules.id}/suggestions`;
const submitGroupRule = () => call(groupJobPath, { actor: owner, form: {
  revision: String(stored().revision), suggestion: "保留原文时间",
} });
const queueStart = jobs.length;
for (let index = 0; index < 5; index++) assert.equal((await submitGroupRule()).status, 303);
assert.equal((await submitGroupRule()).status, 429);
assert.equal(jobs.length, queueStart + 5);
const publishedBefore = stored().published;
await consume(jobs[queueStart]);
assert.equal(JSON.parse(stored().draft).guidance, proposed);
assert.equal(stored().published, publishedBefore);
limits.set(`skill:suggestions:${owner}`, 20);
assert.equal((await submitGroupRule()).status, 429);
assert.equal(jobs.length, queueStart + 5);
const retained = { url: researchSource, prompt: "保留自定义规则", baseline: hash(researchSource), status: "ready" };
const oldResearch = JSON.stringify({ ...researchConfig, sources: [
  { url: "https://www.guet.edu.cn/jwc/", prompt: "旧教务处" },
  { url: "https://www.guet.edu.cn/nyy/", prompt: "旧南研院首页" },
  retained,
] });
sqlite.prepare("UPDATE notification_groups SET draft=?,published=?,visibility='pending' WHERE id=?").run(oldResearch, oldResearch, research.id);
sqlite.exec(readFileSync(new URL("../group-migrations/0003_research_public_sources.sql", import.meta.url), "utf8"));
const migrated = researchRow();
assert.deepEqual(JSON.parse(migrated.draft).sources, [
  { url: "https://www.guet.edu.cn/gra/6069/list.htm", prompt: "" },
  { url: "https://www.guet.edu.cn/nyy/tzgg_6488/list.htm", prompt: "" },
  retained,
]);
assert.equal(JSON.parse(migrated.draft).taxonomyPending, true);
assert.equal(migrated.visibility, "public");
assert.deepEqual(JSON.parse(migrated.published).sources.map(source => source.url), ["https://www.guet.edu.cn/nyy/", researchSource]);
console.log("通知组 E2E 通过");

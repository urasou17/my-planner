// activity.js の動作確認（Discord にも Firebase にもつながず、偽の Discord と偽のデータベースで試す）
const assert = require("node:assert/strict");
const { createActivityApi } = require("../activity");

const DEL = Symbol("delete");
const FieldValue = { delete: () => DEL, serverTimestamp: () => ({ toMillis: () => 1 }) };
const clone = (v) => (v && typeof v === "object" && !v.toMillis
  ? (Array.isArray(v) ? v.map(clone) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])))
  : v);
function fakeDb() {
  const data = new Map();
  let auto = 0;
  const snap = (path) => {
    const v = data.get(path);
    return { id: path.split("/").pop(), exists: v !== undefined, data: () => clone(v), get: (k) => (v ? v[k] : undefined) };
  };
  const apply = (path, obj, merge) => {
    if (merge && !data.has(path)) throw new Error("NOT_FOUND " + path);
    const cur = merge ? clone(data.get(path)) : {};
    for (const [k, v] of Object.entries(obj)) {
      const keys = k.split(".");
      let o = cur;
      for (const kk of keys.slice(0, -1)) o = o[kk] = o[kk] || {};
      if (v === DEL) delete o[keys.at(-1)]; else o[keys.at(-1)] = v;
    }
    data.set(path, cur);
  };
  const ref = (path) => ({ path, get: async () => snap(path), set: async (o) => apply(path, o, false), update: async (o) => apply(path, o, true), delete: async () => { data.delete(path); } });
  return {
    data,
    doc: ref,
    collection: (p) => ({
      doc: () => ref(`${p}/auto${++auto}`),
      get: async () => {
        const docs = [...data.keys()].filter((k) => k.startsWith(p + "/") && k.split("/").length === p.split("/").length + 1).map(snap);
        return { docs };
      }
    }),
    batch: () => {
      const ops = [];
      return { update: (r, o) => ops.push(() => apply(r.path, o, true)), commit: async () => ops.forEach((f) => f()) };
    }
  };
}

// 偽の Discord（code → access_token、access_token → そのサーバーのメンバー情報）
const USERS = {
  codeHost: { token: "tkHost", user: { id: "111000000000000001", username: "urasou" }, nick: null },
  codeAlice: { token: "tkAlice", user: { id: "222000000000000001", username: "alice", global_name: "ありす" }, nick: "アリス" },
  codeBob: { token: "tkBob", user: { id: "333000000000000001", username: "bob" }, nick: null }
};
const calls = [];
async function fakeFetch(url, init = {}) {
  calls.push(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
  if (url === "https://discord.com/api/oauth2/token") {
    const f = new URLSearchParams(init.body);
    assert.equal(f.get("client_secret"), "SECRET");
    assert.equal(f.get("client_id"), "999");
    const u = USERS[f.get("code")];
    return u ? json(200, { access_token: u.token }) : json(400, { error: "invalid_grant" });
  }
  const m = /\/users\/@me\/guilds\/(\d+)\/member$/.exec(url);
  if (m) {
    const u = Object.values(USERS).find((x) => init.headers.Authorization === `Bearer ${x.token}`);
    if (!u || m[1] !== "900000000000000001") return json(404, { message: "Unknown Guild" });
    return json(200, { user: u.user, nick: u.nick });
  }
  return json(404, {});
}

let NOW = Date.UTC(2026, 11, 12, 3, 0);
function setup(secret = "SECRET") {
  const db = fakeDb();
  db.data.set("discordGuilds/900000000000000001", { sid: "H" });
  db.data.set("spaces/H", { hostUid: "H", name: "遊び", discordGuild: "900000000000000001", hostDiscordId: "111000000000000001" });
  db.data.set("spaces/H/members/host", { name: "ホスト", order: 0 });
  db.data.set("spaces/H/dates/d1", { date: "2026-12-20", note: "梅田", answers: { host: "o" } });
  db.data.set("spaces/H/dates/d2", { date: "2026-12-21", answers: {} });
  const api = createActivityApi({ db, FieldValue, clientId: "999", clientSecret: secret, fetchFn: fakeFetch, now: () => NOW });
  const login = async (code) => api.handle("/token", { code, guildId: "900000000000000001" });
  const call = (route, session, body) => api.handle(`/${route}`, body, `Bearer ${session}`);
  return { db, api, login, call };
}

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

(async () => {
  await test("ログイン: code を確かめ、名簿に自動で入り、通行証と今の状態を返す", async () => {
    const s = setup();
    const r = await s.login("codeAlice");
    assert.equal(r.status, 200);
    assert.equal(r.json.access_token, "tkAlice");
    assert.equal(r.json.me, "d_222000000000000001");
    assert.equal(r.json.isHost, false);
    assert.equal(r.json.spaceName, "遊び");
    assert.equal(s.db.data.get("spaces/H/members/d_222000000000000001").name, "アリス");
    assert.deepEqual(r.json.dates.map((d) => d.id).sort(), ["d1", "d2"]);
    assert.ok(typeof r.json.session === "string" && r.json.session.includes("."));
    assert.ok(!JSON.stringify(r.json).includes("SECRET"));
  });

  await test("ログイン: ホストは名簿の host になり、新しい名簿は作らない", async () => {
    const s = setup();
    const r = await s.login("codeHost");
    assert.equal(r.json.me, "host");
    assert.equal(r.json.isHost, true);
    assert.equal(s.db.data.has("spaces/H/members/d_111000000000000001"), false);
  });

  await test("ログイン: 間違った code・別のサーバー・DM・連携していないサーバーは断る", async () => {
    const s = setup();
    assert.equal((await s.login("nope")).status, 401);
    assert.equal((await s.api.handle("/token", { code: "codeAlice", guildId: "901000000000000001" })).status, 403);
    assert.equal((await s.api.handle("/token", { code: "codeAlice", guildId: null })).status, 400);
    delete s.db.data.get("spaces/H").discordGuild;
    const r = await s.login("codeAlice");
    assert.equal(r.status, 403);
    assert.match(r.json.error, /連携していません/);
  });

  await test("シークレット未設定なら分かりやすく断る", async () => {
    const s = setup("");
    const r = await s.login("codeAlice");
    assert.equal(r.status, 500);
    assert.match(r.json.error, /シークレット/);
  });

  await test("○△×: 自分の分だけをまとめて変えられる（消すのは null）", async () => {
    const s = setup();
    const { session } = (await s.login("codeAlice")).json;
    let r = await s.call("marks", session, { changes: { d1: "o", d2: "x" } });
    assert.equal(r.status, 200);
    assert.deepEqual(s.db.data.get("spaces/H/dates/d1").answers, { host: "o", d_222000000000000001: "o" });
    assert.equal(s.db.data.get("spaces/H/dates/d2").answers.d_222000000000000001, "x");
    r = await s.call("marks", session, { changes: { d2: null } });
    assert.equal(s.db.data.get("spaces/H/dates/d2").answers.d_222000000000000001, undefined);
    assert.equal(r.json.dates.find((d) => d.id === "d2").answers.d_222000000000000001, undefined);
    // 消された候補日は飛ばす
    r = await s.call("marks", session, { changes: { gone: "o" } });
    assert.equal(r.status, 200);
  });

  await test("○△×: 変な値・多すぎる変更は断る（ほかの人の分は変えようがない）", async () => {
    const s = setup();
    const { session } = (await s.login("codeAlice")).json;
    assert.equal((await s.call("marks", session, { changes: { d1: "maru" } })).status, 400);
    assert.equal((await s.call("marks", session, { changes: { "../x": "o" } })).status, 400);
    assert.equal((await s.call("marks", session, { changes: [] })).status, 400);
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`z${i}`, "o"]));
    assert.equal((await s.call("marks", session, { changes: many })).status, 400);
    assert.equal(s.db.data.get("spaces/H/dates/d1").answers.host, "o");
  });

  await test("通行証: 書き換え・期限切れ・なしは断る。連携を解除したら使えない", async () => {
    const s = setup();
    const { session } = (await s.login("codeAlice")).json;
    const [body, mac] = session.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "222000000000000001", g: "900000000000000001", s: "H", m: "host", h: true, exp: NOW + 1e9 })).toString("base64url");
    assert.equal((await s.call("state", `${forged}.${mac}`)).status, 401);
    assert.equal((await s.call("state", `${body}.xx`)).status, 401);
    assert.equal((await s.api.handle("/state", {}, undefined)).status, 401);
    // 別のシークレットで作った通行証は通らない
    const other = createActivityApi({ db: s.db, FieldValue, clientId: "999", clientSecret: "OTHER", fetchFn: fakeFetch, now: () => NOW });
    assert.equal((await other.handle("/state", {}, `Bearer ${session}`)).status, 401);
    assert.equal((await s.call("state", session)).status, 200);
    NOW += 13 * 3600 * 1000;
    assert.equal((await s.call("state", session)).status, 401);
    NOW -= 13 * 3600 * 1000;
    delete s.db.data.get("spaces/H").discordGuild;
    assert.equal((await s.call("state", session)).status, 403);
  });

  await test("メモ: 書く・自分のメモだけ編集・削除。ホストは全部変えられる", async () => {
    const s = setup();
    const alice = (await s.login("codeAlice")).json.session;
    const bob = (await s.login("codeBob")).json.session;
    const host = (await s.login("codeHost")).json.session;
    let r = await s.call("memo-save", alice, { title: "  持ち物 ", body: "傘" });
    const memo = r.json.memos[0];
    assert.equal(memo.title, "持ち物");
    assert.equal(memo.createdBy, "d_222000000000000001");
    assert.equal((await s.call("memo-save", alice, { title: "  " })).status, 400);
    r = await s.call("memo-save", bob, { id: memo.id, title: "いたずら" });
    assert.equal(r.status, 403);
    assert.equal((await s.call("memo-delete", bob, { id: memo.id })).status, 403);
    r = await s.call("memo-save", alice, { id: memo.id, title: "持ち物（改）", body: "x".repeat(3000) });
    assert.equal(r.json.memos[0].title, "持ち物（改）");
    assert.equal(r.json.memos[0].body.length, 2000);
    r = await s.call("memo-save", host, { id: memo.id, title: "ホストが直した", body: "" });
    assert.equal(r.status, 200);
    r = await s.call("memo-delete", host, { id: memo.id });
    assert.equal(r.json.memos.length, 0);
    assert.equal((await s.call("memo-save", alice, { id: memo.id, title: "a" })).status, 404);
  });

  await test("知らない道は 404。どの道がアクティビティ用かを見分ける", async () => {
    const s = setup();
    assert.equal((await s.api.handle("/nothing", {})).status, 404);
    for (const p of ["/token", "/state", "/marks", "/memo-save", "/memo-delete", "/discord/state"]) assert.equal(s.api.isApiPath(p), true, p);
    for (const p of ["/", "", "/discord"]) assert.equal(s.api.isApiPath(p), false, p);
  });

  console.log(`\n${passed} 件すべて成功`);
})().catch((e) => { console.error(e); process.exit(1); });

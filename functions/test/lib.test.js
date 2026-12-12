// lib.js の動作確認（Firebase につながず、メモリ上の偽データベースで試す）
// 実行: cd functions && npm test
const assert = require("node:assert/strict");
const L = require("../lib");

// ---------- 偽の Firestore ----------
class Ts { constructor(ms) { this.ms = ms; } toMillis() { return this.ms; } static fromMillis(ms) { return new Ts(ms); } }
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }), serverTimestamp: () => new Ts(0) };
function fakeDb() {
  const data = new Map(); // path -> object
  const stats = { reads: 0, writes: 0, deletes: 0 };
  const snap = (path) => {
    const v = data.get(path);
    return {
      id: path.split("/").pop(), exists: v !== undefined, data: () => (v ? { ...v } : undefined),
      get: (k) => (v ? v[k] : undefined), ref: ref(path)
    };
  };
  const apply = (path, obj, merge) => {
    const cur = merge ? { ...(data.get(path) || {}) } : {};
    for (const [k, v] of Object.entries(obj)) cur[k] = v && v[INC] !== undefined ? (cur[k] || 0) + v[INC] : v;
    data.set(path, cur);
  };
  function ref(path) {
    const parts = path.split("/");
    return {
      id: parts.at(-1), path,
      parent: { parent: { id: parts.at(-3) } },
      get: async () => { stats.reads++; return snap(path); },
      set: async (o, opt) => { stats.writes++; apply(path, o, opt && opt.merge); },
      update: async (o) => { stats.writes++; apply(path, o, true); },
      delete: async () => { stats.deletes++; data.delete(path); }
    };
  }
  const query = (match, filters = []) => ({
    where: (f, op, v) => query(match, [...filters, [f, op, v]]),
    get: async () => {
      const docs = [...data.keys()].filter(match).filter((p) => filters.every(([f, op, v]) => {
        const x = data.get(p)[f]; const a = x && x.toMillis ? x.toMillis() : x; const b = v && v.toMillis ? v.toMillis() : v;
        return op === "==" ? a === b : op === ">" ? a > b : op === "<=" ? a <= b : false;
      })).map(snap);
      stats.reads += Math.max(1, docs.length);
      return { docs, size: docs.length };
    }
  });
  return {
    data, stats,
    doc: ref,
    collection: (p) => query((k) => k.startsWith(p + "/") && k.split("/").length === p.split("/").length + 1),
    collectionGroup: (name) => query((k) => k.split("/").at(-2) === name),
    getAll: async (...refs) => { stats.reads += refs.length; return refs.map((r) => snap(r.path)); },
    batch: () => { const ops = []; return { set: (r, o, opt) => ops.push([r.path, o, opt]), commit: async () => { for (const [p, o, opt] of ops) { stats.writes++; apply(p, o, opt && opt.merge); } } }; },
    runTransaction: async (fn) => fn({ get: async (r) => { stats.reads++; return snap(r.path); }, set: (r, o) => { stats.writes++; apply(r.path, o, false); } })
  };
}

function setup(startMs) {
  const db = fakeDb();
  let clock = startMs;
  const queued = [];
  const sent = [];
  const core = L.createCore({
    db, FieldValue, Timestamp: Ts, log: { warn() {}, info() {} }, now: () => clock,
    messaging: { sendEachForMulticast: async (m) => { sent.push(m); return { successCount: m.tokens.length, responses: m.tokens.map((t) => (t === "dead" ? { success: false, error: { code: "messaging/registration-token-not-registered" } } : { success: true })) }; } },
    enqueueTask: async (d, time, id) => { if (!queued.some((q) => q.id === id)) queued.push({ d, time, id }); }
  });
  return { db, core, queued, sent, setClock: (ms) => { clock = ms; } };
}

const M = L.MIN;
const T0 = Date.UTC(2026, 11, 12, 3, 0); // 2026-12-12 12:00 JST
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

(async () => {
  await test("remindersFor: 1時間以内に来る通知だけ選ぶ", () => {
    assert.deepEqual(L.remindersFor(T0 + 90 * M, T0, L.WINDOW).map((r) => r.offset), [60]);
    assert.deepEqual(L.remindersFor(T0 + 30 * M, T0, L.WINDOW).map((r) => r.offset), [5]);
    assert.deepEqual(L.remindersFor(T0 + 3 * M, T0, L.WINDOW), []);        // 5分前はもう過ぎた
    assert.deepEqual(L.remindersFor(T0 + 200 * M, T0, L.WINDOW), []);      // まだ先
  });

  await test("nextChange: 無料枠が戻る時刻（太平洋時間の0時＝日本時間17時）", () => {
    const t = L.nextChange(L.dayKey, T0);
    assert.equal(L.jstLabel(t), "12/12 17:00");
    assert.equal(L.jstLabel(L.nextChange(L.monthKey, T0)), "1/1 17:00");
  });

  await test("60分ごとの確認で、1時間前・5分前の通知が正しい時刻に予約される", async () => {
    const { db, core, queued } = setup(T0);
    db.data.set("users/u1/tasks/a", { title: "レポート", notify: true, done: false, dueTime: "13:30", at: Ts.fromMillis(T0 + 90 * M) });
    db.data.set("users/u1/tasks/b", { title: "完了済み", notify: true, done: true, at: Ts.fromMillis(T0 + 90 * M) });
    db.data.set("users/u1/tasks/c", { title: "通知オフ", notify: false, at: Ts.fromMillis(T0 + 90 * M) });
    db.data.set("users/u1/events/e", { title: "ゼミ", notify: true, start: "12:40", at: Ts.fromMillis(T0 + 40 * M) });
    const r = await core.runSchedule();
    assert.equal(r.queued, 2);
    const byId = Object.fromEntries(queued.map((q) => [q.d.id + q.d.offset, q.time]));
    assert.equal(byId.a60, T0 + 30 * M);
    assert.equal(byId.e5, T0 + 35 * M);
  });

  await test("追加・変更されたとき、すぐ予約する（題名だけの変更では予約し直さない）", async () => {
    const { core, queued } = setup(T0);
    const it = { title: "x", notify: true, at: Ts.fromMillis(T0 + 50 * M), dueTime: "12:50" };
    assert.equal((await core.handleWrite("u1", "tasks", "a", null, it)).queued, 1);
    assert.equal((await core.handleWrite("u1", "tasks", "a", it, { ...it, title: "y" })).queued, 0);
    assert.equal((await core.handleWrite("u1", "tasks", "a", it, { ...it, notify: false })).queued, 0);
    assert.equal(queued.length, 1);
  });

  await test("送る時刻に、削除・完了・時刻変更されていたら送らない。使われていない端末は消す", async () => {
    const { db, core, sent } = setup(T0);
    db.data.set("users/u1/tokens/good", { token: "good" });
    db.data.set("users/u1/tokens/dead", { token: "dead" });
    db.data.set("users/u1/tasks/a", { title: "レポート", notify: true, dueTime: "13:00", at: Ts.fromMillis(T0 + 60 * M) });
    assert.equal((await core.handleSend({ uid: "u1", col: "tasks", id: "a", at: T0 + 60 * M, offset: 60 })).sent, 2);
    assert.equal(sent[0].notification.title, "締め切りまであと1時間");
    assert.equal(sent[0].notification.body, "レポート（13:00締め切り）");
    assert.equal(db.data.has("users/u1/tokens/dead"), false);
    assert.equal((await core.handleSend({ uid: "u1", col: "tasks", id: "a", at: T0 + 99 * M, offset: 5 })).sent, 0); // 時刻が変わった
    db.data.get("users/u1/tasks/a").done = true;
    assert.equal((await core.handleSend({ uid: "u1", col: "tasks", id: "a", at: T0 + 60 * M, offset: 5 })).sent, 0); // 完了
    assert.equal((await core.handleSend({ uid: "u1", col: "tasks", id: "zz", at: 1, offset: 5 })).sent, 0);          // 削除
    assert.equal(sent.length, 1);
  });

  await test("使った量を記録し、8割に近づいたら止めて1回だけ知らせる。翌日に自動で再開", async () => {
    const { db, core, sent, setClock } = setup(T0);
    db.data.set("users/u1/tokens/good", { token: "good" });
    await core.runSchedule();
    const day = db.data.get(`system/usage-d-${L.dayKey(T0)}`);
    assert.ok(day.reads > 0 && day.writes === 2);
    assert.equal(db.data.get(`system/usage-m-${L.monthKey(T0)}`).invocations, 1);
    // 読み取りを8割まで使ったことにする
    day.reads = L.FREE.reads * L.LIMIT_RATIO;
    assert.equal((await core.runSchedule()).skipped, true);
    assert.equal((await core.runSchedule()).skipped, true);
    const st = db.data.get("status/notify");
    assert.equal(st.paused, true);
    assert.equal(st.scope, "day");
    assert.equal(sent.length, 1); // お知らせは1回だけ
    assert.equal(sent[0].notification.title, "通知を一時停止しました");
    // 翌日（太平洋時間）になると再開する
    setClock(L.nextChange(L.dayKey, T0) + M);
    assert.equal((await core.runSchedule()).skipped, undefined);
    assert.equal(db.data.get("status/notify").paused, false);
  });

  await test("1か月の上限（Cloud Tasks）でも止まる", async () => {
    const { db, core } = setup(T0);
    db.data.set(`system/usage-m-${L.monthKey(T0)}`, { taskOps: L.FREE.taskOps * L.LIMIT_RATIO });
    assert.equal((await core.runSchedule()).skipped, true);
    assert.equal(db.data.get("status/notify").scope, "month");
  });

  await test("記録した読み書き回数が、実際の回数を下回らない", async () => {
    const { db, core } = setup(T0);
    db.data.set("users/u1/tokens/good", { token: "good" });
    db.data.set("users/u1/tasks/a", { title: "a", notify: true, at: Ts.fromMillis(T0 + 60 * M) });
    db.stats.reads = 0; db.stats.writes = 0;
    await core.runSchedule();
    await core.handleSend({ uid: "u1", col: "tasks", id: "a", at: T0 + 60 * M, offset: 60 });
    const day = db.data.get(`system/usage-d-${L.dayKey(T0)}`);
    assert.ok(day.reads >= db.stats.reads, `${day.reads} >= ${db.stats.reads}`);
    assert.ok(day.writes >= db.stats.writes, `${day.writes} >= ${db.stats.writes}`);
  });

  await test("サブスク: 次の支払日（月末に合わせる・毎年）", () => {
    assert.equal(L.nextPayDate("2026-01-31", "monthly", 31), "2026-02-28");
    assert.equal(L.nextPayDate("2026-02-28", "monthly", 31), "2026-03-31");
    assert.equal(L.nextPayDate("2026-12-15", "monthly"), "2027-01-15");
    assert.equal(L.nextPayDate("2026-12-15", "yearly"), "2027-12-15");
    assert.equal(L.jstMs("2026-12-12", "12:00"), T0);
  });

  await test("サブスク: 選んだ日数前の通知を予約し、時刻に送る", async () => {
    // 支払日 12/15 9:00、1日前（12/14 9:00）に通知。12/14 8:30 の確認で予約される
    const at = L.jstMs("2026-12-15", "09:00");
    const { db, core, queued, sent } = setup(at - 1440 * M - 30 * M);
    db.data.set("users/u1/tokens/good", { token: "good" });
    db.data.set("users/u1/memos/s1", { kind: "sub", title: "Netflix", amount: 1490, cycle: "monthly", nextDate: "2026-12-15", notifyTime: "09:00", notify: true, offsets: [1440], at: Ts.fromMillis(at) });
    db.data.set("users/u1/memos/n1", { kind: "note", title: "ただのメモ", notify: true, offsets: [0], at: Ts.fromMillis(at - 1440 * M) });
    const r = await core.runSchedule();
    assert.equal(r.queued, 1);
    assert.equal(queued[0].time, at - 1440 * M);
    assert.equal(queued[0].d.col, "memos");
    assert.equal((await core.handleSend(queued[0].d)).sent, 1);
    assert.equal(sent[0].notification.title, "明日はサブスクの支払日です");
    assert.equal(sent[0].notification.body, "Netflix ¥1,490（12/15）");
    // タイミングを変えたら古い予約は送らない
    db.data.get("users/u1/memos/s1").offsets = [0];
    assert.equal((await core.handleSend(queued[0].d)).sent, 0);
  });

  await test("サブスク: 追加したとき、1時間以内の通知はすぐ予約", async () => {
    const { core, queued } = setup(T0);
    const it = { kind: "sub", title: "x", notify: true, offsets: [0], at: Ts.fromMillis(T0 + 20 * M), nextDate: "2026-12-12", notifyTime: "12:20" };
    assert.equal((await core.handleWrite("u1", "memos", "s", null, it)).queued, 1);
    assert.equal((await core.handleWrite("u1", "memos", "s", it, { ...it, offsets: [0, 1440] })).queued, 1); // タイミング変更で予約し直す
    assert.equal(queued.length, 1); // 同じ通知は二重に予約しない
    assert.equal((await core.handleWrite("u1", "memos", "n", null, { ...it, kind: "note" })).queued, 0);
  });

  await test("サブスク: 支払日が過ぎたら次の支払日へ進める（当日の通知のあと）", async () => {
    const { db, core, setClock } = setup(L.jstMs("2026-12-15", "10:00"));
    db.data.set("users/u1/memos/s1", { kind: "sub", title: "a", cycle: "monthly", dom: 31, nextDate: "2026-10-31", notifyTime: "09:00", notify: true, offsets: [0], at: Ts.fromMillis(L.jstMs("2026-10-31", "09:00")) });
    db.data.set("users/u1/memos/s2", { kind: "sub", title: "b", cycle: "monthly", nextDate: "2026-12-15", notifyTime: "09:00", notify: true, offsets: [0], at: Ts.fromMillis(L.jstMs("2026-12-15", "09:00")) });
    const r = await core.runSchedule();
    assert.equal(r.advanced, 1); // s2 は当日9時を過ぎて1時間なので、まだ進めない
    assert.equal(db.data.get("users/u1/memos/s1").nextDate, "2026-12-31");
    assert.equal(db.data.get("users/u1/memos/s1").at.toMillis(), L.jstMs("2026-12-31", "09:00"));
    setClock(L.jstMs("2026-12-15", "11:30"));
    await core.runSchedule();
    assert.equal(db.data.get("users/u1/memos/s2").nextDate, "2027-01-15");
  });

  await test("自由な通知タイミング：選んだタイミングで予約、日時で知らせる", async () => {
    // 締め切り 12/13 18:00、「1日前」と「前日の夜9時（=21時間前）」と「30分前」
    const at = L.jstMs("2026-12-13", "18:00");
    const { db, core, queued, sent } = setup(at - 1440 * M - 30 * M); // 12/12 17:30
    db.data.set("users/u1/tokens/good", { token: "good" });
    db.data.set("users/u1/tasks/a", { title: "レポート", notify: true, dueTime: "18:00", offsets: [1440, 1260, 30], at: Ts.fromMillis(at) });
    db.data.set("users/u1/tasks/b", { title: "古いデータ", notify: true, dueTime: "18:00", at: Ts.fromMillis(T0 + 90 * M) }); // offsets なし→1時間前・5分前
    await core.runSchedule();
    const got = queued.map((q) => `${q.d.id}:${q.d.offset}`).sort();
    assert.deepEqual(got, ["a:1440"]); // 1日前（12/12 18:00）だけが次の約1時間に入る
    assert.equal((await core.handleSend(queued[0].d)).sent, 1);
    assert.equal(sent[0].notification.title, "明日 18:00 締め切り");
    assert.equal(sent[0].notification.body, "レポート");
    assert.equal(L.messageFor("tasks", { title: "x", dueTime: "18:00" }, 30, at).title, "締め切りまであと30分");
    assert.equal(L.messageFor("events", { title: "x", start: "18:00" }, 1260, at).title, "明日 18:00から予定があります");
    assert.equal(L.durLabel(90), "1時間30分");
    // 選ばれていないタイミングの古い予約は送らない
    assert.equal((await core.handleSend({ ...queued[0].d, offset: 60 })).sent, 0);
  });

  await test("繰り返しの予定：曜日・間隔どおりに次の回を求める", () => {
    const ev = { date: "2026-12-14", start: "10:00", repeat: "weekly", repeatDays: [1, 3], repeatEvery: 2, repeatAnchor: "2026-12-14" };
    assert.equal(L.occursOn(ev, "2026-12-16"), true);   // 同じ週の水
    assert.equal(L.occursOn(ev, "2026-12-21"), false);  // 次の週はお休み
    assert.equal(L.occursOn(ev, "2026-12-28"), true);
    const after = L.jstMs("2026-12-16", "10:05");
    assert.equal(L.ymdJst(L.nextOccurrenceMs(ev, after)), "2026-12-28");
    assert.equal(L.occursOn({ date: "2026-01-31", repeat: "monthly" }, "2026-02-28"), true);
    assert.equal(L.occursOn({ date: "2026-12-12", repeat: "weekdays" }, "2026-12-13"), false);
    // 「この日だけ削除」した日は飛ばす
    const sk = { ...ev, skip: ["2026-12-28"] };
    assert.equal(L.occursOn(sk, "2026-12-28"), false);
    assert.equal(L.ymdJst(L.nextOccurrenceMs(sk, after)), "2026-12-30");
  });

  await test("繰り返しの予定：終わった回の通知時刻を次の回へ進め、その通知も予約する", async () => {
    const now = L.jstMs("2026-12-14", "09:30");
    const { db, core, queued } = setup(now);
    db.data.set("users/u1/events/r", { title: "ゼミ", date: "2026-12-07", start: "10:00", repeat: "weekly", repeatDays: [1], notify: true, rec: true, offsets: [60, 5], at: Ts.fromMillis(L.jstMs("2026-12-07", "10:00")) });
    db.data.set("users/u1/events/x", { title: "単発", date: "2026-12-01", start: "10:00", notify: true, at: Ts.fromMillis(L.jstMs("2026-12-01", "10:00")) });
    const r = await core.runSchedule();
    assert.equal(r.advanced, 1);
    assert.equal(db.data.get("users/u1/events/r").at.toMillis(), L.jstMs("2026-12-14", "10:00"));
    assert.equal(db.data.get("users/u1/events/x").at.toMillis(), L.jstMs("2026-12-01", "10:00")); // 単発は動かさない
    assert.deepEqual(queued.map((q) => q.d.offset).sort((a, b) => a - b), [5]); // 9:55 の5分前だけが次の約1時間（1時間前の9:00は過ぎた）
  });

  console.log(`\n${passed} 件すべて成功`);
})().catch((e) => { console.error(e); process.exit(1); });

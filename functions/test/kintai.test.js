// kintai.js・kintai-parse.js の動作確認（勤怠システムにはつながず、偽のサイトと偽のデータベースで試す）
// 中身の勤務時間などはすべて作りもの
const assert = require("node:assert/strict");
const { parse, shiftOf } = require("../kintai-parse");
const { createKintai, forms, shapeOf, weekPlan, BASE } = require("../kintai");

// ---------- 偽の一覧ページ（本物のスマホ版の形をまねたもの） ----------
function dayHtml(md, wd, label, work, real, stat, badge) {
  return `<li class="day"><div class="hd"><span class="ic">\ue001</span>${md} (${wd})${label}</div>
  <dl><dt>所定労働時間：</dt><dd>0時間00分</dd><dt>勤務時間：</dt><dd>${work}</dd><dt>打刻時間：</dt><dd>当日16時50分～当日21時35分</dd>
  <dt>実労働時間：</dt><dd>${real}</dd><dt>所定外時間：</dt><dd>0</dd><dt>承認状況：</dt><dd>${stat}</dd><dt>承認者コメント：</dt><dd></dd></dl>
  <div class="badge">${badge}</div></li>`;
}
function listHtml(y, m, monthStat, days) {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>COMPANY MOBILE</title></head><body>
  <header><button>サブメニュー</button><h1>期間勤怠実績一覧</h1></header>
  <form name="f" method="post" action="MblActAttendanceRecordTermInfo@act=submit">
    <input type="hidden" name="srwToken" value="TKN123">
    <input type="hidden" name="termStart" value="${y}/${m}/1">
    <input type="hidden" name="move" value="">
    <button type="button" class="btn-prev" onclick="document.f.move.value='prev';document.f.submit();">←</button>
    <h1>${y}/${m}/1 -${y}/${m}/${last}</h1>
    <button type="button" onclick="document.f.move.value='next';document.f.submit();">→</button>
    <div class="st">${monthStat}</div>
    <ul>${days.join("\n")}</ul>
    <button type="button">期間提出</button>
  </form></body></html>`;
}
const DEC = listHtml(2026, 12, "未提出", [
  dayHtml("12/1", "火", "ｼﾌﾄ勤務", "（勤務時間なし）", "0時間00分", "未提出", "エラーあり"),
  dayHtml("12/3", "木", "ｼﾌﾄ勤務", "当日18時00分～当日21時30分", "3時間30分", "確認済", "確認済"),
  `<li><div>12/10 (木)全日休暇</div><div>全日 年次有給休暇</div><div>確認済</div></li>`,
  dayHtml("12/15", "火", "ｼﾌﾄ勤務", "当日16時45分～当日21時10分", "4時間05分", "入力済", "入力済"),
  dayHtml("12/19", "土", "ｼﾌﾄ勤務", "当日22時00分～翌日02時00分", "4時間00分", "未提出", "エラーあり"),
  dayHtml("12/31", "木", "ｼﾌﾄ勤務", "（勤務時間なし）", "0時間00分", "未提出", "エラーあり")
]);
const NOV = listHtml(2026, 11, "最終承認済", [
  dayHtml("11/24", "火", "ｼﾌﾄ勤務", "当日17時10分～当日21時40分", "4時間10分", "確認済", "確認済"),
  dayHtml("11/30", "月", "休日", "（勤務時間なし）", "0時間00分", "確認済", "確認済")
]);
const LOGIN = `<html><head><meta charset="UTF-8"></head><body><form method="post" action="MblActLogin@act=submit">
  <input type="hidden" name="_csrf" value="abc&amp;1"><input type="text" name="userId" placeholder="ユーザID">
  <input type="password" name="userPass"><button type="submit">ログイン</button></form></body></html>`;
const MENU = `<html><body><h1>メインメニュー</h1><ul><li><a href="MblActAttendanceRecordTermInfo">期間勤怠実績一覧</a></li><li><a href="javascript:;">ログアウト</a></li></ul></body></html>`;

// ---------- 読み取り ----------
(async () => {
  const r = parse(DEC);
  assert.deepEqual(r.term, { start: "2026-12-01", end: "2026-12-31" });
  assert.equal(r.monthStatus, "未提出");
  const by = Object.fromEntries(r.days.map((d) => [d.date, d]));
  assert.deepEqual(Object.keys(by), ["2026-12-01", "2026-12-03", "2026-12-10", "2026-12-15", "2026-12-19", "2026-12-31"]);
  assert.equal(by["2026-12-01"].start, null);
  assert.equal(by["2026-12-01"].status, "未提出");
  assert.equal(by["2026-12-01"].final, false);
  assert.deepEqual([by["2026-12-03"].start, by["2026-12-03"].end, by["2026-12-03"].workMin, by["2026-12-03"].status, by["2026-12-03"].final], ["18:00", "21:30", 210, "確認済", true]);
  assert.equal(by["2026-12-03"].label, "ｼﾌﾄ勤務");
  assert.deepEqual([by["2026-12-10"].label, by["2026-12-10"].start, by["2026-12-10"].final], ["全日休暇", null, true]);
  assert.deepEqual([by["2026-12-15"].status, by["2026-12-15"].final], ["入力済", false]);
  assert.deepEqual([by["2026-12-19"].start, by["2026-12-19"].end, by["2026-12-19"].endNext], ["22:00", "02:00", true]);
  assert.deepEqual(shiftOf(by["2026-12-15"]), { start: "16:45", end: "21:10", span: 265, worked: 245, breakMin: 20 });
  assert.deepEqual(shiftOf(by["2026-12-19"]), { start: "22:00", end: "02:00", span: 240, worked: 240, breakMin: 0 });
  assert.equal(shiftOf(by["2026-12-01"]), null);
  // 月が最終承認済なら全部確定
  assert.ok(parse(NOV).days.every((d) => d.final));
  // スマホでコピーした文字（全角・改行・見出しなし）でも読める
  const pasted = "期間勤怠実績一覧\n１２/３ （木）ｼﾌﾄ勤務\n所定労働時間：\n0時間00分\n勤務時間：\n当日18時00分～当日20時30分\n打刻時間：\n（打刻情報なし）\n実労働時間：\n2時間30分\n承認状況：\n確認済\n承認者コメント：\n確認済";
  const p = parse(pasted, { today: "2026-12-18" });
  assert.equal(p.term, null);
  assert.deepEqual(p.days.map((d) => [d.date, d.start, d.end, d.workMin, d.final]), [["2026-12-03", "18:00", "20:30", 150, true]]);
  // 1月に12月の分を貼ったら去年
  assert.equal(parse("12/30 (水)ｼﾌﾄ勤務 勤務時間：当日17時00分～当日21時00分 実労働時間：4時間00分 承認状況：確認済", { today: "2027-01-05" }).days[0].date, "2026-12-30");
  // 年をまたぐ期間
  assert.equal(parse("2026/12/21 -2027/1/20\n1/5 (火)ｼﾌﾄ勤務 勤務時間：当日17時00分～当日21時00分").days[0].date, "2027-01-05");
  assert.deepEqual(parse("関係ない文字").days, []);

  // フォームの読み取り・ページの形の要約（値は伏せる）
  const lf = forms(LOGIN)[0];
  assert.equal(lf.method, "post");
  assert.deepEqual(lf.fields.map((f) => [f.name, f.type]), [["_csrf", "hidden"], ["userId", "text"], ["userPass", "password"], ["", "submit"]]);
  assert.equal(lf.fields[0].value, "abc&1");
  const shape = JSON.stringify(shapeOf(DEC.replace("TKN123", "山田太郎の秘密"), BASE + "x"));
  assert.ok(!shape.includes("山田") && shape.includes("srwToken") && shape.includes("move"));

  // 前の週の計画（水曜に動かす）
  const evs = [{ job: true, date: "2026-11-03", start: "17:00", end: "21:30", repeat: "weekly", repeatDays: [2, 4] }];
  let wp = weekPlan({ nowMs: Date.parse("2026-12-16T05:20:00+09:00"), events: evs, saved: {} });
  assert.deepEqual(wp.days, ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
  assert.deepEqual(wp.jobDays, ["2026-12-08", "2026-12-10"]);
  assert.deepEqual(wp.months, ["2026-12"]);
  wp = weekPlan({ nowMs: Date.parse("2026-12-16T05:20:00+09:00"), events: evs, saved: { "2026-12-08": { final: true }, "2026-12-10": { final: true } } });
  assert.deepEqual(wp.need, []);
  wp = weekPlan({ nowMs: Date.parse("2026-12-02T05:20:00+09:00"), events: evs, saved: {} });
  assert.deepEqual(wp.months, ["2026-11"]); // 11/24・11/26（前の月）
  assert.deepEqual(weekPlan({ nowMs: Date.parse("2026-12-16T05:20:00+09:00"), events: [], saved: {} }).jobDays, []);

  // ---------- 偽のサイトで1回分 ----------
  function site({ password = "pw", prevWorks = true, listShape = true, noPrevButton = false, prevSubmits = false } = {}) {
    const log = [];
    let session = null;
    const fetch = async (url, opt) => {
      const u = new URL(url);
      const path = u.pathname.replace("/self-workflow/cws/mbl/", "");
      const cookie = (opt.headers.Cookie || "").match(/JSESSIONID=(\w+)/);
      const body = opt.body ? Object.fromEntries(new URLSearchParams(opt.body)) : null;
      log.push({ method: opt.method, path, body, ua: opt.headers["User-Agent"], at: Date.now() });
      const html = (h, extra = {}) => ({ status: 200, headers: new Headers({ "content-type": "text/html; charset=UTF-8", ...extra }), arrayBuffer: async () => new TextEncoder().encode(h).buffer });
      const redirect = (loc, extra = {}) => ({ status: 302, headers: new Headers({ location: loc, ...extra }), arrayBuffer: async () => new ArrayBuffer(0) });
      if (path === "" ) return redirect("MblActLogin", { "set-cookie": "JSESSIONID=s1; Path=/" });
      if (path === "MblActLogin") return html(LOGIN);
      if (path === "MblActLogin@act=submit") {
        if (!cookie || body._csrf !== "abc&1") return html("<p>不正な操作</p>");
        if (body.userId === "id1" && body.userPass === password) { session = "s2"; return redirect("Menu-1", { "set-cookie": "JSESSIONID=s2; Path=/" }); }
        return html(LOGIN.replace("<form", "<p>ユーザIDまたはパスワードが違います</p><form"));
      }
      if (!cookie || cookie[1] !== session) return html(LOGIN);
      if (path === "Menu-1") return html(MENU);
      if (path === "MblActAttendanceRecordTermInfo") return html(!listShape ? "<p>メンテナンス中</p>" : noPrevButton ? DEC.replace(/<button type="button" class="btn-prev"[^>]*>←<\/button>/, "") : DEC);
      if (path === "MblActAttendanceRecordTermInfo@act=submit") {
        if (prevSubmits) return html("<p>期間提出しました</p>");
        if (prevWorks && body.move === "prev" && body.srwToken === "TKN123") return html(NOV);
        return html(DEC);
      }
      if (path === "MblActLogout") { session = null; return html(LOGIN); }
      return { status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    return { fetch, log };
  }
  function fakeDb() {
    const data = new Map();
    const snap = (path) => ({ id: path.split("/").pop(), exists: data.has(path), data: () => ({ ...data.get(path) }), get: (k) => (data.get(path) || {})[k] });
    const col = (p, filters = []) => ({
      where: (f, op, v) => col(p, [...filters, [f, op, v]]),
      get: async () => ({
        docs: [...data.keys()].filter((k) => k.startsWith(p + "/") && k.split("/").length === p.split("/").length + 1)
          .filter((k) => filters.every(([f, op, v]) => { const x = data.get(k)[f]; return op === "==" ? x === v : op === ">=" ? x >= v : op === "<=" ? x <= v : false; }))
          .map(snap)
      })
    });
    return {
      data,
      doc: (path) => ({ get: async () => snap(path), set: async (o, opt) => { data.set(path, opt && opt.merge ? { ...(data.get(path) || {}), ...o } : o); } }),
      collection: (p) => col(p),
      batch: () => { const ops = []; return { set: (ref, o) => ops.push([ref, o]), commit: async () => { for (const [ref, o] of ops) await ref.set(o); } }; }
    };
  }
  const FieldValue = { serverTimestamp: () => ({ toMillis: () => 1 }) };
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const notes = [];
  const notify = async (uid, title, body) => notes.push({ uid, title, body });
  const users = { tokOwner: { uid: "owner" }, tokOther: { uid: "other" } };
  const verify = async (t) => { if (!users[t]) throw new Error("bad"); return users[t]; };
  let clock = Date.parse("2026-12-18T10:00:00+09:00");
  const quiet = { error() {}, info() {} };

  // 「今すぐ取得」：ログイン→一覧→前の月はしない（18日なので）→ログアウト
  let db = fakeDb();
  db.data.set("system/board", { ownerUid: "owner" });
  let s = site();
  let k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  assert.equal((await k.handle({ op: "status" }, "Bearer tokOther", "GET", verify)).status, 403);
  assert.equal((await k.handle({ op: "status" }, undefined, "GET", verify)).status, 401);
  let st = await k.handle({ op: "status" }, "Bearer tokOwner", "GET", verify);
  assert.equal(st.status, 200);
  assert.equal(st.json.hasSecret, true);
  let res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.result.ok, true);
  assert.deepEqual(s.log.map((x) => x.path), ["", "MblActLogin", "MblActLogin@act=submit", "Menu-1", "MblActAttendanceRecordTermInfo", "MblActInputAttendanceRecord", "MblActLogout"]);
  assert.ok(s.log.every((x) => /Safari/.test(x.ua)));
  assert.equal(s.log[2].body.userPass, "pw");
  assert.ok(sleeps.length >= 2 && sleeps.every((x) => x <= 3000));
  // 今日（12/18）までの日だけ保存
  const saved = [...db.data.keys()].filter((x) => x.startsWith("users/owner/kintai/")).sort();
  assert.deepEqual(saved, ["users/owner/kintai/2026-12-01", "users/owner/kintai/2026-12-03", "users/owner/kintai/2026-12-10", "users/owner/kintai/2026-12-15"]);
  assert.deepEqual(db.data.get("users/owner/kintai/2026-12-03").start, "18:00");
  assert.equal(db.data.get("system/kintai").ownerUid, "owner");
  // 1時間以内はもう一度押せない
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.status, 429);
  assert.match(res.json.error, /1時間に1回/);

  // 確定した日は書き換えない（中身が変わっていても）
  db.data.set("users/owner/kintai/2026-12-03", { date: "2026-12-03", start: "18:00", end: "21:00", final: true, src: "auto" });
  clock += 61 * 60 * 1000;
  s = site();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.json.result.ok, true);
  assert.equal(db.data.get("users/owner/kintai/2026-12-03").start, "18:00");

  // 月の初め：前の月も（「←」と同じ送信を1回だけ）取る
  clock = Date.parse("2026-12-02T10:00:00+09:00");
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.deepEqual(res.json.result.months.sort(), ["2026-11", "2026-12"]);
  assert.ok(db.data.get("users/owner/kintai/2026-11-24").final);
  assert.deepEqual(s.log.map((x) => x.path).slice(-4), ["MblActAttendanceRecordTermInfo", "MblActAttendanceRecordTermInfo@act=submit", "MblActInputAttendanceRecord", "MblActLogout"]);
  const prevPost = s.log.find((x) => x.path === "MblActAttendanceRecordTermInfo@act=submit");
  assert.deepEqual(prevPost.body, { srwToken: "TKN123", termStart: "2026/12/1", move: "prev" }); // 期間提出などのボタンの値は送らない
  assert.ok(res.json.listShape && !res.json.listShape.includes("TKN123"));
  assert.ok(s.log.every((x) => /Safari/.test(x.ua))); // ブラウザと同じ名乗り
  // 前の月が取れなくても、今の月は保存して、止めずに知らせる（試すのは1回だけ）
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site({ prevWorks: false });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.deepEqual(res.json.result.months, ["2026-12"]);
  assert.match(res.json.lastError, /前の月/);
  assert.ok(res.json.diag && !res.json.stopped);
  assert.equal(s.log.filter((x) => x.path === "MblActAttendanceRecordTermInfo@act=submit").length, 1);
  // 「←」が見つからなければ送らない
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site({ noPrevButton: true });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.deepEqual(s.log.filter((x) => x.method === "POST").map((x) => x.path), ["MblActLogin@act=submit"]);
  // 提出・申請のような画面が出たら止める
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site({ prevSubmits: true });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.json.stopped, true);
  assert.match(res.json.reason, /提出・申請/);
  assert.equal(notes.length, 1);
  notes.length = 0;

  // ログインに失敗したら止めて知らせる。止まっている間は取りにいかない
  clock = Date.parse("2026-12-16T05:20:00+09:00");
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  db.data.set("users/owner/events/e1", { job: true, date: "2026-11-03", start: "17:00", end: "21:30", repeat: "weekly", repeatDays: [2, 4] });
  s = site({ password: "changed" });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.run();
  assert.equal(res.stopped, true);
  assert.equal(db.data.get("system/kintai").stopped, true);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].uid, "owner");
  assert.equal(s.log.filter((x) => x.path === "MblActLogin@act=submit").length, 1); // くり返さない
  const n0 = s.log.length;
  assert.equal((await k.run()).skipped, "stopped");
  assert.equal(s.log.length, n0);
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.status, 409);
  res = await k.handle({ op: "resume" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.json.stopped, false);

  // 週1回の自動：前の週にバイトがあれば取る。全部確定済みなら取らない。バイトがなければ取らない
  s = site();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.run();
  assert.equal(res.ok, true, JSON.stringify(res));
  db.data.set("users/owner/kintai/2026-12-08", { date: "2026-12-08", final: true });
  db.data.set("users/owner/kintai/2026-12-10", { date: "2026-12-10", final: true });
  const n1 = s.log.length;
  assert.equal((await k.run()).skipped, "all-final");
  assert.equal(s.log.length, n1);
  db.data.delete("users/owner/events/e1");
  assert.equal((await k.run()).skipped, "no-job-last-week");
  assert.equal(s.log.length, n1);

  // 一覧の形が変わっていたら止める（ページの形を残す）
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site({ listShape: false });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.run({ manual: true });
  assert.equal(res.stopped, true);
  assert.match(db.data.get("system/kintai").reason, /一覧の形/);
  assert.ok(s.log.some((x) => x.path === "MblActLogout")); // 読めなくてもログアウトはする

  // 秘密の値がないときは取りにいかない
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = site();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "", password: "" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.status, 503);
  assert.equal(s.log.length, 0);

  // ---------- 本物に近い形（見出しは部品の値だけ・勤務の行はフォームの外の折りたたみ・←は ki-date-change） ----------
  const REAL = (y, m, rows, { noRows = false } = {}) => `<!DOCTYPE html><html><head><meta charset="UTF-8"><script>$(function(){ $('.collapsible_panel').collapsible(); });</script></head><body>
  <form method="post" action="MblActAttendanceRecordTermInfo@act=submit">
    <input type="hidden" name="CSRFToken" value="c5f1e9a0b2"><input type="hidden" name="@SID" value="991"><input type="hidden" name="@SQ" value="7">
    <input type="hidden" name="ki-date" value="${y}/${m}/1"><input type="hidden" name="ki-date2" value="${y}/${m}/${new Date(Date.UTC(y, m, 0)).getUTCDate()}">
    <input type="hidden" name="ki-date-interval" value="1"><input type="hidden" name="min-date" value="2024/04/01"><input type="hidden" name="max-date" value="2027/03/31">
    <button type="submit" name="ki-date-change" value="前の期間"><i class="icon-left"></i></button>
    <button type="submit" name="ki-date-change" value="次の期間"><i class="icon-right"></i></button>
    <button type="submit" name="ki-date-change" value="日付指定">日付指定</button>
  </form>
  ${noRows ? '<div id="list"></div>' : `<div class="collapsible_set">${rows.map((r) => `<div class="collapsible_panel"><h3>${r[0]}</h3><div class="body"><table><tr><th>勤務時間：</th><td>${r[1]}</td></tr><tr><th>実労働時間：</th><td>${r[2]}</td></tr><tr><th>承認状況：</th><td>${r[3]}</td></tr></table></div></div>`).join("")}</div>`}
  </body></html>`;
  const RDEC = REAL(2026, 12, [["12/3 (木)ｼﾌﾄ勤務", "当日18時00分～当日21時30分", "3時間30分", "確認済"], ["12/8 (火)ｼﾌﾄ勤務", "当日17時00分～当日20時00分", "3時間00分", "入力済"]]);
  const RNOV = REAL(2026, 11, [["11/24 (火)ｼﾌﾄ勤務", "当日17時10分～当日21時40分", "4時間10分", "確認済"]]);
  const rr = parse(RDEC);
  assert.equal(rr.term, null); // 文字だけでは期間が分からない
  const { termFromForm, bodyOf } = require("../kintai");
  assert.deepEqual(termFromForm(RDEC), { start: "2026-12-01", end: "2026-12-31" });
  const bo = bodyOf(RDEC);
  assert.equal(bo.found.days, 2);
  assert.ok(bo.blocks.some((b) => /collaps/.test(b.cls)) && bo.text.includes("12/3 (木)ｼﾌﾄ勤務") && bo.scriptHints.includes("collapsible"));
  function realSite({ noRows = false } = {}) {
    const log = [];
    let session = null;
    const html = (h, extra = {}) => ({ status: 200, headers: new Headers({ "content-type": "text/html; charset=UTF-8", ...extra }), arrayBuffer: async () => new TextEncoder().encode(h).buffer });
    const fetch = async (url, opt) => {
      const path = new URL(url).pathname.replace("/self-workflow/cws/mbl/", "");
      const body = opt.body ? Object.fromEntries(new URLSearchParams(opt.body)) : null;
      log.push({ method: opt.method, path, body });
      if (path === "") return html(LOGIN, { "set-cookie": "JSESSIONID=s1; Path=/" });
      if (path === "MblActLogin@act=submit") { session = "s2"; return { status: 302, headers: new Headers({ location: "Menu-1", "set-cookie": "JSESSIONID=s2; Path=/" }), arrayBuffer: async () => new ArrayBuffer(0) }; }
      if (!(opt.headers.Cookie || "").includes(session || "x")) return html(LOGIN);
      if (path === "Menu-1") return html(MENU);
      if (path === "MblActAttendanceRecordTermInfo") return html(noRows ? REAL(2026, 12, [], { noRows: true }) : RDEC);
      if (path === "MblActAttendanceRecordTermInfo@act=submit") return html(body["ki-date-change"] === "前の期間" && body.CSRFToken === "c5f1e9a0b2" && body["@SID"] === "991" ? RNOV : RDEC);
      if (path === "MblActLogout") return html(LOGIN);
      return { status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    return { fetch, log };
  }
  clock = Date.parse("2026-12-09T10:00:00+09:00");
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = realSite();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.deepEqual(res.json.result.months.sort(), ["2026-11", "2026-12"], JSON.stringify(res.json));
  assert.equal(db.data.get("users/owner/kintai/2026-12-08").start, "17:00");
  assert.equal(db.data.get("users/owner/kintai/2026-11-24").final, true);
  const pp = s.log.find((x) => x.path === "MblActAttendanceRecordTermInfo@act=submit").body;
  assert.equal(pp["ki-date-change"], "前の期間"); // 押したのは←だけ
  assert.ok(pp.CSRFToken && pp["@SID"] && pp["@SQ"] && pp["ki-date"] === "2026/12/1");
  assert.ok(JSON.parse(res.json.listBody).text.includes("12/3 (木)"));
  // 行がページに入っていない（あとから読み込む形）なら、本文を残して止める
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = realSite({ noRows: true });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(res.json.stopped, true);
  assert.match(res.json.reason, /勤務の行が見つかりません/);
  const lb = JSON.parse(res.json.listBody);
  assert.equal(lb.found.days, 0);
  assert.ok(lb.scriptHints.includes("collapsible"));

  // ---------- 日ごとの画面（時給1〜4の時間）。本物の画面の形をまねたもの ----------
  const { parseDayPage, toMinutes } = require("../kintai");
  assert.deepEqual(["04時間 30分", "4:30", "0430", "4.5", "4", "00時間 00分", ""].map(toMinutes), [270, 270, 270, 270, 240, 0, 0]);
  const wageBox = (n, vals) => `<div class="box"><div class="hd">時給${n}入力欄</div>${["通常", "法定外", "深夜", "週40h超"].map((l, i) => `<div><label>${l}</label><input type="text" name="w${n}_${i}" value="${vals[i]}"><i></i></div>`).join("")}</div>`;
  const DAYPAGE = (w1, w2, w3, jitsu) => `<html><body><h1>日次勤怠エリア入力</h1><h1>2026/12/3</h1><div>勤務情報</div><select><option selected>ｼﾌﾄ勤務</option></select>
    <input type="text" value="当日 17時00分"> ~ <input type="text" value="当日 21時30分"><table><tr><td>打刻時刻</td><td>: 16:56--21:32</td></tr></table>
    <div>休暇実績情報</div>${wageBox(1, w1)}${wageBox(2, w2)}${wageBox(3, w3)}${wageBox(4, ["00時間 00分", "00時間 00分", "00時間 00分", "00時間 00分"])}
    <div>所定内の不就労時間</div><div>勤務実績情報</div><table><tr><td>実働</td><td>: ${jitsu}</td></tr><tr><td>深夜</td><td>: 0時間0分</td></tr></table>
    <button>登録</button></body></html>`;
  const Z = "00時間 00分";
  let dp = parseDayPage(DAYPAGE([Z, Z, Z, Z], ["04時間 30分", Z, Z, Z], [Z, Z, Z, Z], "4時間30分"));
  assert.deepEqual(dp, { wages: { 2: { n: 270, o: 0, ni: 0, w: 0 } }, jitsu: 270, mode: "excl", ok: true });
  dp = parseDayPage(DAYPAGE(["01時間 30分", Z, Z, Z], ["01時間 00分", Z, Z, Z], ["01時間 45分", Z, Z, Z], "4時間15分"));
  assert.deepEqual(Object.keys(dp.wages), ["1", "2", "3"]);
  assert.equal(dp.ok, true);
  assert.equal(parseDayPage(DAYPAGE(["01時間 00分", Z, Z, Z], [Z, Z, Z, Z], [Z, Z, Z, Z], "4時間15分")).ok, false); // 実働と合わない
  assert.equal(parseDayPage("<p>ほかの画面</p>"), null);

  // 一覧 → 働いた日の日ごとの画面（まだ読んでいない日だけ）→ ログアウト
  function daySite({ dayShape = true } = {}) {
    const base = realSite();
    const log = base.log;
    const fetch = async (url, opt) => {
      const u = new URL(url);
      const path = u.pathname.replace("/self-workflow/cws/mbl/", "");
      if (path === "MblActInputAttendanceRecord") {
        log.push({ method: opt.method, path: `${path}?${u.searchParams.get("ki-date")}`, body: null });
        const html = (h) => ({ status: 200, headers: new Headers({ "content-type": "text/html; charset=UTF-8" }), arrayBuffer: async () => new TextEncoder().encode(h).buffer });
        if (!dayShape) return html("<p>エラー</p>");
        if (u.searchParams.get("ki-date") === "20261203") return html(DAYPAGE([Z, Z, Z, Z], ["03時間 30分", Z, Z, Z], [Z, Z, Z, Z], "3時間30分"));
        return html(DAYPAGE(["01時間 00分", Z, Z, Z], [Z, Z, Z, Z], ["02時間 00分", Z, Z, Z], "3時間00分"));
      }
      return base.fetch(url, opt);
    };
    return { fetch, log };
  }
  clock = Date.parse("2026-12-18T10:00:00+09:00");
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = daySite();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.ok(res.json.result.ok, JSON.stringify(res.json));
  assert.deepEqual(s.log.map((x) => x.path).slice(-4), ["MblActAttendanceRecordTermInfo", "MblActInputAttendanceRecord?20261208", "MblActInputAttendanceRecord?20261203", "MblActLogout"]);
  assert.ok(s.log.every((x) => x.method === "GET" || x.path === "MblActLogin@act=submit")); // 日ごとの画面は見るだけ
  assert.deepEqual(db.data.get("users/owner/kintai/2026-12-03").wages, { 2: { n: 210, o: 0, ni: 0, w: 0 } });
  assert.deepEqual(db.data.get("users/owner/kintai/2026-12-08").wages, { 1: { n: 60, o: 0, ni: 0, w: 0 }, 3: { n: 120, o: 0, ni: 0, w: 0 } });
  assert.ok(JSON.parse(res.json.dayBody).text.includes("時給1入力欄"));
  // 次の回：確定して時給も読んだ日（12/3）は見にいかない。未確定の日（12/8）はもう一度見る
  clock += 2 * 3600 * 1000;
  s = daySite();
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.deepEqual(s.log.filter((x) => x.path.startsWith("MblActInputAttendanceRecord")).map((x) => x.path), ["MblActInputAttendanceRecord?20261208"]);
  // 日ごとの画面の形が違えば、1日だけ見てやめ、止めずに知らせる（今月の一覧は保存）
  db = fakeDb(); db.data.set("system/kintai", { ownerUid: "owner" });
  s = daySite({ dayShape: false });
  k = createKintai({ db, FieldValue, fetch: s.fetch, sleep, now: () => clock, secrets: () => ({ id: "id1", password: "pw" }), notify, log: quiet });
  res = await k.handle({ op: "fetch" }, "Bearer tokOwner", "POST", verify);
  assert.equal(s.log.filter((x) => x.path.startsWith("MblActInputAttendanceRecord")).length, 1);
  assert.match(res.json.lastError, /時給◯入力欄/);
  assert.ok(!res.json.stopped && db.data.get("users/owner/kintai/2026-12-03").start === "18:00");

  console.log("kintai.test.js: OK");
})().catch((e) => { console.error(e); process.exit(1); });

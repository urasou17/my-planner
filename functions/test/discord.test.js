// discord.js の動作確認（Discord にも Firebase にもつながず、メモリ上の偽データベースで試す）
// 実行: cd functions && npm test
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createDiscord, verifySignature, COMMANDS } = require("../discord");

// ---------- 偽の Firestore（このテストで使う分だけ） ----------
const DEL = Symbol("delete");
const FieldValue = { delete: () => DEL, serverTimestamp: () => ({ toMillis: () => 0, server: true }) };
// 普通のオブジェクトだけ複製する（時刻のオブジェクトはそのまま）
const clone = (v) => (v && typeof v === "object" && !v.toMillis
  ? (Array.isArray(v) ? v.map(clone) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])))
  : v);
function fakeDb() {
  const data = new Map();
  let auto = 0;
  const snap = (path) => {
    const v = data.get(path);
    return { id: path.split("/").pop(), exists: v !== undefined, data: () => (v ? clone(v) : undefined), get: (k) => (v ? v[k] : undefined) };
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
  const ref = (path) => ({
    id: path.split("/").pop(), path,
    get: async () => snap(path),
    set: async (o) => apply(path, o, false),
    update: async (o) => apply(path, o, true),
    delete: async () => { data.delete(path); }
  });
  const query = (p, filters = []) => ({
    where: (f, op, v) => query(p, [...filters, [f, op, v]]),
    doc: () => ref(`${p}/auto${++auto}`),
    get: async () => {
      const docs = [...data.keys()]
        .filter((k) => k.startsWith(p + "/") && k.split("/").length === p.split("/").length + 1)
        .filter((k) => filters.every(([f, , v]) => data.get(k)[f] === v)).map(snap);
      return { docs, size: docs.length };
    }
  });
  return {
    data,
    doc: ref,
    collection: (p) => query(p),
    batch: () => {
      const ops = [];
      return {
        set: (r, o) => ops.push(() => apply(r.path, o, false)),
        update: (r, o) => ops.push(() => apply(r.path, o, true)),
        delete: (r) => ops.push(() => data.delete(r.path)),
        commit: async () => ops.forEach((f) => f())
      };
    }
  };
}

const NOW = Date.UTC(2026, 11, 12, 3, 0); // 2026-12-12 12:00 JST
const GUILD = "900";
const HOST = { id: "111", username: "urasou", global_name: "うらそう" };
const ALICE = { id: "222", username: "alice", global_name: "ありす" };
const BOB = { id: "333", username: "bob" };

function setup() {
  const db = fakeDb();
  const dc = createDiscord({ db, FieldValue, now: () => NOW });
  db.data.set("spaces/H", { hostUid: "H", name: "遊び", discordCode: "ABCD2345", discordCodeAt: { toMillis: () => NOW - 5 * 60000 } });
  db.data.set("spaces/H/members/host", { name: "ホスト", order: 0 });
  db.data.set("spaces/H/dates/d1", { date: "2026-12-20", note: "梅田", answers: {} });
  db.data.set("spaces/H/dates/d2", { date: "2026-12-21", answers: {} });
  db.data.set("spaces/H/dates/old", { date: "2026-12-01", answers: { host: "o" } });
  const as = (user, extra = {}) => ({ guild_id: GUILD, member: { user, nick: extra.nick || null }, ...extra.it });
  const cmd = (user, name, options) => dc.handle({ type: 2, ...as(user), data: { name, options } });
  const press = (user, custom_id, values, message) => dc.handle({ type: 3, ...as(user), data: { custom_id, component_type: values ? 3 : 2, values }, message });
  const modal = (user, custom_id, fields, message = { id: "m" }) => dc.handle({
    type: 5, ...as(user), message,
    data: { custom_id, components: Object.entries(fields).map(([k, v]) => ({ type: 18, component: { type: 4, custom_id: k, value: v } })) }
  });
  return { db, dc, cmd, press, modal, link: () => cmd(HOST, "link", [{ name: "code", value: "abcd2345" }]) };
}

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

(async () => {
  await test("署名: 正しい署名だけ通る（古い時刻・書き換え・形の違う鍵は通らない）", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pk = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("hex");
    const ts = String(Math.floor(NOW / 1000));
    const body = Buffer.from('{"type":1}');
    const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts), body]), privateKey).toString("hex");
    assert.equal(verifySignature(pk, sig, ts, body, NOW), true);
    assert.equal(verifySignature(pk, sig, ts, Buffer.from('{"type":2}'), NOW), false);
    assert.equal(verifySignature(pk, sig, ts, body, NOW + 3600 * 1000), false);
    assert.equal(verifySignature("", sig, ts, body, NOW), false);
    assert.equal(verifySignature(pk, "zz", ts, body, NOW), false);
    assert.equal(verifySignature(pk, undefined, undefined, body, NOW), false);
  });

  await test("PING には PONG を返す", async () => {
    const { dc } = setup();
    assert.deepEqual(await dc.handle({ type: 1 }), { type: 1 });
  });

  await test("コマンドの名前は Discord の決まり（小文字・32文字まで）を満たす", () => {
    const ok = (s) => /^[-_'\p{L}\p{N}]{1,32}$/u.test(s) && s === s.toLowerCase();
    for (const c of COMMANDS) {
      assert.ok(ok(c.name) && ok(c.name_localizations.ja), c.name);
      assert.ok(c.description.length <= 100 && c.description_localizations.ja.length <= 100);
      for (const o of c.options || []) assert.ok(ok(o.name) && ok(o.name_localizations.ja));
    }
  });

  await test("連携前は使えず、案内が出る", async () => {
    const { cmd } = setup();
    const r = await cmd(ALICE, "schedule");
    assert.equal(r.type, 4);
    assert.equal(r.data.flags, 64);
    assert.match(r.data.content, /連携していません/);
  });

  await test("/連携: 正しいコードでつながり、コードは消える。間違い・期限切れは断る", async () => {
    const s = setup();
    let r = await s.cmd(HOST, "link", [{ name: "code", value: "WRONG999" }]);
    assert.match(r.data.content, /使えません/);
    r = await s.link();
    assert.match(r.data.content, /連携しました/);
    assert.deepEqual(s.db.data.get("discordGuilds/900").sid, "H");
    const sp = s.db.data.get("spaces/H");
    assert.equal(sp.discordGuild, GUILD);
    assert.equal(sp.hostDiscordId, HOST.id);
    assert.equal(sp.discordCode, undefined);
    r = await s.link(); // 同じコードはもう使えない
    assert.match(r.data.content, /使えません/);
    const s2 = setup();
    s2.db.data.get("spaces/H").discordCodeAt = { toMillis: () => NOW - 31 * 60000 };
    assert.match((await s2.link()).data.content, /使えません/);
  });

  await test("別のサーバーにつなぎ直すと、前のサーバーでは使えなくなる", async () => {
    const s = setup();
    await s.link();
    s.db.data.get("spaces/H").discordCode = "NEWCODE9";
    s.db.data.get("spaces/H").discordCodeAt = { toMillis: () => NOW };
    await s.dc.handle({ type: 2, guild_id: "901", member: { user: HOST }, data: { name: "link", options: [{ name: "code", value: "NEWCODE9" }] } });
    assert.equal(s.db.data.has("discordGuilds/900"), false);
    assert.match((await s.cmd(ALICE, "schedule")).data.content, /連携していません/);
    // ホストがアプリで連携を解除した（discordGuild を消した）ときも使えない
    delete s.db.data.get("spaces/H").discordGuild;
    const r = await s.dc.handle({ type: 2, guild_id: "901", member: { user: ALICE }, data: { name: "schedule" } });
    assert.match(r.data.content, /連携していません/);
  });

  await test("/日程: みんなに見えるパネル。過ぎた日は出ず、ボタンが付く。メンションは鳴らさない", async () => {
    const s = setup();
    await s.link();
    const r = await s.cmd(ALICE, "schedule");
    assert.equal(r.type, 4);
    assert.equal(r.data.flags, undefined);
    assert.match(r.data.content, /12\/20\(日\)/);
    assert.match(r.data.content, /12\/21\(月\)/);
    assert.doesNotMatch(r.data.content, /12\/1\(/);
    assert.deepEqual(r.data.allowed_mentions, { parse: [] });
    assert.deepEqual(r.data.components.flatMap((rw) => rw.components.map((b) => b.custom_id)), ["p:act", "p:ans", "p:who", "p:memo", "p:ref"]);
    // 「カレンダーで開く」は Discord の中の画面（アクティビティ）を開く返事
    assert.deepEqual(await s.press(ALICE, "p:act"), { type: 12 });
  });

  await test("○△×: 初めて押した人は表示名（ニックネーム優先）で名簿に入り、選んだ日に印が付く", async () => {
    const s = setup();
    await s.link();
    let r = await s.dc.handle({ type: 3, guild_id: GUILD, member: { user: ALICE, nick: "アリス" }, data: { custom_id: "p:ans", component_type: 2 } });
    assert.equal(r.data.flags, 64);
    assert.equal(s.db.data.get("spaces/H/members/d_222").name, "アリス");
    assert.equal(s.db.data.get("spaces/H/members/d_222").discordId, "222");
    const sel = r.data.components[0].components[0];
    assert.equal(sel.custom_id, "a:o");
    assert.deepEqual(sel.options.map((o) => o.value), ["d1", "d2"]);
    assert.equal(sel.options[0].description, "梅田");
    r = await s.press(ALICE, "a:o", ["d1", "d2"], { components: r.data.components });
    assert.equal(r.type, 7);
    assert.equal(s.db.data.get("spaces/H/dates/d1").answers.d_222, "o");
    assert.equal(s.db.data.get("spaces/H/dates/d2").answers.d_222, "o");
    assert.match(r.data.content, /保存しました/);
    assert.equal(r.data.components[0].components[0].options[0].default, true);
    // △で d2 を選ぶと、d2 は ○ から △ に変わる
    r = await s.press(ALICE, "a:t", ["d2"], { components: r.data.components });
    assert.equal(s.db.data.get("spaces/H/dates/d2").answers.d_222, "t");
    assert.equal(r.data.components[0].components[0].options[1].default, false);
    assert.equal(r.data.components[1].components[0].options[1].default, true);
    // ○ のチェックを外すと消える
    r = await s.press(ALICE, "a:o", [], { components: r.data.components });
    assert.equal(s.db.data.get("spaces/H/dates/d1").answers.d_222, undefined);
    assert.equal(s.db.data.get("spaces/H/dates/d2").answers.d_222, "t");
    // 名前はあとから変わらない（ホストが付け直した名前を守る）
    s.db.data.get("spaces/H/members/d_222").name = "ありすちゃん";
    await s.press(ALICE, "p:ans");
    assert.equal(s.db.data.get("spaces/H/members/d_222").name, "ありすちゃん");
  });

  await test("○△×: 画面に出ていなかった候補日（あとから追加された日）は消さない", async () => {
    const s = setup();
    await s.link();
    const first = await s.press(ALICE, "p:ans");
    s.db.data.set("spaces/H/dates/d3", { date: "2026-12-27", answers: { d_222: "o" } });
    await s.press(ALICE, "a:o", ["d1"], { components: first.data.components });
    assert.equal(s.db.data.get("spaces/H/dates/d3").answers.d_222, "o");
    assert.equal(s.db.data.get("spaces/H/dates/d1").answers.d_222, "o");
  });

  await test("ホストは /連携 した人。Discord から付けた印はホストの分になり、名簿は増えない", async () => {
    const s = setup();
    await s.link();
    const r = await s.press(HOST, "p:ans");
    await s.press(HOST, "a:t", ["d1"], { components: r.data.components });
    assert.equal(s.db.data.get("spaces/H/dates/d1").answers.host, "t");
    assert.equal(s.db.data.has("spaces/H/members/d_111"), false);
  });

  await test("パネル: 候補日はスコア順の上位5日（なし＝×扱いが少ない順→△が少ない順→日付）。だれが何？", async () => {
    const s = setup();
    await s.link();
    for (const u of [ALICE, BOB]) {
      const r = await s.press(u, "p:ans");
      await s.press(u, "a:o", ["d2"], { components: r.data.components });
    }
    let r = await s.press(ALICE, "p:ref");
    assert.equal(r.type, 7);
    assert.match(r.data.content, /\*\*候補日\*\*（スコア順・上位2日）/);
    assert.match(r.data.content, /1位　\*\*12\/21\(月\)\*\*　○2 △0 なし1\n2位　\*\*12\/20\(日\)\*\*　○0 △0 なし3　梅田/);
    assert.match(r.data.content, /回答した人：2人/);
    // 「カレンダーで開く」は1行目に1つだけ（目立たせる）
    assert.deepEqual(r.data.components[0].components.map((b) => [b.custom_id, b.style]), [["p:act", 1]]);
    r = await s.press(BOB, "p:who");
    assert.equal(r.data.flags, 64);
    assert.match(r.data.content, /12\/21\(月\)\*\*　○ ありす、bob　なし ホスト/);
    s.db.data.delete("spaces/H/members/d_333");
    r = await s.press(ALICE, "p:ref");
    assert.match(r.data.content, /○1 △0 なし1/);
  });

  await test("スコア: ○が少なくても、なし（×扱い）が少ない日が上。同じなら△が少ない日が上。以前の × は なし 扱い", async () => {
    const s = setup();
    await s.link();
    s.db.data.set("spaces/H/members/d_222", { name: "ありす", order: 1 });
    s.db.data.set("spaces/H/members/d_333", { name: "bob", order: 2 });
    // 名簿は3人（ホスト・ありす・bob）
    s.db.data.get("spaces/H/dates/d1").answers = { d_222: "t", d_333: "t", host: "t" };      // なし0 △3
    s.db.data.get("spaces/H/dates/d2").answers = { d_222: "o", d_333: "o", host: "x" };      // なし1（× は なし扱い）
    s.db.data.set("spaces/H/dates/d3", { date: "2026-12-22", answers: { d_222: "o", d_333: "t", host: "o" } }); // なし0 △1
    for (let i = 4; i <= 8; i++) s.db.data.set(`spaces/H/dates/d${i}`, { date: `2026-12-${20 + i}`, answers: {} });
    const r = await s.press(ALICE, "p:ref");
    const order = [...r.data.content.matchAll(/(\d)位　\*\*([\d/]+)/g)].map((m) => m[2]);
    assert.deepEqual(order, ["12/22", "12/20", "12/21", "12/24", "12/25"]);
    assert.match(r.data.content, /ほか 3日/);
  });

  await test("名前に記号があっても Discord の装飾にならない", async () => {
    const s = setup();
    await s.link();
    await s.dc.handle({ type: 3, guild_id: GUILD, member: { user: { id: "444", username: "x" }, nick: "**@everyone**" }, data: { custom_id: "p:ans" } });
    const r = await s.dc.handle({ type: 3, guild_id: GUILD, member: { user: { id: "444", username: "x" } }, data: { custom_id: "p:ans" } });
    assert.match(r.data.content, /\\\*\\\*\\@everyone\\\*\\\*さんの回答/);
  });

  await test("メモ: 書く（モーダル）→ 一覧に出る → 自分のメモだけ編集・削除できる", async () => {
    const s = setup();
    await s.link();
    let r = await s.cmd(ALICE, "memo");
    assert.equal(r.data.flags, 64);
    assert.match(r.data.content, /まだメモはありません/);
    r = await s.press(ALICE, "m:new");
    assert.equal(r.type, 9);
    assert.equal(r.data.custom_id, "m:add");
    assert.equal(r.data.components[0].type, 18);
    r = await s.modal(ALICE, "m:add", { title: "持ち物", body: "お金\n傘" });
    assert.equal(r.type, 7);
    assert.match(r.data.content, /保存しました/);
    assert.match(r.data.content, /\*\*持ち物\*\*（ありす）\n> お金\n> 傘/);
    const [id, memo] = [...s.db.data].find(([k]) => k.startsWith("spaces/H/memos/"));
    assert.equal(memo.createdBy, "d_222");
    const mid = id.split("/").pop();
    // ほかの人（bob）は編集できない
    r = await s.press(BOB, "p:memo");
    assert.equal(r.data.components.length, 1); // 自分のメモがないので選択メニューなし
    r = await s.press(BOB, `m:ed:${mid}`);
    assert.match(r.data.content, /書いた人とホストだけ/);
    r = await s.modal(BOB, `m:sv:${mid}`, { title: "いたずら", body: "" });
    assert.match(r.data.content, /書いた人とホストだけ/);
    assert.equal(s.db.data.get(id).title, "持ち物");
    // 本人は編集できる
    r = await s.press(ALICE, "m:pick", [mid]);
    assert.deepEqual(r.data.components[0].components.map((b) => b.custom_id), [`m:ed:${mid}`, `m:rm:${mid}`, "m:list"]);
    r = await s.press(ALICE, `m:ed:${mid}`);
    assert.equal(r.type, 9);
    assert.equal(r.data.components[0].component.value, "持ち物");
    r = await s.modal(ALICE, `m:sv:${mid}`, { title: "持ち物（改）", body: "お金" });
    assert.equal(s.db.data.get(id).title, "持ち物（改）");
    // ホストも削除できる（確認してから）
    r = await s.press(HOST, `m:rm:${mid}`);
    assert.match(r.data.content, /削除しますか/);
    assert.equal(s.db.data.has(id), true);
    r = await s.press(HOST, `m:rmok:${mid}`);
    assert.equal(s.db.data.has(id), false);
    assert.match(r.data.content, /削除しました/);
  });

  await test("メモ: タイトルが空なら保存しない。DM（サーバーの外）では使えない", async () => {
    const s = setup();
    await s.link();
    const r = await s.modal(ALICE, "m:add", { title: "  ", body: "x" });
    assert.match(r.data.content, /タイトル/);
    assert.equal([...s.db.data.keys()].some((k) => k.startsWith("spaces/H/memos/")), false);
    const dm = await s.dc.handle({ type: 2, user: ALICE, data: { name: "schedule" } });
    assert.match(dm.data.content, /サーバーのチャンネル/);
  });

  await test("候補日が25日より多いときは、選択肢を25個までにする", async () => {
    const s = setup();
    await s.link();
    for (let i = 0; i < 30; i++) s.db.data.set(`spaces/H/dates/z${i}`, { date: `2027-01-${String(i + 1).padStart(2, "0")}`, answers: {} });
    const r = await s.press(ALICE, "p:ans");
    assert.deepEqual(r.data.components.slice(0, 2).map((rw) => rw.components[0].custom_id), ["a:o", "a:t"]);
    for (const rw of r.data.components.slice(0, 2)) {
      assert.equal(rw.components[0].options.length, 25);
      assert.equal(rw.components[0].max_values, 25);
    }
    const p = await s.press(ALICE, "p:ref");
    assert.match(p.data.content, /ほか 27日/);
    assert.ok(p.data.content.length <= 2000);
  });

  console.log(`\n${passed} 件すべて成功`);
})().catch((e) => { console.error(e); process.exit(1); });

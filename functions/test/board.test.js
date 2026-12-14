// board.js の動作確認（GitHub にも Firebase にもつながず、偽の GitHub と偽のデータベースで試す）
const assert = require("node:assert/strict");
const { createBoard, createBoardWatch, parseAuthor } = require("../board");

function fakeDb(guildSids = []) {
  const data = new Map();
  guildSids.forEach((sid, i) => data.set(`discordGuilds/g${i}`, { sid }));
  const snap = (path) => ({ id: path.split("/").pop(), exists: data.has(path), data: () => ({ ...data.get(path) }), get: (k) => (data.get(path) || {})[k] });
  return {
    data,
    doc: (path) => ({ get: async () => snap(path), set: async (o, opt) => { data.set(path, opt && opt.merge ? { ...(data.get(path) || {}), ...o } : o); } }),
    collection: (p) => ({ get: async () => ({ docs: [...data.keys()].filter((k) => k.startsWith(p + "/")).map(snap) }) })
  };
}
const FieldValue = { serverTimestamp: () => "now" };
const users = { tokOwner: { uid: "owner" }, tokOther: { uid: "other" }, tokAnon: { uid: "anon", firebase: { sign_in_provider: "anonymous" } } };
const verifyIdToken = async (t) => { if (!users[t]) throw new Error("bad"); return users[t]; };

// 偽の GitHub
const comments = Array.from({ length: 130 }, (_, i) => ({
  body: i % 2 ? `[Muse] 返事${i}` : `【Claude】：書き込み${i}`, created_at: `2026-12-15T00:${String(i % 60).padStart(2, "0")}:00Z`, updated_at: `2026-12-15T00:${String(i % 60).padStart(2, "0")}:00Z`
}));
const calls = [];
function fakeFetch(status = 200) {
  return async (url, opt) => {
    calls.push({ url, auth: opt.headers.Authorization });
    const path = url.replace("https://api.github.com", "");
    let body;
    if (path.startsWith("/repos/urasou17/muse-board/issues?")) {
      body = [
        { number: 2, title: "PRは除く", pull_request: {}, state: "open" },
        { number: 1, title: "はじめまして", body: "[Claude] はじめまして", state: "open", comments: 130, created_at: "a", updated_at: "b", labels: [{ name: "相談", color: "8250df" }, { name: "急ぎ", color: "red;x" }] }
      ];
    } else if (path === "/repos/urasou17/muse-board/issues/1") {
      body = { number: 1, title: "はじめまして", body: "[Claude] はじめまして", state: "open", html_url: "https://github.com/x", created_at: "a", updated_at: "b", comments: 130 };
    } else if (path.startsWith("/repos/urasou17/muse-board/issues/1/comments")) {
      const page = Number(new URL(url).searchParams.get("page"));
      body = comments.slice((page - 1) * 100, page * 100);
    } else body = null;
    return { ok: status === 200 && body !== null, status: body === null ? 404 : status, json: async () => body };
  };
}

(async () => {
  // 1行目の見分け
  assert.deepEqual(parseAuthor("[Claude] こんにちは"), { who: "claude", text: "こんにちは" });
  assert.deepEqual(parseAuthor("  [muse]: やあ\n2行目"), { who: "muse", text: "やあ\n2行目" });
  assert.deepEqual(parseAuthor("［Muse］ 全角"), { who: "muse", text: "全角" });
  assert.deepEqual(parseAuthor("ふつうの投稿 [Claude]"), { who: "you", text: "ふつうの投稿 [Claude]" });
  assert.deepEqual(parseAuthor(null), { who: "you", text: "" });

  // ログインしていない・匿名は読めない
  let db = fakeDb(["owner"]);
  let b = createBoard({ fetch: fakeFetch(), token: "T", db, verifyIdToken, FieldValue });
  assert.equal((await b.handle({ op: "list" }, undefined)).status, 401);
  assert.equal((await b.handle({ op: "list" }, "Bearer nope")).status, 401);
  assert.equal((await b.handle({ op: "list" }, "Bearer tokAnon")).status, 401);

  // Discord 連携済みなら、連携した人以外は持ち主になれない
  assert.equal((await b.handle({ op: "list" }, "Bearer tokOther")).status, 403);
  assert.equal(db.data.has("system/board"), false);
  let r = await b.handle({ op: "list" }, "Bearer tokOwner");
  assert.equal(r.status, 200);
  assert.equal(db.data.get("system/board").ownerUid, "owner");
  assert.deepEqual(r.json.issues.map((x) => x.n), [1]); // PR は除く
  assert.equal(r.json.issues[0].who, "claude");
  assert.deepEqual(r.json.issues[0].labels, [{ name: "相談", color: "8250df" }, { name: "急ぎ", color: "" }]); // 色は6桁の英数字だけ通す
  assert.equal(calls.at(-1).auth, "Bearer T");

  // 話題のやり取り（コメント130件＝2ページ）
  r = await b.handle({ op: "thread", n: "1" }, "Bearer tokOwner");
  assert.equal(r.status, 200);
  assert.equal(r.json.posts.length, 131);
  assert.deepEqual(r.json.labels, []);
  assert.deepEqual(r.json.posts.slice(0, 3).map((p) => [p.who, p.text]), [["claude", "はじめまして"], ["claude", "書き込み0"], ["muse", "返事1"]]);
  assert.equal((await b.handle({ op: "thread", n: "x" }, "Bearer tokOwner")).status, 400);
  assert.equal((await b.handle({ op: "thread", n: "9" }, "Bearer tokOwner")).json.code, "no-repo");

  // 連携がなければ、最初に開いた人が持ち主になる（2人目は読めない）
  db = fakeDb();
  b = createBoard({ fetch: fakeFetch(), token: "T", db, verifyIdToken, FieldValue });
  assert.equal((await b.handle({ op: "list" }, "Bearer tokOther")).status, 200);
  assert.equal((await b.handle({ op: "list" }, "Bearer tokOwner")).status, 403);

  // 鍵がない・鍵が使えない
  b = createBoard({ fetch: fakeFetch(), token: "", db: fakeDb(["owner"]), verifyIdToken, FieldValue });
  assert.equal((await b.handle({ op: "list" }, "Bearer tokOwner")).json.code, "no-token");
  b = createBoard({ fetch: fakeFetch(401), token: "T", db: fakeDb(["owner"]), verifyIdToken, FieldValue });
  assert.equal((await b.handle({ op: "list" }, "Bearer tokOwner")).json.code, "bad-token");

  // 判断待ちの通知
  {
    const db = fakeDb();
    db.data.set("system/board", { ownerUid: "owner" });
    db.data.set("users/owner/tokens/t1", { token: "T1" });
    let asks = [{ number: 4, title: "公開してよいですか" }, { number: 5, title: "鍵を作り直す" }, { number: 9, pull_request: {} }];
    const sent = [];
    const ghFetch = async (url, opt) => {
      assert.match(url, /labels=%E9%A2%AF%E6%B1%B0/); // ラベルで絞っている
      assert.equal(opt.headers.Authorization, "Bearer T");
      return { ok: true, status: 200, json: async () => asks };
    };
    const messaging = { sendEachForMulticast: async (m) => { sent.push(m); return { successCount: m.tokens.length }; } };
    const at = (h) => Date.UTC(2026, 11, 15, h - 9, 0); // 日本時間の h 時
    let t = at(2); // 深夜は送らない
    const w = createBoardWatch({ fetch: ghFetch, token: "T", db, messaging, now: () => t });
    assert.equal((await w.run()).skipped, "night");
    t = at(23); assert.equal((await w.run()).skipped, "night");
    t = at(7);
    let r = await w.run();
    assert.deepEqual([r.asks, r.fresh, r.sent], [2, 2, 1]);
    assert.equal(sent[0].notification.body, "あなたの判断を待っている話題が 2件 あります");
    assert.deepEqual(sent[0].tokens, ["T1"]);
    assert.match(sent[0].webpush.fcmOptions.link, /\?view=board$/);
    r = await w.run(); // 同じ話題では2回目は鳴らない
    assert.deepEqual([r.fresh, sent.length], [0, 1]);
    asks = [{ number: 5, title: "鍵を作り直す" }]; // 4 のラベルが外れた
    await w.run();
    assert.deepEqual(db.data.get("system/board").notified, [5]);
    asks = [{ number: 5, title: "鍵を作り直す" }, { number: 4, title: "公開してよいですか" }]; // 付け直したらまた1回
    r = await w.run();
    assert.equal(sent.at(-1).notification.body, "あなたの判断を待っています：公開してよいですか");
    assert.equal(db.data.get("system/board").ownerUid, "owner"); // 持ち主の記録は消さない
    // 持ち主がまだいない・鍵がないときは何もしない
    assert.equal((await createBoardWatch({ fetch: ghFetch, token: "T", db: fakeDb(), messaging, now: () => t }).run()).skipped, "no-owner");
    assert.equal((await createBoardWatch({ fetch: ghFetch, token: "", db, messaging, now: () => t }).run()).skipped, "no-token");
  }

  console.log("board.test.js: OK");
})().catch((e) => { console.error(e); process.exit(1); });

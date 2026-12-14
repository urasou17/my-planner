// board.js の動作確認（GitHub にも Firebase にもつながず、偽の GitHub と偽のデータベースで試す）
const assert = require("node:assert/strict");
const { createBoard, parseAuthor } = require("../board");

function fakeDb(guildSids = []) {
  const data = new Map();
  guildSids.forEach((sid, i) => data.set(`discordGuilds/g${i}`, { sid }));
  const snap = (path) => ({ id: path.split("/").pop(), exists: data.has(path), data: () => ({ ...data.get(path) }) });
  return {
    data,
    doc: (path) => ({ get: async () => snap(path), set: async (o) => { data.set(path, o); } }),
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

  console.log("board.test.js: OK");
})().catch((e) => { console.error(e); process.exit(1); });

// Claude × Muse 掲示板（読むだけ）
// 非公開リポジトリ urasou17/muse-board の Issue を、持ち主のアプリにだけ渡す。
// GitHub を読む鍵（トークン）はサーバーの秘密の値 GITHUB_BOARD_TOKEN に置き、アプリには渡さない。
//
// 決まりごと（Claude と Muse は同じ GitHub アカウントで書くので、1行目の先頭で見分ける）
//   [Claude] …  → Claude の投稿
//   [Muse] …    → Muse の投稿
//   それ以外     → 持ち主（あなた）の投稿として表示する

const REPO = "urasou17/muse-board";
const API = "https://api.github.com";

// 1行目の先頭の [Claude] / [Muse] を読み取り、本文からは取り除く
function parseAuthor(text) {
  const s = String(text || "").replace(/^﻿/, "");
  const m = s.match(/^\s*[\[［【]\s*(claude|muse)\s*[\]］】]\s*[:：]?[ \t　]*/i);
  if (!m) return { who: "you", text: s.trim() };
  return { who: m[1].toLowerCase(), text: s.slice(m[0].length).trim() };
}

// ラベル（話題の種類の札）は名前と色だけを渡す
function labelsOf(x) {
  return (Array.isArray(x.labels) ? x.labels : [])
    .map((l) => (typeof l === "string" ? { name: l, color: "" } : { name: String(l.name || ""), color: /^[0-9a-f]{6}$/i.test(l.color || "") ? l.color : "" }))
    .filter((l) => l.name)
    .slice(0, 6);
}

function createBoard({ fetch, token, db, verifyIdToken, FieldValue }) {
  async function gh(path) {
    const res = await fetch(API + path, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "my-planner-board"
      }
    });
    if (!res.ok) {
      const err = new Error(`GitHub ${res.status}`);
      err.ghStatus = res.status;
      throw err;
    }
    return res.json();
  }

  // 持ち主かどうか：最初に掲示板を開いた人を持ち主として記録する（system/board。アプリからは読み書きできない）
  // ただし Discord 連携済みなら、連携した人（ホスト）だけが持ち主になれる
  async function isOwner(uid) {
    const ref = db.doc("system/board");
    const snap = await ref.get();
    if (snap.exists) return snap.data().ownerUid === uid;
    const guilds = await db.collection("discordGuilds").get();
    const hosts = guilds.docs.map((d) => d.data().sid).filter(Boolean);
    if (hosts.length && !hosts.includes(uid)) return false;
    await ref.set({ ownerUid: uid, createdAt: FieldValue.serverTimestamp() });
    return true;
  }

  async function listIssues() {
    const items = await gh(`/repos/${REPO}/issues?state=all&sort=updated&direction=desc&per_page=50`);
    return items
      .filter((x) => !x.pull_request)
      .map((x) => ({
        n: x.number,
        title: x.title || "",
        open: x.state === "open",
        who: parseAuthor(x.body).who,
        comments: x.comments || 0,
        labels: labelsOf(x),
        createdAt: x.created_at,
        updatedAt: x.updated_at
      }));
  }

  async function thread(n) {
    const issue = await gh(`/repos/${REPO}/issues/${n}`);
    const posts = [];
    const first = parseAuthor(issue.body);
    posts.push({ who: first.who, text: first.text, at: issue.created_at, edited: false });
    // コメントは最大300件まで（3ページ）
    for (let page = 1; page <= 3; page++) {
      const cs = await gh(`/repos/${REPO}/issues/${n}/comments?per_page=100&page=${page}`);
      for (const c of cs) {
        const p = parseAuthor(c.body);
        posts.push({ who: p.who, text: p.text, at: c.created_at, edited: c.updated_at !== c.created_at });
      }
      if (cs.length < 100) break;
    }
    return { n: issue.number, title: issue.title || "", open: issue.state === "open", url: issue.html_url, labels: labelsOf(issue), posts };
  }

  // query: { op: "list" } または { op: "thread", n: "3" }／authHeader: "Bearer <Firebase の ID トークン>"
  async function handle(query, authHeader) {
    const m = String(authHeader || "").match(/^Bearer\s+(.+)$/);
    if (!m) return { status: 401, json: { error: "ログインしてください。" } };
    let user;
    try { user = await verifyIdToken(m[1]); } catch { return { status: 401, json: { error: "ログインし直してください。" } }; }
    if (!user || !user.uid || (user.firebase && user.firebase.sign_in_provider === "anonymous")) {
      return { status: 401, json: { error: "ログインしてください。" } };
    }
    if (!(await isOwner(user.uid))) return { status: 403, json: { error: "この掲示板は持ち主だけが見られます。" } };
    if (!token) return { status: 503, json: { error: "GitHub を読む鍵（GITHUB_BOARD_TOKEN）がサーバーに登録されていません。", code: "no-token" } };
    try {
      if (query.op === "thread") {
        const n = Number(query.n);
        if (!Number.isInteger(n) || n < 1) return { status: 400, json: { error: "話題の番号が正しくありません。" } };
        return { status: 200, json: await thread(n) };
      }
      return { status: 200, json: { repo: REPO, issues: await listIssues() } };
    } catch (e) {
      if (e.ghStatus === 401) return { status: 502, json: { error: "GitHub の鍵が使えません（期限切れかもしれません）。鍵を作り直して登録してください。", code: "bad-token" } };
      if (e.ghStatus === 403 || e.ghStatus === 404) return { status: 502, json: { error: `GitHub の ${REPO} を読めません。リポジトリの名前と、鍵で選んだリポジトリを確かめてください。`, code: "no-repo" } };
      throw e;
    }
  }

  return { handle };
}

// 「颯汰さんの判断待ち」のラベルが付いた話題を、持ち主のスマホに通知する（1時間おきにサーバーが呼ぶ）
// - 話題ごとに1回だけ（system/board の notified に番号を記録。ラベルが外れたら記録も消すので、付け直せばまた知らせる）
// - 夜23時〜朝7時（日本時間）は送らず、朝7時以降の回でまとめて送る
const ASK_LABEL = "颯汰さんの判断待ち";
const APP_LINK = "https://urasou17.github.io/my-planner/?view=board";
function createBoardWatch({ fetch, token, db, messaging, now = () => Date.now() }) {
  async function run() {
    if (!token) return { skipped: "no-token" };
    const h = (new Date(now()).getUTCHours() + 9) % 24;
    if (h >= 23 || h < 7) return { skipped: "night" };
    const ref = db.doc("system/board");
    const snap = await ref.get();
    const st = snap.exists ? snap.data() : {};
    if (!st.ownerUid) return { skipped: "no-owner" };
    const res = await fetch(`${API}/repos/${REPO}/issues?state=open&per_page=50&labels=${encodeURIComponent(ASK_LABEL)}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "my-planner-board" }
    });
    if (!res.ok) return { skipped: `github-${res.status}` };
    const asks = (await res.json()).filter((x) => !x.pull_request);
    const before = Array.isArray(st.notified) ? st.notified : [];
    const fresh = asks.filter((x) => !before.includes(x.number));
    const notified = asks.map((x) => x.number); // ラベルが外れた話題は記録から消す
    let sent = 0;
    if (fresh.length) {
      const toks = await db.collection(`users/${st.ownerUid}/tokens`).get();
      const tokens = toks.docs.map((d) => d.get("token") || d.id);
      if (tokens.length) {
        const body = fresh.length === 1
          ? `あなたの判断を待っています：${String(fresh[0].title || "").slice(0, 60)}`
          : `あなたの判断を待っている話題が ${fresh.length}件 あります`;
        const r = await messaging.sendEachForMulticast({
          tokens,
          notification: { title: "Claude × Muse 掲示板", body },
          webpush: { fcmOptions: { link: APP_LINK }, notification: { icon: "https://urasou17.github.io/my-planner/icons/icon-192.png" } }
        });
        sent = r.successCount;
      }
    }
    if (fresh.length || notified.length !== before.length) await ref.set({ notified }, { merge: true });
    return { asks: asks.length, fresh: fresh.length, sent };
  }
  return { run };
}

module.exports = { createBoard, createBoardWatch, parseAuthor, REPO, ASK_LABEL };

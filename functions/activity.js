// Discord の中で開く画面（アクティビティ）のための受け口
// - 画面は GitHub Pages の activity/ にあり、Discord の中継（discordsays.com）を通して表示される
// - 画面からの通信は Discord の中継を通ってこの関数に届く（URL Mapping: /api → この関数）
// - 最初に Discord のログイン（authorize で受け取った code）を確かめ、署名付きの「通行証」を渡す
// - 以後は通行証を見て、その人の ○△× と、その人のメモ（ホストはすべてのメモ）だけを変えられるようにする

const crypto = require("node:crypto");

const DISCORD_API = "https://discord.com/api/v10";
const SESSION_TTL = 12 * 60 * 60 * 1000;      // 通行証の有効期間（12時間）
const MARKS = new Set(["o", "t", "x"]);
const MAX_CHANGES = 62;                        // 一度に変えられる候補日の数（2か月分）

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : 0);
const isId = (s) => typeof s === "string" && /^[\w-]{1,64}$/.test(s);
const isSnowflake = (s) => typeof s === "string" && /^\d{5,25}$/.test(s);

function createActivityApi({ db, FieldValue, clientId, clientSecret, fetchFn = fetch, now = () => Date.now() }) {
  // 通行証の署名に使う鍵（クライアントシークレットから作る。シークレットそのものは外に出さない）
  const key = () => {
    if (!clientSecret) throw new ApiError(500, "サーバーの設定（クライアントシークレット）がまだです。");
    return crypto.createHmac("sha256", clientSecret).update("my-planner-activity-session").digest();
  };
  function sign(payload) {
    const body = b64u(JSON.stringify(payload));
    const mac = b64u(crypto.createHmac("sha256", key()).update(body).digest());
    return `${body}.${mac}`;
  }
  function verify(token) {
    const [body, mac] = String(token || "").split(".");
    if (!body || !mac) throw new ApiError(401, "もう一度開き直してください。");
    const want = crypto.createHmac("sha256", key()).update(body).digest();
    const got = fromB64u(mac);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new ApiError(401, "もう一度開き直してください。");
    let p;
    try { p = JSON.parse(fromB64u(body).toString("utf8")); } catch { throw new ApiError(401, "もう一度開き直してください。"); }
    if (!p || typeof p.exp !== "number" || p.exp < now()) throw new ApiError(401, "時間がたったので、もう一度開き直してください。");
    return p;
  }

  // Discord のサーバーがつながっている共有スペースを確かめる
  async function spaceFor(guildId) {
    const g = await db.doc(`discordGuilds/${guildId}`).get();
    const sid = g.exists ? g.get("sid") : null;
    if (typeof sid !== "string" || !sid) return null;
    const space = await db.doc(`spaces/${sid}`).get();
    if (!space.exists || space.get("discordGuild") !== guildId) return null;
    return { sid, space: space.data() };
  }
  const notLinked = () => new ApiError(403, "このサーバーは、まだ共有スペースと連携していません。ホストに /連携 をしてもらってください。");

  async function discordJson(url, init) {
    const r = await fetchFn(url, init);
    let data = null;
    try { data = await r.json(); } catch { /* 空の返事 */ }
    return { ok: r.ok, status: r.status, data };
  }

  // 最初の1回：Discord のログインを確かめて通行証を渡す
  async function token(body) {
    const code = body && body.code;
    const guildId = body && body.guildId;
    if (typeof code !== "string" || !code || code.length > 200) throw new ApiError(400, "ログインの情報がありません。");
    if (!isSnowflake(guildId)) throw new ApiError(400, "サーバーのチャンネルで開いてください（DMでは使えません）。");
    if (!clientSecret) throw new ApiError(500, "サーバーの設定（クライアントシークレット）がまだです。");
    const tok = await discordJson("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", code }).toString()
    });
    const accessToken = tok.data && tok.data.access_token;
    if (!tok.ok || typeof accessToken !== "string") throw new ApiError(401, "Discord のログインを確かめられませんでした。開き直してください。");
    // そのサーバーのメンバーであることと、サーバーでの表示名を確かめる
    const mem = await discordJson(`${DISCORD_API}/users/@me/guilds/${guildId}/member`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const user = mem.data && mem.data.user;
    if (!mem.ok || !user || !isSnowflake(user.id)) throw new ApiError(403, "このサーバーのメンバーであることを確かめられませんでした。");
    const found = await spaceFor(guildId);
    if (!found) throw notLinked();
    const isHost = found.space.hostDiscordId === user.id;
    const me = isHost ? "host" : `d_${user.id}`;
    const name = String((mem.data.nick) || user.global_name || user.username || "ゲスト").trim().slice(0, 30) || "ゲスト";
    if (!isHost) {
      const ref = db.doc(`spaces/${found.sid}/members/${me}`);
      const m = await ref.get();
      if (!m.exists) await ref.set({ name, discordId: user.id, order: now(), createdAt: FieldValue.serverTimestamp() });
    }
    const session = sign({ u: user.id, g: guildId, s: found.sid, m: me, h: isHost, exp: now() + SESSION_TTL });
    return { access_token: accessToken, session, ...(await state({ s: found.sid, m: me, h: isHost })) };
  }

  // 通行証を確かめ、まだ連携が続いているかも確かめる
  async function who(sessionToken) {
    const p = verify(sessionToken);
    const found = await spaceFor(p.g);
    if (!found || found.sid !== p.s) throw notLinked();
    return p;
  }

  async function state(p) {
    const [space, members, dates, memos] = await Promise.all([
      db.doc(`spaces/${p.s}`).get(),
      db.collection(`spaces/${p.s}/members`).get(),
      db.collection(`spaces/${p.s}/dates`).get(),
      db.collection(`spaces/${p.s}/memos`).get()
    ]);
    return {
      spaceName: (space.exists && space.get("name")) || "共有スペース",
      me: p.m,
      isHost: !!p.h,
      members: members.docs.map((d) => ({ id: d.id, name: String(d.get("name") || ""), order: Number(d.get("order")) || 0 })),
      dates: dates.docs.map((d) => ({ id: d.id, date: d.get("date"), note: d.get("note") || "", answers: d.get("answers") || {} }))
        .filter((d) => typeof d.date === "string"),
      memos: memos.docs.map((d) => ({
        id: d.id, title: String(d.get("title") || ""), body: String(d.get("body") || ""),
        createdBy: d.get("createdBy") || null, at: ms(d.get("updatedAt")) || ms(d.get("createdAt"))
      }))
    };
  }

  // 自分の ○△× をまとめて変える（{ 候補日のID: "o" | "t" | "x" | null }）
  async function marks(p, body) {
    const changes = body && body.changes;
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new ApiError(400, "変更の内容がありません。");
    const entries = Object.entries(changes);
    if (!entries.length) return state(p);
    if (entries.length > MAX_CHANGES) throw new ApiError(400, "一度に変えられる日が多すぎます。");
    const batch = db.batch();
    let n = 0;
    for (const [id, v] of entries) {
      if (!isId(id) || !(v === null || MARKS.has(v))) throw new ApiError(400, "変更の内容が正しくありません。");
      const ref = db.doc(`spaces/${p.s}/dates/${id}`);
      const d = await ref.get();
      if (!d.exists) continue; // 消された候補日は飛ばす
      batch.update(ref, { [`answers.${p.m}`]: v === null ? FieldValue.delete() : v });
      n++;
    }
    if (n) await batch.commit();
    return state(p);
  }

  const canEdit = (p, m) => p.h || m.createdBy === p.m;
  async function memoSave(p, body) {
    const title = String((body && body.title) || "").trim().slice(0, 100);
    const text = String((body && body.body) || "").slice(0, 2000);
    if (!title) throw new ApiError(400, "タイトルを入れてください。");
    const id = body && body.id;
    if (id == null) {
      await db.collection(`spaces/${p.s}/memos`).doc().set({
        title, body: text, createdBy: p.m, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
      });
      return state(p);
    }
    if (!isId(id)) throw new ApiError(400, "メモが正しくありません。");
    const ref = db.doc(`spaces/${p.s}/memos/${id}`);
    const m = await ref.get();
    if (!m.exists) throw new ApiError(404, "そのメモは見つかりませんでした（削除された可能性があります）。");
    if (!canEdit(p, m.data())) throw new ApiError(403, "このメモは、書いた人とホストだけが変えられます。");
    await ref.update({ title, body: text, updatedAt: FieldValue.serverTimestamp() });
    return state(p);
  }
  async function memoDelete(p, body) {
    const id = body && body.id;
    if (!isId(id)) throw new ApiError(400, "メモが正しくありません。");
    const ref = db.doc(`spaces/${p.s}/memos/${id}`);
    const m = await ref.get();
    if (m.exists) {
      if (!canEdit(p, m.data())) throw new ApiError(403, "このメモは、書いた人とホストだけが消せます。");
      await ref.delete();
    }
    return state(p);
  }

  const ROUTES = { state: (p) => state(p), marks, "memo-save": memoSave, "memo-delete": memoDelete };

  // path の最後の部分で振り分ける（/token, /state, /marks, /memo-save, /memo-delete）
  async function handle(path, body, authHeader) {
    try {
      const route = String(path || "").split("/").filter(Boolean).pop();
      if (route === "token") return { status: 200, json: await token(body) };
      const fn = ROUTES[route];
      if (!fn) return { status: 404, json: { error: "見つかりません。" } };
      const m = /^Bearer (.+)$/.exec(String(authHeader || ""));
      const p = await who(m && m[1]);
      return { status: 200, json: await fn(p, body) };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, json: { error: e.message } };
      throw e;
    }
  }
  const isApiPath = (path) => Object.prototype.hasOwnProperty.call(ROUTES, String(path || "").split("/").filter(Boolean).pop() || "")
    || /\/token$/.test(String(path || ""));

  return { handle, isApiPath };
}

module.exports = { createActivityApi };

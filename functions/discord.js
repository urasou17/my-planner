// Discord のチャット上のボタン・メニューで、共有スペースの日程調整（○△×）と共有メモを使えるようにする
// - Discord はボタンなどが押されるたびに、この関数へ「何が押されたか」を送ってくる（Interactions Endpoint）
// - ここでは Firestore を読み書きして、返事（表示するメッセージ）を返すだけ。ボットのトークンは使わない
// - Discord で初めて操作した人は、表示名で名簿（members/d_DiscordのID）に自動で入る
// - ホストは /連携 を実行した人。Discord では名簿の "host" として扱う

const crypto = require("node:crypto");

const TYPE = { PING: 1, COMMAND: 2, COMPONENT: 3, MODAL: 5 };
const RES = { PONG: 1, MESSAGE: 4, UPDATE: 7, MODAL: 9, LAUNCH_ACTIVITY: 12 };
const EPHEMERAL = 64;              // 押した本人にだけ見えるメッセージ
const MIN = 60 * 1000;
const CODE_TTL = 30 * MIN;         // 連携コードの有効期限
const MAX_OPTS = 25;               // 選択メニューの選択肢は25個まで（Discord の決まり）
const MARK = { o: "○", t: "△" };   // 印は ○ と △ だけ。付けていない日（以前の × も）は「なし」＝×扱い
const TOP_N = 5;                       // パネルに出す候補日の数（スコアの上位）
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

// 登録するスラッシュコマンド（日本語の画面では /日程・/メモ・/連携 と表示される）
const COMMANDS = [
  {
    name: "schedule", name_localizations: { ja: "日程" }, type: 1,
    description: "Post the scheduling panel", description_localizations: { ja: "日程調整のパネルをこのチャンネルに出す" },
    contexts: [0], integration_types: [0]
  },
  {
    name: "memo", name_localizations: { ja: "メモ" }, type: 1,
    description: "Read or write shared memos", description_localizations: { ja: "共有メモを見る・書く" },
    contexts: [0], integration_types: [0]
  },
  {
    name: "link", name_localizations: { ja: "連携" }, type: 1,
    description: "Link this server to the shared space (host only)",
    description_localizations: { ja: "このサーバーを共有スペースと連携する（ホスト用）" },
    contexts: [0], integration_types: [0],
    options: [{
      type: 3, name: "code", name_localizations: { ja: "コード" }, required: true, max_length: 16,
      description: "Link code shown in the app", description_localizations: { ja: "アプリのメンバー画面に出る連携コード" }
    }]
  }
];

// ---------- 署名の確認（Discord から届いたものだけを受け付ける） ----------
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
function verifySignature(publicKeyHex, signatureHex, timestamp, rawBody, nowMs = Date.now()) {
  try {
    if (!/^[0-9a-f]{64}$/i.test(publicKeyHex || "")) return false;
    if (!/^[0-9a-f]{128}$/i.test(signatureHex || "")) return false;
    if (!/^\d{1,12}$/.test(timestamp || "")) return false;
    if (Math.abs(nowMs / 1000 - Number(timestamp)) > 10 * 60) return false; // 古いものの使い回しを防ぐ
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || "");
    return crypto.verify(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

// ---------- 小さな道具 ----------
const jstFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
const jstYmd = (ms) => jstFmt.format(new Date(ms));
function dayLabel(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) return String(s || "");
  const w = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return `${+m[2]}/${+m[3]}(${WEEK[w]})`;
}
const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : 0);
// 入力された文字が Discord の装飾（太字・リンクなど）として働かないようにする
const esc = (s) => String(s || "").replace(/[\\*_~`|>#[\]()<@-]/g, "\\$&");
const cut = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
function msg(content, components = [], ephemeral = false) {
  const data = { content: cut(content, 2000), components, allowed_mentions: { parse: [] } };
  if (ephemeral) data.flags = EPHEMERAL;
  return data;
}
const reply = (data) => ({ type: RES.MESSAGE, data });
const update = (data) => ({ type: RES.UPDATE, data });
const errorReply = (text) => reply(msg(`⚠️ ${text}`, [], true));
const row = (...components) => ({ type: 1, components });
const button = (custom_id, label, style = 2, disabled = false) => ({ type: 2, custom_id, label, style, disabled });
function displayName(it) {
  const u = (it.member && it.member.user) || it.user || {};
  const n = (it.member && it.member.nick) || u.global_name || u.username || "ゲスト";
  return String(n).trim().slice(0, 30) || "ゲスト";
}
// モーダル（入力画面）から入力された値を { custom_id: 値 } の形で取り出す
function modalValues(comps, out = {}) {
  for (const c of comps || []) {
    if (!c) continue;
    if (c.custom_id && typeof c.value === "string") out[c.custom_id] = c.value;
    if (c.component) modalValues([c.component], out);
    if (c.components) modalValues(c.components, out);
  }
  return out;
}
// 押されたメッセージにあった選択メニューの選択肢（その時に見えていた候補日）
function shownOptions(components, id) {
  for (const c of components || []) {
    if (!c) continue;
    if (c.custom_id === id && Array.isArray(c.options)) return c.options.map((o) => o.value);
    const r = shownOptions(c.components, id);
    if (r) return r;
  }
  return null;
}

function createDiscord({ db, FieldValue, now = () => Date.now() }) {
  // ---------- 共有スペースとメンバーの特定 ----------
  async function context(it) {
    const user = (it.member && it.member.user) || it.user;
    if (!it.guild_id || !user) return { err: "サーバーのチャンネルで使ってください。" };
    const g = await db.doc(`discordGuilds/${it.guild_id}`).get();
    const sid = g.exists ? g.get("sid") : null;
    const notLinked = { err: "このサーバーは、まだ共有スペースと連携していません。ホストがアプリの「メンバー」画面で連携コードを作り、/連携 を実行してください。" };
    if (typeof sid !== "string" || !sid) return notLinked;
    const space = await db.doc(`spaces/${sid}`).get();
    if (!space.exists || space.get("discordGuild") !== it.guild_id) return notLinked;
    const isHost = space.get("hostDiscordId") === user.id;
    const me = isHost ? "host" : `d_${user.id}`;
    return { sid, space: space.data(), me, isHost, user, name: displayName(it) };
  }
  // Discord で初めて操作した人を名簿に入れる（名前はその時の表示名。あとからホストが変えられる）
  async function ensureMember(c) {
    if (c.isHost) return;
    const ref = db.doc(`spaces/${c.sid}/members/${c.me}`);
    const m = await ref.get();
    if (!m.exists) {
      await ref.set({ name: c.name, discordId: c.user.id, order: now(), createdAt: FieldValue.serverTimestamp() });
    }
  }
  async function load(c, what) {
    const res = {};
    await Promise.all(what.map(async (name) => {
      const snap = await db.collection(`spaces/${c.sid}/${name}`).get();
      const m = new Map();
      snap.docs.forEach((d) => m.set(d.id, d.data()));
      res[name] = m;
    }));
    return res;
  }

  // これからの候補日（日付の早い順）
  function upcoming(dates) {
    const today = jstYmd(now());
    return [...dates].filter(([, d]) => typeof d.date === "string" && d.date >= today)
      .sort((a, b) => (a[1].date < b[1].date ? -1 : a[1].date > b[1].date ? 1 : 0));
  }
  // ○・△の人数と、なし（×扱い）＝名簿の人数から○と△を引いた数
  function counts(d, members) {
    const c = { o: 0, t: 0, n: 0 };
    for (const [mid, v] of Object.entries(d.answers || {})) if (members.has(mid) && (v === "o" || v === "t")) c[v]++;
    c.n = Math.max(0, members.size - c.o - c.t);
    return c;
  }
  const countText = (c) => `○${c.o} △${c.t} なし${c.n}`;
  // スコア順：なし（×扱い）が少ない順 → △が少ない順 → 日付の早い順
  function byScore(list, members) {
    return list.map(([id, d]) => ({ id, d, c: counts(d, members) }))
      .sort((A, B) => (A.c.n - B.c.n) || (A.c.t - B.c.t) || (A.d.date < B.d.date ? -1 : A.d.date > B.d.date ? 1 : 0));
  }

  // ---------- 日程調整のパネル（チャンネルのみんなに見える） ----------
  // 候補日はスコアの上位5日だけ。○△を付けるのは「📅 カレンダーで開く」がおすすめ
  function panel(c, data, note = "") {
    const list = upcoming(data.dates);
    const lines = [`📅 **日程調整**（${esc(c.space.name || "共有スペース")}）`];
    if (!list.length) lines.push("", "候補日はまだありません。");
    else {
      const ranked = byScore(list, data.members);
      lines.push("", `**候補日**（スコア順・上位${Math.min(TOP_N, ranked.length)}日）`);
      ranked.slice(0, TOP_N).forEach(({ d, c: cnt }, i) => {
        lines.push(`${i + 1}位　**${dayLabel(d.date)}**　${countText(cnt)}${d.note ? `　${esc(cut(d.note, 40))}` : ""}`);
      });
      if (ranked.length > TOP_N) lines.push(`ほか ${ranked.length - TOP_N}日（カレンダーで見られます）`);
      lines.push("", "👇 ○△ は「📅 カレンダーで開く」から付けてください（付けていない日は × 扱い）");
    }
    const answered = new Set();
    for (const [, d] of list) for (const [mid, v] of Object.entries(d.answers || {})) if (data.members.has(mid) && (v === "o" || v === "t")) answered.add(mid);
    lines.push("", `回答した人：${answered.size}人　（最終更新 <t:${Math.floor(now() / 1000)}:t>）`);
    if (note) lines.push(note);
    return msg(lines.join("\n"), [
      row(button("p:act", "📅 カレンダーで開く", 1)),
      row(button("p:ans", "○△を付ける", 2, !list.length), button("p:who", "だれが何？"), button("p:memo", "📝 メモ"), button("p:ref", "🔄 最新にする"))
    ]);
  }

  // だれが何を付けたか（押した本人にだけ見える）
  function whoList(c, data) {
    const list = upcoming(data.dates);
    if (!list.length) return msg("候補日はまだありません。", [], true);
    const nameOf = (mid) => esc((data.members.get(mid) || {}).name || "");
    const lines = ["👥 **だれが何を付けたか**"];
    for (const [, d] of list.slice(0, MAX_OPTS)) {
      const by = { o: [], t: [], n: [] };
      for (const [mid] of data.members) {
        const v = (d.answers || {})[mid];
        by[v === "o" || v === "t" ? v : "n"].push(nameOf(mid));
      }
      const parts = [["o", "○"], ["t", "△"], ["n", "なし"]].filter(([k]) => by[k].length).map(([k, label]) => `${label} ${by[k].join("、")}`);
      lines.push(`**${dayLabel(d.date)}**　${parts.join("　")}`);
    }
    return msg(lines.join("\n"), [], true);
  }

  // 自分の○△×を付ける画面（押した本人にだけ見える）
  function answerPanel(c, data, note = "") {
    const list = upcoming(data.dates).slice(0, MAX_OPTS);
    const name = (data.members.get(c.me) || {}).name || c.name;
    if (!list.length) return msg("候補日はまだありません。", [], true);
    const mine = (d) => (d.answers || {})[c.me];
    const lines = [`🗓 **${esc(name)}さんの回答**`, ""];
    for (const [, d] of list) {
      lines.push(`**${dayLabel(d.date)}**　あなた：${MARK[mine(d)] || "なし"}　（みんな ${countText(counts(d, data.members))}）`);
    }
    lines.push("", "下のメニューで ○・△ の日を選んでください。選ばなかった日は「なし」（× 扱い）になります。");
    if (note) lines.push(note);
    const select = (k, placeholder) => row({
      type: 3, custom_id: `a:${k}`, placeholder, min_values: 0, max_values: list.length,
      options: list.map(([id, d]) => {
        const o = { label: dayLabel(d.date), value: id, default: mine(d) === k };
        if (d.note) o.description = cut(d.note, 100);
        return o;
      })
    });
    return msg(lines.join("\n"), [
      select("o", "○（行ける）の日を選ぶ"),
      select("t", "△（たぶん）の日を選ぶ"),
      row(button("p:act", "📅 カレンダーで開く", 1), button("a:ref", "🔄 最新にする"), button("p:memo", "📝 メモ"))
    ], true);
  }

  async function setMarks(c, mark, values, shown) {
    const data = await load(c, ["dates", "members"]);
    const ids = shown || upcoming(data.dates).slice(0, MAX_OPTS).map(([id]) => id);
    const want = new Set(values || []);
    const batch = db.batch();
    let n = 0;
    for (const id of ids) {
      const d = data.dates.get(id);
      if (!d) continue;
      const cur = (d.answers || {})[c.me];
      const path = `answers.${c.me}`;
      if (want.has(id) && cur !== mark) {
        batch.update(db.doc(`spaces/${c.sid}/dates/${id}`), { [path]: mark });
        d.answers = { ...(d.answers || {}), [c.me]: mark };
        n++;
      } else if (!want.has(id) && cur === mark) {
        batch.update(db.doc(`spaces/${c.sid}/dates/${id}`), { [path]: FieldValue.delete() });
        const a = { ...(d.answers || {}) };
        delete a[c.me];
        d.answers = a;
        n++;
      }
    }
    if (n) await batch.commit();
    return { data, n };
  }

  // ---------- 共有メモ ----------
  const canEdit = (c, m) => c.isHost || m.createdBy === c.me;
  const memoTime = (m) => ms(m.updatedAt) || ms(m.createdAt);
  function memoList(c, data, note = "") {
    const all = [...data.memos].sort((a, b) => memoTime(b[1]) - memoTime(a[1]));
    const nameOf = (mid) => esc((data.members.get(mid) || {}).name || "（名簿にいない人）");
    const lines = [`📝 **共有メモ**（${all.length}件）`];
    if (note) lines.push(note);
    if (!all.length) lines.push("", "まだメモはありません。");
    let size = lines.join("\n").length;
    for (const [, m] of all) {
      const body = cut(m.body || "", 160).split("\n").map((l) => `> ${esc(l)}`).join("\n");
      const block = `\n**${esc(m.title)}**（${nameOf(m.createdBy)}）${m.body ? "\n" + body : ""}`;
      if (size + block.length > 1800) { lines.push("", "（古いメモはアプリで見られます）"); break; }
      lines.push(block);
      size += block.length + 1;
    }
    const mine = all.filter(([, m]) => canEdit(c, m)).slice(0, MAX_OPTS);
    const comps = [row(button("m:new", "メモを書く", 1), button("m:list", "🔄 最新にする"))];
    if (mine.length) {
      comps.push(row({
        type: 3, custom_id: "m:pick", placeholder: c.isHost ? "メモを選んで編集・削除" : "自分のメモを選んで編集・削除",
        options: mine.map(([id, m]) => ({ label: cut(m.title || "（無題）", 100), value: id }))
      }));
    }
    return msg(lines.join("\n"), comps, true);
  }
  function memoView(c, data, id, note = "") {
    const m = data.memos.get(id);
    if (!m) return memoList(c, data, "⚠️ そのメモは見つかりませんでした（削除された可能性があります）。");
    const who = esc((data.members.get(m.createdBy) || {}).name || "（名簿にいない人）");
    const text = [note, `**${esc(m.title)}**（${who}）`, esc(cut(m.body || "", 1700))].filter(Boolean).join("\n");
    const btns = [button("m:list", "← 一覧へ")];
    if (canEdit(c, m)) btns.unshift(button(`m:ed:${id}`, "編集", 1), button(`m:rm:${id}`, "削除", 4));
    return msg(text, [row(...btns)], true);
  }
  function memoModal(id, m) {
    const input = (custom_id, label, style, max, required, value) => {
      const comp = { type: 4, custom_id, style, max_length: max, required };
      if (value) comp.value = value;
      return { type: 18, label, component: comp };
    };
    return {
      type: RES.MODAL,
      data: {
        custom_id: id ? `m:sv:${id}` : "m:add",
        title: id ? "メモを編集" : "メモを書く",
        components: [
          input("title", "タイトル", 1, 100, true, m && m.title),
          input("body", "本文", 2, 2000, false, m && m.body)
        ]
      }
    };
  }

  // ---------- /連携（ホストがアプリで作ったコードで、このサーバーを共有スペースにつなぐ） ----------
  async function link(it) {
    const user = (it.member && it.member.user) || it.user;
    if (!it.guild_id || !user) return errorReply("サーバーのチャンネルで使ってください。");
    const opt = ((it.data && it.data.options) || []).find((o) => o.name === "code");
    const code = String((opt && opt.value) || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{6,16}$/.test(code)) return errorReply("コードの形が正しくありません。アプリの「メンバー」画面に出ているコードを貼り付けてください。");
    const q = await db.collection("spaces").where("discordCode", "==", code).get();
    const doc = q.docs[0];
    if (!doc || now() - ms(doc.get("discordCodeAt")) > CODE_TTL) {
      return errorReply("このコードは使えません（間違っているか、30分の期限が切れています）。アプリで新しいコードを作ってください。");
    }
    const sid = doc.id;
    const old = doc.get("discordGuild");
    const batch = db.batch();
    if (old && old !== it.guild_id) batch.delete(db.doc(`discordGuilds/${old}`));
    batch.set(db.doc(`discordGuilds/${it.guild_id}`), { sid, linkedAt: FieldValue.serverTimestamp() });
    batch.update(db.doc(`spaces/${sid}`), {
      discordGuild: it.guild_id, hostDiscordId: user.id, discordLinkedAt: FieldValue.serverTimestamp(),
      discordCode: FieldValue.delete(), discordCodeAt: FieldValue.delete()
    });
    await batch.commit();
    return reply(msg("✅ このサーバーを共有スペースと連携しました。\n`/日程` で日程調整のパネルを、`/メモ` で共有メモを出せます。あなたはホストとして扱われます。", [], true));
  }

  // ---------- 受け付け ----------
  async function handle(it) {
    if (!it || typeof it !== "object") return errorReply("うまく受け取れませんでした。");
    if (it.type === TYPE.PING) return { type: RES.PONG };
    const cmd = it.type === TYPE.COMMAND ? it.data && it.data.name : null;
    if (cmd === "link") return link(it);

    const c = await context(it);
    if (c.err) return errorReply(c.err);

    if (it.type === TYPE.COMMAND) {
      if (cmd === "schedule") return reply(panel(c, await load(c, ["dates", "members"])));
      if (cmd === "memo") {
        await ensureMember(c);
        return reply(memoList(c, await load(c, ["memos", "members"])));
      }
      return errorReply("知らないコマンドです。");
    }

    const cid = String((it.data && it.data.custom_id) || "");
    if (it.type === TYPE.COMPONENT) {
      if (cid === "p:act") return { type: RES.LAUNCH_ACTIVITY }; // Discord の中でカレンダーの画面を開く
      if (cid === "p:ref") return update(panel(c, await load(c, ["dates", "members"])));
      if (cid === "p:who") return reply(whoList(c, await load(c, ["dates", "members"])));
      await ensureMember(c);
      if (cid === "p:ans") return reply(answerPanel(c, await load(c, ["dates", "members"])));
      if (cid === "a:ref") return update(answerPanel(c, await load(c, ["dates", "members"])));
      if (/^a:[ot]$/.test(cid)) {
        const mark = cid[2];
        const shown = shownOptions(it.message && it.message.components, cid);
        const { data, n } = await setMarks(c, mark, it.data.values, shown);
        return update(answerPanel(c, data, n ? "✅ 保存しました（チャンネルのパネルは「🔄 最新にする」で更新されます）" : ""));
      }
      if (cid === "p:memo") return reply(memoList(c, await load(c, ["memos", "members"])));
      if (cid === "m:list") return update(memoList(c, await load(c, ["memos", "members"])));
      if (cid === "m:new") return memoModal(null, null);
      const data = await load(c, ["memos", "members"]);
      if (cid === "m:pick") return update(memoView(c, data, String((it.data.values || [])[0] || "")));
      const m = /^m:(ed|rm|rmok|show):([\w-]{1,64})$/.exec(cid);
      if (m) {
        const [, act, id] = m;
        const memo = data.memos.get(id);
        if (act === "show" || !memo) return update(memoView(c, data, id));
        if (!canEdit(c, memo)) return update(memoView(c, data, id, "⚠️ このメモは、書いた人とホストだけが変えられます。"));
        if (act === "ed") return memoModal(id, memo);
        if (act === "rm") {
          return update(msg(`「${esc(memo.title)}」を削除しますか？（元に戻せません）`,
            [row(button(`m:rmok:${id}`, "削除する", 4), button(`m:show:${id}`, "やめる"))], true));
        }
        await db.doc(`spaces/${c.sid}/memos/${id}`).delete();
        data.memos.delete(id);
        return update(memoList(c, data, "🗑 削除しました。"));
      }
      return errorReply("このボタンは古くなっています。もう一度 /日程 か /メモ を使ってください。");
    }

    if (it.type === TYPE.MODAL) {
      await ensureMember(c);
      const v = modalValues(it.data && it.data.components);
      const title = String(v.title || "").trim().slice(0, 100);
      const body = String(v.body || "").slice(0, 2000);
      if (!title) return errorReply("タイトルを入れてください。");
      const data = await load(c, ["memos", "members"]);
      if (cid === "m:add") {
        const ref = db.collection(`spaces/${c.sid}/memos`).doc();
        const memo = { title, body, createdBy: c.me, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
        await ref.set(memo);
        data.memos.set(ref.id, { ...memo, createdAt: now(), updatedAt: now() });
        const res = memoList(c, data, "✅ メモを保存しました。");
        return it.message ? update(res) : reply(res);
      }
      const m = /^m:sv:([\w-]{1,64})$/.exec(cid);
      if (m) {
        const memo = data.memos.get(m[1]);
        if (!memo) return update(memoList(c, data, "⚠️ そのメモは見つかりませんでした（削除された可能性があります）。"));
        if (!canEdit(c, memo)) return update(memoView(c, data, m[1], "⚠️ このメモは、書いた人とホストだけが変えられます。"));
        await db.doc(`spaces/${c.sid}/memos/${m[1]}`).update({ title, body, updatedAt: FieldValue.serverTimestamp() });
        Object.assign(memo, { title, body, updatedAt: now() });
        return update(memoView(c, data, m[1], "✅ 保存しました。"));
      }
    }
    return errorReply("うまく受け取れませんでした。もう一度試してください。");
  }

  return { handle };
}

module.exports = { createDiscord, verifySignature, COMMANDS, dayLabel };

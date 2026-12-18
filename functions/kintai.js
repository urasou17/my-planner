// 勤怠システム（COMPANY のモバイル版）から、バイトの実績を週1回だけ取ってくる
// 会社の許可あり。会社のサーバーに負担をかけないための決まり（設計: claude/my-planner-v2-spec.md）:
// - 自動は週1回（水曜の早朝）。前の週にバイトがなく、取り直す日もなければ取りにいかない
// - 1回は「ログイン → 一覧1ページ（必要なら「←」で前の月も1ページ）→ 働いた日の日ごとの画面（まだ読んでいない日だけ・最大10）→ ログアウト」だけ。
//   ページの間は数秒あけ、並べて取りにいかない。日ごとの画面は見るだけ（GET。保存などのボタンは押さない）
// - 見るだけ。送信（POST）はログインと、一覧の「←」（前の月の表示。持ち主が例外として認めた）だけ。打刻・入力・期間提出・→ には触らない
// - スマホのブラウザとして振る舞う（持ち主の判断。2026-12-18）
// - 確定した日は取り直さない（保存済みの確定した日は書き換えない）
// - 「今すぐ取得」は1時間に1回まで
// - 失敗してもその場でくり返さない。ログインに失敗したら自動の取得を止めて知らせる（アカウントのロックを防ぐ）。
//   ページの形が変わって読めないときも止めて知らせる。再開は持ち主がアプリで行う
// ID・パスワードはサーバーの秘密の値（KINTAI_ID / KINTAI_PASSWORD）にだけ置く。ここに書かない。
const { parse, htmlToText } = require("./kintai-parse");
const { occursOn } = require("./lib");

const BASE = "https://chhd-cws.company.works-hi.com/self-workflow/cws/mbl/";
const LIST = "MblActAttendanceRecordTermInfo";
// 日ごとの画面（一覧で日付を押すと開く「日次勤怠エリア入力」）。見るだけ（GET）。時給1〜4ごとの時間が入っている
const DAY = (date) => `MblActInputAttendanceRecord?ki-date=${date.replace(/-/g, "")}&back-btn=true`;
const MAX_DAY_PAGES = 10; // 1回に見る日ごとの画面の上限（会社のサーバーに負担をかけないため。残りは次の回）
// スマホの Safari と同じ名乗り（持ち主の判断）
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const GAP_MS = 3000; // ページとページのあいだ
const MANUAL_GAP_MS = 60 * 60 * 1000; // 「今すぐ取得」は1時間に1回
const MAX_REDIRECTS = 5;

const pad = (n) => String(n).padStart(2, "0");
const ymdJst = (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
const addDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const wdOf = (day) => new Date(Date.parse(`${day}T00:00:00Z`)).getUTCDay();
const monthOf = (day) => day.slice(0, 7);
function prevMonth(ym) { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; }

class KintaiError extends Error {
  constructor(code, message, diag) { super(message); this.code = code; this.diag = diag || null; }
}

// ---------- HTML のフォームを読む（入力欄の名前を決め打ちしないで、ページにあるとおりに送る） ----------
function attrs(tag) {
  const out = {};
  const re = /([\w:-]+)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const inner = tag.replace(/^<\w+/, "").replace(/\/?>$/, "");
  let m;
  while ((m = re.exec(inner))) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? "";
  return out;
}
const unesc = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
function forms(html) {
  const out = [];
  const re = /<form\b[^>]*>([\s\S]*?)<\/form>/gi;
  let m;
  while ((m = re.exec(html))) {
    const head = m[0].match(/^<form\b[^>]*>/i)[0];
    const a = attrs(head);
    const fields = [];
    const fre = /<(input|button|select|textarea)\b[^>]*>(?:([\s\S]*?)<\/\1>)?/gi;
    let f;
    while ((f = fre.exec(m[1]))) {
      const at = attrs(f[0].match(/^<\w+\b[^>]*>/)[0]);
      const tag = f[1].toLowerCase();
      let value = unesc(at.value);
      if (tag === "select") {
        const sel = (f[2] || "").match(/<option\b[^>]*\bselected\b[^>]*>/i) || (f[2] || "").match(/<option\b[^>]*>/i);
        value = sel ? unesc(attrs(sel[0]).value) : "";
      }
      if (tag === "textarea") value = unesc(f[2] || "");
      fields.push({ tag, type: (at.type || (tag === "button" ? "submit" : "text")).toLowerCase(), name: at.name || "", id: at.id || "", value, checked: "checked" in at, onclick: at.onclick || "", text: (f[2] || "").replace(/<[^>]+>/g, "").trim(), cls: at.class || "" });
    }
    out.push({ action: unesc(a.action || ""), method: (a.method || "get").toLowerCase(), name: a.name || "", id: a.id || "", fields, html: m[0] });
  }
  return out;
}
// 個人情報を含まない「ページの形」の要約（読めなかったとき、持ち主から Claude に渡してもらう）
function shapeOf(html, url) {
  const fs = forms(html).map((f) => ({
    action: f.action.slice(0, 80), method: f.method, name: f.name, id: f.id,
    fields: f.fields.slice(0, 40).map((x) => ({
      tag: x.tag, type: x.type, name: x.name, id: x.id,
      // 値は伏せる（社員番号などが入りうるため）。数字を含まない短い英字の合言葉と、日付・1〜2桁の数だけ残す
      value: /^(?:[A-Za-z_]{1,12}|\d{1,2}|\d{4}\/\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2})$/.test(x.value) ? x.value : (x.value ? "…" : ""),
      text: x.text.slice(0, 20), onclick: x.onclick.slice(0, 160), cls: x.cls.slice(0, 60)
    }))
  }));
  const scripts = (html.match(/<script\b[^>]*src="[^"]*"/gi) || []).slice(0, 10).map((s) => (s.match(/src="([^"]*)"/) || [])[1]);
  const fnCalls = [...new Set((html.match(/\b(?:on\w+)="[^"]{0,160}"/gi) || []).slice(0, 20))];
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  return { url: String(url || "").replace(BASE, ""), title: title.slice(0, 40), forms: fs, scripts, handlers: fnCalls };
}

// 勤怠ページの本文（表・折りたたみの中の文字）。勤務の行の形を確かめるために、持ち主から Claude に渡してもらう
function bodyOf(html) {
  const body = (String(html).match(/<body\b[^>]*>([\s\S]*)<\/body>/i) || [null, String(html)])[1];
  const clean = (h) => htmlToText(h).replace(/[\ue000-\uf8ff]/g, "").split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  const blocks = [];
  // 表と、折りたたみの枠（class に collapsible を含むもの）の中身を、最初のいくつかだけ
  const re = /<(table|div|section|li|ul|dl)\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(body)) && blocks.length < 4) {
    const tag = m[1].toLowerCase();
    const cls = (m[2].match(/class\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
    if (tag !== "table" && !/collaps|panel|list|record|day/i.test(cls)) continue;
    const inner = body.slice(m.index, m.index + 3000);
    blocks.push({ tag, cls: cls.slice(0, 60), html: inner.replace(/\s+/g, " ").slice(0, 900) });
    re.lastIndex = m.index + 3000;
  }
  const inline = (String(html).match(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi) || []).join("\n");
  const hints = [...new Set(inline.match(/Mbl\w+|[\w/.-]+\.(?:json|do|action)\b|\$\.(?:ajax|post|get)|\bfetch\(|XMLHttpRequest|collapsible\w*/g) || [])].slice(0, 30);
  const r = parse(html);
  return { found: { term: !!r.term, days: r.days.length, tables: (body.match(/<table\b/gi) || []).length, collapsible: (body.match(/collapsible/gi) || []).length }, text: clean(body).slice(0, 5000), blocks, scriptHints: hints };
}
// 画面の部品（hidden の値）から期間を読む（ki-date・ki-date2 など。見出しが文字にないとき用）
function termFromForm(html) {
  const vals = {};
  for (const f of forms(html)) for (const x of f.fields) if (x.name) vals[x.name] = x.value;
  const dt = (v) => {
    const m = String(v || "").match(/(\d{4})[/-]?(\d{1,2})[/-]?(\d{1,2})/);
    return m ? `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}` : null;
  };
  const a = dt(vals["ki-date"]), b = dt(vals["ki-date2"]);
  if (!a) return null;
  if (b && b >= a) return { start: a, end: b };
  const [y, mo] = a.split("-").map(Number);
  return { start: a, end: `${y}-${String(mo).padStart(2, "0")}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}` };
}
// 時間の書き方のゆれを分に（「04時間 30分」「04:30」「0430」「4.5」など）
function toMinutes(v) {
  const t = String(v || "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim();
  if (!t) return 0;
  let m = t.match(/(\d{1,3})\s*時間\s*(\d{1,2})\s*分/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = t.match(/^(\d{1,3})\s*時間$/))) return Number(m[1]) * 60;
  if ((m = t.match(/^(\d{1,2})\s*分$/))) return Number(m[1]);
  if ((m = t.match(/^(\d{1,3}):(\d{2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = t.match(/^(\d{1,2})(\d{2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = t.match(/^(\d{1,2})\.(\d+)$/))) return Math.round(Number(t) * 60);
  if ((m = t.match(/^\d{1,2}$/))) return Number(t) * 60;
  return NaN;
}
// 日ごとの画面から、時給1〜4の「通常・法定外・深夜・週40h超」の時間（分）と実働を読む
// 返り値: { wages: { "1": { n, o, ni, w }, ... }（時間のある時給だけ）, jitsu: 実働（分）, mode: "excl"/"overlap"/null, ok }
function parseDayPage(html) {
  const h = String(html || "");
  const heads = [...h.matchAll(/時給\s*([1-4１-４])\s*入力欄/g)];
  if (!heads.length) return null;
  const KEYS = { 通常: "n", 法定外: "o", 深夜: "ni", 週40h超: "w" };
  const wages = {};
  let bad = false;
  heads.forEach((hd, i) => {
    const k = String(hd[1]).replace(/[１-４]/, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const end = i + 1 < heads.length ? heads[i + 1].index : (h.slice(hd.index).search(/所定内の不就労時間|遅刻情報|勤務実績情報/) + hd.index);
    const part = h.slice(hd.index, end > hd.index ? end : undefined);
    const w = { n: 0, o: 0, ni: 0, w: 0 };
    for (const m of part.matchAll(/(通常|法定外|深夜|週40h超)[\s\S]{0,400}?<input\b([^>]*)>/g)) {
      const val = unesc(attrs(`<input ${m[2]}>`).value || "");
      const min = toMinutes(val);
      if (Number.isNaN(min)) bad = true; else w[KEYS[m[1]]] = min;
    }
    if (w.n || w.o || w.ni || w.w) wages[k] = w;
  });
  const jt = htmlToText(h).match(/実働\s*[:：]?\s*(\d{1,2})\s*時間\s*(\d{1,2})\s*分/);
  const jitsu = jt ? Number(jt[1]) * 60 + Number(jt[2]) : null;
  const sum = (f) => Object.values(wages).reduce((a, x) => a + f(x), 0);
  let mode = null;
  if (jitsu != null) {
    if (sum((x) => x.n + x.o + x.w + x.ni) === jitsu) mode = "excl";
    else if (sum((x) => x.n + x.o + x.w) === jitsu) mode = "overlap";
  }
  return { wages, jitsu, mode, ok: !bad && Object.keys(wages).length > 0 && mode != null };
}
function parsePage(html, today) {
  const t = termFromForm(html);
  return parse(html, { today, term: t || undefined });
}

// ---------- 通信（クッキーを覚え、転送は自分でたどる） ----------
function createClient({ fetch, sleep }) {
  const jar = new Map();
  let last = 0;
  let prevUrl = null; // ブラウザと同じく、直前のページを Referer に付ける
  function cookieHeader() { return [...jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  function remember(res) {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
    for (const c of list) {
      const m = String(c).match(/^\s*([^=;\s]+)=([^;]*)/);
      if (!m) continue;
      if (/;\s*max-age=0/i.test(c) || /expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(m[1]);
      else jar.set(m[1], m[2]);
    }
  }
  async function decode(res) {
    const buf = new Uint8Array(await res.arrayBuffer());
    let cs = ((res.headers.get("content-type") || "").match(/charset=([\w-]+)/i) || [])[1];
    if (!cs) {
      const head = new TextDecoder("latin1").decode(buf.slice(0, 2048));
      cs = (head.match(/charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
    }
    try { return new TextDecoder(cs.toLowerCase()).decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); }
  }
  // 1ページ分（転送をたどった結果）を取る。ページとページのあいだは GAP_MS あける
  async function page(url, { method = "GET", body = null } = {}) {
    const wait = last + GAP_MS - Date.now();
    if (last && wait > 0) await sleep(wait);
    let cur = new URL(url, BASE).href;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      if (!cur.startsWith(BASE)) throw new KintaiError("redirect", "勤怠システムの外のページへ移動しようとしたので、止めました。");
      const headers = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "ja-JP,ja;q=0.9" };
      if (prevUrl) headers.Referer = prevUrl;
      if (body != null) headers.Origin = new URL(BASE).origin;
      if (jar.size) headers.Cookie = cookieHeader();
      if (body != null) headers["Content-Type"] = "application/x-www-form-urlencoded";
      let res;
      try {
        res = await fetch(cur, { method, headers, body, redirect: "manual" });
      } catch (e) {
        throw new KintaiError("network", "勤怠システムにつながりませんでした。");
      }
      remember(res);
      last = Date.now();
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        cur = new URL(res.headers.get("location"), cur).href;
        if (res.status !== 307 && res.status !== 308) { method = "GET"; body = null; }
        continue;
      }
      if (res.status >= 500) throw new KintaiError("server", `勤怠システムが応答しませんでした（${res.status}）。`);
      if (res.status >= 400) throw new KintaiError("shape", `勤怠システムのページが見つかりませんでした（${res.status}）。`);
      prevUrl = cur;
      return { url: cur, html: await decode(res) };
    }
    throw new KintaiError("redirect", "転送が多すぎました。");
  }
  // フォームを、ページにある値のまま（必要なところだけ変えて）送る
  function submit(pg, form, values, button) {
    const params = new URLSearchParams();
    for (const f of form.fields) {
      if (!f.name) continue;
      if (["submit", "button", "image", "reset"].includes(f.type)) continue;
      if ((f.type === "checkbox" || f.type === "radio") && !f.checked) continue;
      if (f.type === "file") continue;
      params.append(f.name, f.name in values ? values[f.name] : f.value);
    }
    if (button && button.name) params.append(button.name, button.value);
    const action = new URL(form.action || pg.url, pg.url).href;
    if (form.method === "post") return page(action, { method: "POST", body: params.toString() });
    const u = new URL(action);
    for (const [k, v] of params) u.searchParams.append(k, v);
    return page(u.href);
  }
  return { page, submit };
}

// ---------- 1回分の取得 ----------
// months: ["2026-12", "2026-11"] のように、今の月と（必要なら）前の月
async function fetchMonths({ fetch, sleep, id, password, months, thisMonth, needDetail = () => false, today = null }) {
  const c = createClient({ fetch, sleep });
  const login = await c.page(BASE);
  const lf = forms(login.html).find((f) => f.fields.some((x) => x.type === "password"));
  if (!lf) throw new KintaiError("shape", "ログイン画面の形が読み取れませんでした。", shapeOf(login.html, login.url));
  const pw = lf.fields.find((x) => x.type === "password");
  const pwAt = lf.fields.indexOf(pw);
  const idField = lf.fields.slice(0, pwAt).reverse().find((x) => x.name && ["text", "email", "tel", "number"].includes(x.type))
    || lf.fields.find((x) => x.name && x.type === "text");
  if (!idField || !pw.name) throw new KintaiError("shape", "ログイン画面の入力欄が読み取れませんでした。", shapeOf(login.html, login.url));
  const btn = lf.fields.find((x) => x.type === "submit" && x.name);
  const menu = await c.submit(login, lf, { [idField.name]: id, [pw.name]: password }, btn);
  if (forms(menu.html).some((f) => f.fields.some((x) => x.type === "password"))) {
    throw new KintaiError("login", "勤怠システムにログインできませんでした（ID かパスワードが違う、または変わった可能性があります）。");
  }
  const out = {};
  let loggedIn = true;
  try {
    let list = await c.page(LIST);
    out._body = bodyOf(list.html); // 勤怠ページの本文（行の形を確かめる用）
    let r = parsePage(list.html, `${thisMonth}-01`);
    if (!r.term || !r.days.length) throw new KintaiError("shape", r.term ? "期間勤怠実績一覧に、日ごとの勤務の行が見つかりませんでした。" : "期間勤怠実績一覧の形が読み取れませんでした。", { ...shapeOf(list.html, list.url), body: out._body });
    out[monthOf(r.term.start)] = r;
    out._shape = shapeOf(list.html, list.url); // 一覧ページの形（個人情報なし。前の月に対応するときに使う）
    if (months.some((m) => m !== monthOf(r.term.start))) {
      // 前の月へ（「←」を押したのと同じ送信を1回だけ）
      const got = await gotoPrev(c, list, r.term.start);
      if (got.result) out[monthOf(got.result.term.start)] = got.result;
      else out._prevError = { message: "前の月の一覧は取れませんでした。前の月の分は、貼り付けで取り込んでください。", diag: got.diag };
    }
    // 働いた日の「日ごとの画面」を見て、時給1〜4ごとの時間を読む（まだ読んでいない日だけ。新しい日から、1回に上限まで）
    const days = Object.keys(out).filter((k) => /^\d{4}-\d{2}$/.test(k)).flatMap((k) => out[k].days)
      .filter((d) => d.start && (!today || d.date <= today) && needDetail(d.date))
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_DAY_PAGES);
    for (const d of days) {
      let pg;
      try { pg = await c.page(DAY(d.date)); } catch (e) { out._dayError = `日ごとの画面が開けませんでした（${e.message}）`; break; }
      const r = parseDayPage(pg.html);
      if (!out._dayBody) out._dayBody = bodyOf(pg.html);
      if (!r) { out._dayError = "日ごとの画面に「時給◯入力欄」が見つかりませんでした。"; break; } // 形が違うので、ほかの日も見にいかない
      if (Object.keys(r.wages).length) { d.wages = r.wages; d.wmode = r.mode || "excl"; d.wcheck = r.ok; }
      if (!r.ok && Object.keys(r.wages).length) out._dayError = `${d.date.slice(5).replace("-", "/")} の時給ごとの時間が、実働と合いませんでした（読み取り方を確かめます）。`;
    }
  } finally {
    if (loggedIn) { try { await c.page("MblActLogout"); } catch { /* ログアウトに失敗しても、しばらくすれば切れる */ } }
  }
  return out;
}
// 「←」を押したのと同じ送信をする。安全のため:
// - 送り先は一覧そのもの（MblActAttendanceRecordTermInfo）のフォームだけ。ほかのボタン（→・期間提出）の値は送らない
// - 「←」のボタンが見つからなければ送らない。試すのは1回だけ
// - 返ってきたページが前の月の一覧でなければ、取れなかったものとして扱う。提出・申請の完了らしい文字があれば止める
async function gotoPrev(c, list, curStart) {
  const want = prevMonth(monthOf(curStart));
  const f = forms(list.html).find((x) => /MblActAttendanceRecordTermInfo/.test(new URL(x.action || list.url, list.url).pathname));
  const isPrev = (x) => /^[←<＜«‹]$/.test((x.text || x.value || "").trim()) || /前の?期間|前月|前へ/.test(`${x.text} ${x.value}`) || /(^|[\s_-])(prev|previous|before|back|left)([\s_-]|$)|prev/i.test(`${x.value} ${x.id} ${x.cls} ${x.onclick}`);
  const btns = f ? f.fields.filter((x) => ["button", "input"].includes(x.tag) && !["hidden", "text", "password", "checkbox", "radio"].includes(x.type)) : [];
  // 期間の切り替えのボタン（ki-date-change：前の期間・次の期間・日付指定）。前の期間らしいもの、なければその組の最初（画面の左＝←）
  const group = btns.filter((x) => x.name === "ki-date-change");
  const btn = btns.find((x) => isPrev(x) && (!group.length || x.name === "ki-date-change")) || (group.length && !group.some(isPrev) ? group[0] : null);
  if (!f || !btn) return { result: null, diag: shapeOf(list.html, list.url) };
  const values = {};
  // onclick の中の「document.f.xxx.value = 'yyy'」「$('#xxx').val('yyy')」を、押したときと同じように反映
  const js = btn.onclick || "";
  for (const m of js.matchAll(/\.?(\w+)\.value\s*=\s*['"]([^'"]*)['"]/g)) values[m[1]] = m[2];
  for (const m of js.matchAll(/['"]#?(\w+)['"]\)\.val\(\s*['"]([^'"]*)['"]\s*\)/g)) values[m[1]] = m[2];
  let pg;
  try { pg = await c.submit(list, f, values, btn.name ? btn : null); } catch { return { result: null, diag: shapeOf(list.html, list.url) }; }
  if (/提出しました|申請しました|承認依頼を|送信しました/.test(pg.html)) {
    throw new KintaiError("shape", "前の月を開こうとしたら、提出・申請のような画面が出たので止めました。勤怠システムで中身を確かめてください。", shapeOf(pg.html, pg.url));
  }
  const r = parsePage(pg.html, `${want}-01`);
  if (r.term && monthOf(r.term.start) === want && r.days.length) return { result: r };
  return { result: null, diag: shapeOf(list.html, list.url) };
}

// ---------- 予定から「取りにいく必要があるか」を決める ----------
// 前の週（月〜日）にバイトの予定があり、その日がまだ確定していなければ取りにいく
function weekPlan({ nowMs, events, saved }) {
  const today = ymdJst(nowMs);
  const mon = addDay(today, -((wdOf(today) + 6) % 7) - 7); // 前の週の月曜
  const days = [...Array(7)].map((_, i) => addDay(mon, i));
  const jobDays = days.filter((d) => events.some((e) => (e.job === true || e.kind === "shift") && occursOn(e, d)));
  const need = jobDays.filter((d) => !(saved[d] && saved[d].final));
  const months = [...new Set(need.map(monthOf))];
  return { today, days, jobDays, need, months };
}

// ---------- サーバーの中の仕組み（Firestore とのやり取り） ----------
function createKintai({ db, FieldValue, fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), secrets, notify, log = console }) {
  const stRef = db.doc("system/kintai");
  async function state() { const s = await stRef.get(); return s.exists ? s.data() : {}; }
  async function ownerUid() {
    const st = await state();
    if (st.ownerUid) return st.ownerUid;
    const b = await db.doc("system/board").get();
    return b.exists ? b.data().ownerUid || null : null;
  }
  // 持ち主かどうか（掲示板と同じ考え方：最初に使った人。Discord 連携済みなら連携した人だけ）
  async function isOwner(uid) {
    const st = await state();
    if (st.ownerUid) return st.ownerUid === uid;
    const b = await db.doc("system/board").get();
    if (b.exists && b.data().ownerUid) {
      if (b.data().ownerUid !== uid) return false;
    } else {
      const guilds = await db.collection("discordGuilds").get();
      const hosts = guilds.docs.map((d) => d.data().sid).filter(Boolean);
      if (hosts.length && !hosts.includes(uid)) return false;
    }
    await stRef.set({ ownerUid: uid, createdAt: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  }
  async function savedDays(uid, months) {
    const out = {};
    for (const m of months) {
      const snap = await db.collection(`users/${uid}/kintai`).where("date", ">=", `${m}-01`).where("date", "<=", `${m}-31`).get();
      snap.docs.forEach((d) => { out[d.id] = d.data(); });
    }
    return out;
  }
  // 取ってきた結果を保存（今日までの日だけ。確定済みの日は書き換えない）
  async function save(uid, results, today) {
    const months = Object.keys(results).filter((k) => /^\d{4}-\d{2}$/.test(k));
    const saved = await savedDays(uid, months);
    let n = 0;
    const batch = db.batch();
    for (const m of months) {
      for (const d of results[m].days) {
        if (d.date > today) continue;
        const old = saved[d.date];
        if (old && old.final && old.src !== "paste" && (old.wages || !d.wages)) continue;
        const rec = { date: d.date, label: d.label, start: d.start, end: d.end, endNext: d.endNext, workMin: d.workMin, status: d.status, final: d.final, src: "auto" };
        if (d.wages) Object.assign(rec, { wages: d.wages, wmode: d.wmode, wcheck: d.wcheck });
        else if (old && old.wages) Object.assign(rec, { wages: old.wages, wmode: old.wmode ?? null, wcheck: old.wcheck ?? null }); // 前に読んだ時給ごとの時間は残す
        const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
        if (old && ["label", "start", "end", "endNext", "workMin", "status", "final", "src", "wages", "wmode", "wcheck"].every((k) => same(old[k], rec[k]))) continue;
        batch.set(db.doc(`users/${uid}/kintai/${d.date}`), { ...rec, fetchedAt: FieldValue.serverTimestamp() });
        n++;
      }
    }
    if (n) await batch.commit();
    return n;
  }
  async function stop(uid, reason, diag) {
    const body = diag && diag.body ? diag.body : null;
    if (body) { diag = { ...diag }; delete diag.body; }
    await stRef.set({ stopped: true, reason, diag: diag ? JSON.stringify(diag).slice(0, 6000) : null, ...(body ? { listBody: JSON.stringify(body, null, 1).slice(0, 9000) } : {}), stoppedAt: FieldValue.serverTimestamp() }, { merge: true });
    if (notify && uid) { try { await notify(uid, "勤怠の自動取得を止めました", `${reason} アプリの設定（バイト）から再開できます。`); } catch (e) { log.error(e); } }
  }
  // 1回分を実行する（manual: 「今すぐ取得」）
  async function run({ manual = false, uid: forced } = {}) {
    const st = await state();
    const uid = forced || (await ownerUid());
    if (!uid) return { skipped: "no-owner" };
    if (st.stopped) return { skipped: "stopped", reason: st.reason };
    const { id, password } = secrets();
    if (!id || !password) return { skipped: "no-secret" };
    const nowMs = now();
    const today = ymdJst(nowMs);
    const thisMonth = monthOf(today);
    let months;
    if (manual) {
      months = [thisMonth];
      if (Number(today.slice(8, 10)) <= 10) months.push(prevMonth(thisMonth)); // 月の初めは前の月も
    } else {
      const evSnap = await db.collection(`users/${uid}/events`).where("job", "==", true).get();
      const events = evSnap.docs.map((d) => d.data());
      const wk = weekPlan({ nowMs, events, saved: {} });
      const saved = await savedDays(uid, [...new Set(wk.days.map(monthOf))]);
      const plan = weekPlan({ nowMs, events, saved });
      if (!plan.jobDays.length) { await stRef.set({ lastSkip: today }, { merge: true }); return { skipped: "no-job-last-week" }; }
      if (!plan.need.length) { await stRef.set({ lastSkip: today }, { merge: true }); return { skipped: "all-final" }; }
      months = [...new Set([thisMonth, ...plan.months])].slice(0, 2);
    }
    await stRef.set({ lastRun: FieldValue.serverTimestamp(), ...(manual ? { lastManual: nowMs } : {}) }, { merge: true });
    try {
      const known = await savedDays(uid, months);
      const needDetail = (date) => !(known[date] && known[date].wages && known[date].final);
      const results = await fetchMonths({ fetch, sleep, id, password, months, thisMonth, needDetail, today });
      const n = await save(uid, results, today);
      const upd = { lastOk: FieldValue.serverTimestamp(), lastError: [results._prevError && results._prevError.message, results._dayError].filter(Boolean).join(" ") || null, lastSaved: n,
        dayBody: results._dayBody ? JSON.stringify(results._dayBody, null, 1).slice(0, 9000) : null,
        months: Object.keys(results).filter((k) => !k.startsWith("_")), diag: results._prevError && results._prevError.diag ? JSON.stringify(results._prevError.diag).slice(0, 6000) : null,
        listShape: results._shape ? JSON.stringify(results._shape).slice(0, 6000) : null,
        listBody: results._body ? JSON.stringify(results._body, null, 1).slice(0, 9000) : null };
      await stRef.set(upd, { merge: true });
      return { ok: true, saved: n, months: upd.months, warn: upd.lastError || null };
    } catch (e) {
      if (!(e instanceof KintaiError)) { log.error(e); e = new KintaiError("unknown", "うまく取得できませんでした。"); }
      if (e.code === "login" || e.code === "shape" || e.code === "redirect") {
        await stop(uid, e.message, e.diag);
        return { stopped: true, reason: e.message };
      }
      // 通信の失敗などは止めずに記録だけ（その場ではくり返さない。次は来週）
      await stRef.set({ lastError: e.message }, { merge: true });
      return { error: e.message };
    }
  }
  // アプリから（Firebase のログイン情報付きで）呼ぶ: GET ?op=status ／ POST ?op=fetch ／ POST ?op=resume
  async function handle(query, authHeader, method, verifyIdToken) {
    const m = String(authHeader || "").match(/^Bearer\s+(.+)$/);
    if (!m) return { status: 401, json: { error: "ログインしてください。" } };
    let user;
    try { user = await verifyIdToken(m[1]); } catch { return { status: 401, json: { error: "ログインし直してください。" } }; }
    if (!user || !user.uid || (user.firebase && user.firebase.sign_in_provider === "anonymous")) return { status: 401, json: { error: "ログインしてください。" } };
    if (!(await isOwner(user.uid))) return { status: 403, json: { error: "持ち主だけが使えます。" } };
    const op = query.op || "status";
    if (method === "POST" && op === "resume") {
      await stRef.set({ stopped: false, reason: null, diag: null }, { merge: true });
      return { status: 200, json: await publicState() };
    }
    if (method === "POST" && op === "fetch") {
      const st = await state();
      if (st.lastManual && now() - st.lastManual < MANUAL_GAP_MS) {
        const min = Math.ceil((MANUAL_GAP_MS - (now() - st.lastManual)) / 60000);
        return { status: 429, json: { error: `「今すぐ取得」は1時間に1回までです。あと${min}分ほど待ってください。`, ...(await publicState()) } };
      }
      if (st.stopped) return { status: 409, json: { error: "自動の取得が止まっています。先に「再開」を押してください。", ...(await publicState()) } };
      const r = await run({ manual: true, uid: user.uid });
      if (r.skipped === "no-secret") return { status: 503, json: { error: "勤怠システムのIDとパスワードがサーバーに登録されていません（KINTAI_ID / KINTAI_PASSWORD）。", ...(await publicState()) } };
      return { status: 200, json: { result: r, ...(await publicState()) } };
    }
    if (method === "GET" && op === "status") return { status: 200, json: await publicState() };
    return { status: 400, json: { error: "使えない操作です。" } };
  }
  async function publicState() {
    const s = await state();
    const t = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : typeof v === "number" ? v : null);
    return {
      stopped: !!s.stopped, reason: s.reason || null, diag: s.diag || null, listShape: s.listShape || null, listBody: s.listBody || null, dayBody: s.dayBody || null,
      lastRun: t(s.lastRun), lastOk: t(s.lastOk), lastManual: t(s.lastManual), lastError: s.lastError || null,
      lastSaved: s.lastSaved ?? null, months: s.months || [], hasSecret: (() => { const x = secrets(); return !!(x.id && x.password); })()
    };
  }
  return { run, handle, isOwner, publicState };
}

module.exports = { createKintai, fetchMonths, forms, shapeOf, bodyOf, termFromForm, parseDayPage, toMinutes, weekPlan, KintaiError, BASE, UA };


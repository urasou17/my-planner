// Discord の中で開く日程調整の画面（アクティビティ）
// - Discord でログイン → サーバー（Cloud Functions の discord 関数）で確かめてもらい、通行証を受け取る
// - 以後の読み書きは、すべてサーバーを通す（Firestore には直接つながない）
// - 入力された文字は必ず textContent で表示する
import { DiscordSDK } from "./discord-sdk.js?v=20261213-4";

const APP_ID = "1581359735347740714"; // Discord の Application ID（公開して問題ない値）
const MARK = { o: "○", t: "△" }; // 印は ○ と △ だけ。付けていない日（以前の × も）は「なし」＝×扱い
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const POLL_MS = 20000; // ほかの人の変更を取りに行く間隔

const $ = (s) => document.querySelector(s);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function btn(cls, text, onclick) {
  const b = el("button", cls, text);
  b.type = "button";
  if (onclick) b.onclick = onclick;
  return b;
}
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayLabel = (s) => { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`; };
const cycleMark = (v) => (v === "o" ? "t" : v === "t" ? null : "o"); // なし→○→△→なし
const markOf = (v) => (v === "o" || v === "t" ? v : null);

let toastTimer;
function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- 画面の状態 ----------
const st = {
  session: null,
  data: null,          // サーバーから受け取った状態（members, dates, memos, me, isHost, spaceName）
  tab: "dates",
  mode: "cal",         // カレンダー／スコア順
  edit: false,         // 「○△を変更する」を押している間だけ変えられる
  month: null,
  open: new Set(),     // 一覧で「だれが何か」を開いている候補日
  form: null,          // メモの入力中 { id, title, body }
  confirmDel: null,    // 削除の確認中のメモ
  dragging: false
};
const members = () => new Map((st.data ? st.data.members : []).map((m) => [m.id, m]));
const nameOf = (id) => { const m = members().get(id); return m ? m.name + (id === "host" ? "（ホスト）" : "") : "（名簿にいない人）"; };
const dateMap = () => new Map((st.data ? st.data.dates : []).map((d) => [d.id, d]));

// ---------- サーバーとの通信（Discord の中継を通す） ----------
let apiBase = null;
async function api(route, body) {
  const bases = apiBase ? [apiBase] : ["/.proxy/api", "/api"];
  let lastErr = null;
  for (const base of bases) {
    let r;
    try {
      r = await fetch(`${base}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(st.session ? { Authorization: `Bearer ${st.session}` } : {}) },
        body: JSON.stringify(body || {})
      });
    } catch (e) { lastErr = e; continue; }
    let j = null;
    try { j = await r.json(); } catch { /* JSON 以外（つながっていない道） */ }
    if (!j) { lastErr = new Error(`サーバーにつながりませんでした（${r.status}）。`); continue; }
    apiBase = base;
    if (!r.ok) { const e = new Error(j.error || `うまくいきませんでした（${r.status}）。`); e.status = r.status; throw e; }
    return j;
  }
  throw lastErr || new Error("サーバーにつながりませんでした。");
}
function setData(d) {
  st.data = d;
  $("#title").textContent = `📅 ${d.spaceName || "日程調整"}`;
  $("#meName").textContent = `${nameOf(d.me)}として参加中`;
}
function fail(e) {
  console.error(e);
  toast(e && e.message ? e.message : "うまくいきませんでした。");
  if (e && e.status === 401) showMessage(e.message);
  else refresh();
}
async function refresh(force = false) {
  if (!st.session) return;
  if (!force && (st.dragging || st.form || document.visibilityState === "hidden")) return;
  try {
    const d = await api("state");
    const before = JSON.stringify(st.data);
    setData(d);
    if (force || before !== JSON.stringify(d)) render();
  } catch (e) { console.error(e); }
}

// ---------- 起動 ----------
function showMessage(text) {
  const main = $("#main");
  main.textContent = "";
  main.append(el("p", "msg", text));
}
async function start() {
  let sdk;
  try {
    sdk = new DiscordSDK(APP_ID);
  } catch {
    showMessage("この画面は Discord の中で開いてください（日程調整のパネルの「📅 カレンダーで開く」から開けます）。");
    return;
  }
  try {
    await sdk.ready();
    if (!sdk.guildId) { showMessage("サーバーのチャンネルで開いてください（DMでは使えません）。"); return; }
    const { code } = await sdk.commands.authorize({
      client_id: APP_ID, response_type: "code", state: "", prompt: "none", scope: ["identify", "guilds.members.read"]
    });
    const r = await api("token", { code, guildId: sdk.guildId });
    st.session = r.session;
    try { await sdk.commands.authenticate({ access_token: r.access_token }); } catch (e) { console.warn(e); }
    setData(r);
    $("#tabs").hidden = false;
    render();
    setInterval(refresh, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  } catch (e) {
    console.error(e);
    showMessage(e && e.message ? e.message : "Discord につなげませんでした。開き直してください。");
  }
}

// ---------- 表示 ----------
function setTab(t) {
  st.tab = t;
  st.edit = false;
  $("#tabDates").setAttribute("aria-pressed", String(t === "dates"));
  $("#tabMemos").setAttribute("aria-pressed", String(t === "memos"));
  render();
}
$("#tabDates").onclick = () => setTab("dates");
$("#tabMemos").onclick = () => setTab("memos");

function render() {
  if (!st.data) return;
  const main = $("#main");
  main.textContent = "";
  if (st.tab === "memos") renderMemos(main); else renderDates(main);
}

// ○・△の人数と、なし（×扱い）＝名簿の人数から○と△を引いた数
function counts(d) {
  const ms = members();
  const c = { o: 0, t: 0, n: 0 };
  for (const [mid, v] of Object.entries(d.answers || {})) if (ms.has(mid) && (v === "o" || v === "t")) c[v]++;
  c.n = Math.max(0, ms.size - c.o - c.t);
  return c;
}

function renderDates(main) {
  const dates = st.data.dates;
  const me = st.data.me;
  const modes = el("div", "seg");
  const mCal = btn("", "カレンダー", () => { st.mode = "cal"; render(); });
  const mList = btn("", "スコア順", () => { st.mode = "list"; render(); });
  mCal.setAttribute("aria-pressed", String(st.mode === "cal"));
  mList.setAttribute("aria-pressed", String(st.mode === "list"));
  modes.append(mCal, mList);
  main.append(modes);
  if (!dates.length) {
    main.append(el("p", "empty", "候補日はまだありません。ホストが追加するのを待ちましょう。"));
    return;
  }
  const bar = el("div", "editbar" + (st.edit ? " on" : ""));
  if (st.edit) bar.append(el("span", "editnow", "変更中"));
  bar.append(btn("small" + (st.edit ? "" : " primary"), st.edit ? "変更を終える" : "○△を変更する", () => {
    st.edit = !st.edit;
    render();
    if (!st.edit) toast("変更を終えました");
  }));
  main.append(bar);
  main.append(el("p", "hint", !st.edit ? "○△を変えるときは「○△を変更する」を押してください"
    : st.mode === "cal" ? "候補日をタップすると ○→△→なし の順に切り替わります（なし＝×扱い）。指でなぞると、同じ印をまとめて付けられます"
    : "自分の○△を押して変えられます（もう一度押すと、なし＝×扱い）"));
  if (st.mode === "cal") renderCal(main, me); else renderList(main, me);
}

function saveMarks(changes) {
  if (!changes.size) return;
  // 先に画面へ反映してから保存する
  const dm = dateMap();
  for (const [id, v] of changes) {
    const d = dm.get(id);
    if (!d) continue;
    d.answers = { ...(d.answers || {}) };
    if (v) d.answers[st.data.me] = v; else delete d.answers[st.data.me];
  }
  render();
  api("marks", { changes: Object.fromEntries(changes) }).then((d) => { setData(d); render(); }).catch(fail);
}

function renderCal(main, me) {
  const today = ymd(new Date());
  const byDay = new Map(st.data.dates.map((d) => [d.date, d]));
  if (!st.month) {
    const days = [...byDay.keys()].sort();
    const first = days.find((d) => d >= today) || days[days.length - 1] || today;
    const d = parseYmd(first);
    st.month = new Date(d.getFullYear(), d.getMonth(), 1);
  }
  const nav = el("div", "calnav");
  nav.append(
    btn("navbtn", "‹", () => { st.month = new Date(st.month.getFullYear(), st.month.getMonth() - 1, 1); render(); }),
    el("h2", null, `${st.month.getFullYear()}年${st.month.getMonth() + 1}月`),
    btn("navbtn", "›", () => { st.month = new Date(st.month.getFullYear(), st.month.getMonth() + 1, 1); render(); })
  );
  nav.firstChild.setAttribute("aria-label", "前の月");
  nav.lastChild.setAttribute("aria-label", "次の月");
  main.append(nav);

  const grid = el("div", "pollcal" + (st.edit ? " editing" : ""));
  for (let i = 0; i < 7; i++) grid.append(el("div", "wd" + (i === 0 ? " sun" : i === 6 ? " sat" : ""), WEEK[i]));
  const first = st.month;
  const start = addDays(first, -first.getDay());
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  for (let i = 0; i < weeks * 7; i++) {
    const day = addDays(start, i);
    const key = ymd(day);
    const hit = byDay.get(key);
    const past = key < today;
    const c = el(hit && !past && st.edit ? "button" : "div", "pc" + (hit ? " cand" : "") + (past ? " past" : "") + (key === today ? " today" : "")
      + (day.getMonth() !== first.getMonth() ? " other" : "") + (day.getDay() === 0 ? " sun" : day.getDay() === 6 ? " sat" : ""));
    c.append(el("span", "pcnum", String(day.getDate())));
    if (hit) {
      const mine = markOf((hit.answers || {})[me]);
      c.dataset.did = hit.id;
      c.append(el("span", "pcmark a" + (mine || "n"), mine ? MARK[mine] : ""));
      c.append(el("span", "pccnt", `○${counts(hit).o}`));
      if (c.tagName === "BUTTON") {
        c.type = "button";
        c.setAttribute("aria-label", `${dayLabel(key)} あなたの印：${mine ? MARK[mine] : "なし"}（押すと切り替え）`);
        c.addEventListener("click", (e) => { if (e.detail === 0) saveMarks(new Map([[hit.id, cycleMark(mine)]])); });
      }
    }
    grid.append(c);
  }
  // タップで切り替え、指でなぞると同じ印をまとめて付ける（指を離したときに保存）
  let drag = null;
  const target = (x, y) => {
    const t = document.elementFromPoint(x, y);
    const c = t && t.closest("button.pc.cand");
    return c && grid.contains(c) ? c : null;
  };
  const paint = (c) => {
    const did = c.dataset.did;
    if (drag.changes.has(did)) return;
    drag.changes.set(did, drag.value);
    const m = c.querySelector(".pcmark");
    m.className = "pcmark a" + (drag.value || "n");
    m.textContent = drag.value ? MARK[drag.value] : "";
    c.classList.add("painting");
  };
  grid.addEventListener("pointerdown", (e) => {
    if (!st.edit || e.button > 0) return;
    const c = target(e.clientX, e.clientY);
    if (!c) return;
    e.preventDefault();
    const d = dateMap().get(c.dataset.did);
    drag = { value: cycleMark(d && d.answers ? markOf(d.answers[me]) : null), changes: new Map() };
    st.dragging = true;
    paint(c);
    try { grid.setPointerCapture(e.pointerId); } catch { /* 無視 */ }
  });
  grid.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const c = target(e.clientX, e.clientY);
    if (c) paint(c);
  });
  const finish = () => {
    if (!drag) return;
    const ch = drag.changes;
    drag = null;
    st.dragging = false;
    saveMarks(ch);
  };
  grid.addEventListener("pointerup", finish);
  grid.addEventListener("pointercancel", finish);
  grid.addEventListener("lostpointercapture", finish);
  main.append(grid);
  const legend = el("div", "legend");
  legend.append(el("span", "ao", "○ 行ける"), el("span", "at", "△ たぶん"), el("span", "an", "空白＝行けない（×扱い）"), el("span", "muted", "右下の数字＝○の人数"));
  main.append(legend);
}

function renderList(main, me) {
  const today = ymd(new Date());
  const rows = st.data.dates.map((d) => ({ d, c: counts(d), past: d.date < today }));
  // スコア順：なし（×扱い）が少ない順 → △が少ない順 → 日付の早い順。過ぎた日は下
  rows.sort((A, B) => (A.past - B.past) || (A.c.n - B.c.n) || (A.c.t - B.c.t) || A.d.date.localeCompare(B.d.date));
  const ul = el("ul", "list");
  let first = true;
  for (const { d, c, past } of rows) {
    const isOpen = st.open.has(d.id);
    const li = el("li", "item" + (past ? " past" : ""));
    const body = btn("rowbtn");
    body.setAttribute("aria-expanded", String(isOpen));
    const left = el("span", "left");
    const t = el("span", "title", dayLabel(d.date));
    if (first && !past) t.append(el("span", "best", "1位"));
    left.append(t);
    if (d.note) left.append(el("span", "note", d.note));
    const cnt = el("span", "counts");
    cnt.append(el("span", "ao", `○${c.o}`), el("span", "at", `△${c.t}`), el("span", "muted", `なし${c.n}`));
    body.append(left, cnt);
    body.onclick = () => { if (st.open.has(d.id)) st.open.delete(d.id); else st.open.add(d.id); render(); };
    li.append(body);
    if (!past) first = false;
    if (!past) {
      const mine = markOf((d.answers || {})[me]);
      const ans = el("div", "ans");
      ans.append(el("span", "muted", "あなた"));
      if (!st.edit) ans.append(el("span", "ansro a" + (mine || "n"), mine ? MARK[mine] : "なし（×扱い）"));
      else {
        for (const v of ["o", "t"]) {
          const b = btn("ansbtn a" + v, MARK[v], () => saveMarks(new Map([[d.id, mine === v ? null : v]])));
          b.setAttribute("aria-pressed", String(mine === v));
          ans.append(b);
        }
      }
      li.append(ans);
    }
    if (isOpen) {
      const who = el("ul", "who");
      const ms = [...members().values()].sort((a, b) => (a.id === "host" ? -1 : b.id === "host" ? 1 : a.order - b.order));
      for (const m of ms) {
        const v = markOf((d.answers || {})[m.id]);
        const r = el("li");
        r.append(el("span", null, nameOf(m.id)), el("span", "a" + (v || "n"), v ? MARK[v] : "なし"));
        who.append(r);
      }
      li.append(who);
    }
    ul.append(li);
  }
  main.append(ul);
}

// ---------- 共有メモ ----------
function renderMemos(main) {
  const { me, isHost } = st.data;
  if (st.form) {
    const f = el("form", "memoform");
    f.append(el("h2", null, st.form.id ? "メモを編集" : "メモを書く"));
    const title = el("input");
    title.maxLength = 100;
    title.placeholder = "タイトル";
    title.value = st.form.title || "";
    title.required = true;
    const body = el("textarea");
    body.maxLength = 2000;
    body.rows = 6;
    body.placeholder = "本文（なくてもOK）";
    body.value = st.form.body || "";
    const btns = el("div", "btns");
    const cancel = btn("small", "やめる", () => { st.form = null; render(); });
    const save = el("button", "small primary", "保存");
    save.type = "submit";
    btns.append(cancel, save);
    f.append(title, body, btns);
    f.onsubmit = (e) => {
      e.preventDefault();
      if (!title.value.trim()) { toast("タイトルを入れてください"); return; }
      save.disabled = true;
      api("memo-save", { id: st.form.id || null, title: title.value, body: body.value })
        .then((d) => { st.form = null; setData(d); render(); toast("保存しました"); })
        .catch((e2) => { save.disabled = false; toast(e2.message); });
    };
    main.append(f);
    setTimeout(() => title.focus(), 0);
    return;
  }
  main.append(btn("primary wide", "メモを書く", () => { st.form = { id: null, title: "", body: "" }; render(); }));
  const memos = [...st.data.memos].sort((a, b) => b.at - a.at);
  if (!memos.length) { main.append(el("p", "empty", "まだメモはありません。")); return; }
  const ul = el("ul", "list");
  for (const m of memos) {
    const li = el("li", "item memo");
    const head = el("div", "memohead");
    head.append(el("span", "title", m.title), el("span", "muted", nameOf(m.createdBy)));
    li.append(head);
    if (m.body) li.append(el("p", "memobody", m.body));
    if (isHost || m.createdBy === me) {
      const b = el("div", "btns");
      if (st.confirmDel === m.id) {
        b.append(el("span", "warn", "削除しますか？（元に戻せません）"),
          btn("small", "やめる", () => { st.confirmDel = null; render(); }),
          btn("small danger", "削除する", () => {
            st.confirmDel = null;
            api("memo-delete", { id: m.id }).then((d) => { setData(d); render(); toast("削除しました"); }).catch(fail);
          }));
      } else {
        b.append(btn("small", "編集", () => { st.form = { id: m.id, title: m.title, body: m.body }; render(); }),
          btn("small danger", "削除", () => { st.confirmDel = m.id; render(); }));
      }
      li.append(b);
    }
    ul.append(li);
  }
  main.append(ul);
}

start();

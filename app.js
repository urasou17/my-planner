// my-planner：Discord の日程調整・共有メモ（ホスト用の画面）
// 2026-12-18 から、Discord と連携する日程調整・共有メモだけにした（ほかの機能は外した。タグ before-discord-only に以前の形が残っている）。
// データは Firebase（Googleログイン＋Firestore）の spaces/{ホストのuid} に保存する。

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, getDoc, getDocFromServer, getDocsFromServer, updateDoc, deleteDoc, deleteField, onSnapshot, serverTimestamp, Timestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

// Firebase の接続先（公開しても問題ない設定値。安全性は Firestore のルールで守る）
const firebaseConfig = {
  apiKey: "AIzaSyBXk4hao_o90101XhK80RLsCd_hK-oODZM",
  authDomain: "my-planner-808b1.firebaseapp.com",
  projectId: "my-planner-808b1",
  storageBucket: "my-planner-808b1.firebasestorage.app",
  messagingSenderId: "983633183783",
  appId: "1:983633183783:web:bc04798b04bd5bc7fcfa02"
};

// Discord のアプリの Application ID（公開して問題ない値）。メンバー画面に「Discordのサーバーに追加」が出る
const DISCORD_APP_ID = "1581359735347740714";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
  // オフラインでも見られるよう、端末にもデータを保存しておく
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch {
  db = getFirestore(app);
}

// 以前の通知のしくみ（Service Worker）が端末に残っていたら、登録を外す
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
}
// 以前の画面の覚え書き（最後に開いたタブなど）を消す
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith("planner.") && !["planner.sview", "planner.sdMode", "planner.saddKind"].includes(k)) localStorage.removeItem(k);
} catch { /* 無視 */ }

// ---------- 小さな道具 ----------
// 画面上部（iPhoneのステータスバー）の色を、いまの背景色に合わせる（ダークモード）
function syncThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (bg) document.querySelector('meta[name="theme-color"]').content = bg;
}
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => syncThemeColor());
const $ = (s) => document.querySelector(s);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text; // 入力された文字は必ず textContent で表示する
  return e;
}
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 保存できなくても動作は続ける */ } }
};
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
}
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
function dueLabel(due) {
  const date = parseYmd(due);
  const label = `${date.getMonth() + 1}/${date.getDate()}(${WEEK[date.getDay()]})`;
  return date.getFullYear() === new Date().getFullYear() ? label : `${date.getFullYear()}/${label}`;
}
function saveError(e) {
  console.error(e);
  if (e && e.code === "permission-denied") toast("保存が拒否されました（Firestore のルールを確認してください）");
  else toast("保存に失敗しました。通信状況を確認してください");
}

// ---------- ログイン ----------
$("#login").onclick = async () => {
  $("#loginMsg").textContent = "";
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    console.error(e);
    const c = e && e.code;
    const msg =
      c === "auth/popup-closed-by-user" || c === "auth/cancelled-popup-request" ? "" :
      c === "auth/popup-blocked" ? "ポップアップがブロックされました。ブラウザの設定で許可してください。" :
      c === "auth/unauthorized-domain" ? "このURLが Firebase の承認済みドメインに入っていません（README の手順を参照）。" :
      c === "auth/operation-not-allowed" ? "Firebase で Google ログインが有効になっていません。" :
      c === "auth/invalid-api-key" || c === "auth/api-key-not-valid.-please-pass-a-valid-api-key." ? "Firebase の設定値（apiKey）が間違っています。" :
      "ログインできませんでした。通信状況を確認してください。";
    $("#loginMsg").textContent = msg;
  }
};
$("#logout").onclick = () => signOut(auth);

// ---------- 画面（下のタブ） ----------
const VIEWS = {
  sdates: { main: "#sDatesView", tab: "#tabSDates", title: "日程調整" },
  add: { main: "#addView", tab: "#tabAdd", title: "追加" },
  smemo: { main: "#sMemoView", tab: "#tabSMemo", title: "共有メモ" },
  smembers: { main: "#sMembersView", tab: "#tabSMembers", title: "メンバー" },
  settings: { main: "#settingsView", tab: null, title: "設定" }
};
let sdEdit = false; // 日程調整：「変更する」を押している間だけ○△を変えられる（うっかり触っても変わらない）
let view = VIEWS[store.get("planner.sview")] && store.get("planner.sview") !== "add" ? store.get("planner.sview") : "sdates";
function showView(v) {
  if (v !== "sdates") sdEdit = false; // 画面を離れたら、変更できない状態に戻す
  view = v;
  if (v !== "add" && v !== "settings") store.set("planner.sview", v);
  for (const [key, x] of Object.entries(VIEWS)) {
    $(x.main).hidden = key !== v;
    if (x.tab) $(x.tab).removeAttribute("aria-current");
  }
  if (VIEWS[v].tab) $(VIEWS[v].tab).setAttribute("aria-current", "page");
  $("#viewTitle").textContent = VIEWS[v].title;
  window.scrollTo(0, 0);
}
$("#tabSDates").onclick = () => { showView("sdates"); renderSDates(); };
$("#tabAdd").onclick = () => { showView("add"); openAdd(null); };
$("#tabSMemo").onclick = () => showView("smemo");
$("#tabSMembers").onclick = () => showView("smembers");
$("#settingsBtn").onclick = () => { showView("settings"); renderSettings(); };

// ---------- ログインしたとき ----------
let currentUser = null;
onAuthStateChanged(auth, (user) => {
  currentUser = user;
  stopShared();
  if (!user) {
    $("#app").hidden = true;
    $("#landing").hidden = false;
    return;
  }
  $("#landing").hidden = true;
  if (user.isAnonymous) { signOut(auth); return; } // 以前の招待リンク（ゲスト）のログインは使わない
  $("#app").hidden = false;
  $("#who").textContent = user.displayName || user.email || "";
  startShared({ sid: user.uid });
  if (view === "settings") renderSettings();
});

// ---------- 長押しで出るメニュー（編集・削除） ----------
// 長押しのあと指を離したときの「クリック」が、開いたメニューを押してしまわないようにする
const swallowClick = (e) => { e.stopPropagation(); e.preventDefault(); document.removeEventListener("click", swallowClick, true); };
function guardNextClick() {
  document.addEventListener("click", swallowClick, true);
  const end = () => {
    document.removeEventListener("pointerup", end, true);
    setTimeout(() => document.removeEventListener("click", swallowClick, true), 350);
  };
  document.addEventListener("pointerup", end, true);
}
function longPress(target, fn) {
  let timer = null, sx = 0, sy = 0, fired = false;
  const clear = () => { clearTimeout(timer); timer = null; };
  target.classList.add("lp");
  target.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    fired = false;
    sx = e.clientX; sy = e.clientY;
    clear();
    timer = setTimeout(() => {
      timer = null;
      fired = true;
      if (navigator.vibrate) navigator.vibrate(15);
      guardNextClick();
      fn();
    }, 500);
  });
  target.addEventListener("pointermove", (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) clear(); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) target.addEventListener(t, clear);
  // PCの右クリック（スマホの長押しで出ることもある）
  target.addEventListener("contextmenu", (e) => { e.preventDefault(); clear(); if (!fired) { fired = true; fn(); } });
  target.addEventListener("click", (e) => {
    if (fired) { e.preventDefault(); e.stopImmediatePropagation(); fired = false; return; }
  });
  // キーボードでは、メニューキー（または Shift+F10）でメニューを出す
  target.addEventListener("keydown", (e) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); fn(); }
  });
}
let act = null;
function openMenu(title, onEdit, onDelete) {
  act = { onEdit, onDelete };
  $("#actTitle").textContent = title;
  $("#actDialog").showModal();
}
$("#actEdit").onclick = () => { $("#actDialog").close(); if (act) act.onEdit(); };
$("#actDelete").onclick = () => { $("#actDialog").close(); if (act) act.onDelete(); };
$("#actCancel").onclick = () => $("#actDialog").close();
$("#actDialog").addEventListener("click", (e) => { if (e.target === $("#actDialog")) $("#actDialog").close(); }); // 外側を押したら閉じる

// ---------- 共有メモのフォーム（追加画面と編集ダイアログで共通） ----------
let mdlg = { id: null, mode: "add" };
function fillMemoForm(id) {
  const m = id ? sh.memos.get(id) : null;
  $("#memoHead").textContent = "メモを編集";
  $("#memoHead").hidden = mdlg.mode === "add";
  $("#memoDelete").hidden = !id;
  $("#memoCancel").hidden = mdlg.mode === "add";
  $("#memoTitle").value = m ? m.title || "" : "";
  $("#memoBody").value = m ? m.body || "" : "";
}
function openMemo(id) {
  mdlg = { id, mode: "edit" };
  $("#memoDialog").append($("#memoForm"));
  fillMemoForm(id);
  $("#memoDialog").showModal();
}
$("#memoForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#memoTitle").value.trim().slice(0, 100);
  const body = $("#memoBody").value.slice(0, 2000);
  if (!title || !sh.sid || !sh.me) return;
  const data = { title, body, updatedAt: serverTimestamp() };
  if (mdlg.id) updateDoc(sRef("memos", mdlg.id), data).catch(saveError);
  else addDoc(sCol("memos"), { ...data, createdBy: sh.me, createdAt: serverTimestamp() }).catch(saveError);
  if (mdlg.mode === "add") {
    toast("メモを追加しました");
    fillMemoForm(null);
    $("#memoTitle").focus();
  } else {
    $("#memoDialog").close();
  }
});
$("#memoCancel").onclick = () => $("#memoDialog").close();
function deleteMemo(id) {
  if (!confirm("このメモを削除しますか？（元に戻せません）")) return false;
  deleteDoc(sRef("memos", id)).catch(saveError);
  return true;
}
$("#memoDelete").onclick = () => {
  if (mdlg.id && deleteMemo(mdlg.id)) $("#memoDialog").close();
};

// ---------- 追加画面（追加はここだけ）：候補日・共有メモ（メンバーは Discord から自動で入る） ----------
const FORMS = [["#memoForm", "#memoDialog"], ["#dateForm", "#dateDialog"]];
const ADD_BTN = { date: "#addKindDate", memo: "#addKindMemo" };
let addKind = null;
function openAdd(kind) {
  const kinds = ["date", "memo"];
  if (!kinds.includes(kind)) kind = kinds.includes(store.get("planner.saddKind")) ? store.get("planner.saddKind") : kinds[0];
  addKind = kind;
  store.set("planner.saddKind", kind);
  for (const [k, id] of Object.entries(ADD_BTN)) $(id).setAttribute("aria-pressed", String(k === kind));
  const host = $("#addHost");
  for (const [f, d] of FORMS) if ($(f).parentElement === host) $(d).append($(f));
  if (kind === "memo") {
    host.append($("#memoForm"));
    mdlg = { id: null, mode: "add" };
    fillMemoForm(null);
  } else {
    host.append($("#dateForm"));
    ddlg = { id: null, mode: "add" };
    fillDateForm(null);
  }
}
for (const [k, id] of Object.entries(ADD_BTN)) $(id).onclick = () => openAdd(k);

// ---------- 共有スペース ----------
// spaces/{ホストのID}: 名簿（members）・候補日（dates）・共有メモ（memos）
// ホスト以外の人は Discord のチャット上のボタンで ○△×・メモを使う（サーバー側 functions/discord.js）
const sh = {
  sid: null, host: false, me: null, space: null, error: "",
  members: new Map(), dates: new Map(), memos: new Map(), unsubs: [], started: false
};
const sRef = (...p) => doc(db, "spaces", sh.sid, ...p);
const sCol = (name) => collection(db, "spaces", sh.sid, name);
const MARK = { o: "○", t: "△", x: "×" };
const openDates = new Set();
const openSMemos = new Set();

function stopShared() {
  sh.unsubs.forEach((u) => u());
  Object.assign(sh, { sid: null, host: false, me: null, space: null, error: "", unsubs: [], started: false });
  sh.members = new Map(); sh.dates = new Map(); sh.memos = new Map();
}
function memberName(id) {
  const m = sh.members.get(id);
  return m ? m.name || "" : "（名簿にいない人）";
}
function sortedMembers() {
  return [...sh.members].sort((a, b) => (a[0] === "host" ? -1 : b[0] === "host" ? 1 : (a[1].order || 0) - (b[1].order || 0)));
}
// Discord の連携コード（/連携 で使う。30分有効。まぎらわしい文字は使わない）
function linkCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return [...a].map((x) => A[x % A.length]).join("");
}
const CODE_TTL = 30 * 60 * 1000;

// ホストは、はじめて開いたときに共有スペースを作る
async function ensureSpace() {
  const ref = doc(db, "spaces", sh.sid);
  let exists = false;
  try { exists = (await getDoc(ref)).exists(); } catch (e) { if (!e || e.code !== "permission-denied") throw e; }
  if (exists) return;
  await setDoc(ref, { hostUid: currentUser.uid, name: "共有スペース", createdAt: serverTimestamp() });
  const name = (currentUser.displayName || "ホスト").trim().split(/\s+/)[0].slice(0, 30);
  await setDoc(doc(db, "spaces", sh.sid, "members", "host"), { name, order: 0, createdAt: serverTimestamp() });
}

async function startShared(opts) {
  if (sh.started && sh.sid === opts.sid) return;
  stopShared();
  Object.assign(sh, { sid: opts.sid, host: true, me: "host", started: true });
  renderShared();
  try {
    await ensureSpace();
  } catch (e) {
    console.error(e);
    sh.error = "共有スペースの準備がまだできていません（Firestore のルールの反映が必要です）。";
    renderShared();
    return;
  }
  const onErr = (e) => {
    console.error(e);
    if (!sh.error) sh.error = "共有スペースを読み込めませんでした（Firestore のルールの反映が必要かもしれません）。";
    renderShared();
  };
  const listen = (q, fn) => sh.unsubs.push(onSnapshot(q, fn, onErr));
  listen(sRef(), (snap) => { sh.space = snap.exists() ? snap.data() : null; renderShared(); });
  for (const [name, key] of [["members", "members"], ["dates", "dates"], ["memos", "memos"]]) {
    listen(sCol(name), (snap) => {
      const m = new Map();
      snap.forEach((d) => m.set(d.id, d.data()));
      sh[key] = m;
      renderShared();
    });
  }
}

function renderShared() {
  if (!sh.started) return;
  renderSDates();
  renderSMemos();
  renderSMembers();
  if (view === "add" && addKind === "date" && ddlg.mode === "add") renderDatePicker(); // 追加した日を「候補」と表示
}

// 日程調整の表示：カレンダー（タップ・なぞって○△）か、スコア順の一覧
// 印は ○ と △ だけ。付けていない日（以前の × も）は「なし」＝×扱い
let sdMode = store.get("planner.sdMode") === "list" ? "list" : "cal";
let sdMonth = null; // カレンダーで表示している月（1日）
function setSdMode(m) { sdMode = m; store.set("planner.sdMode", m); renderSDates(); }
$("#sdModeCal").onclick = () => setSdMode("cal");
$("#sdModeList").onclick = () => setSdMode("list");
const cycleMark = (v) => (v === "o" ? "t" : v === "t" ? null : "o"); // なし→○→△→なし
const markOf = (v) => (v === "o" || v === "t" ? v : null);
// ○・△の人数と、なし（×扱い）＝名簿の人数から○と△を引いた数
function pollCounts(d) {
  const c = { o: 0, t: 0, n: 0 };
  for (const [mid, v] of Object.entries(d.answers || {})) if (sh.members.has(mid) && (v === "o" || v === "t")) c[v]++;
  c.n = Math.max(0, sh.members.size - c.o - c.t);
  return c;
}
function saveMarks(changes) {
  if (!sh.me) return;
  for (const [did, v] of changes) {
    updateDoc(sRef("dates", did), { [`answers.${sh.me}`]: v == null ? deleteField() : v }).catch(saveError);
  }
}

function renderPollCal(box) {
  const today = ymd(new Date());
  const byDay = new Map([...sh.dates].map(([id, d]) => [d.date, [id, d]]));
  if (!sdMonth) {
    const days = [...byDay.keys()].sort();
    const first = days.find((d) => d >= today) || days[days.length - 1] || today;
    const d = parseYmd(first);
    sdMonth = new Date(d.getFullYear(), d.getMonth(), 1);
  }
  const nav = el("div", "calbar pcnav");
  const prev = el("button", "", "‹");
  prev.type = "button";
  prev.setAttribute("aria-label", "前の月");
  prev.onclick = () => { sdMonth = new Date(sdMonth.getFullYear(), sdMonth.getMonth() - 1, 1); renderSDates(); };
  const next = el("button", "", "›");
  next.type = "button";
  next.setAttribute("aria-label", "次の月");
  next.onclick = () => { sdMonth = new Date(sdMonth.getFullYear(), sdMonth.getMonth() + 1, 1); renderSDates(); };
  nav.append(prev, el("h2", null, `${sdMonth.getFullYear()}年${sdMonth.getMonth() + 1}月`), next);
  box.append(nav);

  const grid = el("div", "pollcal");
  for (let i = 0; i < 7; i++) grid.append(el("div", "wd" + (i === 0 ? " sun" : i === 6 ? " sat" : ""), WEEK[i]));
  const first = sdMonth;
  const start = addDays(first, -first.getDay());
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i);
    const key = ymd(d);
    const hit = byDay.get(key);
    const past = key < today;
    const c = el(hit && !past && sh.me && sdEdit ? "button" : "div", "pc" + (hit ? " cand" : "") + (past ? " past" : "") + (key === today ? " today" : "")
      + (d.getMonth() !== first.getMonth() ? " other" : "") + (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : ""));
    c.append(el("span", "pcnum", String(d.getDate())));
    if (hit) {
      const [id, data] = hit;
      const ans = data.answers || {};
      const mine = sh.me ? markOf(ans[sh.me]) : null;
      c.dataset.did = id;
      c.append(el("span", "pcmark a" + (mine || "n"), mine ? MARK[mine] : ""));
      c.append(el("span", "pccnt", `○${pollCounts(data).o}`));
      if (c.tagName === "BUTTON") {
        c.type = "button";
        c.setAttribute("aria-label", `${dueLabel(key)} あなたの印：${mine ? MARK[mine] : "なし"}（押すと切り替え）`);
        // キーボードで押したときは1つずつ切り替える
        c.addEventListener("click", (e) => { if (e.detail === 0) saveMarks(new Map([[id, cycleMark(mine)]])); });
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
    if (!sh.me || e.button > 0) return;
    const c = target(e.clientX, e.clientY);
    if (!c) return;
    e.preventDefault();
    const d = sh.dates.get(c.dataset.did);
    drag = { value: cycleMark(d && d.answers ? markOf(d.answers[sh.me]) : null), changes: new Map() };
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
    if (ch.size > 1 && navigator.vibrate) navigator.vibrate(10);
    saveMarks(ch);
  };
  grid.addEventListener("pointerup", finish);
  grid.addEventListener("pointercancel", finish);
  grid.addEventListener("lostpointercapture", finish); // 途中で画面が書き換わっても、そこまでの分は保存する
  box.append(grid);
  const legend = el("div", "pclegend");
  legend.append(el("span", "ao", "○ 行ける"), el("span", "at", "△ たぶん"), el("span", "an", "空白＝行けない（×扱い）"), el("span", "pccntl", "右下の数字＝○の人数"));
  box.append(legend);
}

// 日程調整：スコア順（なし＝×扱いが少ない順 → △が少ない順 → 日付の早い順）。過ぎた日は下にまとめる
function renderSDates() {
  const list = $("#sDatesList");
  list.textContent = "";
  $("#sdModeCal").setAttribute("aria-pressed", String(sdMode === "cal"));
  $("#sdModeList").setAttribute("aria-pressed", String(sdMode === "list"));
  $("#sDatesHint").textContent = !sh.me ? "名前を選ぶと、○△を付けられます"
    : !sdEdit ? "○△を変えるときは「変更する」を押してください"
    : sdMode === "cal" ? "候補日をタップすると ○→△→なし の順に切り替わります（なし＝×扱い）。指でなぞると、同じ印をまとめて付けられます"
    : "自分の○△を押して変えられます";
  if (sh.error) { list.append(el("p", "msg", sh.error)); return; }
  if (sh.me && sh.dates.size) {
    const bar = el("div", "editbar" + (sdEdit ? " on" : ""));
    if (sdEdit) bar.append(el("span", "editnow", "変更中"));
    const b = el("button", "small" + (sdEdit ? "" : " primary"), sdEdit ? "変更を終える" : "○△を変更する");
    b.type = "button";
    b.id = "sdEditBtn";
    b.onclick = () => { sdEdit = !sdEdit; renderSDates(); if (!sdEdit) toast("変更を終えました"); };
    bar.append(b);
    list.append(bar);
  }
  if (sdMode === "cal" && sh.dates.size) { renderPollCal(list); return; }
  const today = ymd(new Date());
  const rows = [...sh.dates].map(([id, d]) => ({ id, d, c: pollCounts(d), past: (d.date || "") < today }));
  rows.sort((A, B) => (A.past - B.past) || (A.c.n - B.c.n) || (A.c.t - B.c.t) || (A.d.date || "").localeCompare(B.d.date || ""));
  if (!rows.length) {
    list.append(el("p", "empty", sh.host ? "候補日はまだありません。下の「追加」から候補日を入れましょう。" : "候補日はまだありません。ホストが追加するのを待ちましょう。"));
    return;
  }
  const ul = el("ul");
  let first = true;
  for (const { id, d, c, past } of rows) {
    const isOpen = openDates.has(id);
    const li = el("li", "item sdate" + (past ? " past" : "") + (isOpen ? " open" : ""));
    const body = el("button", "body");
    body.type = "button";
    body.setAttribute("aria-expanded", String(isOpen));
    body.setAttribute("aria-label", `${dueLabel(d.date)} ○${c.o} △${c.t} なし${c.n}（押すと、だれが○△か見られます）`);
    const left = el("span", "mleft");
    const dl = el("span", "title", dueLabel(d.date));
    if (first && !past) dl.append(el("span", "best", "1位"));
    left.append(dl);
    if (d.note) left.append(el("span", "minfo", d.note));
    const cnt = el("span", "counts");
    cnt.append(el("span", "co", `○${c.o}`), el("span", "ct", `△${c.t}`), el("span", "cn", `なし${c.n}`));
    body.append(left, cnt);
    body.addEventListener("click", () => { if (openDates.has(id)) openDates.delete(id); else openDates.add(id); renderSDates(); });
    if (sh.host) longPress(body, () => dateMenu(id));
    li.append(body);
    if (!past) first = false; // 「1位」は先頭の1件だけ
    // 自分の○△×（「変更する」を押しているときだけ変えられる）
    if (sh.me && !past && !sdEdit) {
      const mine = markOf((d.answers || {})[sh.me]);
      const ans = el("div", "ans");
      ans.append(el("span", "anslabel", "あなた"), el("span", "ansro a" + (mine || "n"), mine ? MARK[mine] : "なし（×扱い）"));
      li.append(ans);
    }
    if (sh.me && !past && sdEdit) {
      const mine = markOf((d.answers || {})[sh.me]);
      const ans = el("div", "ans");
      ans.append(el("span", "anslabel", "あなた"));
      for (const v of ["o", "t"]) {
        const b = el("button", "ansbtn a" + v, MARK[v]);
        b.type = "button";
        b.setAttribute("aria-pressed", String(mine === v));
        b.setAttribute("aria-label", `${dueLabel(d.date)}に${MARK[v]}を付ける（もう一度押すと、なし）`);
        b.onclick = () => setAnswer(id, v);
        ans.append(b);
      }
      li.append(ans);
    }
    if (isOpen) {
      const who = el("ul", "who");
      for (const [mid, m] of sortedMembers()) {
        const v = markOf((d.answers || {})[mid]);
        const row = el("li", "whorow");
        row.append(el("span", "whoname", m.name + (mid === "host" ? "（ホスト）" : "")), el("span", "whomark a" + (v || "n"), v ? MARK[v] : "なし"));
        who.append(row);
      }
      li.append(who);
    }
    ul.append(li);
  }
  list.append(ul);
}
function setAnswer(id, v) {
  const d = sh.dates.get(id);
  if (!d || !sh.me) return;
  const cur = markOf((d.answers || {})[sh.me]);
  updateDoc(sRef("dates", id), { [`answers.${sh.me}`]: cur === v ? deleteField() : v }).catch(saveError);
}

// 共有メモ（編集・削除は書いた人とホストだけ）
function renderSMemos() {
  const list = $("#sMemoList");
  list.textContent = "";
  if (sh.error) { list.append(el("p", "msg", sh.error)); return; }
  const upd = (m) => (m.updatedAt && m.updatedAt.toMillis ? m.updatedAt.toMillis() : Number.MAX_SAFE_INTEGER);
  const notes = [...sh.memos].sort((a, b) => upd(b[1]) - upd(a[1]));
  const ul = el("ul");
  for (const [id, m] of notes) {
    const isOpen = openSMemos.has(id);
    const li = el("li", "item memo note" + (isOpen ? " open" : ""));
    const body = el("button", "body");
    body.type = "button";
    body.setAttribute("aria-expanded", String(isOpen));
    const left = el("span", "mleft");
    left.append(el("span", "title", m.title || ""), el("span", "mby", `${memberName(m.createdBy)}が書きました`));
    if (isOpen) left.append(el("span", "mfull", m.body || "（本文なし）"));
    else {
      const preview = (m.body || "").replace(/\s+/g, " ").trim();
      if (preview) left.append(el("span", "minfo", preview.slice(0, 80)));
    }
    body.append(left, el("span", "mchev", isOpen ? "▲" : "▼"));
    longPress(body, () => {
      if (sh.host || m.createdBy === sh.me) openMenu(m.title || "", () => openMemo(id), () => deleteMemo(id));
      else toast("編集・削除できるのは、書いた人とホストだけです");
    });
    body.addEventListener("click", () => { if (openSMemos.has(id)) openSMemos.delete(id); else openSMemos.add(id); renderSMemos(); });
    li.append(body);
    ul.append(li);
  }
  if (!notes.length) ul.append(el("li", "none", "共有メモはありません。下の「追加」から書けます。"));
  list.append(ul);
}

// メンバー（Discord 連携と名簿）
const tsMs = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : null);
let codeTimer = null;
function renderSMembers() {
  const box = $("#sMembersBox");
  box.textContent = "";
  clearTimeout(codeTimer);
  if (sh.error) { box.append(el("p", "msg", sh.error)); return; }
  const sp = sh.space || {};
  const linked = !!sp.discordGuild;

  const dc = el("section", "discord");
  dc.append(el("h2", "sh2", "Discord連携"));
  dc.append(el("p", "dcstate" + (linked ? " on" : ""), linked
    ? "連携済み：Discordのチャットで ○△ とメモが使えます"
    : "まだ連携していません"));
  dc.append(el("p", "lphint", "ほかの人は、Discordのチャット上のボタン（/日程の「📅 カレンダーで開く」・/メモ）で ○△ とメモを使います。初めて押した人は、Discordの表示名で下の名簿に自動で入ります。"));

  // 連携コード（作ってから30分。書き込み直後は時刻がまだ無いので、今から30分とみなす）
  const at = tsMs(sp.discordCodeAt);
  const left = sp.discordCode ? (at == null ? CODE_TTL : at + CODE_TTL - Date.now()) : 0;
  if (left > 0) {
    const cb = el("div", "codebox");
    cb.append(el("div", "code", sp.discordCode));
    const until = new Date(Date.now() + left);
    cb.append(el("p", "lphint", `Discordのチャンネルで「/連携」と入力し、「コード」にこれを入れて送信してください（${until.getHours()}:${String(until.getMinutes()).padStart(2, "0")} まで有効）。`));
    const copy = el("button", "small", "コピー");
    copy.type = "button";
    copy.onclick = () => navigator.clipboard.writeText(sp.discordCode).then(() => toast("コードをコピーしました"), () => toast("コードを長押ししてコピーしてください"));
    cb.append(copy);
    dc.append(cb);
    codeTimer = setTimeout(renderSMembers, Math.min(left + 500, 60000)); // 期限が来たら表示を消す
  }
  const btns = el("div", "invbtns");
  const mk = el("button", "small" + (linked ? "" : " primary"), left > 0 ? "コードを作り直す" : linked ? "別のサーバーにつなぎ直す" : "連携コードを作る");
  mk.type = "button";
  mk.onclick = () => updateDoc(sRef(), { discordCode: linkCode(), discordCodeAt: serverTimestamp() }).catch(saveError);
  btns.append(mk);
  if (DISCORD_APP_ID) {
    const add = el("a", "small btnlink", "Discordのサーバーに追加");
    add.href = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(DISCORD_APP_ID)}&scope=applications.commands`;
    add.target = "_blank";
    add.rel = "noopener";
    btns.append(add);
  }
  if (linked) {
    const off = el("button", "small danger", "連携を解除");
    off.type = "button";
    off.onclick = () => {
      if (!confirm("Discordとの連携を解除しますか？\nDiscordのボタンが使えなくなります（名簿・○△・メモは残ります。あとで連携し直せます）。")) return;
      updateDoc(sRef(), { discordGuild: deleteField(), hostDiscordId: deleteField(), discordCode: deleteField(), discordCodeAt: deleteField() })
        .then(() => toast("連携を解除しました")).catch(saveError);
    };
    btns.append(off);
  }
  dc.append(btns);
  box.append(dc);

  const ros = el("section", "roster");
  ros.append(el("h2", "sh2", `名簿（${sh.members.size}人）`));
  ros.append(el("p", "lphint", "長押しで名前の変更・名簿から外す。"));
  const ul = el("ul");
  for (const [id, m] of sortedMembers()) {
    const li = el("li", "item member");
    const body = el("button", "body");
    body.type = "button";
    body.append(el("span", "title", m.name + (id === "host" ? "（ホスト）" : "")));
    if (m.discordId) body.append(el("span", "dtag", "Discord"));
    longPress(body, () => memberMenu(id));
    li.append(body);
    ul.append(li);
  }
  if (sh.members.size <= 1) ul.append(el("li", "empty", "Discordでボタンを押した人が、ここに並びます。"));
  ros.append(ul);
  box.append(ros);
}

// 候補日のフォーム（追加画面・編集ダイアログ）
let ddlg = { id: null, mode: "add" };
function fillDateForm(id) {
  const d = id ? sh.dates.get(id) : null;
  const add = ddlg.mode === "add";
  $("#dateHead").hidden = add;
  $("#dateCancel").hidden = add;
  $("#sDateSingle").hidden = add;   // 編集は1日ずつ
  $("#sDateMulti").hidden = !add;   // 追加はカレンダーでまとめて選ぶ
  $("#sDate").value = d ? d.date || "" : "";
  $("#sDateNote").value = d ? d.note || "" : "";
  if (add) { pickSel.clear(); pickMonth = null; renderDatePicker(); }
}

// 候補日をカレンダーでまとめて選ぶ（タップで選ぶ／外す、なぞると同じ動きをまとめて）
const pickSel = new Set();
let pickMonth = null;
function renderDatePicker() {
  const box = $("#sDatePick");
  box.textContent = "";
  const today = ymd(new Date());
  const taken = new Set([...sh.dates.values()].map((d) => d.date));
  if (!pickMonth) { const t = new Date(); pickMonth = new Date(t.getFullYear(), t.getMonth(), 1); }
  const nav = el("div", "calbar pcnav");
  const mk = (txt, label, dir) => {
    const b = el("button", "", txt);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.onclick = () => { pickMonth = new Date(pickMonth.getFullYear(), pickMonth.getMonth() + dir, 1); renderDatePicker(); };
    return b;
  };
  nav.append(mk("‹", "前の月", -1), el("h2", null, `${pickMonth.getFullYear()}年${pickMonth.getMonth() + 1}月`), mk("›", "次の月", 1));
  box.append(nav);
  const grid = el("div", "pollcal dpick");
  for (let i = 0; i < 7; i++) grid.append(el("div", "wd" + (i === 0 ? " sun" : i === 6 ? " sat" : ""), WEEK[i]));
  const first = pickMonth;
  const start = addDays(first, -first.getDay());
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i);
    const key = ymd(d);
    const ok = key >= today && !taken.has(key);
    const c = el(ok ? "button" : "div", "pc dc" + (taken.has(key) ? " taken" : "") + (key < today ? " past" : "") + (pickSel.has(key) ? " sel" : "")
      + (key === today ? " today" : "") + (d.getMonth() !== first.getMonth() ? " other" : "") + (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : ""));
    c.append(el("span", "pcnum", String(d.getDate())));
    c.append(el("span", "pcmark", taken.has(key) ? "候補" : pickSel.has(key) ? "✓" : ""));
    if (ok) {
      c.type = "button";
      c.dataset.day = key;
      c.setAttribute("aria-pressed", String(pickSel.has(key)));
      c.setAttribute("aria-label", `${dueLabel(key)}を候補に${pickSel.has(key) ? "選んでいます" : "する"}`);
      c.addEventListener("click", (e) => { if (e.detail === 0) { togglePick(key, !pickSel.has(key)); renderDatePicker(); } });
    }
    grid.append(c);
  }
  let drag = null;
  const target = (x, y) => {
    const t = document.elementFromPoint(x, y);
    const c = t && t.closest("button.dc");
    return c && grid.contains(c) ? c : null;
  };
  const paint = (c) => {
    if (drag.seen.has(c.dataset.day)) return;
    drag.seen.add(c.dataset.day);
    togglePick(c.dataset.day, drag.on);
    c.classList.toggle("sel", drag.on);
    c.querySelector(".pcmark").textContent = drag.on ? "✓" : "";
  };
  grid.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    const c = target(e.clientX, e.clientY);
    if (!c) return;
    e.preventDefault();
    drag = { on: !pickSel.has(c.dataset.day), seen: new Set() };
    paint(c);
    try { grid.setPointerCapture(e.pointerId); } catch { /* 無視 */ }
  });
  grid.addEventListener("pointermove", (e) => { if (drag) { const c = target(e.clientX, e.clientY); if (c) paint(c); } });
  const end = () => { if (drag) { drag = null; syncPickInfo(); } };
  grid.addEventListener("pointerup", end);
  grid.addEventListener("pointercancel", end);
  grid.addEventListener("lostpointercapture", end);
  box.append(grid);
  syncPickInfo();
}
function togglePick(day, on) { if (on) pickSel.add(day); else pickSel.delete(day); }
function syncPickInfo() {
  const days = [...pickSel].sort();
  $("#sDatePickInfo").textContent = days.length
    ? `選んだ日（${days.length}日）：${days.map(dueLabel).join("、")}`
    : "まだ選んでいません";
}

$("#dateForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!sh.host || !sh.sid) return;
  if (ddlg.mode === "add") {
    // まとめて追加
    const taken = new Set([...sh.dates.values()].map((d) => d.date));
    const days = [...pickSel].filter((d) => !taken.has(d)).sort();
    if (!days.length) { toast("候補日をカレンダーで選んでください"); return; }
    const note = $("#sDateNote").value.trim().slice(0, 30);
    for (const date of days) addDoc(sCol("dates"), { date, note, answers: {}, createdAt: serverTimestamp() }).catch(saveError);
    toast(`${days.length}日を候補に追加しました`);
    pickSel.clear();
    $("#sDateNote").value = "";
    renderDatePicker();
    return;
  }
  const date = $("#sDate").value;
  if (!date) { toast("候補日を入れてください"); return; }
  if ([...sh.dates].some(([id, d]) => d.date === date && id !== ddlg.id)) { toast("その日はもう候補に入っています"); return; }
  const note = $("#sDateNote").value.trim().slice(0, 30);
  if (ddlg.id) updateDoc(sRef("dates", ddlg.id), { date, note }).catch(saveError);
  else addDoc(sCol("dates"), { date, note, answers: {}, createdAt: serverTimestamp() }).catch(saveError);
  if (ddlg.mode === "add") { toast(`候補日（${dueLabel(date)}）を追加しました`); fillDateForm(null); }
  else $("#dateDialog").close();
});
$("#dateCancel").onclick = () => $("#dateDialog").close();
function dateMenu(id) {
  const d = sh.dates.get(id);
  if (!d) return;
  openMenu(dueLabel(d.date), () => {
    ddlg = { id, mode: "edit" };
    $("#dateDialog").append($("#dateForm"));
    fillDateForm(id);
    $("#dateDialog").showModal();
  }, () => {
    if (!confirm(`候補日（${dueLabel(d.date)}）を削除しますか？みんなの○△も消えます（元に戻せません）`)) return;
    deleteDoc(sRef("dates", id)).catch(saveError);
  });
}

// メンバー（名簿）のフォーム
let mbdlg = { id: null };
function fillMemberForm(id) {
  const m = id ? sh.members.get(id) : null;
  $("#sMemberName").value = m ? m.name || "" : "";
}
$("#memberForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!sh.host || !sh.sid) return;
  const name = $("#sMemberName").value.trim().slice(0, 30);
  if (!name) return;
  if ([...sh.members].some(([id, m]) => m.name === name && id !== mbdlg.id)) { toast("同じ名前の人がもういます"); return; }
  if (!mbdlg.id) return;
  updateDoc(sRef("members", mbdlg.id), { name }).catch(saveError);
  $("#memberDialog").close();
});
$("#memberCancel").onclick = () => $("#memberDialog").close();
function memberMenu(id) {
  const m = sh.members.get(id);
  if (!m) return;
  openMenu(m.name, () => {
    mbdlg = { id };
    $("#memberDialog").append($("#memberForm"));
    fillMemberForm(id);
    $("#memberDialog").showModal();
  }, () => {
    if (id === "host") { toast("ホストは名簿から外せません"); return; }
    if (!confirm(`${m.name}さんを名簿から外しますか？（この人の○△は数えられなくなります。Discordでまたボタンを押すと、名簿に戻ります）`)) return;
    deleteDoc(sRef("members", id)).catch(saveError);
  });
}

// ---------- 自分用のデータを書き出す（Discord だけにする前の控え） ----------
// users/{uid} の下にあるもの（クライアントからは下の集まりを一覧できないので、使ってきた名前を全部並べる）
const EXPORT_COLS = ["tasks", "events", "memos", "settings", "classes", "accounts", "cards", "money", "subs", "kintai", "alerts", "tokens"];
const EXPORT_NAMES = {
  tasks: "タスク", events: "予定・バイト", memos: "メモ", settings: "設定", classes: "授業", accounts: "口座",
  cards: "カード", money: "お金の記録", subs: "サブスク", kintai: "勤怠の実績", alerts: "通知（お知らせ）", tokens: "通知を届ける端末"
};
// Firestore の値を JSON にできる形へ（日時は ISO の文字列に）
function toPlain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Timestamp) return { __time: v.toDate().toISOString() };
  if (Array.isArray(v)) return v.map(toPlain);
  if (typeof v === "object") {
    if (typeof v.toDate === "function") return { __time: v.toDate().toISOString() };
    const o = {};
    for (const k of Object.keys(v)) o[k] = toPlain(v[k]);
    return o;
  }
  return v;
}
async function exportMyData() {
  const uid = currentUser.uid;
  // サーバーから読む（端末に残った古い控えではなく、今の中身）
  const out = { exportedAt: new Date().toISOString(), app: "my-planner", uid, root: null, counts: {}, data: {} };
  const root = await getDocFromServer(doc(db, "users", uid));
  if (root.exists()) out.root = toPlain(root.data());
  for (const name of EXPORT_COLS) {
    const snap = await getDocsFromServer(collection(db, "users", uid, name));
    const m = {};
    snap.forEach((d) => { m[d.id] = toPlain(d.data()); });
    out.data[name] = m;
    out.counts[name] = snap.size;
  }
  return out;
}
function exportSection() {
  const sec = section("自分用のデータを書き出す");
  sec.id = "set_export";
  sec.append(el("p", "hint", "タスク・予定・バイト・授業・お金・メモ・勤怠の記録など、自分用のデータを全部1つのファイル（JSON）に保存します。共有スペース（日程調整・共有メモ）は入りません。"));
  const result = el("div", "export-result");
  const b = saveBtn("書き出す", async () => {
    b.disabled = true;
    result.textContent = "読み込み中…";
    try {
      const out = await exportMyData();
      const json = JSON.stringify(out, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const d = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      a.href = url;
      a.download = `my-planner-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      result.textContent = "";
      let total = 0;
      result.append(el("p", null, `書き出しました（${a.download}）。件数：`));
      const ul = el("ul", "export-counts");
      for (const name of EXPORT_COLS) {
        total += out.counts[name];
        ul.append(el("li", null, `${EXPORT_NAMES[name]}：${out.counts[name]}件`));
      }
      result.append(ul, el("p", null, `合計 ${total}件。ファイルを開いて、件数が合っているか確かめてください。`));
    } catch (e) {
      console.error(e);
      result.textContent = "書き出せませんでした。通信を確かめて、もう一度押してください。";
    } finally {
      b.disabled = false;
    }
  });
  sec.append(b, result);
  return sec;
}

// ---------- 自分用のデータを消す（Discord だけにしたので、以前の個人用のデータは使わない。1回だけ使う） ----------
async function deleteMyData() {
  const uid = currentUser.uid;
  let n = 0;
  for (const name of EXPORT_COLS) {
    const snap = await getDocsFromServer(collection(db, "users", uid, name));
    // 一度に消せるのは500件までなので、400件ずつに分ける
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = writeBatch(db);
      for (const d of snap.docs.slice(i, i + 400)) b.delete(d.ref);
      await b.commit();
    }
    n += snap.size;
  }
  const root = await getDocFromServer(doc(db, "users", uid));
  if (root.exists()) { await deleteDoc(root.ref); n++; }
  return n;
}
function deleteSection() {
  const sec = section("自分用のデータを消す");
  sec.id = "set_delete";
  sec.append(el("p", "hint", "以前のタスク・予定・バイト・授業・お金・メモ・勤怠の記録・通知の登録を、クラウドから全部消します。共有スペース（日程調整・共有メモ・メンバー・Discord連携）は消えません。消す前に、上の「書き出す」で控えを取ってください。"));
  const result = el("div", "export-result");
  const b = el("button", "small danger", "自分用のデータを消す");
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    result.textContent = "件数を数えています…";
    try {
      const out = await exportMyData();
      const total = EXPORT_COLS.reduce((s, k) => s + out.counts[k], 0) + (out.root ? 1 : 0);
      result.textContent = "";
      if (!total) { result.textContent = "消すものはありません（もう消してあります）。"; return; }
      const lines = EXPORT_COLS.filter((k) => out.counts[k]).map((k) => `・${EXPORT_NAMES[k]}：${out.counts[k]}件`).join("\n");
      if (!confirm(`次の${total}件を消します。元に戻せません。\n\n${lines}\n\n本当に消しますか？`)) return;
      result.textContent = "消しています…";
      const n = await deleteMyData();
      result.textContent = `${n}件を消しました。`;
      toast("自分用のデータを消しました");
    } catch (e) {
      console.error(e);
      result.textContent = "消せませんでした。通信を確かめて、もう一度押してください（途中まで消えていることがあります）。";
    } finally {
      b.disabled = false;
    }
  };
  sec.append(b, result);
  return sec;
}

// ---------- 設定の画面（ログアウトと、以前のデータの書き出し・削除） ----------
function section(title) {
  const s = el("section", "msec");
  s.append(el("h2", "hh", title));
  return s;
}
function saveBtn(text, fn) { const b = el("button", "small primary", text); b.type = "button"; b.onclick = fn; return b; }
function renderSettings() {
  const box = $("#settingsBox");
  box.textContent = "";
  if (!currentUser) return;
  box.append(exportSection(), deleteSection());
}

// ---------- 最初の画面 ----------
showView(view);
syncThemeColor();

// my-planner：自分専用のスケジュール・タスク管理
// データは Firebase（Googleログイン＋Firestore）に保存し、スマホとPCで同期する。

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, getDoc, updateDoc, deleteDoc, deleteField, onSnapshot, serverTimestamp, Timestamp
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import {
  getMessaging, getToken, onMessage, isSupported as messagingSupported
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging.js";

// Firebase の接続先（公開しても問題ない設定値。安全性は Firestore のルールで守る）
const firebaseConfig = {
  apiKey: "AIzaSyBXk4hao_o90101XhK80RLsCd_hK-oODZM",
  authDomain: "my-planner-808b1.firebaseapp.com",
  projectId: "my-planner-808b1",
  storageBucket: "my-planner-808b1.firebasestorage.app",
  messagingSenderId: "983633183783",
  appId: "1:983633183783:web:bc04798b04bd5bc7fcfa02"
};

// 通知用の公開鍵（Firebase コンソール →「Cloud Messaging」→「ウェブプッシュ証明書」。公開して問題ない値）
// Discord のアプリの Application ID（公開して問題ない値）。入れると、メンバー画面に「Discordのサーバーに追加」が出る
const DISCORD_APP_ID = "1581359735347740714";
const VAPID_KEY = "BB6TDOwBOx63eo8Y8meTG0rmc805lNsCJ5wz61mSWp4e5qGtkEMCWOU10gQAPf3oZlCwifrC5x0PzCIRzBCCxUk";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
  // オフラインでも見られるよう、端末にもデータを保存しておく
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch {
  db = getFirestore(app);
}

// ---------- 小さな道具 ----------
// 画面上部（iPhoneのステータスバー）の色を、いまの背景色に合わせる（ダークモード・共有スペース・停止中）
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
// 日付 "YYYY-MM-DD" と時刻 "HH:MM" から、その瞬間（通知の基準）を作る
function atOf(day, time) {
  if (!day || !time) return null;
  const [h, m] = time.split(":").map(Number);
  const d = parseYmd(day);
  d.setHours(h, m, 0, 0);
  return Timestamp.fromDate(d);
}
// 繰り返し
const REPEAT = { daily: "毎日", weekdays: "平日", weekly: "毎週", monthly: "毎月" };
const WD_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 月曜から並べる
function repeatLabel(t) {
  if (!t.repeat || !REPEAT[t.repeat]) return "";
  if (t.repeat === "weekly") {
    const days = Array.isArray(t.repeatDays) && t.repeatDays.length ? t.repeatDays : t.due ? [parseYmd(t.due).getDay()] : [];
    const every = t.repeatEvery > 1 ? `${t.repeatEvery}週ごと` : "毎週";
    return days.length ? `${every} ${WD_ORDER.filter((w) => days.includes(w)).map((w) => WEEK[w]).join("・")}` : every;
  }
  if (t.repeat === "monthly" && t.due) return `毎月${t.repeatDom || parseYmd(t.due).getDate()}日`;
  return REPEAT[t.repeat];
}
// 次の回の期限（もう過ぎた日は飛ばして、今日以降にする）
const weekStart = (d) => addDays(d, -d.getDay()); // その週の日曜
function nextDue(due, t) {
  const today = ymd(new Date());
  const repeat = t.repeat, dom = t.repeatDom;
  let d = parseYmd(due);
  // 毎週：選んだ曜日（なければ期限の曜日）で、◯週ごとの週だけ
  const days = Array.isArray(t.repeatDays) && t.repeatDays.length ? t.repeatDays : [d.getDay()];
  const every = t.repeatEvery > 1 ? t.repeatEvery : 1;
  const anchor = weekStart(parseYmd(t.repeatAnchor || due));
  const okWeek = (x) => Math.round((weekStart(x) - anchor) / (7 * 86400000)) % every === 0;
  const step = () => {
    if (repeat === "daily") d = addDays(d, 1);
    else if (repeat === "weekdays") { do d = addDays(d, 1); while (d.getDay() === 0 || d.getDay() === 6); }
    else if (repeat === "weekly") { do d = addDays(d, 1); while (!(days.includes(d.getDay()) && okWeek(d))); }
    else {
      // 毎月：同じ日。その月にない日（31日など）は月末
      const y = d.getFullYear(), m = d.getMonth() + 1;
      d = new Date(y, m, Math.min(dom || d.getDate(), new Date(y, m + 1, 0).getDate()));
    }
  };
  step();
  for (let i = 0; i < 2000 && ymd(d) < today; i++) step();
  return ymd(d);
}
function timeLabel(ev) {
  if (!ev.start) return "終日";
  if (!ev.end) return ev.start;
  return ev.end <= ev.start && ev.kind === "shift" ? `${ev.start}〜翌${ev.end}` : `${ev.start}〜${ev.end}`;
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

// ---------- データの読み込み ----------
let tasks = new Map();
let events = new Map();
let tasksCol = null;
let eventsCol = null;
let memos = new Map();
let memosCol = null;
let unsubs = [];
let currentUser = null;

// 以前の招待リンク（#join=…）の情報は使わなくなったので消す
if (location.hash.startsWith("#join=")) history.replaceState(null, "", location.pathname + location.search);
try { localStorage.removeItem("planner.join"); } catch { /* 無視 */ }

onAuthStateChanged(auth, (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  tasks = new Map();
  events = new Map();
  memos = new Map();
  currentUser = user;
  stopShared();
  setPaused(null);
  if (!user) {
    $("#app").hidden = true;
    $("#landing").hidden = false;
    return;
  }
  $("#landing").hidden = true;
  if (user.isAnonymous) { signOut(auth); return; } // 以前の招待リンク（ゲスト）のログインは使わない
  $("#app").hidden = false;
  $("#who").textContent = user.displayName || user.email || "";
  if (view === "board") loadBoard();
  tasksCol = collection(db, "users", user.uid, "tasks");
  eventsCol = collection(db, "users", user.uid, "events");
  memosCol = collection(db, "users", user.uid, "memos");
  $("#syncMsg").textContent = "読み込み中…";
  renderAll();
  const onErr = (e) => {
    console.error(e);
    $("#syncMsg").textContent = e && e.code === "permission-denied"
      ? "データを読み込めません（Firestore のルールを確認してください）"
      : "データを読み込めませんでした。ページを開き直してください。";
  };
  unsubs.push(onSnapshot(tasksCol, (snap) => {
    tasks = new Map();
    snap.forEach((d) => tasks.set(d.id, d.data()));
    $("#syncMsg").textContent = "";
    renderAll();
  }, onErr));
  unsubs.push(onSnapshot(eventsCol, (snap) => {
    events = new Map();
    snap.forEach((d) => events.set(d.id, d.data()));
    renderAll();
    advanceRecurring();
  }, onErr));
  unsubs.push(onSnapshot(memosCol, (snap) => {
    memos = new Map();
    snap.forEach((d) => memos.set(d.id, d.data()));
    renderMemos();
  }, onErr));
  // 通知が止まっているか（無料の範囲の8割に近づくとサーバーが止める）
  unsubs.push(onSnapshot(doc(db, "status", "notify"), (snap) => setPaused(snap.exists() ? snap.data() : null), (e) => console.warn(e)));
  setAppMode(store.get("planner.mode") === "shared" ? "shared" : "personal");
});

// ---------- 通知 ----------
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const notifyApi = "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
let messaging = null;

function syncNotifyBtn() {
  const granted = notifyApi && Notification.permission === "granted";
  const personal = currentUser && !currentUser.isAnonymous;
  $("#notifyBar").hidden = !personal || granted || mode === "shared";
  if (personal && granted) ensureToken(false); // 許可済みなら、この端末の登録を最新にしておく
}

// この端末に通知を届けるための登録（トークン）を Firestore に保存する
async function ensureToken(loud) {
  try {
    if (!VAPID_KEY) { if (loud) toast("通知の準備がまだ終わっていません"); return; }
    if (!(await messagingSupported())) { if (loud) toast("このブラウザは通知に対応していません"); return; }
    const reg = await navigator.serviceWorker.register("firebase-messaging-sw.js");
    if (!messaging) {
      messaging = getMessaging(app);
      // アプリを開いているときに届いた通知は、画面下に表示する
      onMessage(messaging, (p) => {
        const n = p.notification || {};
        toast([n.title, n.body].filter(Boolean).join("：") || "通知が届きました");
      });
    }
    const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
    if (!token || !currentUser) return;
    const key = "planner.fcmToken." + currentUser.uid;
    if (store.get(key) !== token) {
      await setDoc(doc(db, "users", currentUser.uid, "tokens", token), {
        token, ua: navigator.userAgent.slice(0, 200), updatedAt: serverTimestamp()
      });
      store.set(key, token);
    }
    if (loud) toast("通知をオンにしました");
    return true;
  } catch (e) {
    console.error(e);
    if (loud) toast("通知の設定に失敗しました。もう一度試してください");
  }
  return false;
}

$("#notifyBtn").onclick = async () => {
  if (!notifyApi) {
    toast(isIOS && !standalone
      ? "ホーム画面に追加したアイコンから開くと、通知を許可できます"
      : "このブラウザは通知に対応していません");
    return;
  }
  const p = await Notification.requestPermission();
  if (p !== "granted") {
    toast("通知が許可されませんでした（iPhoneの「設定」→「通知」から変更できます）");
    return;
  }
  if (await ensureToken(true)) $("#notifyBar").hidden = true;
};

// 通知が止まっているときは、背景の色を変えて知らせる
function setPaused(st) {
  const until = st && st.paused && st.until && st.until.toDate ? st.until.toDate() : null;
  const on = !!(st && st.paused && (!until || until > new Date()));
  document.documentElement.classList.toggle("paused", on);
  syncThemeColor();
  const msg = $("#pausedMsg");
  msg.hidden = !on;
  msg.textContent = on
    ? `無料の範囲の8割に近づいたため、通知を止めています。${until ? `${until.getMonth() + 1}/${until.getDate()} ${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}に自動で再開します。` : ""}`
    : "";
}

function renderAll() {
  renderTasks();
  renderSchedule();
  renderCalendar();
  renderMemos();
}

// ---------- 下のタブ ----------
const VIEWS = {
  tasks: { main: "#tasksView", tab: "#tabTasks", title: "タスク" },
  sched: { main: "#schedView", tab: "#tabSched", title: "スケジュール" },
  add: { main: "#addView", tab: "#tabAdd", title: "追加" },
  cal: { main: "#calView", tab: "#tabCal", title: "カレンダー" },
  memo: { main: "#memoView", tab: "#tabMemo", title: "メモ" },
  board: { main: "#boardView", tab: "#tabMemo", title: "Claude × Muse" }, // メモタブの長押しで開く
  // 共有スペース
  sdates: { main: "#sDatesView", tab: "#tabSDates", title: "日程調整", shared: true },
  smemo: { main: "#sMemoView", tab: "#tabSMemo", title: "共有メモ", shared: true },
  smembers: { main: "#sMembersView", tab: "#tabSMembers", title: "メンバー", shared: true }
};
let mode = "personal"; // "personal"（個人）または "shared"（共有スペース）
let sdEdit = false; // 日程調整：「変更する」を押している間だけ○△×を変えられる（うっかり触っても変わらない）
let view = VIEWS[store.get("planner.view")] && !VIEWS[store.get("planner.view")].shared ? store.get("planner.view") : "tasks";
function showView(v) {
  if (v !== "sdates") sdEdit = false; // 画面を離れたら、変更できない状態に戻す
  view = v;
  if (v !== "add") store.set(mode === "shared" ? "planner.sview" : "planner.view", v);
  for (const [key, x] of Object.entries(VIEWS)) {
    $(x.main).hidden = key !== v;
    $(x.tab).removeAttribute("aria-current");
  }
  $(VIEWS[v].tab).setAttribute("aria-current", "page");
  $("#viewTitle").textContent = VIEWS[v].title;
  window.scrollTo(0, 0);
}
$("#tabTasks").onclick = () => { showView("tasks"); syncWeekFromBtn(); };
$("#tabSched").onclick = () => { showView("sched"); syncWeekFromBtn(); renderSchedule(); };
$("#tabAdd").onclick = () => { showView("add"); syncWeekFromBtn(); openAdd(null); };
$("#tabCal").onclick = () => { showView("cal"); syncWeekFromBtn(); };
$("#tabSDates").onclick = () => { showView("sdates"); renderSDates(); };
$("#tabSMemo").onclick = () => showView("smemo");
$("#tabSMembers").onclick = () => showView("smembers");
$("#tabMemo").onclick = () => { showView("memo"); syncWeekFromBtn(); };
// 掲示板の通知を押して開いたとき（?view=board）は、掲示板を開く
if (new URLSearchParams(location.search).get("view") === "board") {
  view = "board";
  history.replaceState(null, "", location.pathname + location.hash);
}
showView(view);

// ---------- タスク ----------

function toggleDone(id) {
  const t = tasks.get(id);
  if (!t) return;
  if (!t.done) {
    const upd = { done: true, doneAt: serverTimestamp() };
    // 繰り返しタスクは、完了したら次の回を作る
    if (t.repeat && REPEAT[t.repeat] && t.due && !t.nextId) {
      const due = nextDue(t.due, t);
      const next = doc(tasksCol);
      upd.nextId = next.id;
      setDoc(next, {
        title: t.title, due, dueTime: t.dueTime || null, notify: t.notify !== false,
        at: atOf(due, t.dueTime), repeat: t.repeat, repeatDom: t.repeatDom || null,
        repeatDays: t.repeatDays || null, repeatEvery: t.repeatEvery || null, repeatAnchor: t.repeatAnchor || null,
        notifyOpts: t.notifyOpts || null, offsets: t.offsets || null,
        subtasks: Array.isArray(t.subtasks) ? t.subtasks.map((x) => ({ t: x.t, d: false })) : [],
        note: typeof t.note === "string" ? t.note : "",
        done: false, createdAt: serverTimestamp()
      }).catch(saveError);
      toast(`次の回（${dueLabel(due)}）を追加しました`);
    }
    updateDoc(doc(tasksCol, id), upd).catch(saveError);
  } else {
    // 完了を取り消したら、自動で作った次の回（まだ未完了なら）を消す
    if (t.nextId) {
      const n = tasks.get(t.nextId);
      if (n && !n.done) deleteDoc(doc(tasksCol, t.nextId)).catch(saveError);
    }
    updateDoc(doc(tasksCol, id), { done: false, doneAt: null, nextId: null }).catch(saveError);
  }
}

function taskRow(id, t, today) {
  const li = el("li", "item task" + (t.done ? " done" : ""));
  const check = el("input");
  check.type = "checkbox";
  check.checked = !!t.done;
  check.setAttribute("aria-label", `「${t.title}」を完了にする`);
  check.onchange = () => toggleDone(id);
  const body = el("button", "body");
  body.type = "button";
  body.setAttribute("aria-label", `「${t.title}」（長押しで編集・削除）`);
  body.append(el("span", "title", t.title || ""));
  if (t.due) {
    const cls = !t.done && t.due < today ? "due late" : t.due === today ? "due today" : "due";
    body.append(el("span", cls, dueLabel(t.due) + (t.dueTime ? ` ${t.dueTime}` : "")));
  }
  if (t.dueTime) body.append(el("span", "dtime", `${t.dueTime}まで`)); // カレンダーの一覧用
  if (repeatLabel(t)) body.append(el("span", "rep", `↻ ${repeatLabel(t)}`));
  const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
  const note = typeof t.note === "string" ? t.note.trim() : "";
  longPress(body, () => itemMenu("task", id));
  li.append(check, body);
  if (subs.length || note) {
    // 小さなチェックリストとメモ：押すと開いて、1つずつチェックできる・メモが読める
    const open = openTasks.has(id);
    li.classList.add("hassub");
    if (open) li.classList.add("open");
    if (note) body.append(el("span", "subprog", "📝"));
    if (subs.length) body.append(el("span", "subprog", `☑ ${subs.filter((x) => x.d).length}/${subs.length}`));
    body.setAttribute("aria-expanded", String(open));
    body.addEventListener("click", () => { if (openTasks.has(id)) openTasks.delete(id); else openTasks.add(id); renderTasks(); renderCalendar(); });
    if (open && note) li.append(el("p", "tnote", note));
    if (open && subs.length) {
      const ul = el("ul", "subs");
      subs.forEach((x, i) => {
        const row = el("li", "subrow" + (x.d ? " done" : ""));
        const lab = el("label");
        const cb = el("input");
        cb.type = "checkbox";
        cb.checked = !!x.d;
        cb.onchange = () => {
          const next = subs.map((y, j) => (j === i ? { t: y.t, d: cb.checked } : y));
          updateDoc(doc(tasksCol, id), { subtasks: next }).catch(saveError);
        };
        lab.append(cb, el("span", null, x.t));
        row.append(lab);
        ul.append(row);
      });
      li.append(ul);
    }
  }
  return li;
}
const openTasks = new Set(); // チェックリストを開いているタスク
const colCls = (e) => " col-" + (COLORS.includes(e.color) ? e.color : e.kind === "shift" ? "orange" : "blue");

const createdMs = (t) => (t.createdAt && t.createdAt.toMillis ? t.createdAt.toMillis() : Number.MAX_SAFE_INTEGER);

function renderTasks() {
  const today = ymd(new Date());
  const groups = { late: [], today: [], later: [], none: [], done: [] };
  for (const [id, t] of tasks) {
    if (t.done) groups.done.push([id, t]);
    else if (!t.due) groups.none.push([id, t]);
    else if (t.due < today) groups.late.push([id, t]);
    else if (t.due === today) groups.today.push([id, t]);
    else groups.later.push([id, t]);
  }
  const byDue = (a, b) => (a[1].due < b[1].due ? -1 : a[1].due > b[1].due ? 1 : createdMs(a[1]) - createdMs(b[1]));
  groups.late.sort(byDue);
  groups.today.sort(byDue);
  groups.later.sort(byDue);
  groups.none.sort((a, b) => createdMs(a[1]) - createdMs(b[1]));
  const doneMs = (t) => (t.doneAt && t.doneAt.toMillis ? t.doneAt.toMillis() : Number.MAX_SAFE_INTEGER);
  groups.done.sort((a, b) => doneMs(b[1]) - doneMs(a[1]));

  const list = $("#lists");
  list.textContent = "";
  let open = 0;
  for (const [key, name] of [["late", "期限切れ"], ["today", "今日"], ["later", "これから"], ["none", "期限なし"]]) {
    const items = groups[key];
    if (!items.length) continue;
    open += items.length;
    const sec = el("section", "group " + key);
    sec.append(el("h2", null, `${name}（${items.length}）`));
    const ul = el("ul");
    for (const [id, t] of items) ul.append(taskRow(id, t, today));
    sec.append(ul);
    list.append(sec);
  }
  if (!open && !$("#syncMsg").textContent) {
    list.append(el("p", "empty", "タスクはありません。上の欄から追加しましょう。"));
  }
  if (groups.done.length) {
    const det = el("details", "group done");
    det.append(el("summary", null, `完了（${groups.done.length}）`));
    const ul = el("ul");
    for (const [id, t] of groups.done.slice(0, 50)) ul.append(taskRow(id, t, today));
    det.append(ul);
    list.append(det);
  }
}

// ---------- カレンダー ----------
let calMode = store.get("planner.calMode") === "week" ? "week" : "month";
// 週表示の始まり方：today＝今日から7日間（初期状態）、sun＝日曜〜土曜
let weekFrom = store.get("planner.weekFrom") === "sun" ? "sun" : "today";
let selected = ymd(new Date()); // 選んでいる日
let cursor = new Date();        // 表示している月・週の基準日
cursor.setHours(0, 0, 0, 0);

// その日の予定（時刻順。終日が先）とタスク（未完了が先）
// 繰り返しの予定が、その日にあるか
function occursOn(ev, day) {
  if (!ev.date || day < ev.date) return false;
  if (Array.isArray(ev.skip) && ev.skip.includes(day)) return false; // 「この日だけ削除」した日
  if (day === ev.date) return true;
  if (!ev.repeat || !REPEAT[ev.repeat]) return false;
  if (ev.repeatUntil && day > ev.repeatUntil) return false;
  const d = parseYmd(day), wd = d.getDay();
  if (ev.repeat === "daily") return true;
  if (ev.repeat === "weekdays") return wd !== 0 && wd !== 6;
  if (ev.repeat === "weekly") {
    const days = Array.isArray(ev.repeatDays) && ev.repeatDays.length ? ev.repeatDays : [parseYmd(ev.date).getDay()];
    if (!days.includes(wd)) return false;
    const every = ev.repeatEvery > 1 ? ev.repeatEvery : 1;
    const anchor = weekStart(parseYmd(ev.repeatAnchor || ev.date));
    return Math.round((weekStart(d) - anchor) / (7 * 86400000)) % every === 0;
  }
  if (ev.repeat === "monthly") {
    const dom = ev.repeatDom || parseYmd(ev.date).getDate();
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return d.getDate() === Math.min(dom, last);
  }
  return false;
}
// 繰り返しの予定の、次の回の開始時刻（通知に使う）
function nextOccurrenceAt(ev, fromMs) {
  if (!ev.start) return null;
  let d = parseYmd(ev.date);
  const from = new Date(fromMs);
  from.setHours(0, 0, 0, 0);
  if (d < addDays(from, -1)) d = addDays(from, -1);
  for (let i = 0; i < 800; i++, d = addDays(d, 1)) {
    const key = ymd(d);
    if (!occursOn(ev, key)) continue;
    const at = atOf(key, ev.start);
    if (at.toMillis() > fromMs) return at;
  }
  return null;
}
function itemsOn(day) {
  const evs = [...events].filter(([, e]) => occursOn(e, day))
    .sort((a, b) => (a[1].start || "").localeCompare(b[1].start || "") || createdMs(a[1]) - createdMs(b[1]));
  const tks = [...tasks].filter(([, t]) => t.due === day)
    .sort((a, b) => (a[1].done === b[1].done ? createdMs(a[1]) - createdMs(b[1]) : a[1].done ? 1 : -1));
  return { evs, tks };
}

function chip(text, cls) { return el("span", "chip " + cls, text); }

// 繰り返しの予定は、通知の時刻（at）を次の回に進めておく（表示し終えてから保存する）
const advancingEv = new Set();
function advanceRecurring() {
  const now = Date.now();
  const list = [];
  for (const [id, e] of events) {
    if (!e.repeat || !e.start || advancingEv.has(id)) continue;
    if (e.at && e.at.toMillis && e.at.toMillis() > now) continue;
    const at = nextOccurrenceAt(e, now);
    if (!at || (e.at && e.at.toMillis && e.at.toMillis() === at.toMillis())) continue;
    advancingEv.add(id);
    list.push([id, at]);
  }
  if (list.length) {
    setTimeout(() => {
      for (const [id, at] of list) updateDoc(doc(eventsCol, id), { at, rec: true }).catch(saveError).finally(() => advancingEv.delete(id));
    }, 0);
  }
}

// シフトの時間と給料（深夜 22時〜翌5時 は 1.25倍）
function shiftPay(e) {
  const s = toMin(e.start), e0 = toMin(e.end);
  const end = e0 <= s ? e0 + 1440 : e0;
  const span = end - s;
  const worked = Math.max(0, span - (Number(e.breakMin) || 0));
  let night = 0;
  for (const [a, b] of [[0, 300], [1320, 1740], [2760, 2880]]) night += Math.max(0, Math.min(end, b) - Math.max(s, a));
  night = Math.min(night, worked); // 休憩は深夜以外の時間から引いたものとして計算
  const wage = Number(e.wage) || 0;
  return { worked, night, pay: Math.round((wage * worked) / 60 + (wage * 0.25 * night) / 60), hasWage: e.wage != null };
}
function renderShiftSum(year, month) {
  const box = $("#shiftSum");
  let n = 0, worked = 0, pay = 0, noWage = 0;
  const last = new Date(year, month + 1, 0).getDate();
  for (let day = 1; day <= last; day++) {
    const key = ymd(new Date(year, month, day));
    for (const [, e] of events) {
      if (e.kind !== "shift" || !e.start || !e.end || !occursOn(e, key)) continue;
      const r = shiftPay(e);
      n++; worked += r.worked; pay += r.pay;
      if (!r.hasWage) noWage++;
    }
  }
  box.hidden = n === 0;
  if (!n) return;
  box.textContent = "";
  const h = Math.floor(worked / 60), m = worked % 60;
  box.append(el("span", "sslabel", `${month + 1}月のシフト`), el("span", "ssval", `${n}回・${h}時間${m ? `${m}分` : ""}`),
    el("span", "sspay", `見込み ¥${pay.toLocaleString("ja-JP")}`));
  box.append(el("span", "ssnote", noWage ? `時給が入っていないシフトが${noWage}回あります` : "深夜（22時〜翌5時）は1.25倍で計算"));
}

function renderCalendar() {
  const today = ymd(new Date());
  $("#modeMonth").setAttribute("aria-pressed", String(calMode === "month"));
  $("#modeWeek").setAttribute("aria-pressed", String(calMode === "week"));
  syncWeekFromBtn();
  const grid = $("#calGrid");
  grid.textContent = "";

  if (calMode === "month") {
    $("#calLabel").textContent = `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`;
    grid.className = "month";
    renderShiftSum(cursor.getFullYear(), cursor.getMonth());
    for (let i = 0; i < 7; i++) grid.append(el("div", "wd" + (i === 0 ? " sun" : i === 6 ? " sat" : ""), WEEK[i]));
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = addDays(first, -first.getDay());
    const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i);
      const key = ymd(d);
      const cell = el("button", "cell");
      cell.type = "button";
      if (d.getMonth() !== cursor.getMonth()) cell.classList.add("other");
      if (key === today) cell.classList.add("today");
      if (key === selected) cell.classList.add("sel");
      if (d.getDay() === 0) cell.classList.add("sun");
      if (d.getDay() === 6) cell.classList.add("sat");
      const { evs, tks } = itemsOn(key);
      cell.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日 予定${evs.length}件 タスク${tks.length}件`);
      cell.append(el("span", "num", String(d.getDate())));
      const chips = [
        ...evs.map(([, e]) => chip(e.title, "ev" + colCls(e))),
        ...tks.map(([, t]) => chip(t.title, "tk" + (t.done ? " done" : "")))
      ];
      chips.slice(0, 2).forEach((c) => cell.append(c));
      if (chips.length > 2) cell.append(el("span", "more", `+${chips.length - 2}`));
      cell.onclick = () => openDay(key);
      grid.append(cell);
    }
  } else {
    const start = weekFrom === "today" ? new Date(cursor) : addDays(cursor, -cursor.getDay());
    const end = addDays(start, 6);
    $("#calLabel").textContent = `${start.getMonth() + 1}/${start.getDate()}〜${end.getMonth() + 1}/${end.getDate()}`;
    grid.className = "week";
    renderShiftSum(start.getFullYear(), start.getMonth());
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const key = ymd(d);
      const row = el("section", "wrow" + (key === today ? " today" : ""));
      const head = el("div", "whead");
      const wd = d.getDay();
      const lab = el("button", "wdate" + (wd === 0 ? " sun" : wd === 6 ? " sat" : ""), `${d.getMonth() + 1}/${d.getDate()}(${WEEK[wd]})`);
      lab.type = "button";
      lab.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日の1日の予定を見る`);
      lab.onclick = () => openDay(key);
      head.append(lab);
      row.append(head, dayList(key, today));
      grid.append(row);
    }
  }
}

// ある日の予定とタスクの一覧
function dayList(day, today) {
  const { evs, tks } = itemsOn(day);
  const ul = el("ul");
  for (const [id, e] of evs) {
    const li = el("li", "item event" + colCls(e));
    const body = el("button", "body");
    body.type = "button";
    body.setAttribute("aria-label", `予定「${e.title}」（長押しで編集・削除）`);
    body.append(el("span", "time", timeLabel(e)), el("span", "title", e.title || ""));
    longPress(body, () => itemMenu("event", id, day));
    li.append(body);
    ul.append(li);
  }
  for (const [id, t] of tks) ul.append(taskRow(id, t, today));
  if (!evs.length && !tks.length) ul.append(el("li", "none", "予定なし"));
  return ul;
}

// ---------- スケジュール（時間の目盛りに予定を並べる。1日／7日） ----------
// 0〜24時を画面の高さにぴったり収めるので、スクロールしなくても1日が全部見える
let schedDay = ymd(new Date()); // スケジュールで表示している日（7日表示では最初の日）
let schedRange = store.get("planner.schedRange") === "week" ? "week" : "day";
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const pad2 = (n) => String(n).padStart(2, "0");
const pct = (min) => `${(min / 1440) * 100}%`;

// カレンダーで日付を押したら、スケジュールのその日を開く
function openDay(key) {
  selected = key;
  schedDay = key;
  showView("sched");
  syncWeekFromBtn();
  renderSchedule();
}

function moveSched(dir) {
  schedDay = ymd(addDays(parseYmd(schedDay), dir * (schedRange === "week" ? 7 : 1)));
  renderSchedule();
}
$("#schedPrev").onclick = () => moveSched(-1);
$("#schedNext").onclick = () => moveSched(1);
$("#schedToday").onclick = () => { schedDay = ymd(new Date()); renderSchedule(); };
$("#schedWeek").onclick = () => {
  schedRange = schedRange === "week" ? "day" : "week";
  store.set("planner.schedRange", schedRange);
  renderSchedule();
};

// ある日の、時刻のある予定・タスクを、重なりを考えて横に並べる
function timedItems(key) {
  const { evs, tks } = itemsOn(key);
  const items = [];
  for (const [id, e] of evs) {
    if (!e.start) continue;
    const s = toMin(e.start);
    const end = e.end ? toMin(e.end) : s + 60;
    // シフトの日またぎは、その日の24時までを表示する
    const endMin = e.end && e.end <= e.start && e.kind === "shift" ? 1440 : end;
    items.push({ kind: "event", id, it: e, s, e: Math.max(endMin, s + 20) });
  }
  for (const [id, t] of tks) {
    if (!t.dueTime) continue;
    const s = toMin(t.dueTime);
    items.push({ kind: "task", id, it: t, s, e: Math.min(s + 25, 1440) });
  }
  items.sort((a, b) => a.s - b.s || b.e - a.e);
  let group = [], cols = [], groupEnd = -1;
  const flush = () => { group.forEach((x) => { x.n = cols.length; }); group = []; cols = []; };
  for (const x of items) {
    if (x.s >= groupEnd) { flush(); groupEnd = -1; }
    let c = cols.findIndex((end) => end <= x.s);
    if (c === -1) { c = cols.length; cols.push(x.e); } else cols[c] = x.e;
    x.col = c;
    group.push(x);
    groupEnd = Math.max(groupEnd, x.e);
  }
  flush();
  return items;
}

// 終日の予定と、時刻のないタスク
function allDayChips(key, max) {
  const { evs, tks } = itemsOn(key);
  const chips = [];
  for (const [id, e] of evs.filter(([, e]) => !e.start)) {
    const b = el("button", "achip ev" + colCls(e), e.title || "");
    b.type = "button";
    b.title = e.title || "";
    b.setAttribute("aria-label", `終日の予定「${e.title}」（長押しで編集・削除）`);
    longPress(b, () => itemMenu("event", id, key));
    chips.push(b);
  }
  for (const [id, t] of tks.filter(([, t]) => !t.dueTime)) {
    const b = el("button", "achip tk" + (t.done ? " done" : ""), t.title || "");
    b.type = "button";
    b.title = t.title || "";
    b.setAttribute("aria-label", `タスク「${t.title}」（長押しで編集・削除）`);
    longPress(b, () => itemMenu("task", id));
    chips.push(b);
  }
  if (max && chips.length > max) {
    const rest = chips.length - (max - 1);
    return [...chips.slice(0, max - 1), el("span", "amore", `+${rest}`)];
  }
  return chips;
}

function renderSchedule() {
  const grid = $("#schedGrid");
  grid.textContent = "";
  const today = ymd(new Date());
  const week = schedRange === "week";
  const d0 = parseYmd(schedDay);
  const days = week ? [...Array(7)].map((_, i) => ymd(addDays(d0, i))) : [schedDay];
  const dl = (d) => `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
  const dEnd = parseYmd(days[days.length - 1]);
  $("#schedLabel").textContent = week ? `${d0.getMonth() + 1}/${d0.getDate()}〜${dEnd.getMonth() + 1}/${dEnd.getDate()}` : dl(d0);
  $("#schedWeek").setAttribute("aria-pressed", String(week));
  $("#schedPrev").setAttribute("aria-label", week ? "前の7日" : "前の日");
  $("#schedNext").setAttribute("aria-label", week ? "次の7日" : "次の日");
  grid.className = "day" + (week ? " wk" : "");
  grid.style.setProperty("--n", days.length);

  if (week) {
    // 上の日付（押すとその日の1日表示）
    const head = el("div", "wkhead");
    head.append(el("span", "gutsp"));
    for (const key of days) {
      const d = parseYmd(key);
      const b = el("button", "wkday" + (key === today ? " today" : "") + (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : ""));
      b.type = "button";
      b.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日の1日表示`);
      b.append(el("span", "wkd", String(d.getDate())), el("span", "wkw", WEEK[d.getDay()]));
      b.onclick = () => { schedDay = key; schedRange = "day"; store.set("planner.schedRange", "day"); renderSchedule(); };
      head.append(b);
    }
    grid.append(head);
    const all = el("div", "wkall");
    all.append(el("span", "alllabel", "終日"));
    for (const key of days) {
      const c = el("div", "wkallc");
      c.append(...allDayChips(key, 2));
      all.append(c);
    }
    grid.append(all);
  } else {
    const head = el("div", "dhead");
    head.append(el("h2", null, schedDay === today ? "今日の予定" : `${d0.getMonth() + 1}月${d0.getDate()}日の予定`));
    grid.append(head);
    const allDay = el("div", "allday");
    allDay.append(el("span", "alllabel", "終日"));
    const allList = el("div", "alllist");
    const chips = allDayChips(schedDay, 0);
    if (chips.length) allList.append(...chips);
    else allList.append(el("span", "anone", "なし"));
    allDay.append(allList);
    grid.append(allDay);
  }

  // 時間の目盛り
  const tl = el("div", "tl");
  for (let h = 0; h < 24; h++) {
    const line = el("div", "hline" + (h % 3 ? " minor" : ""));
    line.style.top = pct(h * 60);
    line.append(el("span", "hlabel", `${h}:00`));
    tl.append(line);
  }
  const colsEl = el("div", "cols");
  const now = new Date();
  for (const key of days) {
    const col = el("div", "col" + (key === today ? " today" : ""));
    for (const x of timedItems(key)) {
      const isEv = x.kind === "event";
      const b = el("button", "blk " + (isEv ? "ev" + colCls(x.it) : "tk" + (x.it.done ? " done" : "")));
      b.type = "button";
      b.style.top = pct(x.s);
      b.style.height = `calc(${pct(x.e - x.s)} - 1px)`;
      b.style.left = `calc(100% * ${x.col} / ${x.n} + 1px)`;
      b.style.width = `calc(100% / ${x.n} - 2px)`;
      const when = isEv ? timeLabel(x.it) : `${x.it.dueTime} 締切`;
      b.title = `${when} ${x.it.title || ""}`;
      b.setAttribute("aria-label", `${when} ${x.it.title || ""}（長押しで編集・削除）`);
      if (week) b.append(el("span", "btitle", x.it.title || ""));
      else b.append(el("span", "btime", when), el("span", "btitle", x.it.title || ""));
      longPress(b, () => itemMenu(isEv ? "event" : "task", x.id, key));
      col.append(b);
    }
    if (key === today) {
      const line = el("div", "nowline");
      line.style.top = pct(now.getHours() * 60 + now.getMinutes());
      col.append(line);
    }
    colsEl.append(col);
  }
  tl.append(colsEl);
  grid.append(tl);
  fitSchedule();
}

// 目盛りの高さを、画面の残りの高さにぴったり合わせる
function fitSchedule() {
  const tl = $("#schedGrid .tl");
  if (!tl || view !== "sched") return;
  const top = tl.getBoundingClientRect().top + window.scrollY;
  const tab = $(".tabbar").getBoundingClientRect().height;
  let h = Math.max(24 * 7, Math.floor(window.innerHeight - top - tab - 12));
  tl.style.height = `${h}px`;
  // 下の余白のぶん、まだスクロールできてしまうなら、その分だけ縮める
  const over = document.documentElement.scrollHeight - window.innerHeight;
  if (over > 0) {
    h = Math.max(24 * 7, h - over);
    tl.style.height = `${h}px`;
  }
  tl.classList.toggle("tight", h / 24 < 22);         // 狭いときは時刻を3時間ごとに
  tl.classList.toggle("tiny", h / 24 < 15);
  for (const b of tl.querySelectorAll(".blk")) b.classList.toggle("short", b.getBoundingClientRect().height < 30);
}
window.addEventListener("resize", () => fitSchedule());

function move(dir) {
  if (calMode === "month") {
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
    // 選んでいる日も同じ月に合わせる（その月の同じ日。なければ末日）
    const s = parseYmd(selected);
    const lastDay = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
    selected = ymd(new Date(cursor.getFullYear(), cursor.getMonth(), Math.min(s.getDate(), lastDay)));
  } else {
    cursor = addDays(cursor, dir * 7);
    selected = ymd(cursor);
  }
  renderCalendar();
}
$("#calPrev").onclick = () => move(-1);
$("#calNext").onclick = () => move(1);
$("#calToday").onclick = () => {
  cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  selected = ymd(cursor);
  renderCalendar();
};
function setMode(m) {
  calMode = m;
  store.set("planner.calMode", m);
  cursor = parseYmd(selected);
  renderCalendar();
}
$("#modeMonth").onclick = () => setMode("month");
$("#modeWeek").onclick = () => setMode("week");

// 「今日から」ボタン（カレンダー画面の週表示のときだけ見出しの右に出す）
function syncWeekFromBtn() {
  const b = $("#weekFrom");
  b.hidden = !(view === "cal" && calMode === "week");
  b.setAttribute("aria-pressed", String(weekFrom === "today"));
  b.setAttribute("aria-label", weekFrom === "today" ? "今日から7日間を表示中（押すと日曜始まりに切り替え）" : "日曜始まりで表示中（押すと今日から7日間に切り替え）");
}
$("#weekFrom").onclick = () => {
  weekFrom = weekFrom === "today" ? "sun" : "today";
  store.set("planner.weekFrom", weekFrom);
  if (weekFrom === "today") {
    cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    selected = ymd(cursor);
  }
  renderCalendar();
};
syncWeekFromBtn();

// ---------- タスク・予定・シフトのフォーム（追加画面と編集ダイアログで共通） ----------
// kind: "task" | "event" | "shift"（シフトは予定の一種として events に保存する）
// mode: "add"（追加画面の中）または "edit"（編集ダイアログ）
let dlg = { kind: "task", id: null, mode: "add" };
const COLORS = ["blue", "green", "orange", "red", "purple", "gray"];
const colorBtns = [...document.querySelectorAll("#colorBox [data-color]")];
function setColor(c) { for (const b of colorBtns) b.setAttribute("aria-pressed", String(b.dataset.color === c)); }
function selectedColor() { const b = colorBtns.find((x) => x.getAttribute("aria-pressed") === "true"); return b ? b.dataset.color : "blue"; }
for (const b of colorBtns) b.onclick = () => setColor(b.dataset.color);

// 通知のタイミング（4つまで）
const OFF_LABEL = { 5: "5分前", 15: "15分前", 30: "30分前", 60: "1時間前", 180: "3時間前", 1440: "1日前", eve: "前日の夜9時" };
const offBtns = [...document.querySelectorAll("#offsBox [data-off]")];
function selectedOffs() { return offBtns.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.off); }
function setOffs(list) { for (const b of offBtns) b.setAttribute("aria-pressed", String(list.includes(b.dataset.off))); }
for (const b of offBtns) {
  b.onclick = () => {
    const on = b.getAttribute("aria-pressed") === "true";
    if (!on && selectedOffs().length >= 4) { toast("通知は4つまで選べます"); return; }
    b.setAttribute("aria-pressed", String(!on));
  };
}
// 選んだタイミング → 何分前か（前日の夜9時は、時刻によって変わる）
function offsetsFor(opts, time) {
  const mins = opts.map((o) => (o === "eve" ? (time ? toMin(time) : 0) + 180 : Number(o)))
    .filter((m) => Number.isInteger(m) && m >= 0 && m <= 2880);
  return [...new Set(mins)].sort((a, b) => b - a);
}
const DEFAULT_OFFS = ["60", "5"];

function setKind(kind) {
  dlg.kind = kind;
  const isTask = kind === "task", isShift = kind === "shift";
  $("#itemTitleLabel").textContent = isShift ? "バイト先" : isTask ? "やること" : "予定";
  $("#itemTitle").placeholder = isShift ? "例：カフェ" : isTask ? "例：レポート提出" : "例：ゼミ";
  $("#itemDateLabel").textContent = isTask ? "期限（空欄なら期限なし）" : isShift ? "日付（はじめの日）" : "日付（はじめの日）";
  $("#itemDate").required = !isTask;
  $("#timeBox").hidden = isTask;
  $("#allDayLabel").hidden = isShift;
  $("#dueTimeBox").hidden = !isTask;
  $("#shiftBox").hidden = !isShift;
  $("#colorBox").hidden = isTask;
  $("#subtaskBox").hidden = !isTask;
  $("#bulkLabel").hidden = !(isTask && dlg.mode === "add");
  if ($("#bulkLabel").hidden) $("#itemBulkOn").checked = false;
  syncBulk();
  syncRepeat();
  syncNotifyHint();
}
// まとめて追加：1行に1つずつ書いたタスクを一度に登録する（期限・時刻・繰り返し・通知・チェックリスト・メモは全部に同じものを付ける）
function syncBulk() {
  const on = $("#itemBulkOn").checked;
  $("#itemTitle").hidden = on;
  $("#itemTitle").required = !on;
  $("#itemBulk").hidden = !on;
  $("#itemTitleLabel").htmlFor = on ? "itemBulk" : "itemTitle";
}
$("#itemBulkOn").onchange = () => { syncBulk(); (dlg.kind === "task" && $("#itemBulkOn").checked ? $("#itemBulk") : $("#itemTitle")).focus(); };
function syncAllDay() {
  if (dlg.kind === "shift") $("#itemAllDay").checked = false;
  $("#timeRow").hidden = $("#itemAllDay").checked;
  syncNotifyHint();
}
$("#itemAllDay").onchange = syncAllDay;
// 時刻がないと通知できないので、そのときは切り替えを押せなくする
function syncNotifyHint() {
  const isTask = dlg.kind === "task";
  const hasTime = !!(isTask
    ? $("#itemDueTime").value // タスクは時刻だけでもOK（日付は今日になる）
    : $("#itemDate").value && !$("#itemAllDay").checked && $("#itemStart").value);
  $("#itemNotify").disabled = !hasTime;
  $("#offsBox").hidden = !hasTime || !$("#itemNotify").checked;
  $("#notifyHint").textContent = hasTime ? "" : isTask ? "締め切り時刻を入れると通知できます" : "開始時刻を入れると通知できます";
}
$("#itemNotify").addEventListener("change", syncNotifyHint);
for (const id of ["#itemDate", "#itemDueTime", "#itemStart"]) $(id).addEventListener("input", syncNotifyHint);

// 毎週の曜日・間隔
const wdButtons = [...document.querySelectorAll("#weeklyBox [data-wd]")];
function selectedDays() { return wdButtons.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => Number(b.dataset.wd)).sort(); }
function setDays(days) { for (const b of wdButtons) b.setAttribute("aria-pressed", String(days.includes(Number(b.dataset.wd)))); }
for (const b of wdButtons) b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
function syncRepeat() {
  const rep = $("#itemRepeat").value;
  const weekly = rep === "weekly";
  $("#weeklyBox").hidden = !weekly;
  if (weekly && !selectedDays().length) {
    // はじめて「毎週」を選んだときは、期限の曜日（なければ今日の曜日）を選んでおく
    setDays([($("#itemDate").value ? parseYmd($("#itemDate").value) : new Date()).getDay()]);
  }
  $("#repeatHint").textContent = !rep ? "" : dlg.kind === "task"
    ? "完了にすると、次の回が自動で作られます"
    : "カレンダーとスケジュールに毎回表示されます（編集・削除はすべての回にまとめて効きます）";
}
$("#itemRepeat").onchange = syncRepeat;

function fillItemForm(kind, id, presetDate) {
  const isTask = kind === "task";
  const data = id ? (isTask ? tasks.get(id) : events.get(id)) : null;
  setKind(kind);
  $("#itemHead").textContent = kind === "shift" ? "シフトを編集" : isTask ? "タスクを編集" : "予定を編集";
  $("#itemHead").hidden = dlg.mode === "add";
  $("#itemDelete").hidden = !id;
  $("#itemCancel").hidden = dlg.mode === "add";
  const lastShift = (() => { try { return JSON.parse(store.get("planner.lastShift") || "{}"); } catch { return {}; } })();
  $("#itemTitle").value = data ? data.title || "" : kind === "shift" ? lastShift.title || "バイト" : "";
  $("#itemDate").value = data ? (isTask ? data.due : data.date) || "" : presetDate || "";
  $("#itemAllDay").checked = data && !isTask ? !data.start : false;
  $("#itemStart").value = data && !isTask ? data.start || "" : kind === "shift" ? lastShift.start || "" : "";
  $("#itemEnd").value = data && !isTask ? data.end || "" : kind === "shift" ? lastShift.end || "" : "";
  $("#itemDueTime").value = data && isTask ? data.dueTime || "" : "";
  $("#itemBreak").value = String(data && data.breakMin != null ? data.breakMin : kind === "shift" ? lastShift.breakMin || 0 : 0);
  $("#itemWage").value = data && data.wage != null ? String(data.wage) : kind === "shift" && lastShift.wage ? String(lastShift.wage) : "";
  setColor(data && COLORS.includes(data.color) ? data.color : kind === "shift" ? lastShift.color || "orange" : "blue");
  $("#itemRepeat").value = data && REPEAT[data.repeat] ? data.repeat : "";
  setDays(data && Array.isArray(data.repeatDays) ? data.repeatDays : []);
  $("#itemEvery").value = String(data && data.repeatEvery ? data.repeatEvery : 1);
  $("#itemSubs").value = data && Array.isArray(data.subtasks) ? data.subtasks.map((x) => x.t).join("\n") : "";
  $("#itemNote").value = data && typeof data.note === "string" ? data.note : "";
  $("#itemBulk").value = "";
  $("#itemNotify").checked = data ? data.notify !== false : true;
  setOffs(data && Array.isArray(data.notifyOpts) ? data.notifyOpts : DEFAULT_OFFS);
  syncRepeat();
  syncAllDay();
}

// 編集ダイアログを開く（長押しメニューから）
function openDialog(kind, id) {
  if (kind !== "task" && events.get(id) && events.get(id).kind === "shift") kind = "shift";
  dlg = { kind, id, mode: "edit" };
  $("#itemDialog").append($("#itemForm"));
  fillItemForm(kind, id);
  $("#itemDialog").showModal();
}

// 繰り返しの入力を読む（タスク・予定・シフト共通）
function readRepeat(date, old) {
  const repeat = $("#itemRepeat").value || null;
  if (!repeat) return { ok: true, data: { repeat: null, repeatDom: null, repeatDays: null, repeatEvery: null, repeatAnchor: null } };
  if (!date) { toast("繰り返すときは、日付を入れてください"); return { ok: false }; }
  const days = repeat === "weekly" ? selectedDays() : [];
  if (repeat === "weekly" && !days.length) { toast("繰り返す曜日を選んでください"); return { ok: false }; }
  const every = repeat === "weekly" ? Number($("#itemEvery").value) || 1 : 1;
  const oldDate = old ? old.due || old.date : null;
  return {
    ok: true,
    data: {
      repeat,
      repeatDom: repeat === "monthly" ? (old && old.repeatDom && oldDate === date ? old.repeatDom : parseYmd(date).getDate()) : null,
      repeatDays: repeat === "weekly" ? days : null,
      repeatEvery: repeat === "weekly" ? every : null,
      // 2週ごとなどの数え始め（この週を1回目とする）
      repeatAnchor: repeat === "weekly" ? (old && old.repeatAnchor && old.repeatEvery === every && oldDate === date ? old.repeatAnchor : date) : null
    }
  };
}

$("#itemForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const bulk = dlg.kind === "task" && dlg.mode === "add" && $("#itemBulkOn").checked
    ? $("#itemBulk").value.split("\n").map((x) => x.trim().slice(0, 100)).filter(Boolean)
    : null;
  if (bulk && !bulk.length) { toast("やることを1行に1つずつ書いてください"); return; }
  if (bulk && bulk.length > 50) { toast("まとめて追加できるのは50件までです"); return; }
  const title = bulk ? bulk[0] : $("#itemTitle").value.trim().slice(0, 100);
  if (!title) return;
  let date = $("#itemDate").value || null;
  const kind = dlg.kind;
  const opts = $("#itemNotify").checked ? selectedOffs() : [];
  if (kind !== "task") {
    if (!date) { toast("日付を入れてください"); return; }
    const isShift = kind === "shift";
    const allDay = !isShift && $("#itemAllDay").checked;
    let start = allDay ? null : $("#itemStart").value || null;
    let end = allDay ? null : $("#itemEnd").value || null;
    if (isShift && (!start || !end)) { toast("シフトの開始と終了の時刻を入れてください"); return; }
    if (!start) end = null; // 開始なしは終日あつかい
    if (!isShift && start && end && end < start) { toast("終了時刻が開始時刻より前になっています"); return; }
    const old = dlg.id ? events.get(dlg.id) : null;
    const rep = readRepeat(date, old);
    if (!rep.ok) return;
    const notify = !!start && $("#itemNotify").checked && opts.length > 0;
    const data = {
      title, date, start, end, color: selectedColor(), ...rep.data,
      notify, notifyOpts: opts, offsets: offsetsFor(opts, start)
    };
    data.rec = !!data.repeat; // 繰り返しの予定（サーバーが通知の時刻を次の回へ進める）
    data.at = data.repeat ? nextOccurrenceAt({ ...data, skip: old && old.skip }, Date.now()) : atOf(date, start);
    if (isShift) {
      const breakMin = Math.max(0, Math.min(600, Math.round(Number($("#itemBreak").value) || 0)));
      const wage = $("#itemWage").value === "" ? null : Math.max(0, Math.min(100000, Math.round(Number($("#itemWage").value) || 0)));
      Object.assign(data, { kind: "shift", breakMin, wage });
      store.set("planner.lastShift", JSON.stringify({ title, start, end, breakMin, wage, color: data.color }));
    }
    if (dlg.id) updateDoc(doc(eventsCol, dlg.id), data).catch(saveError);
    else addDoc(eventsCol, { ...data, createdAt: serverTimestamp() }).catch(saveError);
  } else {
    const dueTime = $("#itemDueTime").value || null;
    if (!date && dueTime) date = ymd(new Date()); // 時刻だけ入れたときは今日の締め切り
    const old = dlg.id ? tasks.get(dlg.id) : null;
    const rep = readRepeat(date, old);
    if (!rep.ok) return;
    // 小さなチェックリスト（同じ文の項目は、チェックの状態を引きつぐ）
    const oldSubs = old && Array.isArray(old.subtasks) ? old.subtasks : [];
    const subtasks = $("#itemSubs").value.split("\n").map((x) => x.trim().slice(0, 100)).filter(Boolean).slice(0, 20)
      .map((t) => ({ t, d: !!(oldSubs.find((o) => o.t === t) || {}).d }));
    const data = {
      title, due: date, dueTime, notify: !!dueTime && $("#itemNotify").checked && opts.length > 0,
      notifyOpts: opts, offsets: offsetsFor(opts, dueTime), at: atOf(date, dueTime), subtasks, ...rep.data,
      note: $("#itemNote").value.trim().slice(0, 1000)
    };
    if (dlg.id) updateDoc(doc(tasksCol, dlg.id), data).catch(saveError);
    else for (const t of bulk || [title]) addDoc(tasksCol, { ...data, title: t, done: false, createdAt: serverTimestamp() }).catch(saveError);
  }
  if (dlg.mode === "add") {
    toast(bulk ? `${bulk.length}件のタスクを追加しました` : `${kind === "shift" ? "シフト" : kind === "event" ? "予定" : "タスク"}を追加しました`);
    fillItemForm(kind, null, kind === "task" ? "" : date);
    $("#itemTitle").focus();
  } else {
    $("#itemDialog").close();
  }
});
$("#itemCancel").onclick = () => $("#itemDialog").close();
function deleteItem(kind, id, day) {
  const it = kind === "task" ? tasks.get(id) : events.get(id);
  // 繰り返しの予定は「この日だけ」か「すべての回」かを選ぶ
  if (kind !== "task" && it && it.repeat && day) {
    const what = it.kind === "shift" ? "シフト" : "予定";
    choose(`この${what}を削除します`, [
      { label: `この日（${dueLabel(day)}）だけ削除`, fn: () => skipDay(id, day) },
      { label: "すべての回を削除", cls: "danger", fn: () => deleteDoc(doc(eventsCol, id)).catch(saveError) }
    ]);
    return false;
  }
  const what = kind === "task" ? "タスク" : it && it.kind === "shift" ? "シフト" : "予定";
  const rec = kind !== "task" && it && it.repeat ? "\n繰り返しの予定は、すべての回が消えます。" : "";
  if (!confirm(`この${what}を削除しますか？（元に戻せません）${rec}`)) return false;
  deleteDoc(doc(kind === "task" ? tasksCol : eventsCol, id)).catch(saveError);
  return true;
}
// 繰り返しの予定を、その日だけお休みにする（通知の時刻も次の回へ）
function skipDay(id, day) {
  const e = events.get(id);
  if (!e) return;
  const skip = [...new Set([...(Array.isArray(e.skip) ? e.skip : []), day])].sort().slice(-200);
  const next = nextOccurrenceAt({ ...e, skip }, Date.now());
  const upd = { skip };
  if (e.start) upd.at = next; // 次の回がなければ null（通知しない）
  updateDoc(doc(eventsCol, id), upd).then(() => toast(`${dueLabel(day)}の分だけ削除しました`)).catch(saveError);
}
$("#itemDelete").onclick = () => {
  if (dlg.id && deleteItem(dlg.kind === "task" ? "task" : "event", dlg.id)) $("#itemDialog").close();
};

// ---------- メモ ----------
const yen = (n) => `¥${Math.round(Number(n) || 0).toLocaleString("ja-JP")}`;
const migrating = new Set(); // サブスク（廃止）を普通のメモに変えている途中のもの
const openMemos = new Set();  // 本文を開いているメモ

function renderMemos() {
  const list = $("#memoList");
  list.textContent = "";
  // 以前のサブスクは、金額と支払日を本文に書き写して普通のメモに変える（通知はオフ）
  const toMigrate = [];
  for (const [id, m] of memos) {
    if (m.kind !== "sub" || migrating.has(id)) continue;
    migrating.add(id);
    const info = [
      m.amount != null ? `金額: ${yen(m.amount)}/${m.cycle === "yearly" ? "年" : "月"}` : "",
      m.nextDate ? `次の支払日: ${dueLabel(m.nextDate)}` : ""
    ].filter(Boolean).join("\n");
    toMigrate.push([id, { kind: "note", body: [m.body || "", info].filter(Boolean).join("\n"), notify: false, offsets: [], at: null }]);
  }
  if (toMigrate.length) {
    setTimeout(() => { // 表示し終えてから保存する
      for (const [id, upd] of toMigrate) updateDoc(doc(memosCol, id), upd).catch(saveError).finally(() => migrating.delete(id));
    }, 0);
  }

  const notes = [...memos];
  const upd = (m) => (m.updatedAt && m.updatedAt.toMillis ? m.updatedAt.toMillis() : Number.MAX_SAFE_INTEGER);
  notes.sort((a, b) => upd(b[1]) - upd(a[1]));
  const ul = el("ul");
  for (const [id, m] of notes) {
    const li = el("li", "item memo note");
    const isOpen = openMemos.has(id);
    if (isOpen) li.classList.add("open");
    const body = el("button", "body lp");
    body.type = "button";
    body.setAttribute("aria-expanded", String(isOpen));
    body.setAttribute("aria-label", `メモ「${m.title}」（押すと本文を${isOpen ? "閉じる" : "開く"}・長押しで編集・削除）`);
    const left = el("span", "mleft");
    left.append(el("span", "title", m.title || ""));
    const text = m.body || "";
    if (isOpen) left.append(el("span", "mfull", text || "（本文なし）"));
    else {
      const preview = text.replace(/\s+/g, " ").trim();
      if (preview) left.append(el("span", "minfo", preview.slice(0, 80)));
    }
    body.append(left, el("span", "mchev", isOpen ? "▲" : "▼"));
    longPress(body, () => memoMenu(id));
    // 押すと本文を開く・閉じる
    body.addEventListener("click", () => {
      if (openMemos.has(id)) openMemos.delete(id); else openMemos.add(id);
      renderMemos();
    });
    li.append(body);
    ul.append(li);
  }
  if (!notes.length) ul.append(el("li", "none", "メモはありません。下の「追加」から書けます。"));
  list.append(ul);
}

// scope: "personal"（自分のメモ）または "shared"（共有メモ）
let mdlg = { id: null, mode: "add", scope: "personal" };
function fillMemoForm(id) {
  const m = id ? (mdlg.scope === "shared" ? sh.memos : memos).get(id) : null;
  $("#memoHead").textContent = "メモを編集";
  $("#memoHead").hidden = mdlg.mode === "add";
  $("#memoDelete").hidden = !id;
  $("#memoCancel").hidden = mdlg.mode === "add";
  $("#memoTitle").value = m ? m.title || "" : "";
  $("#memoBody").value = m ? m.body || "" : "";
}
function openMemo(id, scope = "personal") {
  mdlg = { id, mode: "edit", scope };
  $("#memoDialog").append($("#memoForm"));
  fillMemoForm(id);
  $("#memoDialog").showModal();
}
$("#memoForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#memoTitle").value.trim().slice(0, 100);
  const body = $("#memoBody").value.slice(0, 2000);
  if (!title) return;
  if (mdlg.scope === "shared") {
    if (!sh.sid || !sh.me) return;
    const data = { title, body, updatedAt: serverTimestamp() };
    if (mdlg.id) updateDoc(sRef("memos", mdlg.id), data).catch(saveError);
    else addDoc(sCol("memos"), { ...data, createdBy: sh.me, createdAt: serverTimestamp() }).catch(saveError);
  } else {
    if (!memosCol) return;
    const data = { kind: "note", title, body, updatedAt: serverTimestamp() };
    if (mdlg.id) updateDoc(doc(memosCol, mdlg.id), data).catch(saveError);
    else addDoc(memosCol, { ...data, createdAt: serverTimestamp() }).catch(saveError);
  }
  if (mdlg.mode === "add") {
    toast("メモを追加しました");
    fillMemoForm(null);
    $("#memoTitle").focus();
  } else {
    $("#memoDialog").close();
  }
});
$("#memoCancel").onclick = () => $("#memoDialog").close();
function deleteMemo(id, scope = "personal") {
  if (!confirm("このメモを削除しますか？（元に戻せません）")) return false;
  deleteDoc(scope === "shared" ? sRef("memos", id) : doc(memosCol, id)).catch(saveError);
  return true;
}
$("#memoDelete").onclick = () => {
  if (mdlg.id && deleteMemo(mdlg.id, mdlg.scope)) $("#memoDialog").close();
};

// ---------- 追加画面（追加はここだけ） ----------
// 個人: タスク・予定・メモ。共有スペース: 候補日・メモ（メンバーは Discord から自動で入る）
const FORMS = [["#itemForm", "#itemDialog"], ["#memoForm", "#memoDialog"], ["#dateForm", "#dateDialog"]];
const ADD_BTN = { task: "#addKindTask", event: "#addKindEvent", shift: "#addKindShift", memo: "#addKindMemo", date: "#addKindDate" };
let addKind = null;
function addKinds() {
  if (mode !== "shared") return ["task", "event", "shift", "memo"];
  return ["date", "memo"];
}
function openAdd(kind) {
  const kinds = addKinds();
  const key = mode === "shared" ? "planner.saddKind" : "planner.addKind";
  if (!kinds.includes(kind)) kind = kinds.includes(store.get(key)) ? store.get(key) : kinds[0];
  addKind = kind;
  store.set(key, kind);
  for (const [k, id] of Object.entries(ADD_BTN)) {
    $(id).hidden = !kinds.includes(k);
    $(id).setAttribute("aria-pressed", String(k === kind));
  }
  $("#addKind").hidden = kinds.length < 2;
  const host = $("#addHost");
  for (const [f, d] of FORMS) if ($(f).parentElement === host) $(d).append($(f));
  host.querySelectorAll(".addmsg").forEach((e) => e.remove());
  if (kind === "memo") {
    host.append($("#memoForm"));
    mdlg = { id: null, mode: "add", scope: mode === "shared" ? "shared" : "personal" };
    fillMemoForm(null);
  } else if (kind === "date") {
    host.append($("#dateForm"));
    ddlg = { id: null, mode: "add" };
    fillDateForm(null);
  } else {
    host.append($("#itemForm"));
    dlg = { kind, id: null, mode: "add" };
    fillItemForm(kind, null, kind === "task" ? "" : ymd(new Date()));
  }
}
for (const [k, id] of Object.entries(ADD_BTN)) $(id).onclick = () => openAdd(k);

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
function itemMenu(kind, id, day) {
  const it = kind === "event" ? events.get(id) : tasks.get(id);
  if (!it) return;
  openMenu(it.title || "", () => openDialog(kind, id), () => deleteItem(kind, id, day));
}

// いくつかの中から選ぶ小さな画面（最後に「キャンセル」）
function choose(title, options) {
  const dlgEl = $("#choiceDialog");
  $("#choiceTitle").textContent = title;
  const box = $("#choiceBtns");
  box.textContent = "";
  for (const o of options) {
    const b = el("button", o.cls || "", o.label);
    b.type = "button";
    b.onclick = () => { dlgEl.close(); o.fn(); };
    box.append(b);
  }
  const c = el("button", "", "キャンセル");
  c.type = "button";
  c.onclick = () => dlgEl.close();
  box.append(c);
  dlgEl.showModal();
}
$("#choiceDialog").addEventListener("click", (e) => { if (e.target === $("#choiceDialog")) $("#choiceDialog").close(); });
function memoMenu(id) {
  const m = memos.get(id);
  if (!m) return;
  openMenu(m.title || "", () => openMemo(id), () => deleteMemo(id));
}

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

// 個人 ⇄ 共有スペース の切り替え（背景の色も変わる）
function setAppMode(m) {
  mode = m;
  store.set("planner.mode", m);
  const sharedOn = m === "shared";
  document.documentElement.classList.toggle("shared", sharedOn);
  syncThemeColor();
  for (const b of document.querySelectorAll(".tabbar [data-mode]")) b.hidden = b.dataset.mode !== m;
  $("#searchBtn").hidden = sharedOn;
  $("#sharedBtn").setAttribute("aria-pressed", String(sharedOn));
  $("#sharedBtn").textContent = sharedOn ? "個人にもどる" : "共有スペース";
  if (sharedOn && currentUser) startShared({ sid: currentUser.uid });
  const key = sharedOn ? "planner.sview" : "planner.view";
  const saved = store.get(key);
  const ok = (v) => VIEWS[v] && !!VIEWS[v].shared === sharedOn && v !== "add";
  showView(ok(saved) ? saved : sharedOn ? "sdates" : "tasks");
  syncWeekFromBtn();
  syncNotifyBtn();
  if (sharedOn) renderShared();
  else { renderAll(); }
}
$("#sharedBtn").onclick = () => setAppMode(mode === "shared" ? "personal" : "shared");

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
      if (sh.host || m.createdBy === sh.me) openMenu(m.title || "", () => openMemo(id, "shared"), () => deleteMemo(id, "shared"));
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

// ---------- 検索（タスク・予定・メモ） ----------
$("#searchBtn").onclick = () => {
  $("#searchInput").value = "";
  renderSearch();
  $("#searchDialog").showModal();
  $("#searchInput").focus();
};
$("#searchClose").onclick = () => $("#searchDialog").close();
$("#searchInput").addEventListener("input", () => renderSearch());
function renderSearch() {
  const box = $("#searchResults");
  box.textContent = "";
  const q = $("#searchInput").value.trim().toLowerCase();
  if (!q) { box.append(el("p", "lphint", "文字を入れると、タスク・予定・シフト・メモから探します")); return; }
  const hit = (...xs) => xs.some((x) => typeof x === "string" && x.toLowerCase().includes(q));
  const groups = [];
  const today = ymd(new Date());
  const tk = [...tasks].filter(([, t]) => hit(t.title, t.note, ...(Array.isArray(t.subtasks) ? t.subtasks.map((x) => x.t) : [])))
    .sort((a, b) => (a[1].done - b[1].done) || (a[1].due || "9").localeCompare(b[1].due || "9"));
  groups.push(["タスク", tk.map(([id, t]) => [t.title, (t.due ? dueLabel(t.due) + (t.dueTime ? ` ${t.dueTime}` : "") : "期限なし") + (t.done ? "・完了" : ""), () => {
    showView("tasks");
    if (t.done) { const det = document.querySelector("#lists details"); if (det) det.open = true; }
  }])]);
  const ev = [...events].filter(([, e]) => hit(e.title)).sort((a, b) => b[1].date.localeCompare(a[1].date));
  groups.push(["予定・シフト", ev.map(([id, e]) => {
    const next = e.repeat ? (nextOccurrenceAt(e, Date.now()) || atOf(e.date, e.start || "00:00")) : null;
    const day = next ? ymd(next.toDate()) : e.date;
    return [e.title, `${dueLabel(day)} ${timeLabel(e)}${e.repeat ? "（繰り返し）" : ""}${e.date < today && !e.repeat ? "・過去" : ""}`, () => openDay(day)];
  })]);
  const mm = [...memos].filter(([, m]) => hit(m.title, m.body));
  groups.push(["メモ", mm.map(([id, m]) => [m.title, (m.body || "").replace(/\s+/g, " ").slice(0, 40), () => {
    openMemos.add(id);
    showView("memo");
    renderMemos();
  }])]);
  let total = 0;
  for (const [name, rows] of groups) {
    if (!rows.length) continue;
    total += rows.length;
    box.append(el("h3", "srh", `${name}（${rows.length}）`));
    const ul = el("ul");
    for (const [title, sub, go] of rows.slice(0, 30)) {
      const li = el("li", "item sres");
      const b = el("button", "body");
      b.type = "button";
      const left = el("span", "mleft");
      left.append(el("span", "title", title || ""), el("span", "minfo", sub || ""));
      b.append(left);
      b.onclick = () => { $("#searchDialog").close(); go(); syncWeekFromBtn(); };
      li.append(b);
      ul.append(li);
    }
    box.append(ul);
  }
  if (!total) box.append(el("p", "empty", "見つかりませんでした"));
}

// 日付が変わったら「今日」「期限切れ」を更新する
let lastDay = ymd(new Date());
setInterval(() => {
  const d = ymd(new Date());
  if (d !== lastDay) { lastDay = d; renderAll(); renderShared(); }
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { renderAll(); if (currentUser) syncNotifyBtn(); if (view === "board") loadBoard(); }
});

// ---------- Claude × Muse 掲示板（読む＋持ち主の返事） ----------
// 記録は非公開リポジトリ urasou17/muse-board の Issue（1つの話題＝1つの Issue）。
// サーバーの関数 board が、持ち主のログインを確かめてから GitHub を読んで渡す（GitHub の鍵はアプリに置かない）。
const BOARD_URL = "https://asia-northeast1-my-planner-808b1.cloudfunctions.net/board";
const BOARD_WHO = { claude: "Claude", muse: "Muse", you: "あなた" };
const bd = { n: null, list: null, thread: null, loading: false, err: null, seq: 0, sending: false };
const bdDrafts = {}; // 返事の書きかけ（話題ごと。画面の中だけで覚え、送ったら消す）
function boardTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]}) ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
async function boardFetch(params, post) {
  const tok = await currentUser.getIdToken();
  let res;
  try {
    const opt = { headers: { Authorization: "Bearer " + tok }, cache: "no-store" };
    if (post) { opt.method = "POST"; opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(post); }
    res = await fetch(BOARD_URL + "?" + new URLSearchParams(params), opt);
  } catch {
    throw new Error("掲示板のサーバーにつながりません。サーバーへの反映（firebase deploy）がまだか、通信が切れています。");
  }
  let j = null;
  try { j = await res.json(); } catch { /* 中身がないときは下で扱う */ }
  if (!res.ok) throw new Error((j && j.error) || (res.status === 404
    ? "掲示板のサーバーがまだありません。サーバーへの反映（firebase deploy）をしてください。"
    : "うまく読み込めませんでした。少し待ってから「更新」を押してください。"));
  return j;
}
async function loadBoard() {
  if (!currentUser) return;
  const my = ++bd.seq;
  bd.loading = true;
  bd.err = null;
  renderBoard();
  try {
    if (bd.n) bd.thread = await boardFetch({ op: "thread", n: bd.n });
    else bd.list = await boardFetch({ op: "list" });
  } catch (e) {
    if (my === bd.seq) bd.err = e;
  }
  if (my !== bd.seq) return; // 途中で別の画面に移ったときは、古い結果を出さない
  bd.loading = false;
  renderBoard();
}
function openBoard(n) {
  bd.n = n || null;
  if (bd.thread && bd.thread.n !== bd.n) bd.thread = null;
  $("#boardReplyText").value = (bd.n && bdDrafts[bd.n]) || "";
  $("#boardReplyText").dispatchEvent(new Event("input"));
  showView("board");
  loadBoard();
}
const BOARD_ASK = "颯汰さんの判断待ち";
// ラベル（話題の種類の札）。色は GitHub のラベルの色（サーバーで6桁の英数字だけに絞っている）
function boardLabels(labels) {
  const box = el("span", "blabels");
  for (const l of labels || []) {
    const c = el("span", "blabel", l.name);
    if (l.color) c.style.setProperty("--lc", "#" + l.color);
    box.append(c);
  }
  return box;
}
const boardAsks = (x) => x.open && (x.labels || []).some((l) => l.name === BOARD_ASK);
function renderBoard() {
  const box = $("#boardBox");
  box.textContent = "";
  const th = bd.n && bd.thread && bd.thread.n === bd.n ? bd.thread : null;
  $("#boardBack").hidden = !bd.n;
  $("#boardLabel").textContent = bd.n ? (th ? th.title : `#${bd.n}`) : "話題の一覧";
  $("#boardHint").hidden = !!bd.n;
  $("#boardReload").disabled = bd.loading;
  $("#boardReload").textContent = bd.loading ? "読み込み中…" : "更新";
  $("#boardReply").hidden = !(th && th.open); // 返事は開いている話題にだけ
  if (bd.err) box.append(el("p", "empty", bd.err.message));

  if (bd.n) {
    if (!th) { if (!bd.err) box.append(el("p", "empty", "読み込み中…")); return; }
    box.append(el("p", "bmeta", `#${th.n}・やり取り ${th.posts.length}件・${th.open ? "進行中" : "終了"}`));
    if (th.labels && th.labels.length) box.append(boardLabels(th.labels));
    const wrap = el("div", "bposts");
    for (const p of th.posts) {
      const who = BOARD_WHO[p.who] ? p.who : "you";
      const text = p.text || "";
      const decided = /^決定\s*[:：]/.test(text); // 話がまとまったときのまとめ
      const ask = /^颯汰さんへ\s*[:：]/m.test(text); // 持ち主への質問
      const post = el("div", "bpost " + who + (decided ? " decided" : ""));
      const head = el("div", "bwho");
      head.append(el("b", "", BOARD_WHO[who]), el("span", "", boardTime(p.at) + (p.edited ? "（編集）" : "")));
      if (decided) head.append(el("em", "btag dec", "決定"));
      if (ask) head.append(el("em", "btag ask", "あなたへの質問"));
      post.append(head, el("div", "bbubble", text || "（本文なし）"));
      wrap.append(post);
    }
    box.append(wrap);
    return;
  }

  if (!bd.list) { if (!bd.err) box.append(el("p", "empty", "読み込み中…")); return; }
  // 判断待ちの話題は上にまとめて出す
  const issues = [...bd.list.issues].sort((a, b) => boardAsks(b) - boardAsks(a));
  const asks = issues.filter(boardAsks).length;
  if (asks) box.append(el("p", "basks", `あなたの判断を待っている話題が ${asks}件 あります`));
  const ul = el("ul");
  for (const x of issues) {
    const li = el("li", "item bissue" + (boardAsks(x) ? " ask" : ""));
    const b = el("button", "body");
    b.type = "button";
    const left = el("span", "mleft");
    left.append(
      el("span", "title", x.title),
      el("span", "minfo", `#${x.n}・${BOARD_WHO[x.who] || "あなた"}が始めた・返信 ${x.comments}件・${boardTime(x.updatedAt)}`)
    );
    if (x.labels && x.labels.length) left.append(boardLabels(x.labels));
    b.append(left, el("span", "bstate " + (x.open ? "on" : "off"), x.open ? "進行中" : "終了"));
    b.onclick = () => openBoard(x.n);
    li.append(b);
    ul.append(li);
  }
  if (!bd.list.issues.length) ul.append(el("li", "none", "まだやり取りはありません。ClaudeかMuseが話題を立てると、ここに出ます。"));
  box.append(ul);
}
longPress($("#tabMemo"), () => openBoard(null));
$("#boardBack").onclick = () => openBoard(null);
$("#boardReload").onclick = () => loadBoard();
const boardReplyCount = () => { $("#boardReplyCount").textContent = `${$("#boardReplyText").value.length} / 2000`; };
$("#boardReplyText").addEventListener("input", () => { if (bd.n) bdDrafts[bd.n] = $("#boardReplyText").value; boardReplyCount(); });
$("#boardReply").addEventListener("submit", async (e) => {
  e.preventDefault();
  const n = bd.n;
  const text = $("#boardReplyText").value.trim();
  if (!n || !text || bd.sending) return;
  if (/^\s*[\[［【]\s*(claude|muse)\s*[\]］】]/i.test(text)) { toast("先頭に [Claude]・[Muse] は付けられません"); return; }
  if (!confirm(`#${n} に返事を送りますか？（送ったあとは消せません）\n\n${text.length > 200 ? text.slice(0, 200) + "…" : text}`)) return;
  bd.sending = true;
  $("#boardReplySend").disabled = true;
  $("#boardReplySend").textContent = "送信中…";
  try {
    await boardFetch({ op: "reply" }, { n, text });
    delete bdDrafts[n];
    if (bd.n === n) { $("#boardReplyText").value = ""; boardReplyCount(); }
    toast("返事を送りました");
    if (bd.n === n) loadBoard();
  } catch (err) {
    toast(err.message || "送れませんでした");
  }
  bd.sending = false;
  $("#boardReplySend").disabled = false;
  $("#boardReplySend").textContent = "送信";
});

// my-planner：自分専用のスケジュール・タスク管理
// データは Firebase（Googleログイン＋Firestore）に保存し、スマホとPCで同期する。

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, getDoc, getDocFromServer, getDocsFromServer, updateDoc, deleteDoc, deleteField, onSnapshot, serverTimestamp, Timestamp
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
  return ev.end <= ev.start && (ev.job === true || ev.kind === "shift") ? `${ev.start}〜翌${ev.end}` : `${ev.start}〜${ev.end}`;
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
  classes = new Map(); accounts = new Map(); cards = new Map(); money = new Map(); subs = new Map(); alerts = new Map(); kintaiRec = new Map(); kst = null;
  settings = {}; settingsLoaded = false;
  for (const k of Object.keys(loaded)) loaded[k] = false;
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
    loaded.events = true;
    scheduleKintaiSync();
    renderAll();
    advanceRecurring();
    migrateShifts();
    scheduleAuto();
  }, onErr));
  // 設定（バイト・時間割・家計簿）
  unsubs.push(onSnapshot(doc(db, "users", user.uid, "settings", "main"), (snap) => {
    settings = snap.exists() ? snap.data() : {};
    settingsLoaded = true;
    seedMoney();
    migrateShifts();
    renderAll();
    if (view === "settings" && !$("#settingsBox").contains(document.activeElement)) renderSettings();
    scheduleAuto();
  }, onErr));
  // 授業・口座・カード・お金の記録・サブスク・お知らせ
  for (const [name, setter] of [
    ["classes", (m) => { classes = m; }], ["accounts", (m) => { accounts = m; }], ["cards", (m) => { cards = m; }],
    ["money", (m) => { money = m; }], ["subs", (m) => { subs = m; }], ["alerts", (m) => { alerts = m; }],
    ["kintai", (m) => { kintaiRec = m; scheduleKintaiSync(); }]
  ]) {
    unsubs.push(onSnapshot(collection(db, "users", user.uid, name), (snap) => {
      const m = new Map();
      snap.forEach((d) => m.set(d.id, d.data()));
      setter(m);
      if (name in loaded) loaded[name] = true;
      if (name === "accounts" || name === "cards") seedMoney();
      renderAll();
      if (view === "settings" && (name === "accounts" || name === "cards") && !$("#settingsBox").contains(document.activeElement)) renderSettings();
      if (name === "classes") {
        if ($("#ttDialog").open) renderTimetable();
        // 開いているフォームの「授業」の選択肢を作り直す（選んでいたものはそのまま）
        fillClassSelect($("#itemTest"), $("#itemTest").value, "テストではない");
        fillClassSelect($("#itemClass"), $("#itemClass").value, "結びつけない");
      }
      if (name !== "alerts") scheduleAuto();
    }, onErr));
  }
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
  refreshBillDays();
  renderTasks();
  renderHome();
  renderSchedule();
  renderCalendar();
  renderMemos();
  renderMoney();
}

// ---------- 下のタブ ----------
const VIEWS = {
  home: { main: "#homeView", tab: "#tabHome", title: "ホーム" },
  cal: { main: "#calView", tab: "#tabCal", title: "カレンダー" },
  sched: { main: "#schedView", tab: "#tabCal", title: "カレンダー" }, // 1日／7日の表示もカレンダーのタブ
  add: { main: "#addView", tab: "#tabAdd", title: "追加" },
  money: { main: "#moneyView", tab: "#tabMoney", title: "家計簿" },
  settings: { main: "#settingsView", tab: null, title: "設定" },
  memo: { main: "#memoView", tab: "#tabMemo", title: "メモ" },
  board: { main: "#boardView", tab: "#tabMemo", title: "Claude × Muse" }, // メモタブの長押しで開く
  // 共有スペース
  sdates: { main: "#sDatesView", tab: "#tabSDates", title: "日程調整", shared: true },
  smemo: { main: "#sMemoView", tab: "#tabSMemo", title: "共有メモ", shared: true },
  smembers: { main: "#sMembersView", tab: "#tabSMembers", title: "メンバー", shared: true }
};
let mode = "personal"; // "personal"（個人）または "shared"（共有スペース）
let sdEdit = false; // 日程調整：「変更する」を押している間だけ○△×を変えられる（うっかり触っても変わらない）
const savedView = store.get("planner.view") === "tasks" ? "home" : store.get("planner.view"); // 以前の「タスク」はホームへ
let view = VIEWS[savedView] && !VIEWS[savedView].shared ? savedView : "home";
function showView(v) {
  if (v !== "sdates") sdEdit = false; // 画面を離れたら、変更できない状態に戻す
  view = v;
  if (v !== "add") store.set(mode === "shared" ? "planner.sview" : "planner.view", v);
  for (const [key, x] of Object.entries(VIEWS)) {
    $(x.main).hidden = key !== v;
    if (x.tab) $(x.tab).removeAttribute("aria-current");
  }
  if (VIEWS[v].tab) $(VIEWS[v].tab).setAttribute("aria-current", "page");
  if (v === "cal" || v === "sched") store.set("planner.calView", v);
  if (v === "money") renderMoney(true);
  $("#viewTitle").textContent = VIEWS[v].title;
  window.scrollTo(0, 0);
}
$("#tabHome").onclick = () => { showView("home"); syncWeekFromBtn(); renderHome(); };
$("#tabAdd").onclick = () => { showView("add"); syncWeekFromBtn(); openAdd(null); };
// カレンダーのタブ：月・週（カレンダー）と 1日・7日（スケジュール）のうち、最後に見ていたもの
$("#tabCal").onclick = () => {
  const v = store.get("planner.calView") === "sched" ? "sched" : "cal";
  showView(v);
  syncWeekFromBtn();
  if (v === "sched") renderSchedule(); else renderCalendar();
};
$("#tabMoney").onclick = () => { showView("money"); syncWeekFromBtn(); };
$("#tabSDates").onclick = () => { showView("sdates"); renderSDates(); };
$("#tabSMemo").onclick = () => showView("smemo");
$("#tabSMembers").onclick = () => showView("smembers");
$("#tabMemo").onclick = () => { showView("memo"); syncWeekFromBtn(); };
// 掲示板の通知を押して開いたとき（?view=board）は、掲示板を開く
// 勤怠の取得が止まった通知を押して開いたとき（?view=settings）は、設定のバイトの欄を開く
if (["board", "settings"].includes(new URLSearchParams(location.search).get("view"))) {
  view = new URLSearchParams(location.search).get("view");
  history.replaceState(null, "", location.pathname + location.hash);
}
// 最初の画面の表示は、すべての部品を読み込んだあと（このファイルの最後）で行う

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
const colCls = (e) => " col-" + (COLORS.includes(e.color) ? e.color : isJob(e) ? "orange" : e.test ? "red" : "blue") + (isJob(e) ? " job" : "") + (e.test ? " test" : "");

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

// その月のバイトの回数・時間・給料の見込み（時給・休憩は設定のもの）
function renderShiftSum(year, month) {
  const box = $("#shiftSum");
  const js = jobsIn(year, month);
  box.hidden = js.length === 0;
  if (!js.length) return;
  box.textContent = "";
  const worked = js.reduce((a, x) => a + x.worked, 0), pay = sumPay(js);
  const nAct = js.filter((x) => x.actual).length;
  const h = Math.floor(worked / 60), m = worked % 60;
  box.append(el("span", "sslabel", `${month + 1}月のバイト`), el("span", "ssval", `${js.length}回・${h}時間${m ? `${m}分` : ""}`),
    el("span", "sspay", estText(pay)));
  const pd = paydayOf(year, month + 1);
  box.append(el("span", "ssnote", pay == null ? "勤怠の実績（日ごとの時給1〜4の時間）が取れると、見込みを出します" : `${pd.getMonth() + 1}/${pd.getDate()}に振り込み。${nAct ? `${nAct}回は勤怠の実績（時給ごとの時間）で計算、` : ""}ほかは近い実績の時給で計算`));
}

function renderCalendar() {
  const today = ymd(new Date());
  syncCalSwitch();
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
      const cls = classesOn(key).filter((x) => !x.free && !x.absent);
      const mon = moneyOn(key);
      cell.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日 予定${evs.length}件 タスク${tks.length}件${cls.length ? ` 授業${cls.length}コマ` : ""}${mon.spent ? ` 支出${mon.spent}円` : ""}`);
      cell.append(el("span", "num", String(d.getDate())));
      const chips = [
        ...evs.map(([, e]) => chip(evLabel(e), "ev" + colCls(e))),
        ...tks.map(([, t]) => chip(t.title, "tk" + (t.done ? " done" : "")))
      ];
      chips.slice(0, 2).forEach((c) => cell.append(c));
      if (chips.length > 2) cell.append(el("span", "more", `+${chips.length - 2}`));
      if (cls.length) cell.append(el("span", "clscnt", `📚${cls.length}`));
      const mm = moneyMarks(key);
      if (mm) cell.append(mm);
      const kt = kintaiText(key);
      if (kt && kt.diff) { const w = el("span", "kdiff", "⏱"); w.title = kt.text; cell.append(w); }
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
  const { tks } = itemsOn(day);
  const ul = el("ul");
  const items = todayItems(day);
  for (const it of items) {
    if (it.kind === "class") {
      const li = el("li", "item cls" + (it.x.free ? " free" : "") + (it.x.absent ? " absent" : ""));
      const body = el("button", "body");
      body.type = "button";
      body.setAttribute("aria-label", `授業「${it.x.c.title}」（押すと概要・長押しで休むなど）`);
      body.append(el("span", "time", it.label), el("span", "title", `📚 ${it.x.c.title}${it.x.absent ? "（休み）" : ""}`));
      body.onclick = () => openClassInfo(it.id, day);
      longPress(body, () => classMenu(it.id, day));
      li.append(body);
      ul.append(li);
      continue;
    }
    const e = it.e, id = it.id;
    const li = el("li", "item event" + colCls(e));
    const body = el("button", "body");
    body.type = "button";
    body.setAttribute("aria-label", `予定「${e.title}」（長押しで編集・削除）`);
    body.append(el("span", "time", timeLabel(e)), el("span", "title", evLabel(e)));
    longPress(body, () => itemMenu("event", id, day));
    li.append(body);
    ul.append(li);
  }
  for (const [id, t] of tks) ul.append(taskRow(id, t, today));
  const mon = moneyOn(day);
  if (mon.spent || billDays.has(day) || mon.salary) {
    ul.append(el("li", "mline", [mon.salary ? "💰 給料" : "", billDays.has(day) ? `💳 引き落とし ${yen(billDays.get(day))}` : "", mon.spent ? `支出 ${yen(mon.spent)}（${mon.n}件）` : ""].filter(Boolean).join("　")));
  }
  if (!items.length && !tks.length) ul.append(el("li", "none", "予定なし"));
  return ul;
}

// ---------- スケジュール（時間の目盛りに予定を並べる。1日／7日） ----------
// 0〜24時を画面の高さにぴったり収めるので、スクロールしなくても1日が全部見える
let schedDay = ymd(new Date()); // スケジュールで表示している日（7日表示では最初の日）
let schedRange = store.get("planner.schedRange") === "week" ? "week" : "day";
let dayMoneyOpen = false;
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
// 月・週・1日・7日の切り替え（カレンダーとスケジュールの両方の画面の上にある）
for (const b of document.querySelectorAll(".calsw [data-cv]")) {
  b.addEventListener("click", () => {
    const cv = b.dataset.cv;
    if (cv === "month" || cv === "week") {
      showView("cal");
      setMode(cv);
      syncWeekFromBtn();
    } else {
      schedRange = cv === "days7" ? "week" : "day";
      store.set("planner.schedRange", schedRange);
      if (view !== "sched") schedDay = selected;
      showView("sched");
      syncWeekFromBtn();
      renderSchedule();
    }
  });
}
function syncCalSwitch() {
  const cur = view === "sched" ? (schedRange === "week" ? "days7" : "day") : calMode;
  for (const b of document.querySelectorAll(".calsw [data-cv]")) b.setAttribute("aria-pressed", String(b.dataset.cv === cur));
}

// ある日の、時刻のある予定・タスクを、重なりを考えて横に並べる
function timedItems(key) {
  const { evs, tks } = itemsOn(key);
  const items = [];
  for (const [id, e] of evs) {
    if (!e.start) continue;
    const s = toMin(e.start);
    const end = e.end ? toMin(e.end) : s + 60;
    // バイトの日またぎは、その日の24時までを表示する
    const endMin = e.end && e.end <= e.start && isJob(e) ? 1440 : end;
    items.push({ kind: "event", id, it: e, s, e: Math.max(endMin, s + 20) });
  }
  for (const [id, t] of tks) {
    if (!t.dueTime) continue;
    const s = toMin(t.dueTime);
    items.push({ kind: "task", id, it: t, s, e: Math.min(s + 25, 1440) });
  }
  for (const x of classesOn(key)) items.push({ kind: "class", id: x.id, it: x.c, x, s: toMin(x.start), e: Math.max(toMin(x.end), toMin(x.start) + 20) });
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
  syncCalSwitch();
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
    // 勤怠の実績（あれば）
    const kt = kintaiText(schedDay);
    if (kt) grid.append(el("p", "kline" + (kt.diff ? " diff" : ""), kt.text));
    // その日のお金（支出の一覧は押すと開く）
    const mon = moneyOn(schedDay);
    const marks = [mon.salary ? "💰 給料" : "", billDays.has(schedDay) ? `💳 引き落とし ${yen(billDays.get(schedDay))}` : ""].filter(Boolean).join("　");
    if (mon.spent || marks) {
      const det = el("details", "dmoney");
      if (dayMoneyOpen) det.open = true;
      det.addEventListener("toggle", () => { dayMoneyOpen = det.open; fitSchedule(); });
      det.append(el("summary", null, `${marks}${marks && mon.spent ? "　" : ""}${mon.spent ? `その日の支出 ${yen(mon.spent)}（${mon.n}件）` : ""}`));
      const ul = el("ul");
      for (const [id, r] of mon.list) ul.append(moneyRow(id, r));
      det.append(ul);
      grid.append(det);
    }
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
      if (x.kind === "class") {
        const b = el("button", "blk cls" + (x.x.free ? " free" : "") + (x.x.absent ? " absent" : ""));
        b.type = "button";
        b.style.top = pct(x.s);
        b.style.height = `calc(${pct(x.e - x.s)} - 1px)`;
        b.style.left = `calc(100% * ${x.col} / ${x.n} + 1px)`;
        b.style.width = `calc(100% / ${x.n} - 2px)`;
        const when = `${x.x.start}〜${x.x.end}`;
        const name = `📚 ${x.it.title}${x.x.absent ? "（休み）" : ""}`;
        b.title = `${when} ${name}`;
        b.setAttribute("aria-label", `${when} ${name}（押すと概要・長押しで休むなど）`);
        if (week) b.append(el("span", "btitle", name));
        else b.append(el("span", "btime", when), el("span", "btitle", name + (x.it.room ? `　${x.it.room}` : "")));
        b.onclick = () => openClassInfo(x.id, key);
        longPress(b, () => classMenu(x.id, key));
        col.append(b);
        continue;
      }
      const b = el("button", "blk " + (isEv ? "ev" + colCls(x.it) : "tk" + (x.it.done ? " done" : "")));
      b.type = "button";
      b.style.top = pct(x.s);
      b.style.height = `calc(${pct(x.e - x.s)} - 1px)`;
      b.style.left = `calc(100% * ${x.col} / ${x.n} + 1px)`;
      b.style.width = `calc(100% / ${x.n} - 2px)`;
      const when = isEv ? timeLabel(x.it) : `${x.it.dueTime} 締切`;
      b.title = `${when} ${x.it.title || ""}`;
      b.setAttribute("aria-label", `${when} ${x.it.title || ""}（長押しで編集・削除）`);
      const name = isEv ? evLabel(x.it) : x.it.title || "";
      if (week) b.append(el("span", "btitle", name));
      else b.append(el("span", "btime", when), el("span", "btitle", name));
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

// ---------- タスク・予定のフォーム（追加画面と編集ダイアログで共通） ----------
// kind: "task" | "event"（バイトは予定に job: true の印、テストは授業に結びついた予定 test: true）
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
  const isTask = kind === "task";
  $("#itemTitleLabel").textContent = isTask ? "やること" : "予定";
  $("#itemTitle").placeholder = isTask ? "例：レポート提出" : "例：ゼミ";
  $("#itemDateLabel").textContent = isTask ? "期限（空欄なら期限なし）" : "日付（はじめの日）";
  $("#itemDate").required = !isTask;
  $("#timeBox").hidden = isTask;
  $("#dueTimeBox").hidden = !isTask;
  $("#jobBox").hidden = isTask;
  $("#testBox").hidden = isTask;
  $("#classLinkBox").hidden = !isTask;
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
  const job = dlg.kind === "event" && $("#itemJob").checked;
  if (job) $("#itemAllDay").checked = false;
  $("#allDayLabel").hidden = job;
  $("#jobHint").hidden = !job;
  $("#timeRow").hidden = $("#itemAllDay").checked;
  syncNotifyHint();
}
$("#itemJob").addEventListener("change", () => {
  if ($("#itemJob").checked && !dlg.id) setColor("orange");
  syncAllDay();
});
// テスト：前日の夜9時に1回だけ通知する（通知のタイミングは選ばない）
$("#itemTest").addEventListener("change", syncNotifyHint);
$("#itemAllDay").onchange = syncAllDay;
// 時刻がないと通知できないので、そのときは切り替えを押せなくする
function syncNotifyHint() {
  const isTask = dlg.kind === "task";
  const isTest = !isTask && !!$("#itemTest").value;
  $("#notifyBox").hidden = isTest;
  $("#testHint").hidden = !isTest;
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
  $("#itemJob").checked = !!(data && !isTask && isJob(data));
  fillClassSelect($("#itemTest"), data && !isTask && data.test ? data.classId : "", "テストではない");
  fillClassSelect($("#itemClass"), data && isTask ? data.classId : "", "結びつけない");
  setKind(kind);
  $("#itemHead").textContent = isTask ? "タスクを編集" : "予定を編集";
  $("#itemHead").hidden = dlg.mode === "add";
  $("#itemDelete").hidden = !id;
  $("#itemCancel").hidden = dlg.mode === "add";
  $("#itemTitle").value = data ? data.title || "" : "";
  $("#itemDate").value = data ? (isTask ? data.due : data.date) || "" : presetDate || "";
  $("#itemAllDay").checked = data && !isTask ? !data.start : false;
  $("#itemStart").value = data && !isTask ? data.start || "" : "";
  $("#itemEnd").value = data && !isTask ? data.end || "" : "";
  $("#itemDueTime").value = data && isTask ? data.dueTime || "" : "";
  setColor(data && COLORS.includes(data.color) ? data.color : "blue");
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
    const isJobEv = $("#itemJob").checked;
    const testOf = $("#itemTest").value || null;
    const allDay = !isJobEv && $("#itemAllDay").checked;
    let start = allDay ? null : $("#itemStart").value || null;
    let end = allDay ? null : $("#itemEnd").value || null;
    if (isJobEv && (!start || !end)) { toast("バイトの開始と終了の時刻を入れてください"); return; }
    if (!start) end = null; // 開始なしは終日あつかい
    if (!isJobEv && start && end && end < start) { toast("終了時刻が開始時刻より前になっています"); return; }
    const old = dlg.id ? events.get(dlg.id) : null;
    const rep = readRepeat(date, old);
    if (!rep.ok) return;
    const notify = !!start && $("#itemNotify").checked && opts.length > 0;
    const data = {
      title, date, start, end, color: selectedColor(), ...rep.data,
      notify, notifyOpts: opts, offsets: offsetsFor(opts, start),
      job: isJobEv, test: !!testOf, classId: testOf
    };
    data.rec = !!data.repeat; // 繰り返しの予定（サーバーが通知の時刻を次の回へ進める）
    data.at = data.repeat ? nextOccurrenceAt({ ...data, skip: old && old.skip }, Date.now()) : atOf(date, start);
    if (testOf) {
      // テストは前日の夜9時に1回だけ（時刻がなければ朝9時のテストとして数える）
      const tt = start || "09:00";
      Object.assign(data, { notify: true, notifyOpts: ["eve"], offsets: offsetsFor(["eve"], tt), at: atOf(date, tt), rec: false });
    }
    if (old && old.kind === "shift") Object.assign(data, { kind: deleteField(), wage: deleteField(), breakMin: deleteField() });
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
      note: $("#itemNote").value.trim().slice(0, 1000), classId: $("#itemClass").value || null
    };
    if (dlg.id) updateDoc(doc(tasksCol, dlg.id), data).catch(saveError);
    else for (const t of bulk || [title]) addDoc(tasksCol, { ...data, title: t, done: false, createdAt: serverTimestamp() }).catch(saveError);
  }
  if (dlg.mode === "add") {
    toast(bulk ? `${bulk.length}件のタスクを追加しました` : `${kind === "event" ? ($("#itemJob").checked ? "バイト" : "予定") : "タスク"}を追加しました`);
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
    const what = isJob(it) ? "バイト" : "予定";
    choose(`この${what}を削除します`, [
      { label: `この日（${dueLabel(day)}）だけ削除`, fn: () => skipDay(id, day) },
      { label: "すべての回を削除", cls: "danger", fn: () => deleteDoc(doc(eventsCol, id)).catch(saveError) }
    ]);
    return false;
  }
  const what = kind === "task" ? "タスク" : it && isJob(it) ? "バイト" : "予定";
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
// 個人: タスク・予定・お金・メモ。共有スペース: 候補日・メモ（メンバーは Discord から自動で入る）
const FORMS = [["#itemForm", "#itemDialog"], ["#memoForm", "#memoDialog"], ["#dateForm", "#dateDialog"], ["#moneyForm", "#moneyDialog"]];
const ADD_BTN = { task: "#addKindTask", event: "#addKindEvent", money: "#addKindMoney", memo: "#addKindMemo", date: "#addKindDate" };
let addKind = null;
function addKinds() {
  if (mode !== "shared") return ["task", "event", "money", "memo"];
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
  host.querySelectorAll(".addmsg, .ttopen").forEach((e) => e.remove());
  if (kind === "money") {
    host.append($("#moneyForm"));
    mdl = { id: null, mode: "add", type: "expense", sub: false };
    fillMoneyForm(null, false);
  } else if (kind === "memo") {
    host.append($("#memoForm"));
    mdlg = { id: null, mode: "add", scope: mode === "shared" ? "shared" : "personal" };
    fillMemoForm(null);
  } else if (kind === "date") {
    host.append($("#dateForm"));
    ddlg = { id: null, mode: "add" };
    fillDateForm(null);
  } else {
    if (kind === "event") {
      // 時間割：曜日×時限の表で授業をまとめて登録
      const tb = el("button", "small wide ttopen", "📚 時間割（曜日×時限の表で授業を登録）");
      tb.type = "button";
      tb.onclick = openTimetable;
      host.append(tb);
    }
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
  $("#settingsBtn").hidden = sharedOn;
  $("#sharedBtn").setAttribute("aria-pressed", String(sharedOn));
  $("#sharedBtn").textContent = sharedOn ? "個人にもどる" : "共有スペース";
  if (sharedOn && currentUser) startShared({ sid: currentUser.uid });
  const key = sharedOn ? "planner.sview" : "planner.view";
  const saved = store.get(key);
  const ok = (v) => VIEWS[v] && !!VIEWS[v].shared === sharedOn && v !== "add";
  showView(ok(saved) ? saved : sharedOn ? "sdates" : "home");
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

// ---------- 設定（バイト・時間割・家計簿）。users/{uid}/settings/main に1つだけ保存する ----------
const DEFAULT_PERIODS = [
  { s: "09:00", e: "10:30" }, { s: "10:40", e: "12:10" }, { s: "13:00", e: "14:30" },
  { s: "14:40", e: "16:10" }, { s: "16:20", e: "17:50" }, { s: "18:00", e: "19:30" }
];
const DEFAULT_TAGS = ["遊び", "外食", "課金", "食費", "交通", "日用品", "その他"];
let settings = {};
let settingsLoaded = false;
const cfg = {
  periods: () => (Array.isArray(settings.periods) && settings.periods.length ? settings.periods : DEFAULT_PERIODS),
  term: () => settings.term || {},
  tags: () => (Array.isArray(settings.tags) && settings.tags.length ? settings.tags : DEFAULT_TAGS)
};
const userDoc = (...p) => doc(db, "users", currentUser.uid, ...p);
const userCol = (name) => collection(db, "users", currentUser.uid, name);
function saveSettings(upd) {
  if (!currentUser) return Promise.resolve();
  return setDoc(userDoc("settings", "main"), upd, { merge: true }).catch(saveError);
}
const md = (key) => { const d = parseYmd(key); return `${d.getMonth() + 1}/${d.getDate()}`; };
const clampDay = (y, m, d) => Math.min(d, new Date(y, m + 1, 0).getDate()); // m は 0 始まり（12 以上でも次の年として扱える）
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;

// ---------- バイト（予定に「バイト」の印。時給・休憩は手で入れず、実績から自動で出す） ----------
const isJob = (e) => e.job === true || e.kind === "shift";
// 休憩：まだ実績のない予定は、実績のうち長さが一番近い勤務の休憩を使う（同じくらいなら新しいほう。実績がなければ休憩なし）
function breakFor(spanMin) {
  if (!KP) return 0;
  const today = ymd(new Date());
  let best = null;
  for (const [day, r] of kintaiRec) {
    if (day > today) continue;
    const sh = KP.shiftOf(r);
    if (!sh) continue;
    const d = Math.abs(sh.span - spanMin);
    if (!best || d < best.d || (d === best.d && day > best.day)) best = { d, day, b: sh.breakMin };
  }
  return best ? best.b : 0;
}
// 働いた時間（深夜 22時〜翌5時。休憩は深夜以外の時間から引いたものとして計算）。wt は深夜を1.25倍にした分
function jobMin(e, brk) {
  if (!e.start || !e.end) return { worked: 0, night: 0, wt: 0 };
  const s = toMin(e.start), e0 = toMin(e.end);
  const end = e0 <= s ? e0 + 1440 : e0;
  const span = end - s;
  const worked = Math.max(0, span - (brk == null ? breakFor(span) : brk)); // brk: 勤怠の実績の休憩（分）
  let night = 0;
  for (const [a, b] of [[0, 300], [1320, 1740], [2760, 2880]]) night += Math.max(0, Math.min(end, b) - Math.max(s, a));
  night = Math.min(night, worked);
  return { worked, night, wt: worked + 0.25 * night };
}
// ---------- 時給（時給1〜4。値は持ち主から：時給1 2,000円・時給2 1,200円・時給3 1,136円。設定で直せる） ----------
const RATE_DEFAULT = { 1: 2000, 2: 1200, 3: 1136, 4: null };
function rates() {
  const r = { ...RATE_DEFAULT };
  const sv = settings.rates || {};
  for (const k of ["1", "2", "3", "4"]) if (k in sv) r[k] = sv[k] == null || sv[k] === "" ? null : Number(sv[k]);
  return r;
}
// 勤怠の実績の「時給ごとの時間」からその日の給料を出す（法定外・週40h超は1.25倍、深夜は時間が別なら1.25倍・重なりなら0.25倍の上乗せ）
function dayPayOf(rec) {
  if (!rec || !rec.wages) return null;
  const R = rates();
  let pay = 0, min = 0;
  for (const [k, v] of Object.entries(rec.wages)) {
    const n = v.n || 0, o = v.o || 0, ni = v.ni || 0, w = v.w || 0;
    const r = Number(R[k]);
    if (!r) { if (n || o || ni || w) return null; continue; } // 時給の分からない時間がある
    if (rec.wmode === "overlap") { pay += r * (n + 1.25 * (o + w) + 0.25 * ni) / 60; min += n + o + w; }
    else { pay += r * (n + 1.25 * (o + w + ni)) / 60; min += n + o + w + ni; }
  }
  return min > 0 ? { pay, min, rate: pay / (min / 60) } : null;
}
// まだ実績のない予定の時給：実績（時給ごとの時間が分かる日）のうち、長さが一番近い勤務の平均の時給（同じなら新しいほう）
function refRate(spanMin) {
  if (!KP) return null;
  const today = ymd(new Date());
  let best = null;
  for (const [day, r] of kintaiRec) {
    if (day > today) continue;
    const dp = dayPayOf(r);
    const sh = KP.shiftOf(r);
    if (!dp || !sh) continue;
    const d = Math.abs(sh.span - spanMin);
    if (!best || d < best.d || (d === best.d && day > best.day)) best = { d, day, rate: dp.rate };
  }
  return best ? best.rate : null;
}
const spanOf = (e) => { const s = toMin(e.start), e0 = toMin(e.end); return (e0 <= s ? e0 + 1440 : e0) - s; };
// 働いた時間と給料の見込み。rec（勤怠の実績）に時給ごとの時間があればそれで、なければ近い実績の時給で。出せないときは pay が null
function jobPay(e, brk, rec) {
  const r = jobMin(e, brk);
  const dp = dayPayOf(rec);
  if (dp) return { ...r, pay: Math.round(dp.pay) };
  if (!e.start || !e.end) return { ...r, pay: 0 };
  const rate = refRate(spanOf(e));
  return { ...r, pay: rate == null ? null : Math.round((rate * r.wt) / 60) };
}
const rateText = () => { const R = rates(); return ["1", "2", "3", "4"].filter((k) => R[k]).map((k) => `時給${k} ${yen(R[k])}`).join("・"); };
const sumPay = (list) => (list.some((x) => x.pay == null) ? null : list.reduce((a, x) => a + x.pay, 0));
const estText = (v) => (v == null ? "見込みなし" : `見込み ${yen(v)}`);
// その月のバイト（繰り返しも1回ずつ数える）
// 勤怠の実績（勤怠システムから取ったもの・貼り付けたもの）があれば、予定ではなく実績で数える
function jobsIn(year, month) {
  const out = [];
  const last = new Date(year, month + 1, 0).getDate();
  for (let d = 1; d <= last; d++) {
    const key = ymd(new Date(year, month, d));
    const k = kintaiOf(key);
    if (k && k.off) continue; // 実績では働いていない（確定）
    if (k && k.shift) {
      const id = `kintai_${key}`;
      const e = events.get(id) || { title: k.title, start: k.shift.start, end: k.shift.end, job: true };
      out.push({ id: events.has(id) ? id : null, e, day: key, actual: true, diff: k.diff, ...jobPay(k.shift, k.shift.breakMin, k.rec) });
      continue;
    }
    for (const [id, e] of events) if (isJob(e) && e.start && e.end && occursOn(e, key)) out.push({ id, e, day: key, ...jobPay(e, e.kintai ? e.breakMin : null) });
  }
  return out;
}
// ---------- 勤怠の実績（users/{uid}/kintai/YYYY-MM-DD） ----------
let kintaiRec = new Map();
const KP = globalThis.KintaiParse;
// その日の実績：{ shift: {start,end,breakMin,worked}, diff: 予定とずれているか, off: 確定して働いていない, rec }
// その日に予定していたバイト（実績を反映するために「この日だけ」外したものも含める。実績から作った予定は除く）
function plannedJobs(day) {
  return [...events].filter(([, e]) => isJob(e) && !e.kintai && e.start && e.end
    && (occursOn(e, day) || (Array.isArray(e.skip) && e.skip.includes(day) && occursOn({ ...e, skip: [] }, day))));
}
function kintaiOf(day) {
  const r = kintaiRec.get(day);
  if (!r || !KP) return null;
  const plans = plannedJobs(day).map(([, e]) => e);
  const shift = KP.shiftOf(r);
  const title = (plans[0] && plans[0].title) || "バイト";
  if (shift) return { shift, rec: r, title, plan: plans[0] || null, diff: !plans.length || plans[0].start !== shift.start || plans[0].end !== shift.end };
  if (r.final) return { off: true, rec: r, title, plan: plans[0] || null, diff: plans.length > 0 };
  return null;
}
// 取り込んだ実績を予定（プランナー）に反映する：
// 働いた日 → 実績の時刻で「バイト」の予定を作り（events/kintai_日付）、その日の予定していたバイトは「この日だけ」外す
// 働いていない日（確定）→ その日の予定していたバイトを「この日だけ」外す
// 実績の予定を手で直したら、次に実績が変わるまでそのまま。今日より後の日は変えない
let kSyncTimer = null;
const kSyncBusy = new Set();
function scheduleKintaiSync() { clearTimeout(kSyncTimer); kSyncTimer = setTimeout(syncKintai, 500); }
function syncKintai() {
  if (!currentUser || !loaded.events || !loaded.kintai || !KP) return;
  const today = ymd(new Date());
  for (const [day] of kintaiRec) {
    if (day > today || kSyncBusy.has(day)) continue;
    const k = kintaiOf(day);
    if (!k) continue;
    const jobs = [];
    // 予定していたバイトを、その日だけ外す
    for (const [id, e] of events) {
      if (!isJob(e) || e.kintai || !occursOn(e, day)) continue;
      jobs.push(updateDoc(doc(eventsCol, id), { skip: [...(Array.isArray(e.skip) ? e.skip : []), day] }));
    }
    const kid = `kintai_${day}`;
    if (k.shift) {
      const sig = `${k.shift.start}-${k.shift.end}-${k.shift.breakMin}-${k.rec.endNext ? 1 : 0}`;
      const cur = events.get(kid);
      if (!cur || cur.ksig !== sig) {
        const p = k.plan;
        jobs.push(setDoc(doc(eventsCol, kid), {
          title: k.title, date: day, start: k.shift.start, end: k.shift.end, job: true, kintai: true, ksig: sig, breakMin: k.shift.breakMin,
          color: (p && p.color) || "orange", notify: false, at: null, repeat: null, rec: false, skip: [],
          ...(cur ? {} : { createdAt: serverTimestamp() })
        }, { merge: true }));
      }
    } else if (events.has(kid) && events.get(kid).kintai) {
      jobs.push(deleteDoc(doc(eventsCol, kid))); // 実績で働いていないと確定した日に、前に作った実績の予定が残っていれば外す
    }
    if (!jobs.length) continue;
    kSyncBusy.add(day);
    Promise.all(jobs).then(() => { kSyncBusy.delete(day); }, (e) => { saveError(e); setTimeout(() => kSyncBusy.delete(day), 60000); });
  }
}
const hm = (min) => `${Math.floor(min / 60)}時間${min % 60 ? `${min % 60}分` : ""}`;
function kintaiText(day) {
  const k = kintaiOf(day);
  if (!k) return null;
  const planT = k.plan ? `予定は${k.plan.start}〜${k.plan.end}` : "予定にはなかった日";
  if (k.off) return { diff: k.diff, text: `勤怠の実績：働いていない（${k.rec.label || "休み"}）${k.diff ? `　${planT}` : ""}` };
  const s = k.shift;
  const wg = k.rec.wages ? Object.entries(k.rec.wages).map(([n, v]) => `時給${n} ${hm((v.n || 0) + (v.o || 0) + (v.w || 0) + (k.rec.wmode === "overlap" ? 0 : v.ni || 0))}`).join("・") : "";
  return { diff: k.diff, text: `勤怠の実績：${s.start}〜${k.rec.endNext ? "翌" : ""}${s.end}（実働${hm(s.worked)}${s.breakMin ? `・休憩${s.breakMin}分` : ""}${wg ? `・${wg}` : ""}）${k.rec.final ? "" : "・未確定"}${k.diff ? `　${planT}` : ""}` };
}
// 以前のシフト（kind: "shift"）は、バイトの印の付いた普通の予定に変える（時給は設定の初期値に）
const migratingShift = new Set();
function migrateShifts() {
  if (!settingsLoaded || !eventsCol) return;
  const list = [...events].filter(([id, e]) => e.kind === "shift" && !migratingShift.has(id));
  if (!list.length) return;
  // 以前のシフトに入っている時給・休憩の値は使わない（時給・休憩は実績から自動で出す）
  for (const [id] of list) migratingShift.add(id);
  setTimeout(() => {
    for (const [id] of list) {
      updateDoc(doc(eventsCol, id), { job: true, kind: deleteField(), wage: deleteField(), breakMin: deleteField() })
        .catch(saveError).finally(() => migratingShift.delete(id));
    }
    toast(`シフト${list.length}件を「バイト」の印の付いた予定に変えました`);
  }, 0);
}

// ---------- 時間割・授業 ----------
let classes = new Map();
const ATTEND = { must: "毎回出る", free: "出なくていい" };
function classTime(c) {
  const ps = cfg.periods();
  const a = ps[c.period - 1];
  const b = ps[Math.min(ps.length, c.period + (Number(c.span) || 1) - 1) - 1];
  return a && b ? { start: a.s, end: b.e } : null;
}
const classOn = (c, day) => !!(c.termStart && c.termEnd && day >= c.termStart && day <= c.termEnd && parseYmd(day).getDay() === c.day);
function classesOn(day) {
  const out = [];
  for (const [id, c] of classes) {
    if (!classOn(c, day)) continue;
    const t = classTime(c);
    if (!t) continue;
    out.push({ id, c, day, ...t, absent: Array.isArray(c.skip) && c.skip.includes(day), free: c.attend === "free" });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}
const periodLabel = (c) => `${WEEK[c.day]}${c.period}限${(Number(c.span) || 1) > 1 ? `〜${c.period + Number(c.span) - 1}限` : ""}`;
// 今の学期の授業（設定の学期と重なるもの）
function termClasses() {
  const t = cfg.term();
  return [...classes].filter(([, c]) => !t.start || !t.end || (c.termEnd >= t.start && c.termStart <= t.end));
}
// 欠席の数と、これまでの回数
function classStats(c) {
  const today = ymd(new Date());
  let held = 0;
  if (c.termStart) {
    for (let d = parseYmd(c.termStart), i = 0; i < 400 && ymd(d) <= today && ymd(d) <= c.termEnd; d = addDays(d, 1), i++) if (classOn(c, ymd(d))) held++;
  }
  const absent = Array.isArray(c.skip) ? c.skip.length : 0;
  const limit = c.limit != null && c.limit !== "" ? Number(c.limit) : null;
  return { held, absent, limit, left: limit != null ? limit - absent : null };
}
function setAbsent(id, day, on) {
  const c = classes.get(id);
  if (!c) return;
  const skip = new Set(Array.isArray(c.skip) ? c.skip : []);
  if (on) skip.add(day); else skip.delete(day);
  updateDoc(doc(userCol("classes"), id), { skip: [...skip].sort() })
    .then(() => toast(on ? `${dueLabel(day)}は休みにしました（欠席に数えます）` : "休みを取り消しました")).catch(saveError);
}
// 授業を押したとき：概要（先生・教室・評価・出席・シラバス・メモ・課題）
function openClassInfo(id, day) {
  const c = classes.get(id);
  if (!c) return;
  const box = $("#classInfoBox");
  box.textContent = "";
  const t = classTime(c);
  box.append(el("h2", null, `📚 ${c.title}`));
  box.append(el("p", "hint", `${periodLabel(c)}${t ? ` ${t.start}〜${t.end}` : ""}${c.attend === "free" ? "・出なくていい（空き時間あつかい）" : ""}`));
  const dl = el("dl", "cinfo");
  const row = (k, v) => { if (v) dl.append(el("dt", null, k), el("dd", null, v)); };
  row("先生", c.teacher);
  row("教室", c.room);
  row("評価", c.grade);
  const st = classStats(c);
  row("出席", c.attend === "free" ? "出なくていい" : `欠席 ${st.absent}回${st.limit != null ? `／上限 ${st.limit}回（${st.left >= 0 ? `あと${st.left}回休める` : `${-st.left}回こえています`}）` : ""}・これまで${st.held}回`);
  box.append(dl);
  if (c.url && /^https?:\/\//.test(c.url)) {
    const a = el("a", "link", "シラバスを開く");
    a.href = c.url;
    a.target = "_blank";
    a.rel = "noopener";
    box.append(a);
  }
  if (c.memo) box.append(el("p", "tnote", c.memo));
  const linked = [...tasks].filter(([, x]) => x.classId === id).sort((a, b) => (a[1].done - b[1].done) || (a[1].due || "9").localeCompare(b[1].due || "9"));
  box.append(el("h3", "srh", `課題（${linked.length}）`));
  const ul = el("ul");
  const today = ymd(new Date());
  for (const [tid, x] of linked) ul.append(taskRow(tid, x, today));
  if (!linked.length) ul.append(el("li", "none", "結びついたタスクはありません（タスクの追加で授業を選べます）"));
  box.append(ul);
  const acts = el("div", "acts");
  if (day && c.attend !== "free") {
    const absent = Array.isArray(c.skip) && c.skip.includes(day);
    const b = el("button", "", absent ? `${md(day)}の休みを取り消す` : `${md(day)}は休む`);
    b.type = "button";
    b.onclick = () => { $("#classInfo").close(); setAbsent(id, day, !absent); };
    acts.append(b);
  }
  const ed = el("button", "", "編集");
  ed.type = "button";
  ed.onclick = () => { $("#classInfo").close(); openClassForm(id); };
  const cl = el("button", "primary", "閉じる");
  cl.type = "button";
  cl.onclick = () => $("#classInfo").close();
  acts.append(ed, cl);
  box.append(acts);
  $("#classInfo").showModal();
}
$("#classInfo").addEventListener("click", (e) => { if (e.target === $("#classInfo")) $("#classInfo").close(); });
// 授業を長押ししたとき
function classMenu(id, day) {
  const c = classes.get(id);
  if (!c) return;
  const absent = Array.isArray(c.skip) && c.skip.includes(day);
  const opts = [{ label: "概要を見る", fn: () => openClassInfo(id, day) }];
  if (c.attend !== "free") opts.push({ label: absent ? `${md(day)}の休みを取り消す` : `${md(day)}は休む（欠席に数える）`, fn: () => setAbsent(id, day, !absent) });
  opts.push({ label: "授業を編集", fn: () => openClassForm(id) });
  choose(c.title, opts);
}

// 時間割（曜日×時限の表）
function openTimetable() {
  renderTimetable();
  $("#ttDialog").showModal();
}
$("#ttClose").onclick = () => $("#ttDialog").close();
function renderTimetable() {
  const t = cfg.term();
  const grid = $("#ttGrid");
  grid.textContent = "";
  if (!t.start || !t.end) {
    $("#ttTerm").textContent = "先に「設定」で学期の始まりと終わりの日付を入れてください。その期間だけ毎週表示します。";
    const b = el("button", "primary", "設定を開く");
    b.type = "button";
    b.onclick = () => { $("#ttDialog").close(); openSettings("term"); };
    grid.append(b);
    return;
  }
  $("#ttTerm").textContent = `学期：${dueLabel(t.start)}〜${dueLabel(t.end)}`;
  const list = termClasses();
  const days = [1, 2, 3, 4, 5];
  if (list.some(([, c]) => c.day === 6)) days.push(6);
  const ps = cfg.periods();
  const table = el("div", "tt");
  table.style.setProperty("--cols", days.length);
  table.append(el("span", "tth"));
  for (const d of days) table.append(el("span", "tth", WEEK[d]));
  const cover = new Map(); // 2コマ続きの授業が入っているマス
  for (const [id, c] of list) for (let k = 0; k < (Number(c.span) || 1); k++) cover.set(`${c.day}-${c.period + k}`, [id, c, k]);
  for (let p = 1; p <= ps.length; p++) {
    const ph = el("span", "ttp");
    ph.append(el("b", null, `${p}`), el("small", null, ps[p - 1].s));
    table.append(ph);
    for (const d of days) {
      const hit = cover.get(`${d}-${p}`);
      const b = el("button", "ttc" + (hit ? " on" + (hit[1].attend === "free" ? " free" : "") : ""));
      b.type = "button";
      if (hit) {
        b.append(el("span", "ttn", hit[2] ? "〃" : hit[1].title));
        if (!hit[2] && hit[1].room) b.append(el("span", "ttr", hit[1].room));
        b.onclick = () => openClassForm(hit[0]);
        b.setAttribute("aria-label", `${WEEK[d]}${p}限 ${hit[1].title}（押すと編集）`);
      } else {
        b.append(el("span", "ttplus", "＋"));
        b.onclick = () => openClassForm(null, d, p);
        b.setAttribute("aria-label", `${WEEK[d]}${p}限に授業を登録`);
      }
      table.append(b);
    }
  }
  grid.append(table);
}
let cdlg = { id: null, day: 1, period: 1 };
function openClassForm(id, day, period) {
  const c = id ? classes.get(id) : null;
  cdlg = { id, day: c ? c.day : day, period: c ? c.period : period };
  $("#classHead").textContent = c ? "授業を編集" : "授業を登録";
  $("#classWhen").textContent = periodLabel({ day: cdlg.day, period: cdlg.period, span: 1 }) + (c ? `（${dueLabel(c.termStart)}〜${dueLabel(c.termEnd)}）` : "");
  $("#cTitle").value = c ? c.title || "" : "";
  $("#cTeacher").value = c ? c.teacher || "" : "";
  $("#cRoom").value = c ? c.room || "" : "";
  $("#cSpan").value = String(c ? Number(c.span) || 1 : 1);
  $("#cAttend").value = c && c.attend === "free" ? "free" : "must";
  $("#cLimit").value = c && c.limit != null ? String(c.limit) : "";
  $("#cGrade").value = c ? c.grade || "" : "";
  $("#cUrl").value = c ? c.url || "" : "";
  $("#cMemo").value = c ? c.memo || "" : "";
  $("#classDelete").hidden = !c;
  syncAttend();
  $("#classDialog").showModal();
}
function syncAttend() { $("#cLimitBox").hidden = $("#cAttend").value === "free"; }
$("#cAttend").onchange = syncAttend;
$("#classCancel").onclick = () => $("#classDialog").close();
$("#classForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#cTitle").value.trim().slice(0, 60);
  if (!title) return;
  const url = $("#cUrl").value.trim().slice(0, 300);
  if (url && !/^https?:\/\//.test(url)) { toast("シラバスのURLは https:// から入れてください"); return; }
  const lim = $("#cLimit").value;
  const data = {
    title, teacher: $("#cTeacher").value.trim().slice(0, 40), room: $("#cRoom").value.trim().slice(0, 40),
    span: Number($("#cSpan").value) || 1, attend: $("#cAttend").value === "free" ? "free" : "must",
    limit: lim === "" ? null : Math.max(0, Math.min(30, Math.round(Number(lim) || 0))),
    grade: $("#cGrade").value.trim().slice(0, 100), url, memo: $("#cMemo").value.slice(0, 1000)
  };
  const per = cdlg.id ? ((classes.get(cdlg.id) || {}).period || 1) : cdlg.period;
  if (per + data.span - 1 > cfg.periods().length) data.span = 1;
  if (cdlg.id) updateDoc(doc(userCol("classes"), cdlg.id), data).catch(saveError);
  else {
    const t = cfg.term();
    if (!t.start || !t.end) { toast("先に設定で学期を入れてください"); return; }
    addDoc(userCol("classes"), { ...data, day: cdlg.day, period: cdlg.period, termStart: t.start, termEnd: t.end, skip: [], createdAt: serverTimestamp() }).catch(saveError);
  }
  $("#classDialog").close();
  toast(`「${title}」を保存しました`);
});
$("#classDelete").onclick = () => {
  if (!cdlg.id || !confirm("この授業を削除しますか？（欠席の記録も消えます。元に戻せません）")) return;
  deleteDoc(doc(userCol("classes"), cdlg.id)).catch(saveError);
  $("#classDialog").close();
};
// フォームの「授業」の選択肢（今の学期の授業）
function fillClassSelect(sel, value, emptyLabel) {
  sel.textContent = "";
  const o0 = el("option", null, emptyLabel);
  o0.value = "";
  sel.append(o0);
  const list = termClasses().sort((a, b) => a[1].day - b[1].day || a[1].period - b[1].period);
  if (value && classes.has(value) && !list.some(([id]) => id === value)) list.push([value, classes.get(value)]);
  for (const [id, c] of list) {
    const o = el("option", null, `${c.title}（${periodLabel(c)}）`);
    o.value = id;
    sel.append(o);
  }
  sel.value = value && classes.has(value) ? value : "";
}

// ---------- 家計簿 ----------
let accounts = new Map();
let cards = new Map();
let money = new Map();
let subs = new Map();
let alerts = new Map();
const loaded = { accounts: false, cards: false, money: false, subs: false, alerts: false, events: false, kintai: false };
const ACC_KIND = { bank: "銀行", cash: "現金", emoney: "電子マネー" };
const MT = { expense: "支出", income: "収入", transfer: "振替", adjust: "調整", sub: "サブスク" };
const byOrder = (a, b) => (Number(a[1].order) || 0) - (Number(b[1].order) || 0) || String(a[1].name).localeCompare(String(b[1].name));
const refName = (ref) => {
  if (!ref) return "";
  const x = (ref.kind === "card" ? cards : accounts).get(ref.id);
  return x ? x.name : "（消した口座）";
};
// はじめて使うときに、口座・カード・タグを用意する（決まった ID なので、2台で同時に開いても重ならない）
let seededFor = null; // 準備はログインした人ごとに1回だけ（保存の反映を待つあいだに繰り返さない）
function seedMoney() {
  if (!settingsLoaded || settings.moneyInit || !currentUser || seededFor === currentUser.uid) return;
  seededFor = currentUser.uid;
  const today = ymd(new Date());
  const acc = [
    ["acc_shiga", { name: "滋賀銀行", kind: "bank", order: 1 }], ["acc_cash", { name: "現金", kind: "cash", order: 2 }],
    ["acc_paypay", { name: "PayPay残高", kind: "emoney", order: 3 }], ["acc_famipay", { name: "ファミペイ残高", kind: "emoney", order: 4 }]
  ];
  const cds = [
    ["card_paypay", { name: "PayPayカード", brand: "Visa", cancel: true, memo: "手入力", order: 1 }],
    ["card_dcard", { name: "dカードゴールドU", brand: "Visa", cancel: true, order: 2 }],
    ["card_ponta", { name: "ポンタプレミアムプラス", brand: "JCB", quota: 50000, quotaStart: 1, memo: "課金用", order: 3 }],
    ["card_amazon", { name: "Amazonカード", brand: "Mastercard", order: 4 }]
  ];
  settings.moneyInit = true;
  for (const [id, a] of acc) if (!accounts.has(id)) setDoc(userDoc("accounts", id), { initial: 0, ...a }, { merge: true }).catch(saveError);
  for (const [id, c] of cds) {
    if (!cards.has(id)) setDoc(userDoc("cards", id), { closeDay: null, payDay: null, payMonths: 1, payAccount: "acc_shiga", bills: {}, ...c }, { merge: true }).catch(saveError);
  }
  saveSettings({ moneyInit: true, moneySince: today, tags: settings.tags || DEFAULT_TAGS });
}

// 残高（口座）と未払い（カード）。予定の給料と、まだ先の日付の記録は数えない
function balances(upTo) {
  const until = upTo || ymd(new Date());
  const acc = new Map([...accounts].map(([id, a]) => [id, Number(a.initial) || 0]));
  const debt = new Map([...cards].map(([id]) => [id, 0]));
  const add = (ref, v) => {
    if (!ref) return;
    const m = ref.kind === "card" ? debt : acc;
    if (m.has(ref.id)) m.set(ref.id, m.get(ref.id) + v);
  };
  for (const [, r] of money) {
    if (r.planned || !r.date || r.date > until) continue;
    const a = Number(r.amount) || 0;
    if (r.type === "expense") add(r.from, r.from && r.from.kind === "card" ? a : -a);
    else if (r.type === "income") add(r.to, a);
    else if (r.type === "transfer") {
      add(r.from, r.from && r.from.kind === "card" ? a : -a);
      add(r.to, r.to && r.to.kind === "card" ? -a : a);
    } else if (r.type === "adjust") add(r.to, a); // 調整はプラスもマイナスもある
  }
  return { acc, debt };
}

// カードの締め日・引き落とし日から、その支出がいつ引き落とされるか
function closeDateFor(card, day) {
  const cd = Number(card.closeDay) || 31;
  const d = parseYmd(day);
  let y = d.getFullYear(), m = d.getMonth();
  let c = new Date(y, m, clampDay(y, m, cd));
  if (d > c) { m += 1; c = new Date(y, m, clampDay(y, m, cd)); }
  return c;
}
function payDateIn(card, y, m) {
  let p = new Date(y, m, clampDay(y, m, Number(card.payDay) || 27));
  while (isWeekend(p)) p = addDays(p, 1); // 土日なら次の平日
  return p;
}
function payDateFor(card, close) { return payDateIn(card, close.getFullYear(), close.getMonth() + (Number(card.payMonths) || 1)); }
// 引き落としの一覧（予定額は、その期間のカードの支出とチャージを足し上げたもの。確定額が入っていればそれを使う）
function bills() {
  const map = new Map();
  for (const [, r] of money) {
    if (r.planned || !(r.type === "expense" || r.type === "transfer") || !r.from || r.from.kind !== "card") continue;
    const card = cards.get(r.from.id);
    if (!card || !card.closeDay || !card.payDay || !r.date) continue;
    const pay = payDateFor(card, closeDateFor(card, r.date));
    const ym = ymd(pay).slice(0, 7);
    const key = `${r.from.id}_${ym}`;
    const b = map.get(key) || { key, cardId: r.from.id, ym, payDate: ymd(pay), planned: 0, n: 0 };
    b.planned += Number(r.amount) || 0;
    b.n++;
    map.set(key, b);
  }
  for (const [cid, c] of cards) {
    if (!c.payDay) continue;
    for (const [ym, v] of Object.entries(c.bills || {})) {
      const key = `${cid}_${ym}`;
      if (map.has(key) || v == null) continue;
      const [y, m] = ym.split("-").map(Number);
      map.set(key, { key, cardId: cid, ym, payDate: ymd(payDateIn(c, y, m - 1)), planned: 0, n: 0 });
    }
  }
  for (const b of map.values()) {
    const c = cards.get(b.cardId);
    const conf = c && c.bills ? c.bills[b.ym] : null;
    b.confirmed = conf != null && conf !== "" ? Number(conf) : null;
    b.amount = b.confirmed != null ? b.confirmed : b.planned;
    b.account = (c && c.payAccount) || "acc_shiga";
  }
  return [...map.values()].sort((a, b) => a.payDate.localeCompare(b.payDate) || a.cardId.localeCompare(b.cardId));
}

// 給料：前の月の1日〜月末に働いた分が、25日（土日なら直前の金曜日）に滋賀銀行へ
function paydayOf(y, m) {
  let d = new Date(y, m, 25);
  if (d.getDay() === 6) d = addDays(d, -1);
  else if (d.getDay() === 0) d = addDays(d, -2);
  return d;
}
function salaryEstimate(y, m) {
  const pm = new Date(y, m - 1, 1);
  const js = jobsIn(pm.getFullYear(), pm.getMonth());
  return { n: js.length, pay: sumPay(js), worked: js.reduce((a, x) => a + x.worked, 0), month: pm.getMonth() + 1 };
}
const salaryId = (y, m) => `salary_${y}-${String(m + 1).padStart(2, "0")}`;
function nextPayday() {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  let p = paydayOf(t.getFullYear(), t.getMonth());
  if (p < t) p = paydayOf(t.getFullYear(), t.getMonth() + 1);
  return p;
}

// サブスクの次の支払日（毎月は同じ日、ない日は月末。毎年は同じ月日）
function nextCycle(day, cycle, dom) {
  const d = parseYmd(day);
  const add = cycle === "year" ? 12 : 1;
  const y = d.getFullYear(), m = d.getMonth() + add;
  return ymd(new Date(y, m, clampDay(y, m, dom || d.getDate())));
}

// アプリを開いたときに、自動の記録をそろえる（サブスクの支払い・給料の入金予定・カードの引き落とし・お知らせ）
let autoTimer = null;
function scheduleAuto() {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(runAuto, 400);
}
const autoBusy = new Set();
function autoSet(id, data) {
  if (autoBusy.has(id)) return;
  autoBusy.add(id);
  setDoc(doc(userCol("money"), id), data, { merge: true }).then(() => { autoBusy.delete(id); scheduleAuto(); }, (e) => { saveError(e); setTimeout(() => autoBusy.delete(id), 60000); });
}
function runAuto() {
  if (!currentUser || !settingsLoaded || !settings.moneyInit || Object.values(loaded).some((x) => !x)) return;
  const today = ymd(new Date());
  // サブスク：支払日になったら、そのカードの支出を記録して、次の支払日へ
  for (const [id, s] of subs) {
    if (!s.next || s.next > today || autoBusy.has("sub:" + id)) continue;
    let next = s.next;
    for (let i = 0; i < 60 && next <= today; i++) {
      const rid = `sub_${id}_${next}`;
      if (!money.has(rid)) {
        autoSet(rid, { type: "expense", date: next, amount: Number(s.amount) || 0, item: s.name || "サブスク", tag: s.tag || "その他", from: s.pay || null, auto: "sub", subId: id, createdAt: serverTimestamp() });
      }
      next = nextCycle(next, s.cycle, s.dom);
    }
    autoBusy.add("sub:" + id);
    updateDoc(doc(userCol("subs"), id), { next }).then(() => { autoBusy.delete("sub:" + id); scheduleAuto(); }, (e) => { saveError(e); setTimeout(() => autoBusy.delete("sub:" + id), 60000); });
  }
  // 給料の入金予定（見込み額）。まだ入金を入れていなければ、見込み額を新しくする
  {
    const t = new Date();
    for (const off of [-1, 0, 1]) {
      const y = t.getFullYear(), m = t.getMonth() + off;
      const pd = paydayOf(y, m);
      const pdKey = ymd(pd);
      if (settings.moneySince && pdKey < settings.moneySince) continue;
      if (off === 1 && pd > addDays(t, 40)) continue;
      const est = salaryEstimate(pd.getFullYear(), pd.getMonth());
      const id = salaryId(pd.getFullYear(), pd.getMonth());
      const r = money.get(id);
      // 時給がまだ出せない（最初の給料が入る前）は、見込みなし（estimate: null、金額0）の入金予定にする
      if (!r && est.n > 0) {
        autoSet(id, { type: "income", planned: true, estimate: est.pay, amount: est.pay || 0, date: pdKey, to: { kind: "account", id: "acc_shiga" }, item: `給料（${est.month}月分）`, auto: "salary", createdAt: serverTimestamp() });
      } else if (r && r.planned && (r.estimate !== est.pay || r.date !== pdKey)) {
        autoSet(id, { estimate: est.pay, amount: est.pay || 0, date: pdKey });
      }
    }
  }
  // カードの引き落とし：引き落とし日が来たら、銀行からカードへの振替を記録する（確定額があればその額）
  const bl = bills();
  for (const b of bl) {
    if (b.payDate > today || !b.amount) continue;
    const id = `bill_${b.key}`;
    const r = money.get(id);
    const card = cards.get(b.cardId);
    if (!r) {
      autoSet(id, { type: "transfer", date: b.payDate, amount: b.amount, from: { kind: "account", id: b.account }, to: { kind: "card", id: b.cardId }, item: `${card ? card.name : "カード"}の引き落とし`, auto: "bill", createdAt: serverTimestamp() });
    } else if (!r.manual && Number(r.amount) !== b.amount) {
      autoSet(id, { amount: b.amount });
    }
  }
  syncAlerts(bl);
}

// お知らせ（サーバーが前日などに通知する）：サブスクの支払日の前日、引き落としの日に残高が足りなさそうなとき
function syncAlerts(bl) {
  const want = new Map();
  const at9 = (day) => atOf(day, "09:00");
  for (const [id, s] of subs) {
    if (!s.next) continue;
    const card = s.pay && s.pay.kind === "card" ? cards.get(s.pay.id) : null;
    want.set(`sub_${id}`, {
      title: "明日はサブスクの支払日です",
      body: `${s.name} ${yen(s.amount)}（${refName(s.pay)}${card && card.cancel ? "・解約予定のカード" : ""}）`,
      at: at9(s.next), offsets: [720] // 前日の夜9時
    });
  }
  const today = ymd(new Date());
  const { acc } = balances();
  const spent = new Map();
  for (const b of bl) {
    if (b.payDate < today || !b.amount) continue;
    const before = (spent.get(b.account) || 0) + b.amount;
    spent.set(b.account, before);
    const left = (acc.get(b.account) || 0) - before;
    if (left >= 0) continue;
    const card = cards.get(b.cardId);
    want.set(`bill_${b.key}`, {
      title: "引き落としの残高が足りないかも",
      body: `${md(b.payDate)} ${card ? card.name : "カード"} ${yen(b.amount)}。${refName({ kind: "account", id: b.account })}の残高の見込みは ${yen(left)}`,
      at: at9(b.payDate), offsets: [2880, 720] // 2日前の朝9時と、前日の夜9時
    });
  }
  for (const [id, a] of want) {
    const cur = alerts.get(id);
    const same = cur && cur.title === a.title && cur.body === a.body && cur.at && cur.at.toMillis && cur.at.toMillis() === a.at.toMillis();
    if (same || autoBusy.has("al:" + id)) continue;
    autoBusy.add("al:" + id);
    setDoc(doc(userCol("alerts"), id), { ...a, notify: true, updatedAt: serverTimestamp() }).then(() => { autoBusy.delete("al:" + id); scheduleAuto(); }, (e) => { saveError(e); setTimeout(() => autoBusy.delete("al:" + id), 60000); });
  }
  for (const [id] of alerts) {
    if (want.has(id) || autoBusy.has("al:" + id)) continue;
    autoBusy.add("al:" + id);
    deleteDoc(doc(userCol("alerts"), id)).then(() => { autoBusy.delete("al:" + id); scheduleAuto(); }, (e) => { saveError(e); setTimeout(() => autoBusy.delete("al:" + id), 60000); });
  }
}

// その日のお金（カレンダーに小さく出す）
function moneyOn(day) {
  let spent = 0, n = 0;
  const list = [];
  for (const [id, r] of money) {
    if (r.date !== day) continue;
    if (r.type === "expense") { spent += Number(r.amount) || 0; n++; list.push([id, r]); }
  }
  const salary = [...money].some(([id, r]) => r.auto === "salary" && r.date === day) || false;
  return { spent, n, list, salary };
}
let billDays = new Map();
function refreshBillDays() {
  billDays = new Map();
  for (const b of bills()) { if (!b.amount) continue; billDays.set(b.payDate, (billDays.get(b.payDate) || 0) + b.amount); }
}
function moneyMarks(day) {
  const m = moneyOn(day);
  const out = el("span", "mmarks");
  if (m.salary) out.append(el("span", "mk sal", "💰"));
  if (billDays.has(day)) out.append(el("span", "mk bill", "💳"));
  if (m.spent) out.append(el("span", "mexp", yen(m.spent)));
  return out.childNodes.length ? out : null;
}
function moneyRow(id, r) {
  const li = el("li", "item mrec t-" + r.type + (r.planned ? " planned" : ""));
  const body = el("button", "body");
  body.type = "button";
  const left = el("span", "mleft");
  const what = r.item || MT[r.type];
  left.append(el("span", "title", what));
  let sub = "";
  if (r.type === "expense") sub = `${r.tag || ""}・${refName(r.from)}`;
  else if (r.type === "income") sub = `${refName(r.to)}${r.planned ? "・見込み（入ったら金額を入れる）" : ""}${r.note ? `・${r.note}` : ""}`;
  else if (r.type === "transfer") sub = `${refName(r.from)} → ${refName(r.to)}`;
  else if (r.type === "adjust") sub = `${refName(r.to)}の残高合わせ`;
  left.append(el("span", "minfo", `${md(r.date)}　${sub}`));
  const amt = Number(r.amount) || 0;
  const sign = r.type === "expense" ? "−" : r.type === "income" ? "＋" : r.type === "adjust" ? (amt >= 0 ? "＋" : "−") : "";
  body.append(left, el("span", "mamt", `${sign}${yen(Math.abs(amt))}`));
  body.setAttribute("aria-label", `${what} ${yen(amt)}（長押しで編集・削除）`);
  longPress(body, () => moneyMenu(id));
  li.append(body);
  return li;
}
function moneyMenu(id) {
  const r = money.get(id);
  if (!r) return;
  openMenu(`${r.item || MT[r.type]} ${yen(r.amount)}`, () => openMoney(id), () => deleteMoney(id));
}
function deleteMoney(id) {
  const r = money.get(id);
  const auto = r && r.auto ? "\n自動で作られた記録です。消しても、条件がそろうとまた作られることがあります。" : "";
  if (!confirm(`この記録を削除しますか？（元に戻せません）${auto}`)) return false;
  deleteDoc(doc(userCol("money"), id)).catch(saveError);
  return true;
}

// ---- お金のフォーム（追加画面と編集ダイアログで共通） ----
let mdl = { id: null, mode: "add", type: "expense", sub: false };
const mtBtns = [...document.querySelectorAll("#mType [data-mt]")];
function payOptions(sel, value, { accountsOnly = false, cardsOnly = false } = {}) {
  sel.textContent = "";
  const g1 = el("optgroup");
  g1.label = "口座";
  if (!cardsOnly) for (const [id, a] of [...accounts].sort(byOrder)) { const o = el("option", null, a.name); o.value = `account:${id}`; g1.append(o); }
  const g2 = el("optgroup");
  g2.label = "カード";
  if (!accountsOnly) for (const [id, c] of [...cards].sort(byOrder)) { const o = el("option", null, c.name + (c.cancel ? "（解約予定）" : "")); o.value = `card:${id}`; g2.append(o); }
  if (g1.childNodes.length) sel.append(g1);
  if (g2.childNodes.length) sel.append(g2);
  if (value) sel.value = `${value.kind}:${value.id}`;
}
const readRef = (sel) => { const [kind, id] = (sel.value || "").split(":"); return kind && id ? { kind, id } : null; };
function setMoneyType(t) {
  mdl.type = t;
  for (const b of mtBtns) b.setAttribute("aria-pressed", String(b.dataset.mt === t));
  const isSub = t === "sub";
  $("#mTagBox").hidden = !(t === "expense" || isSub);
  $("#mFromBox").hidden = t === "income";
  $("#mToBox").hidden = !(t === "income" || t === "transfer");
  $("#mCycleBox").hidden = !isSub;
  $("#mItemLabel").textContent = t === "expense" ? "買った物" : isSub ? "サービス名" : "メモ";
  $("#mItem").placeholder = t === "expense" ? "例：ラーメン" : isSub ? "例：Netflix" : t === "income" ? "例：お小遣い" : "例：PayPayにチャージ";
  $("#mItem").required = isSub;
  $("#mDateLabel").textContent = isSub ? "次の支払日" : "日付";
  $("#mFromLabel").textContent = t === "transfer" ? "どこから" : isSub ? "払うカード" : "払った手段";
  $("#mToLabel").textContent = t === "transfer" ? "どこへ" : "入った口座";
  $("#mTypeHint").textContent = t === "transfer" ? "カードの引き落とし・チャージ・ATMで下ろすなど。支出には数えません" : isSub ? "支払日になると、そのカードの支出を自動で記録し、前日の夜9時に通知します" : "";
  syncMoneyWarn();
}
for (const b of mtBtns) {
  b.onclick = () => {
    const t = b.dataset.mt;
    if (mdl.mode === "add" && t !== mdl.type) {
      // 追加のとき：振替は「滋賀銀行→PayPay残高」、収入は「滋賀銀行」を最初に選んでおく
      if (t === "transfer") { $("#mFrom").value = "account:acc_shiga"; $("#mTo").value = "account:acc_paypay"; }
      if (t === "income") $("#mTo").value = "account:acc_shiga";
    }
    setMoneyType(t);
  };
}
function syncMoneyWarn() {
  const w = $("#mWarn");
  const ref = readRef($("#mFrom"));
  const card = ref && ref.kind === "card" ? cards.get(ref.id) : null;
  w.hidden = !(card && card.cancel && (mdl.type === "sub" || mdl.type === "expense"));
  w.textContent = card && card.cancel ? `「${card.name}」は解約予定のカードです${mdl.type === "sub" ? "。ほかのカードに変えておきましょう" : ""}` : "";
}
$("#mFrom").addEventListener("change", syncMoneyWarn);
function fillTagSelect(value) {
  const sel = $("#mTag");
  sel.textContent = "";
  const tags = cfg.tags();
  for (const t of tags) { const o = el("option", null, t); o.value = t; sel.append(o); }
  if (value && !tags.includes(value)) { const o = el("option", null, value); o.value = value; sel.append(o); }
  sel.value = value || tags[0];
}
function fillMoneyForm(id, isSub) {
  const r = id ? (isSub ? subs.get(id) : money.get(id)) : null;
  mdl.sub = !!isSub;
  const type = isSub ? "sub" : r ? r.type : store.get("planner.moneyType") || "expense";
  const last = (() => { try { return JSON.parse(store.get("planner.lastPay") || "null"); } catch { return null; } })();
  $("#moneyHead").textContent = isSub ? "サブスクを編集" : r && r.auto === "salary" ? "給料の入金" : "お金の記録を編集";
  $("#moneyHead").hidden = mdl.mode === "add";
  $("#moneyDelete").hidden = !id;
  $("#moneyCancel").hidden = mdl.mode === "add";
  $("#mAmount").value = r && r.amount != null ? String(r.amount) : "";
  $("#mDate").value = r ? (isSub ? r.next : r.date) || "" : ymd(new Date());
  $("#mItem").value = r ? (isSub ? r.name : r.item) || "" : "";
  fillTagSelect(r ? r.tag : null);
  payOptions($("#mFrom"), r ? (isSub ? r.pay : r.from) : last, type === "transfer" ? {} : {});
  payOptions($("#mTo"), r ? r.to : { kind: "account", id: "acc_shiga" }, type === "income" ? { accountsOnly: true } : {});
  if (!r && type === "transfer") { $("#mFrom").value = "account:acc_shiga"; $("#mTo").value = "account:acc_paypay"; }
  $("#mCycle").value = r && r.cycle === "year" ? "year" : "month";
  // 種類の切り替え：編集のときは、サブスクとそれ以外は行き来できない
  for (const b of mtBtns) {
    const isSubBtn = b.dataset.mt === "sub";
    b.hidden = mdl.mode === "edit" && (isSub ? !isSubBtn : isSubBtn || (r && r.type === "adjust"));
  }
  $("#mType").hidden = !!(r && (r.type === "adjust" || isSub));
  const sal = r && r.auto === "salary";
  $("#mSalaryBox").hidden = !sal;
  if (sal) {
    $("#mSalaryInfo").textContent = salaryInfoText(r, r.amount);
    $("#mNote").value = r.note || "";
  }
  setMoneyType(type === "adjust" ? "income" : type);
  if (r && r.type === "adjust") { $("#mTypeHint").textContent = "残高合わせの調整です（マイナスの金額も入れられます）"; $("#mAmount").min = "-100000000"; } else $("#mAmount").min = "1";
}
function openMoney(id, isSub) {
  mdl = { id, mode: "edit", type: "expense", sub: !!isSub };
  $("#moneyDialog").append($("#moneyForm"));
  fillMoneyForm(id, isSub);
  const r0 = id && !isSub ? money.get(id) : null;
  if (r0 && r0.auto === "salary" && r0.planned && !Number(r0.amount)) $("#mAmount").value = ""; // 見込みなしのときは空けておく
  $("#moneyDialog").showModal();
}
$("#mAmount").addEventListener("input", () => {
  const r = mdl.id && !mdl.sub ? money.get(mdl.id) : null;
  if (r && r.auto === "salary") $("#mSalaryInfo").textContent = salaryInfoText(r, $("#mAmount").value);
});
function salaryInfoText(r, amount) {
  if (r.estimate == null) return "見込みなし。振り込まれた金額と入金日を入れてください";
  return `見込み ${yen(r.estimate)}。振り込まれた金額と入金日を入れてください（見込みとの差：${yen((Number(amount) || 0) - (Number(r.estimate) || 0))}）`;
}

$("#moneyCancel").onclick = () => $("#moneyDialog").close();
$("#moneyDelete").onclick = () => {
  if (!mdl.id) return;
  if (mdl.sub) {
    if (!confirm("このサブスクを削除しますか？（これまでの支出の記録は残ります）")) return;
    deleteDoc(doc(userCol("subs"), mdl.id)).catch(saveError);
    $("#moneyDialog").close();
  } else if (deleteMoney(mdl.id)) $("#moneyDialog").close();
};
$("#moneyForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = mdl.type;
  const old = mdl.id && !mdl.sub ? money.get(mdl.id) : null;
  const isAdj = old && old.type === "adjust";
  const amount = Math.round(Number($("#mAmount").value));
  if (!Number.isFinite(amount) || (!isAdj && amount <= 0)) { toast("金額を入れてください"); return; }
  const date = $("#mDate").value;
  if (!date) { toast("日付を入れてください"); return; }
  const item = $("#mItem").value.trim().slice(0, 100);
  const from = readRef($("#mFrom")), to = readRef($("#mTo"));
  if (t === "sub") {
    if (!item) { toast("サービス名を入れてください"); return; }
    if (!from) { toast("払うカードを選んでください"); return; }
    const data = { name: item, amount, next: date, dom: parseYmd(date).getDate(), cycle: $("#mCycle").value === "year" ? "year" : "month", pay: from, tag: $("#mTag").value || "その他" };
    if (mdl.id) updateDoc(doc(userCol("subs"), mdl.id), data).catch(saveError);
    else addDoc(userCol("subs"), { ...data, createdAt: serverTimestamp() }).catch(saveError);
  } else {
    const data = { type: isAdj ? "adjust" : t, amount, date, item };
    if (t === "expense") Object.assign(data, { tag: $("#mTag").value || "その他", from, to: null });
    if (t === "income" || isAdj) Object.assign(data, { to, from: null });
    if (t === "transfer") {
      if (!from || !to) { toast("どこからどこへかを選んでください"); return; }
      if (from.kind === to.kind && from.id === to.id) { toast("同じところどうしの振替はできません"); return; }
      Object.assign(data, { from, to });
    }
    if (old && old.auto === "salary") Object.assign(data, { planned: false, note: $("#mNote").value.trim().slice(0, 200) });
    if (old && old.auto === "bill") data.manual = true; // 手で直した引き落としは、自動で上書きしない
    if (t === "expense" && from) store.set("planner.lastPay", JSON.stringify(from));
    if (!mdl.id) store.set("planner.moneyType", t);
    if (mdl.id) updateDoc(doc(userCol("money"), mdl.id), data).catch(saveError);
    else addDoc(userCol("money"), { ...data, createdAt: serverTimestamp() }).catch(saveError);
  }
  if (mdl.mode === "add") {
    toast(`${MT[t]}を記録しました`);
    fillMoneyForm(null, false);
    if (t === "sub") setMoneyType("sub");
    $("#mAmount").focus();
  } else $("#moneyDialog").close();
});

// ---- 残高合わせ ----
$("#balCancel").onclick = () => $("#balDialog").close();
function openBalance() {
  const box = $("#balRows");
  box.textContent = "";
  const { acc } = balances();
  for (const [id, a] of [...accounts].sort(byOrder)) {
    const row = el("div", "balrow");
    const lab = el("label", null, `${a.name}（アプリ：${yen(acc.get(id) || 0)}）`);
    lab.htmlFor = `bal_${id}`;
    const inp = el("input");
    inp.type = "number";
    inp.inputMode = "numeric";
    inp.id = `bal_${id}`;
    inp.dataset.acc = id;
    inp.placeholder = "本当の残高";
    row.append(lab, inp);
    box.append(row);
  }
  $("#balDialog").showModal();
}
$("#balForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const { acc } = balances();
  const today = ymd(new Date());
  let n = 0;
  for (const inp of $("#balRows").querySelectorAll("input[data-acc]")) {
    if (inp.value === "") continue;
    const id = inp.dataset.acc;
    const diff = Math.round(Number(inp.value)) - (acc.get(id) || 0);
    if (!Number.isFinite(diff) || diff === 0) continue;
    addDoc(userCol("money"), { type: "adjust", amount: diff, date: today, to: { kind: "account", id }, item: "残高合わせ", createdAt: serverTimestamp() }).catch(saveError);
    n++;
  }
  $("#balDialog").close();
  toast(n ? `${n}件の差を記録しました` : "差はありませんでした");
});

// ---- 家計簿の画面 ----
let moneyMonth = new Date(); moneyMonth.setDate(1); moneyMonth.setHours(0, 0, 0, 0);
$("#moneyPrev").onclick = () => { moneyMonth = new Date(moneyMonth.getFullYear(), moneyMonth.getMonth() - 1, 1); renderMoney(true); };
$("#moneyNext").onclick = () => { moneyMonth = new Date(moneyMonth.getFullYear(), moneyMonth.getMonth() + 1, 1); renderMoney(true); };
$("#moneyThis").onclick = () => { moneyMonth = new Date(); moneyMonth.setDate(1); moneyMonth.setHours(0, 0, 0, 0); renderMoney(true); };
const ymKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
function monthSpend(ym) {
  const byTag = new Map(), byPay = new Map();
  let total = 0, income = 0;
  for (const [, r] of money) {
    if (!r.date || !r.date.startsWith(ym) || r.planned) continue;
    const a = Number(r.amount) || 0;
    if (r.type === "expense") {
      total += a;
      byTag.set(r.tag || "その他", (byTag.get(r.tag || "その他") || 0) + a);
      const k = refName(r.from) || "？";
      byPay.set(k, (byPay.get(k) || 0) + a);
    } else if (r.type === "income") income += a;
  }
  return { total, income, byTag, byPay };
}
function bars(map, total) {
  const ul = el("ul", "bars");
  for (const [k, v] of [...map].sort((a, b) => b[1] - a[1])) {
    const li = el("li");
    li.append(el("span", "bk", k));
    const bar = el("span", "bb");
    const fill = el("span", "bf");
    fill.style.width = `${total ? Math.max(2, Math.round((v / total) * 100)) : 0}%`;
    bar.append(fill);
    li.append(bar, el("span", "bv", yen(v)));
    ul.append(li);
  }
  return ul;
}
function section(title, cls) {
  const s = el("section", "msec" + (cls ? " " + cls : ""));
  s.append(el("h2", "hh", title));
  return s;
}
function pontaBox(card, id) {
  const qs = Number(card.quotaStart) || 1;
  const t = new Date();
  const y = t.getMonth() + 1 >= qs ? t.getFullYear() : t.getFullYear() - 1;
  const start = ymd(new Date(y, qs - 1, 1)), end = ymd(new Date(y + 1, qs - 1, 0));
  let used = 0;
  for (const [, r] of money) {
    if (r.planned || !(r.type === "expense" || r.type === "transfer") || !r.from || r.from.kind !== "card" || r.from.id !== id) continue;
    if (r.date >= start && r.date <= end) used += Number(r.amount) || 0;
  }
  const quota = Number(card.quota) || 0;
  const left = Math.max(0, quota - used);
  const endD = parseYmd(end);
  const months = (endD.getFullYear() - t.getFullYear()) * 12 + endD.getMonth() - t.getMonth() + 1;
  const box = el("div", "quota");
  box.append(el("p", "qh", `${card.name}：${md(start)}〜${md(end)}で ${yen(quota)}`));
  const bar = el("div", "qbar");
  const fill = el("span", "qfill" + (used >= quota ? " done" : ""));
  fill.style.width = `${quota ? Math.min(100, Math.round((used / quota) * 100)) : 0}%`;
  bar.append(fill);
  box.append(bar);
  box.append(el("p", "hint", used >= quota ? `達成しました（${yen(used)}）` : `${yen(used)} 使用・あと ${yen(left)}（残り${months}か月なら、月 ${yen(Math.ceil(left / Math.max(1, months)))}）`));
  return box;
}
function renderMoney(force) {
  const box = $("#moneyBox");
  if (!box || (!force && view !== "money")) return;
  if (!force && box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return; // 入力中は描き直さない
  box.textContent = "";
  $("#moneyLabel").textContent = `${moneyMonth.getFullYear()}年${moneyMonth.getMonth() + 1}月`;
  if (!settings.moneyInit) { box.append(el("p", "empty", "家計簿を準備しています…")); return; }
  const ym = ymKey(moneyMonth);
  const prev = ymKey(new Date(moneyMonth.getFullYear(), moneyMonth.getMonth() - 1, 1));
  const cur = monthSpend(ym), pv = monthSpend(prev);
  // 今月のまとめ
  const sum = section(`${moneyMonth.getMonth() + 1}月の支出`);
  const big = el("p", "bigyen", yen(cur.total));
  const diff = cur.total - pv.total;
  sum.append(big, el("p", "hint", `前の月 ${yen(pv.total)}（${diff >= 0 ? "＋" : "−"}${yen(Math.abs(diff))}）・収入 ${yen(cur.income)}`));
  if (cur.byTag.size) { sum.append(el("h3", "srh", "タグごと")); sum.append(bars(cur.byTag, cur.total)); }
  if (cur.byPay.size) { sum.append(el("h3", "srh", "払った手段ごと（カードごと）")); sum.append(bars(cur.byPay, cur.total)); }
  box.append(sum);
  // 残高
  const bal = section("残高");
  const { acc, debt } = balances();
  const ul = el("ul", "kv");
  let tot = 0;
  for (const [id, a] of [...accounts].sort(byOrder)) {
    const v = acc.get(id) || 0;
    tot += v;
    const li = el("li");
    li.append(el("span", null, a.name), el("b", v < 0 ? "neg" : "", yen(v)));
    ul.append(li);
  }
  const lt = el("li", "total");
  lt.append(el("span", null, "合計"), el("b", null, yen(tot)));
  ul.append(lt);
  bal.append(ul);
  const dsum = [...debt.values()].reduce((a, b) => a + b, 0);
  if (dsum) bal.append(el("p", "hint", `カードの未払い（これから引き落とされる分）：${yen(dsum)}`));
  const bb = el("button", "small", "残高合わせ（月1回）");
  bb.type = "button";
  bb.onclick = openBalance;
  bal.append(bb);
  box.append(bal);
  // カードの引き落とし
  const bl = bills();
  const cs = section("カードの引き落とし");
  const today = ymd(new Date());
  const shown = bl.filter((b) => b.ym === ym || (b.payDate >= today && b.payDate <= ymd(addDays(new Date(), 62))));
  const unset = [...cards].filter(([, c]) => !c.closeDay || !c.payDay);
  if (unset.length) cs.append(el("p", "hint", `締め日・引き落とし日が未設定：${unset.map(([, c]) => c.name).join("・")}（設定で入れると予定額が出ます）`));
  const bul = el("ul", "list");
  for (const b of shown) {
    const c = cards.get(b.cardId);
    const li = el("li", "item bill");
    const top = el("div", "billtop");
    top.append(el("span", "title", `${dueLabel(b.payDate)} ${c ? c.name : ""}${c && c.cancel ? "（解約予定）" : ""}`), el("b", null, yen(b.amount)));
    li.append(top);
    const row = el("div", "billrow");
    row.append(el("span", "hint", `予定 ${yen(b.planned)}（${b.n}件）`));
    const inp = el("input");
    inp.type = "number";
    inp.inputMode = "numeric";
    inp.placeholder = "確定額";
    inp.value = b.confirmed != null ? String(b.confirmed) : "";
    inp.setAttribute("aria-label", `${c ? c.name : ""}の${b.ym}の確定額`);
    const sv = el("button", "small", "確定");
    sv.type = "button";
    sv.onclick = () => {
      const v = inp.value === "" ? null : Math.round(Number(inp.value));
      updateDoc(doc(userCol("cards"), b.cardId), { [`bills.${b.ym}`]: v == null ? deleteField() : v })
        .then(() => toast(v == null ? "確定額を消しました" : `確定額を保存しました（予定との差 ${yen(v - b.planned)}）`)).catch(saveError);
    };
    row.append(inp, sv);
    li.append(row);
    if (b.confirmed != null && b.confirmed !== b.planned) li.append(el("p", "hint warn", `予定との差 ${yen(b.confirmed - b.planned)}（記録漏れがないか確かめましょう）`));
    bul.append(li);
  }
  if (!shown.length) bul.append(el("li", "none", "この期間の引き落としはありません"));
  cs.append(bul);
  // 解約予定のカード
  for (const [id, c] of cards) {
    if (!c.cancel) continue;
    const last = bl.filter((b) => b.cardId === id && b.payDate >= today).pop();
    const usedBy = [...subs].filter(([, s]) => s.pay && s.pay.kind === "card" && s.pay.id === id);
    cs.append(el("p", "hint" + (usedBy.length ? " warn" : ""), `${c.name}は解約予定${last ? `（最後の引き落とし ${dueLabel(last.payDate)} ${yen(last.amount)}）` : ""}${usedBy.length ? `。このカードで払っているサブスク：${usedBy.map(([, s]) => s.name).join("・")}` : ""}`));
  }
  box.append(cs);
  // ノルマ
  const qc = [...cards].filter(([, c]) => Number(c.quota) > 0);
  if (qc.length) {
    const qs = section("カードの年間ノルマ");
    for (const [id, c] of qc) qs.append(pontaBox(c, id));
    box.append(qs);
  }
  // サブスク
  const ss = section("サブスク");
  const sl = [...subs].sort((a, b) => (a[1].next || "").localeCompare(b[1].next || ""));
  let monthly = 0;
  const sul = el("ul", "list");
  for (const [id, s] of sl) {
    monthly += s.cycle === "year" ? (Number(s.amount) || 0) / 12 : Number(s.amount) || 0;
    const card = s.pay && s.pay.kind === "card" ? cards.get(s.pay.id) : null;
    const li = el("li", "item");
    const b = el("button", "body");
    b.type = "button";
    const left = el("span", "mleft");
    left.append(el("span", "title", s.name), el("span", "minfo", `次 ${s.next ? dueLabel(s.next) : "？"}・${refName(s.pay)}${card && card.cancel ? "（⚠解約予定）" : ""}`));
    b.append(left, el("span", "mamt", `${yen(s.amount)}/${s.cycle === "year" ? "年" : "月"}`));
    longPress(b, () => openMenu(s.name, () => openMoney(id, true), () => {
      if (!confirm("このサブスクを削除しますか？（これまでの支出の記録は残ります）")) return;
      deleteDoc(doc(userCol("subs"), id)).catch(saveError);
    }));
    li.append(b);
    sul.append(li);
  }
  if (!sl.length) sul.append(el("li", "none", "サブスクはありません（「追加」→「お金」→「サブスク」で登録）"));
  ss.append(el("p", "hint", `月あたり 約${yen(Math.round(monthly))}`), sul);
  box.append(ss);
  // 記録
  const rs = section(`${moneyMonth.getMonth() + 1}月の記録`);
  const recs = [...money].filter(([, r]) => r.date && r.date.startsWith(ym)).sort((a, b) => b[1].date.localeCompare(a[1].date) || (a[1].type === "expense" ? -1 : 1));
  const rul = el("ul", "list");
  for (const [id, r] of recs) rul.append(moneyRow(id, r));
  if (!recs.length) rul.append(el("li", "none", "記録はありません（「追加」→「お金」で記録）"));
  rs.append(el("p", "lphint", "長押しで編集・削除できます"), rul);
  box.append(rs);
}

// ---------- ホーム ----------
let allTasksOpen = store.get("planner.allTasks") === "1";
$("#allTasksBtn").onclick = () => { allTasksOpen = !allTasksOpen; store.set("planner.allTasks", allTasksOpen ? "1" : "0"); renderHome(); };
// 今日の予定と授業（時刻順）
function todayItems(day) {
  const out = [];
  for (const [id, e] of events) if (occursOn(e, day)) out.push({ kind: "event", id, e, start: e.start || "", label: timeLabel(e) });
  for (const x of classesOn(day)) out.push({ kind: "class", id: x.id, x, start: x.start, label: `${x.start}〜${x.end}` });
  return out.sort((a, b) => (a.start || "").localeCompare(b.start || ""));
}
function renderHome() {
  const today = ymd(new Date());
  const tb = $("#homeToday");
  if (!tb) return;
  tb.textContent = "";
  const d = new Date();
  $("#homeTodayHead").textContent = `今日の予定（${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})）`;
  const ul = el("ul");
  for (const it of todayItems(today)) {
    const li = el("li", "item hrow " + (it.kind === "class" ? "cls" + (it.x.free ? " free" : "") + (it.x.absent ? " absent" : "") : "event" + colCls(it.e)));
    const b = el("button", "body");
    b.type = "button";
    if (it.kind === "class") {
      b.append(el("span", "time", it.label), el("span", "title", `📚 ${it.x.c.title}${it.x.absent ? "（休み）" : it.x.free ? "（出なくていい）" : ""}`));
      b.onclick = () => openClassInfo(it.id, today);
      longPress(b, () => classMenu(it.id, today));
    } else {
      b.append(el("span", "time", it.label), el("span", "title", evLabel(it.e)));
      longPress(b, () => itemMenu("event", it.id, today));
    }
    li.append(b);
    ul.append(li);
  }
  if (!ul.childNodes.length) ul.append(el("li", "none", "今日の予定はありません"));
  tb.append(ul);
  // 期限の近いタスク（期限切れ・今日・3日以内）
  const near = ymd(addDays(new Date(), 3));
  const tk = [...tasks].filter(([, t]) => !t.done && t.due && t.due <= near)
    .sort((a, b) => a[1].due.localeCompare(b[1].due) || (a[1].dueTime || "99").localeCompare(b[1].dueTime || "99"));
  const hb = $("#homeTasks");
  hb.textContent = "";
  const tul = el("ul");
  for (const [id, t] of tk) tul.append(taskRow(id, t, today));
  if (!tk.length) tul.append(el("li", "none", "3日以内に期限のタスクはありません"));
  hb.append(tul);
  const open = [...tasks].filter(([, t]) => !t.done).length;
  $("#allTasksBtn").textContent = allTasksOpen ? "すべてのタスクを閉じる" : `すべてのタスク（${open}）`;
  $("#allTasksBtn").setAttribute("aria-expanded", String(allTasksOpen));
  $("#allTasks").hidden = !allTasksOpen;
  // お金のひとこと
  const mb = $("#homeMoney");
  mb.textContent = "";
  if (!settings.moneyInit) { mb.append(el("p", "hint", "家計簿を準備しています…")); return; }
  const { acc, debt } = balances();
  const total = [...acc.values()].reduce((a, b) => a + b, 0);
  const kv = el("ul", "kv");
  const add = (k, v, cls) => { const li = el("li", cls || ""); li.append(el("span", null, k), el("b", null, v)); kv.append(li); };
  add("残高の合計", yen(total));
  const dsum = [...debt.values()].reduce((a, b) => a + b, 0);
  if (dsum) add("カードの未払い", yen(dsum));
  const nb = bills().find((b) => b.payDate >= today && b.amount);
  if (nb) {
    const c = cards.get(nb.cardId);
    add(`次の引き落とし ${dueLabel(nb.payDate)}`, `${c ? c.name : ""} ${yen(nb.amount)}`, alerts.has(`bill_${nb.key}`) ? "warn" : "");
  }
  const pd = nextPayday();
  const est = salaryEstimate(pd.getFullYear(), pd.getMonth());
  add(`次の給料日 ${dueLabel(ymd(pd))}`, est.pay == null ? (est.n ? "見込みなし（勤怠の実績が取れると出します）" : "バイトなし") : `見込み ${yen(est.pay)}`);
  mb.append(kv);
  for (const [id, r] of money) {
    if (r.auto !== "salary" || !r.planned || r.date > today) continue;
    const b = el("button", "small primary wide", `${md(r.date)}の給料が入ったら、金額を入れる（${estText(r.estimate)}）`);
    b.type = "button";
    b.onclick = () => openMoney(id);
    mb.append(b);
  }
  if (alerts.size) for (const [id, a] of alerts) if (id.startsWith("bill_")) mb.append(el("p", "hint warn", `⚠ ${a.body}`));
}

// ---------- 勤怠の実績の取り込み（設定のバイトの下） ----------
const KINTAI_URL = "https://asia-northeast1-my-planner-808b1.cloudfunctions.net/kintai";
let kst = null; // サーバーから読んだ取得の状態
let kstAt = 0, kstBusy = false, kstErr = null, kPaste = null;
async function kintaiCall(op, post) {
  const tok = await currentUser.getIdToken();
  let res;
  try {
    res = await fetch(`${KINTAI_URL}?op=${op}`, { method: post ? "POST" : "GET", headers: { Authorization: "Bearer " + tok }, cache: "no-store" });
  } catch {
    throw new Error("勤怠のサーバーにつながりません。サーバーへの反映（firebase deploy）がまだか、通信が切れています。");
  }
  let j = null;
  try { j = await res.json(); } catch { /* 下で扱う */ }
  if (j && "stopped" in j) { kst = j; kstAt = Date.now(); }
  if (!res.ok) throw new Error((j && j.error) || (res.status === 404 ? "勤怠のサーバーがまだありません。サーバーへの反映（firebase deploy）をしてください。" : "うまく処理できませんでした。"));
  return j;
}
function rerenderKintai() {
  const old = document.getElementById("set_kintai");
  if (old) old.replaceWith(kintaiSection());
}
function kintaiLoad(force) {
  if (!currentUser || kstBusy || (!force && Date.now() - kstAt < 60000)) return;
  kstBusy = true;
  kintaiCall("status").then(() => { kstErr = null; }, (e) => { kstErr = e.message; }).finally(() => { kstBusy = false; kstAt = Date.now(); rerenderKintai(); });
}
const dtLabel = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]}) ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
function kintaiSection() {
  const sec = section("勤怠の実績（バイト先の勤怠システムから）");
  sec.id = "set_kintai";
  sec.append(el("p", "hint", "毎週水曜の朝、前の週にバイトがあれば「期間勤怠実績一覧」を1回だけ見にいきます（月の初めは「←」で前の月も）。取り込んだ実績はカレンダーの予定（💼✓）に反映し、給料の見込みも実績で計算します。予定とずれた日はカレンダーに⏱。"));
  if (!kst) kintaiLoad(false);
  const st = el("p", "kstat");
  if (kstErr) st.append(el("span", "warn", kstErr));
  else if (!kst) st.textContent = "状態を読み込み中…";
  else {
    const lines = [];
    if (!kst.hasSecret) lines.push("勤怠システムのIDとパスワードがまだサーバーに登録されていません（README の手順）。");
    if (kst.stopped) lines.push(`⚠ 自動の取得を止めています：${kst.reason || ""}`);
    lines.push(kst.lastOk ? `最後に取得：${dtLabel(kst.lastOk)}（${kst.lastSaved ?? 0}日分を更新）` : "まだ取得していません");
    if (kst.lastError && !kst.stopped) lines.push(`前回：${kst.lastError}`);
    lines.forEach((t, i) => { if (i) st.append(el("br")); st.append(el("span", /⚠|まだサーバー/.test(t) ? "warn" : null, t)); });
  }
  sec.append(st);
  const btns = el("div", "sbtns");
  const now = el("button", "small primary", "今すぐ取得");
  now.type = "button";
  const left = kst && kst.lastManual ? 3600000 - (Date.now() - kst.lastManual) : 0;
  now.disabled = kstBusy || !kst || kst.stopped || left > 0;
  if (left > 0) now.textContent = `今すぐ取得（あと${Math.ceil(left / 60000)}分）`;
  now.onclick = async () => {
    kstBusy = true; now.disabled = true; now.textContent = "取得中…（30秒ほど）";
    try {
      const j = await kintaiCall("fetch", true);
      const r = j.result || {};
      toast(r.stopped ? `止めました：${r.reason}` : r.error ? r.error : r.ok ? `取得しました（${r.saved}日分を更新）` : "取得しませんでした");
    } catch (e) { toast(e.message); }
    kstBusy = false; rerenderKintai();
  };
  btns.append(now);
  if (kst && kst.stopped) {
    const rb = el("button", "small", "自動の取得を再開");
    rb.type = "button";
    rb.onclick = async () => {
      if (!confirm("勤怠の自動取得を再開しますか？\n（ログインに失敗して止まったときは、先にサーバーのパスワードを直してください）")) return;
      try { await kintaiCall("resume", true); toast("再開しました"); } catch (e) { toast(e.message); }
      rerenderKintai();
    };
    btns.append(rb);
  }
  sec.append(btns);
  // 勤怠ページの本文（表・折りたたみの中の文字）。勤務の行の形を確かめるために Claude に渡す
  if (kst && kst.listBody) {
    const det = el("details", "kdiag");
    det.append(el("summary", null, "勤怠ページの本文（勤務の行の形を Claude に渡す）"));
    det.append(el("p", "hint", "一覧ページの文字と、表・折りたたみの中身の最初の部分です。名前など見せたくない文字があれば消してから、Claude に貼ってください。"));
    const pre = el("pre", null, kst.listBody);
    const cb = el("button", "small", "コピー");
    cb.type = "button";
    cb.onclick = () => navigator.clipboard.writeText(kst.listBody).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
    det.append(cb, pre);
    sec.append(det);
  }
  const shape = kst && (kst.diag || kst.listShape);
  if (shape) {
    const det = el("details", "kdiag");
    det.append(el("summary", null, kst.diag ? "読み取れなかったページの形（Claude に渡す）" : "一覧ページの形（前の月の自動取得に対応するとき Claude に渡す）"));
    det.append(el("p", "hint", "個人情報（名前・ID・勤務の中身）は含みません。「コピー」して Claude に貼ってください。"));
    const pre = el("pre", null, shape);
    const cb = el("button", "small", "コピー");
    cb.type = "button";
    cb.onclick = () => navigator.clipboard.writeText(shape).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
    det.append(cb, pre);
    sec.append(det);
  }
  // 貼り付け取り込み（自動で取れないとき・前の月の分など）
  const pd = el("details", "kpaste");
  if (kPaste) pd.open = true;
  pd.append(el("summary", null, "貼り付けで取り込む"));
  pd.append(el("p", "hint", "勤怠システム（スマホ版）の「期間勤怠実績一覧」を開き、画面の文字を全部コピーして貼ってください。上の「2026/12/1 -2026/12/31」の行も含めてください。"));
  const ta = el("textarea");
  ta.rows = 5;
  ta.placeholder = "ここに貼り付け";
  ta.value = kPaste ? kPaste.text : "";
  const rd = el("button", "small", "読み取る");
  rd.type = "button";
  const prev = el("div", "kprev");
  const show = () => {
    prev.textContent = "";
    if (!kPaste) return;
    const today = ymd(new Date());
    const days = kPaste.r.days.filter((d) => d.date <= today && (d.start || d.final));
    if (!days.length) { prev.append(el("p", "warn", "読み取れる日がありませんでした。一覧の画面の文字をそのまま貼ってください。")); return; }
    const ul = el("ul", "klist");
    for (const d of days) {
      const sh = KP.shiftOf(d);
      ul.append(el("li", null, `${md(d.date)}(${WEEK[parseYmd(d.date).getDay()]}) ${sh ? `${sh.start}〜${d.endNext ? "翌" : ""}${sh.end} 実働${hm(sh.worked)}` : d.label || "勤務なし"}・${d.status || "状態不明"}`));
    }
    const sv = el("button", "small primary", `${days.length}日分を保存`);
    sv.type = "button";
    sv.onclick = async () => {
      const puts = days.map((d) => setDoc(userDoc("kintai", d.date), { date: d.date, label: d.label, start: d.start, end: d.end, endNext: d.endNext, workMin: d.workMin, status: d.status, final: d.final, src: "paste", fetchedAt: serverTimestamp() }));
      try { await Promise.all(puts); toast(`${days.length}日分の実績を保存しました`); kPaste = null; rerenderKintai(); } catch (e) { saveError(e); }
    };
    prev.append(ul, sv);
  };
  rd.onclick = () => {
    if (!KP) { toast("読み取りの部品が読み込めていません。再読み込みしてください"); return; }
    const text = ta.value.slice(0, 200000);
    kPaste = { text, r: KP.parse(text, { today: ymd(new Date()) }) };
    show();
  };
  show();
  pd.append(ta, rd, prev);
  sec.append(pd);
  return sec;
}

// ---------- 設定の画面 ----------
function openSettings(focus) {
  showView("settings");
  renderSettings();
  if (focus) { const t = document.getElementById(`set_${focus}`); if (t) t.scrollIntoView({ block: "start" }); }
}
$("#settingsBtn").onclick = () => openSettings();
function field(label, input) {
  const w = el("div", "sfield");
  const l = el("label", null, label);
  if (!input.id) input.id = "f" + Math.random().toString(36).slice(2);
  l.htmlFor = input.id;
  w.append(l, input);
  return w;
}
function inp(type, value, attrs = {}) {
  const i = el("input");
  i.type = type;
  if (value != null) i.value = String(value);
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  return i;
}
function sel(options, value) {
  const s = el("select");
  for (const [v, t] of options) { const o = el("option", null, t); o.value = String(v); s.append(o); }
  s.value = value != null ? String(value) : String(options[0][0]);
  return s;
}
function saveBtn(text, fn) { const b = el("button", "small primary", text); b.type = "button"; b.onclick = fn; return b; }
const DAY_OPTS = [...Array(31)].map((_, i) => [i + 1, i === 30 ? "31日（月末）" : `${i + 1}日`]);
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

function renderSettings() {
  const box = $("#settingsBox");
  box.textContent = "";
  box.append(exportSection());
  // バイト（時給は時給1〜4の値だけ。どの時間がどの時給かと休憩は、勤怠の実績から自動で出す）
  const job = section("バイト（時給・休憩）");
  job.id = "set_job";
  job.append(el("p", "hint", "給料は、勤怠の実績の日ごとの「時給1〜4の時間」×下の時給で出します（法定外・週40h超・深夜は1.25倍）。まだ実績のない予定は、長さが一番近い実績の平均の時給で見込みます。休憩も実績のまま（実績のない予定は長さが近い実績の休憩）。"));
  const R = rates();
  const rin = ["1", "2", "3", "4"].map((k) => {
    const i = inp("number", R[k] ?? "", { inputmode: "numeric", min: "0", max: "100000", placeholder: k === "4" ? "使っていなければ空" : "" });
    job.append(field(`時給${k}（円）`, i));
    return [k, i];
  });
  job.append(saveBtn("時給を保存", () => {
    const v = {};
    for (const [k, i] of rin) v[k] = i.value === "" ? null : Math.max(0, Math.min(100000, Math.round(Number(i.value) || 0)));
    saveSettings({ rates: v }).then(() => toast("時給を保存しました"));
  }));
  box.append(job);
  box.append(kintaiSection());
  // 時間割
  const tt = section("時間割（学期・時限の時刻）");
  tt.id = "set_term";
  const t = cfg.term();
  const ts = inp("date", t.start || ""), te = inp("date", t.end || "");
  const r2 = el("div", "row2");
  r2.append(field("学期の始まり", ts), field("学期の終わり", te));
  tt.append(r2);
  const ps = [...cfg.periods()];
  while (ps.length < 7) ps.push({ s: "", e: "" });
  const pIn = ps.slice(0, 7).map((p, i) => {
    const row = el("div", "row3");
    const s = inp("time", p.s || "", { "aria-label": `${i + 1}限の始まり` }), e = inp("time", p.e || "", { "aria-label": `${i + 1}限の終わり` });
    row.append(el("span", "pl", `${i + 1}限`), s, el("span", null, "〜"), e);
    tt.append(row);
    return [s, e];
  });
  tt.append(saveBtn("時間割の設定を保存", () => {
    if (ts.value && te.value && te.value < ts.value) { toast("学期の終わりが始まりより前です"); return; }
    const periods = pIn.map(([s, e]) => ({ s: s.value, e: e.value })).filter((p) => p.s && p.e);
    if (!periods.length) { toast("時限の時刻を1つ以上入れてください"); return; }
    if (periods.some((p) => p.e <= p.s)) { toast("終わりが始まりより前の時限があります"); return; }
    saveSettings({ term: { start: ts.value || null, end: te.value || null }, periods }).then(() => toast("時間割の設定を保存しました"));
  }));
  const ob = el("button", "small", "時間割を開く");
  ob.type = "button";
  ob.onclick = openTimetable;
  tt.append(ob);
  box.append(tt);
  // 口座
  const ac = section("口座（お金がある場所）");
  ac.id = "set_acc";
  for (const [id, a] of [...accounts].sort(byOrder)) {
    const row = el("div", "srow");
    const name = inp("text", a.name, { maxlength: "30", "aria-label": "口座の名前" });
    const init = inp("number", a.initial ?? 0, { inputmode: "numeric", "aria-label": `${a.name}の最初の残高` });
    const r = el("div", "row2");
    r.append(field("名前", name), field("使い始めの残高（円）", init));
    row.append(r);
    const btns = el("div", "sbtns");
    btns.append(saveBtn("保存", () => {
      const n = name.value.trim().slice(0, 30);
      if (!n) { toast("名前を入れてください"); return; }
      updateDoc(userDoc("accounts", id), { name: n, initial: Math.round(Number(init.value) || 0) }).then(() => toast("口座を保存しました")).catch(saveError);
    }));
    const del = el("button", "small danger", "削除");
    del.type = "button";
    del.onclick = () => {
      const used = [...money].some(([, r]) => (r.from && r.from.id === id) || (r.to && r.to.id === id));
      if (used) { toast("記録で使っている口座は消せません（名前は変えられます）"); return; }
      if (confirm(`「${a.name}」を削除しますか？`)) deleteDoc(userDoc("accounts", id)).catch(saveError);
    };
    btns.append(del);
    row.append(btns);
    ac.append(row);
  }
  const nn = inp("text", "", { maxlength: "30", placeholder: "例：ゆうちょ銀行", "aria-label": "新しい口座の名前" });
  ac.append(field("口座を追加", nn), saveBtn("追加", () => {
    const n = nn.value.trim().slice(0, 30);
    if (!n) return;
    addDoc(userCol("accounts"), { name: n, kind: "bank", initial: 0, order: accounts.size + 1 }).then(() => toast("口座を追加しました")).catch(saveError);
  }));
  box.append(ac);
  // カード
  const cd = section("カード（後払い。カード番号は保存しません）");
  cd.id = "set_card";
  for (const [id, c] of [...cards].sort(byOrder)) {
    const row = el("div", "srow");
    row.append(el("h3", "srh", c.name));
    const name = inp("text", c.name, { maxlength: "30" });
    const brand = sel([["Visa", "Visa"], ["Mastercard", "Mastercard"], ["JCB", "JCB"], ["AMEX", "AMEX"], ["その他", "その他"]], c.brand || "Visa");
    const r1 = el("div", "row2");
    r1.append(field("名前", name), field("ブランド", brand));
    const close = sel([["", "未設定"], ...DAY_OPTS], c.closeDay ?? "");
    const pay = sel([["", "未設定"], ...DAY_OPTS], c.payDay ?? "");
    const r2b = el("div", "row2");
    r2b.append(field("締め日", close), field("引き落とし日", pay));
    const months = sel([[1, "翌月"], [2, "翌々月"]], c.payMonths || 1);
    const accSel = sel([...accounts].sort(byOrder).map(([aid, a]) => [aid, a.name]), c.payAccount || "acc_shiga");
    const r3 = el("div", "row2");
    r3.append(field("引き落としの月", months), field("引き落とし口座", accSel));
    const cancel = el("label", "check");
    const cb = inp("checkbox");
    cb.checked = !!c.cancel;
    cancel.append(cb, document.createTextNode(" 解約予定"));
    const quota = inp("number", c.quota ?? "", { inputmode: "numeric", min: "0", placeholder: "なし" });
    const qs = sel([...Array(12)].map((_, i) => [i + 1, i === 0 ? "1月始まり" : `${i + 1}月始まり（入会月など）`]), c.quotaStart || 1);
    const r4 = el("div", "row2");
    r4.append(field("年間の利用ノルマ（円）", quota), field("ノルマの年の区切り", qs));
    row.append(r1, r2b, r3, cancel, r4);
    const btns = el("div", "sbtns");
    btns.append(saveBtn("保存", () => {
      const n = name.value.trim().slice(0, 30);
      if (!n) { toast("名前を入れてください"); return; }
      updateDoc(userDoc("cards", id), {
        name: n, brand: brand.value, closeDay: close.value === "" ? null : Number(close.value), payDay: pay.value === "" ? null : Number(pay.value),
        payMonths: Number(months.value) || 1, payAccount: accSel.value, cancel: cb.checked,
        quota: quota.value === "" ? null : Math.max(0, Math.round(Number(quota.value) || 0)), quotaStart: Number(qs.value) || 1
      }).then(() => toast(`「${n}」を保存しました`)).catch(saveError);
    }));
    const del = el("button", "small danger", "削除");
    del.type = "button";
    del.onclick = () => {
      const used = [...money].some(([, r]) => (r.from && r.from.id === id) || (r.to && r.to.id === id)) || [...subs].some(([, s]) => s.pay && s.pay.id === id);
      if (used) { toast("記録やサブスクで使っているカードは消せません（「解約予定」にできます）"); return; }
      if (confirm(`「${c.name}」を削除しますか？`)) deleteDoc(userDoc("cards", id)).catch(saveError);
    };
    btns.append(del);
    row.append(btns);
    cd.append(row);
  }
  const cn = inp("text", "", { maxlength: "30", placeholder: "例：楽天カード", "aria-label": "新しいカードの名前" });
  cd.append(field("カードを追加", cn), saveBtn("追加", () => {
    const n = cn.value.trim().slice(0, 30);
    if (!n) return;
    addDoc(userCol("cards"), { name: n, brand: "Visa", closeDay: null, payDay: null, payMonths: 1, payAccount: "acc_shiga", bills: {}, order: cards.size + 1 }).then(() => toast("カードを追加しました")).catch(saveError);
  }));
  box.append(cd);
  // タグ
  const tg = section("タグ");
  tg.id = "set_tag";
  const tags = cfg.tags();
  tags.forEach((tag, i) => {
    const row = el("div", "row3");
    const n = inp("text", tag, { maxlength: "12", "aria-label": `タグ${i + 1}` });
    row.append(n, saveBtn("名前を変える", () => {
      const v = n.value.trim().slice(0, 12);
      if (!v || v === tag) return;
      if (tags.includes(v)) { toast("同じ名前のタグがあります"); return; }
      const next = tags.map((x) => (x === tag ? v : x));
      saveSettings({ tags: next });
      for (const [id, r] of money) if (r.tag === tag) updateDoc(doc(userCol("money"), id), { tag: v }).catch(saveError);
      for (const [id, s] of subs) if (s.tag === tag) updateDoc(doc(userCol("subs"), id), { tag: v }).catch(saveError);
      toast(`「${tag}」を「${v}」に変えました`);
    }));
    tg.append(row);
  });
  const tn = inp("text", "", { maxlength: "12", placeholder: "例：本", "aria-label": "新しいタグ" });
  tg.append(field("タグを追加", tn), saveBtn("追加", () => {
    const v = tn.value.trim().slice(0, 12);
    if (!v || tags.includes(v)) return;
    saveSettings({ tags: [...tags, v] }).then(() => { toast("タグを追加しました"); renderSettings(); });
  }));
  box.append(tg);
  const ab = el("p", "hint", "ログアウトは「メモ」の画面の一番下にあります");
  box.append(ab);
}
// 予定の見出しにつける印（バイト・テスト）
function evLabel(e) {
  return `${isJob(e) ? (e.kintai ? "💼✓ " : "💼 ") : e.test ? "📝 " : ""}${e.title || ""}`;
}

// ---------- 検索（タスク・予定・授業・メモ・お金） ----------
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
  if (!q) { box.append(el("p", "lphint", "文字を入れると、タスク・予定・バイト・授業・メモ・お金の記録から探します")); return; }
  const hit = (...xs) => xs.some((x) => typeof x === "string" && x.toLowerCase().includes(q));
  const groups = [];
  const today = ymd(new Date());
  const tk = [...tasks].filter(([, t]) => hit(t.title, t.note, ...(Array.isArray(t.subtasks) ? t.subtasks.map((x) => x.t) : [])))
    .sort((a, b) => (a[1].done - b[1].done) || (a[1].due || "9").localeCompare(b[1].due || "9"));
  groups.push(["タスク", tk.map(([id, t]) => [t.title, (t.due ? dueLabel(t.due) + (t.dueTime ? ` ${t.dueTime}` : "") : "期限なし") + (t.done ? "・完了" : ""), () => {
    allTasksOpen = true;
    store.set("planner.allTasks", "1");
    showView("home");
    renderHome();
    if (t.done) { const det = document.querySelector("#lists details"); if (det) det.open = true; }
  }])]);
  const ev = [...events].filter(([, e]) => hit(e.title)).sort((a, b) => b[1].date.localeCompare(a[1].date));
  groups.push(["予定・バイト", ev.map(([id, e]) => {
    const next = e.repeat ? (nextOccurrenceAt(e, Date.now()) || atOf(e.date, e.start || "00:00")) : null;
    const day = next ? ymd(next.toDate()) : e.date;
    return [e.title, `${dueLabel(day)} ${timeLabel(e)}${e.repeat ? "（繰り返し）" : ""}${e.date < today && !e.repeat ? "・過去" : ""}`, () => openDay(day)];
  })]);
  const cl = [...classes].filter(([, c]) => hit(c.title, c.teacher, c.room, c.memo));
  groups.push(["授業", cl.map(([id, c]) => [c.title, `${periodLabel(c)}${c.room ? `・${c.room}` : ""}`, () => openClassInfo(id)])]);
  const mo = [...money].filter(([, r]) => hit(r.item, r.tag, r.note)).sort((a, b) => (b[1].date || "").localeCompare(a[1].date || ""));
  groups.push(["お金", mo.map(([id, r]) => [r.item || MT[r.type], `${r.date ? dueLabel(r.date) : ""} ${yen(r.amount)}`, () => openMoney(id)])]);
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

// ---------- 最初の画面 ----------
showView(view);
syncWeekFromBtn();

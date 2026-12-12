// my-planner：自分専用のスケジュール・タスク管理
// データは Firebase（Googleログイン＋Firestore）に保存し、スマホとPCで同期する。

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp, Timestamp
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
  return ev.end ? `${ev.start}〜${ev.end}` : ev.start;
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

onAuthStateChanged(auth, (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  tasks = new Map();
  events = new Map();
  memos = new Map();
  currentUser = user;
  setPaused(null);
  if (!user) {
    $("#app").hidden = true;
    $("#landing").hidden = false;
    return;
  }
  $("#landing").hidden = true;
  $("#app").hidden = false;
  $("#who").textContent = user.displayName || user.email || "";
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
  }, onErr));
  unsubs.push(onSnapshot(memosCol, (snap) => {
    memos = new Map();
    snap.forEach((d) => memos.set(d.id, d.data()));
    renderMemos();
  }, onErr));
  // 通知が止まっているか（無料の範囲の8割に近づくとサーバーが止める）
  unsubs.push(onSnapshot(doc(db, "status", "notify"), (snap) => setPaused(snap.exists() ? snap.data() : null), (e) => console.warn(e)));
  syncNotifyBtn();
});

// ---------- 通知 ----------
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const notifyApi = "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
let messaging = null;

function syncNotifyBtn() {
  const granted = notifyApi && Notification.permission === "granted";
  $("#notifyBar").hidden = !currentUser || granted;
  if (currentUser && granted) ensureToken(false); // 許可済みなら、この端末の登録を最新にしておく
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
  document.querySelector('meta[name="theme-color"]').content = on ? "#fdecec" : "#ffffff";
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
  memo: { main: "#memoView", tab: "#tabMemo", title: "メモ" }
};
let view = VIEWS[store.get("planner.view")] ? store.get("planner.view") : "tasks";
function showView(v) {
  view = v;
  store.set("planner.view", v);
  for (const [key, x] of Object.entries(VIEWS)) {
    $(x.main).hidden = key !== v;
    if (key === v) $(x.tab).setAttribute("aria-current", "page");
    else $(x.tab).removeAttribute("aria-current");
  }
  $("#viewTitle").textContent = VIEWS[v].title;
  window.scrollTo(0, 0);
}
$("#tabTasks").onclick = () => { showView("tasks"); syncWeekFromBtn(); };
$("#tabSched").onclick = () => { showView("sched"); syncWeekFromBtn(); renderSchedule(); };
$("#tabAdd").onclick = () => { showView("add"); syncWeekFromBtn(); openAdd(addKind); };
$("#tabCal").onclick = () => { showView("cal"); syncWeekFromBtn(); };
$("#tabMemo").onclick = () => { showView("memo"); syncWeekFromBtn(); };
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
  longPress(body, () => itemMenu("task", id));
  li.append(check, body);
  return li;
}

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
function itemsOn(day) {
  const evs = [...events].filter(([, e]) => e.date === day)
    .sort((a, b) => (a[1].start || "").localeCompare(b[1].start || "") || createdMs(a[1]) - createdMs(b[1]));
  const tks = [...tasks].filter(([, t]) => t.due === day)
    .sort((a, b) => (a[1].done === b[1].done ? createdMs(a[1]) - createdMs(b[1]) : a[1].done ? 1 : -1));
  return { evs, tks };
}

function chip(text, cls) { return el("span", "chip " + cls, text); }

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
        ...evs.map(([, e]) => chip(e.title, "ev")),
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
    const li = el("li", "item event");
    const body = el("button", "body");
    body.type = "button";
    body.setAttribute("aria-label", `予定「${e.title}」（長押しで編集・削除）`);
    body.append(el("span", "time", timeLabel(e)), el("span", "title", e.title || ""));
    longPress(body, () => itemMenu("event", id));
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
    items.push({ kind: "event", id, it: e, s, e: Math.max(end, s + 20) });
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
    const b = el("button", "achip ev", e.title || "");
    b.type = "button";
    b.title = e.title || "";
    b.setAttribute("aria-label", `終日の予定「${e.title}」（長押しで編集・削除）`);
    longPress(b, () => itemMenu("event", id));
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
      const b = el("button", "blk " + (isEv ? "ev" : "tk" + (x.it.done ? " done" : "")));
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
      longPress(b, () => itemMenu(isEv ? "event" : "task", x.id));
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
  let h = Math.max(24 * 10, Math.floor(window.innerHeight - top - tab - 12));
  tl.style.height = `${h}px`;
  // 下の余白のぶん、まだスクロールできてしまうなら、その分だけ縮める
  const over = document.documentElement.scrollHeight - window.innerHeight;
  if (over > 0) {
    h = Math.max(24 * 10, h - over);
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
// mode: "add"（追加画面の中）または "edit"（編集ダイアログ）
let dlg = { kind: "task", id: null, mode: "add" };

function setKind(kind) {
  dlg.kind = kind;
  const isEv = kind === "event";
  $("#itemTitleLabel").textContent = isEv ? "予定" : "やること";
  $("#itemTitle").placeholder = isEv ? "例：ゼミ" : "例：レポート提出";
  $("#itemDateLabel").textContent = isEv ? "日付" : "期限（空欄なら期限なし）";
  $("#itemDate").required = isEv;
  $("#timeBox").hidden = !isEv;
  $("#dueTimeBox").hidden = isEv; // 締め切り時刻と繰り返しはタスクだけ
  syncNotifyHint();
}
function syncAllDay() { $("#timeRow").hidden = $("#itemAllDay").checked; syncNotifyHint(); }
$("#itemAllDay").onchange = syncAllDay;
// 時刻がないと通知できないので、そのときは切り替えを押せなくする
function syncNotifyHint() {
  const isEv = dlg.kind === "event";
  const hasTime = !!(isEv
    ? $("#itemDate").value && !$("#itemAllDay").checked && $("#itemStart").value
    : $("#itemDueTime").value); // タスクは時刻だけでもOK（日付は今日になる）
  $("#itemNotify").disabled = !hasTime;
  $("#notifyHint").textContent = hasTime ? "" : isEv ? "開始時刻を入れると通知できます" : "締め切り時刻を入れると通知できます";
}
for (const id of ["#itemDate", "#itemDueTime", "#itemStart"]) $(id).addEventListener("input", syncNotifyHint);

// 毎週の曜日・間隔
const wdButtons = [...document.querySelectorAll("#weeklyBox [data-wd]")];
function selectedDays() { return wdButtons.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => Number(b.dataset.wd)).sort(); }
function setDays(days) { for (const b of wdButtons) b.setAttribute("aria-pressed", String(days.includes(Number(b.dataset.wd)))); }
for (const b of wdButtons) b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
function syncRepeat() {
  const weekly = $("#itemRepeat").value === "weekly";
  $("#weeklyBox").hidden = !weekly;
  if (weekly && !selectedDays().length) {
    // はじめて「毎週」を選んだときは、期限の曜日（なければ今日の曜日）を選んでおく
    setDays([($("#itemDate").value ? parseYmd($("#itemDate").value) : new Date()).getDay()]);
  }
}
$("#itemRepeat").onchange = syncRepeat;

function fillItemForm(kind, id, presetDate) {
  const isEv = kind === "event";
  const data = id ? (isEv ? events.get(id) : tasks.get(id)) : null;
  setKind(kind);
  $("#itemHead").textContent = isEv ? "予定を編集" : "タスクを編集";
  $("#itemHead").hidden = dlg.mode === "add";
  $("#itemDelete").hidden = !id;
  $("#itemCancel").hidden = dlg.mode === "add";
  $("#itemTitle").value = data ? data.title || "" : "";
  $("#itemDate").value = data ? (isEv ? data.date : data.due) || "" : presetDate || "";
  $("#itemAllDay").checked = data && isEv ? !data.start : false;
  $("#itemStart").value = data && isEv ? data.start || "" : "";
  $("#itemEnd").value = data && isEv ? data.end || "" : "";
  $("#itemDueTime").value = data && !isEv ? data.dueTime || "" : "";
  $("#itemRepeat").value = data && !isEv && REPEAT[data.repeat] ? data.repeat : "";
  setDays(data && Array.isArray(data.repeatDays) ? data.repeatDays : []);
  $("#itemEvery").value = String(data && data.repeatEvery ? data.repeatEvery : 1);
  $("#itemNotify").checked = data ? data.notify !== false : true;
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

$("#itemForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#itemTitle").value.trim().slice(0, 100);
  if (!title) return;
  let date = $("#itemDate").value || null;
  if (dlg.kind === "event") {
    if (!date) { toast("日付を入れてください"); return; }
    const allDay = $("#itemAllDay").checked;
    let start = allDay ? null : $("#itemStart").value || null;
    let end = allDay ? null : $("#itemEnd").value || null;
    if (!start) end = null; // 開始なしは終日あつかい
    if (start && end && end < start) { toast("終了時刻が開始時刻より前になっています"); return; }
    const notify = $("#itemNotify").checked;
    const data = { title, date, start, end, notify, at: atOf(date, start) };
    if (dlg.id) updateDoc(doc(eventsCol, dlg.id), data).catch(saveError);
    else addDoc(eventsCol, { ...data, createdAt: serverTimestamp() }).catch(saveError);
  } else {
    const dueTime = $("#itemDueTime").value || null;
    if (!date && dueTime) date = ymd(new Date()); // 時刻だけ入れたときは今日の締め切り
    const repeat = $("#itemRepeat").value || null;
    if (repeat && !date) { toast("繰り返すときは、期限の日付を入れてください"); return; }
    const days = repeat === "weekly" ? selectedDays() : [];
    if (repeat === "weekly" && !days.length) { toast("繰り返す曜日を選んでください"); return; }
    const every = repeat === "weekly" ? Number($("#itemEvery").value) || 1 : 1;
    const old = dlg.id ? tasks.get(dlg.id) : null;
    const repeatDom = repeat === "monthly"
      ? (old && old.repeatDom && old.due === date ? old.repeatDom : parseYmd(date).getDate())
      : null;
    const data = {
      title, due: date, dueTime, notify: $("#itemNotify").checked, at: atOf(date, dueTime),
      repeat, repeatDom,
      repeatDays: repeat === "weekly" ? days : null,
      repeatEvery: repeat === "weekly" ? every : null,
      // 2週ごとなどの数え始め（この週を1回目とする）
      repeatAnchor: repeat === "weekly" ? (old && old.repeatAnchor && old.repeatEvery === every ? old.repeatAnchor : date) : null
    };
    if (dlg.id) updateDoc(doc(tasksCol, dlg.id), data).catch(saveError);
    else addDoc(tasksCol, { ...data, done: false, createdAt: serverTimestamp() }).catch(saveError);
  }
  if (dlg.mode === "add") {
    toast(`${dlg.kind === "event" ? "予定" : "タスク"}を追加しました`);
    fillItemForm(dlg.kind, null, dlg.kind === "event" ? date : "");
    $("#itemTitle").focus();
  } else {
    $("#itemDialog").close();
  }
});
$("#itemCancel").onclick = () => $("#itemDialog").close();
function deleteItem(kind, id) {
  const what = kind === "event" ? "予定" : "タスク";
  if (!confirm(`この${what}を削除しますか？（元に戻せません）`)) return false;
  deleteDoc(doc(kind === "event" ? eventsCol : tasksCol, id)).catch(saveError);
  return true;
}
$("#itemDelete").onclick = () => {
  if (dlg.id && deleteItem(dlg.kind, dlg.id)) $("#itemDialog").close();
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

let mdlg = { id: null, mode: "add" };
function fillMemoForm(id) {
  const m = id ? memos.get(id) : null;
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
  if (!title || !memosCol) return;
  const data = { kind: "note", title, body: $("#memoBody").value.slice(0, 2000), updatedAt: serverTimestamp() };
  if (mdlg.id) updateDoc(doc(memosCol, mdlg.id), data).catch(saveError);
  else addDoc(memosCol, { ...data, createdAt: serverTimestamp() }).catch(saveError);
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
  deleteDoc(doc(memosCol, id)).catch(saveError);
  return true;
}
$("#memoDelete").onclick = () => {
  if (mdlg.id && deleteMemo(mdlg.id)) $("#memoDialog").close();
};

// ---------- 追加画面（タスク・予定・メモの追加はここだけ） ----------
let addKind = ["task", "event", "memo"].includes(store.get("planner.addKind")) ? store.get("planner.addKind") : "task";
function openAdd(kind) {
  addKind = kind;
  store.set("planner.addKind", kind);
  for (const [k, id] of [["task", "#addKindTask"], ["event", "#addKindEvent"], ["memo", "#addKindMemo"]]) {
    $(id).setAttribute("aria-pressed", String(k === kind));
  }
  const host = $("#addHost");
  if (kind === "memo") {
    if ($("#itemForm").parentElement === host) $("#itemDialog").append($("#itemForm"));
    host.append($("#memoForm"));
    mdlg = { id: null, mode: "add" };
    fillMemoForm(null);
  } else {
    if ($("#memoForm").parentElement === host) $("#memoDialog").append($("#memoForm"));
    host.append($("#itemForm"));
    dlg = { kind, id: null, mode: "add" };
    fillItemForm(kind, null, kind === "event" ? ymd(new Date()) : "");
  }
}
$("#addKindTask").onclick = () => openAdd("task");
$("#addKindEvent").onclick = () => openAdd("event");
$("#addKindMemo").onclick = () => openAdd("memo");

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
function itemMenu(kind, id) {
  const it = kind === "event" ? events.get(id) : tasks.get(id);
  if (!it) return;
  openMenu(it.title || "", () => openDialog(kind, id), () => deleteItem(kind, id));
}
function memoMenu(id) {
  const m = memos.get(id);
  if (!m) return;
  openMenu(m.title || "", () => openMemo(id), () => deleteMemo(id));
}

// 日付が変わったら「今日」「期限切れ」を更新する
let lastDay = ymd(new Date());
setInterval(() => {
  const d = ymd(new Date());
  if (d !== lastDay) { lastDay = d; renderAll(); }
}, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { renderAll(); if (currentUser) syncNotifyBtn(); } });

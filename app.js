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
function repeatLabel(t) {
  if (!t.repeat || !REPEAT[t.repeat]) return "";
  if (t.repeat === "weekly" && t.due) return `毎週${WEEK[parseYmd(t.due).getDay()]}曜`;
  if (t.repeat === "monthly" && t.due) return `毎月${t.repeatDom || parseYmd(t.due).getDate()}日`;
  return REPEAT[t.repeat];
}
// 次の回の期限（もう過ぎた日は飛ばして、今日以降にする）
function nextDue(due, repeat, dom) {
  const today = ymd(new Date());
  let d = parseYmd(due);
  const step = () => {
    if (repeat === "daily") d = addDays(d, 1);
    else if (repeat === "weekdays") { do d = addDays(d, 1); while (d.getDay() === 0 || d.getDay() === 6); }
    else if (repeat === "weekly") d = addDays(d, 7);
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
let unsubs = [];
let currentUser = null;

onAuthStateChanged(auth, (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  tasks = new Map();
  events = new Map();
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
  renderCalendar();
}

// ---------- 下のタブ ----------
let view = store.get("planner.view") === "cal" ? "cal" : "tasks";
function showView(v) {
  view = v;
  store.set("planner.view", v);
  $("#tasksView").hidden = v !== "tasks";
  $("#calView").hidden = v !== "cal";
  $("#viewTitle").textContent = v === "tasks" ? "タスク" : "カレンダー";  for (const [id, key] of [["#tabTasks", "tasks"], ["#tabCal", "cal"]]) {
    if (key === v) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
}
$("#tabTasks").onclick = () => { showView("tasks"); syncWeekFromBtn(); };
$("#tabCal").onclick = () => { showView("cal"); syncWeekFromBtn(); };
showView(view);

// ---------- タスク ----------
$("#addForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#newTitle").value.trim().slice(0, 100);
  if (!title || !tasksCol) return;
  const dueTime = $("#newTime").value || null;
  // 時刻だけ入れたときは今日の締め切りにする
  const due = $("#newDue").value || (dueTime ? ymd(new Date()) : null);
  addDoc(tasksCol, {
    title, due, dueTime, notify: true, at: atOf(due, dueTime), done: false, createdAt: serverTimestamp()
  }).catch(saveError);
  $("#newTitle").value = "";
  $("#newTime").value = "";
  $("#newTitle").focus();
});

function toggleDone(id) {
  const t = tasks.get(id);
  if (!t) return;
  if (!t.done) {
    const upd = { done: true, doneAt: serverTimestamp() };
    // 繰り返しタスクは、完了したら次の回を作る
    if (t.repeat && REPEAT[t.repeat] && t.due && !t.nextId) {
      const due = nextDue(t.due, t.repeat, t.repeatDom);
      const next = doc(tasksCol);
      upd.nextId = next.id;
      setDoc(next, {
        title: t.title, due, dueTime: t.dueTime || null, notify: t.notify !== false,
        at: atOf(due, t.dueTime), repeat: t.repeat, repeatDom: t.repeatDom || null,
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
  body.setAttribute("aria-label", `「${t.title}」を編集`);
  body.append(el("span", "title", t.title || ""));
  if (t.due) {
    const cls = !t.done && t.due < today ? "due late" : t.due === today ? "due today" : "due";
    body.append(el("span", cls, dueLabel(t.due) + (t.dueTime ? ` ${t.dueTime}` : "")));
  }
  if (t.dueTime) body.append(el("span", "dtime", `${t.dueTime}まで`)); // カレンダーの一覧用
  if (repeatLabel(t)) body.append(el("span", "rep", `↻ ${repeatLabel(t)}`));
  body.onclick = () => openDialog("task", id);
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
let calMode = ["week", "day"].includes(store.get("planner.calMode")) ? store.get("planner.calMode") : "month";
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
  $("#modeDay").setAttribute("aria-pressed", String(calMode === "day"));
  syncWeekFromBtn();
  if (calMode !== "day") scrolledDay = null;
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
  } else if (calMode === "day") {
    renderDay(grid, today);
  } else {
    weekCursor = new Date(cursor);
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
      const add = el("button", "small", "＋");
      add.type = "button";
      add.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日に追加`);
      add.onclick = () => openDialog("event", null, key);
      head.append(lab, add);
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
    body.setAttribute("aria-label", `予定「${e.title}」を編集`);
    body.append(el("span", "time", timeLabel(e)), el("span", "title", e.title || ""));
    body.onclick = () => openDialog("event", id);
    li.append(body);
    ul.append(li);
  }
  for (const [id, t] of tks) ul.append(taskRow(id, t, today));
  if (!evs.length && !tks.length) ul.append(el("li", "none", "予定なし"));
  return ul;
}

// ---------- 1日の画面（時間の目盛りに予定を並べる） ----------
const HOUR_PX = 48;            // 1時間の高さ
let scrolledDay = null;        // 開いたときに1回だけ見やすい位置へ動かす
let weekCursor = null;         // 週表示に戻ったとき、元の週を出すため
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const pad2 = (n) => String(n).padStart(2, "0");

function openDay(key) {
  selected = key;
  cursor = parseYmd(key);
  calMode = "day";
  store.set("planner.calMode", "day");
  renderCalendar();
}

function renderDay(grid, today) {
  const key = selected;
  const d = parseYmd(key);
  $("#calLabel").textContent = `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
  grid.className = "day";
  const { evs, tks } = itemsOn(key);

  const head = el("div", "dhead");
  head.append(el("h2", null, key === today ? "今日の予定" : `${d.getMonth() + 1}月${d.getDate()}日の予定`));
  const addEv = el("button", "primary small", "＋ 予定");
  addEv.type = "button";
  addEv.onclick = () => openDialog("event", null, key);
  const addTk = el("button", "small", "＋ タスク");
  addTk.type = "button";
  addTk.onclick = () => openDialog("task", null, key);
  head.append(addEv, addTk);

  // 終日の予定と、時刻のないタスク
  const allDay = el("div", "allday");
  allDay.append(el("span", "alllabel", "終日"));
  const allList = el("div", "alllist");
  for (const [id, e] of evs.filter(([, e]) => !e.start)) {
    const b = el("button", "achip ev", e.title || "");
    b.type = "button";
    b.setAttribute("aria-label", `終日の予定「${e.title}」を編集`);
    b.onclick = () => openDialog("event", id);
    allList.append(b);
  }
  for (const [id, t] of tks.filter(([, t]) => !t.dueTime)) {
    const b = el("button", "achip tk" + (t.done ? " done" : ""), t.title || "");
    b.type = "button";
    b.setAttribute("aria-label", `タスク「${t.title}」を編集`);
    b.onclick = () => openDialog("task", id);
    allList.append(b);
  }
  if (!allList.children.length) allList.append(el("span", "anone", "なし"));
  allDay.append(allList);

  // 時間の目盛り
  const tl = el("div", "tl");
  tl.style.height = `${24 * HOUR_PX}px`;
  for (let h = 0; h < 24; h++) {
    const slot = el("button", "slot");
    slot.type = "button";
    slot.style.top = `${h * HOUR_PX}px`;
    slot.style.height = `${HOUR_PX}px`;
    slot.setAttribute("aria-label", `${h}時に予定を追加`);
    slot.onclick = () => openDialog("event", null, key, `${pad2(h)}:00`);
    slot.append(el("span", "hlabel", `${h}:00`));
    tl.append(slot);
  }

  // 時刻のある予定とタスクを、重なりを考えて横に並べる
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
    items.push({ kind: "task", id, it: t, s, e: s + 25 });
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
  for (const x of items) {
    const isEv = x.kind === "event";
    const b = el("button", "blk " + (isEv ? "ev" : "tk" + (x.it.done ? " done" : "")));
    b.type = "button";
    b.style.top = `${(x.s / 60) * HOUR_PX}px`;
    b.style.height = `${Math.max(((x.e - x.s) / 60) * HOUR_PX - 2, 18)}px`;
    b.style.left = `calc(var(--gut) + (100% - var(--gut)) * ${x.col} / ${x.n})`;
    b.style.width = `calc((100% - var(--gut)) / ${x.n} - 3px)`;
    const when = isEv ? timeLabel(x.it) : `${x.it.dueTime} 締切`;
    b.setAttribute("aria-label", `${when} ${x.it.title || ""}を編集`);
    b.append(el("span", "btime", when), el("span", "btitle", x.it.title || ""));
    if (x.e - x.s < 45) b.classList.add("short"); // 短い予定は1行で表示
    b.onclick = () => openDialog(isEv ? "event" : "task", x.id);
    tl.append(b);
  }

  // 今の時刻の線
  let nowMin = null;
  if (key === today) {
    const n = new Date();
    nowMin = n.getHours() * 60 + n.getMinutes();
    const line = el("div", "nowline");
    line.style.top = `${(nowMin / 60) * HOUR_PX}px`;
    tl.append(line);
  }

  grid.append(head, allDay, tl);

  // 開いたときは、今の時刻（今日）か最初の予定（なければ8時）が見える位置へ
  if (scrolledDay !== key) {
    scrolledDay = key;
    const target = nowMin != null ? nowMin - 60 : items.length ? items[0].s - 30 : 8 * 60;
    requestAnimationFrame(() => {
      const y = tl.getBoundingClientRect().top + window.scrollY + (Math.max(0, target) / 60) * HOUR_PX - 140;
      window.scrollTo(0, Math.max(0, y));
    });
  }
}

function move(dir) {
  if (calMode === "month") {
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
    // 選んでいる日も同じ月に合わせる（その月の同じ日。なければ末日）
    const s = parseYmd(selected);
    const lastDay = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
    selected = ymd(new Date(cursor.getFullYear(), cursor.getMonth(), Math.min(s.getDate(), lastDay)));
  } else if (calMode === "day") {
    cursor = addDays(cursor, dir);
    selected = ymd(cursor);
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
  // 1日の画面から週に戻るときは、元の週をそのまま出す
  if (m === "week" && weekCursor) {
    const start = weekFrom === "today" ? weekCursor : addDays(weekCursor, -weekCursor.getDay());
    const diff = Math.round((parseYmd(selected) - start) / 86400000);
    if (diff >= 0 && diff < 7) cursor = new Date(weekCursor);
  }
  renderCalendar();
}
$("#modeMonth").onclick = () => setMode("month");
$("#modeWeek").onclick = () => setMode("week");
$("#modeDay").onclick = () => setMode("day");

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

// ---------- 追加・編集ダイアログ（予定とタスク共通） ----------
let dlg = { kind: "event", id: null };

function setKind(kind) {
  dlg.kind = kind;
  const isEv = kind === "event";
  $("#kindEvent").setAttribute("aria-pressed", String(isEv));
  $("#kindTask").setAttribute("aria-pressed", String(!isEv));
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
  const hasTime = !!$("#itemDate").value && (isEv
    ? !$("#itemAllDay").checked && !!$("#itemStart").value
    : !!$("#itemDueTime").value);
  $("#itemNotify").disabled = !hasTime;
  $("#notifyHint").textContent = hasTime ? "" : isEv ? "開始時刻を入れると通知できます" : "期限の日付と時刻を入れると通知できます";
}
for (const id of ["#itemDate", "#itemDueTime", "#itemStart"]) $(id).addEventListener("input", syncNotifyHint);
$("#kindEvent").onclick = () => setKind("event");
$("#kindTask").onclick = () => setKind("task");

function openDialog(kind, id, presetDate, presetStart) {
  dlg = { kind, id };
  setKind(kind);
  $("#kindSeg").hidden = !!id; // 編集のときは種類を変えられない
  $("#itemDelete").hidden = !id;
  const isEv = kind === "event";
  const data = id ? (isEv ? events.get(id) : tasks.get(id)) : null;
  $("#itemHead").textContent = id ? (isEv ? "予定を編集" : "タスクを編集") : "追加";
  $("#itemTitle").value = data ? data.title || "" : "";
  $("#itemDate").value = data ? (isEv ? data.date : data.due) || "" : presetDate || "";
  $("#itemAllDay").checked = data && isEv ? !data.start : false;
  $("#itemStart").value = data && isEv ? data.start || "" : "";
  $("#itemEnd").value = data && isEv ? data.end || "" : "";
  $("#itemDueTime").value = data && !isEv ? data.dueTime || "" : "";
  $("#itemRepeat").value = data && !isEv && REPEAT[data.repeat] ? data.repeat : "";
  if (!data && presetStart) {
    // 1日の画面で時間の目盛りを押したときは、その時刻から1時間の予定にする
    $("#itemStart").value = presetStart;
    const h = toMin(presetStart) / 60;
    $("#itemEnd").value = h >= 23 ? "23:59" : `${pad2(h + 1)}:00`;
  }
  $("#itemNotify").checked = data ? data.notify !== false : true;
  syncAllDay();
  $("#itemDialog").showModal();
  if (!id) $("#itemTitle").focus();
}

$("#itemForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#itemTitle").value.trim().slice(0, 100);
  if (!title) return;
  const date = $("#itemDate").value || null;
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
    const dueTime = date ? $("#itemDueTime").value || null : null;
    const repeat = $("#itemRepeat").value || null;
    if (repeat && !date) { toast("繰り返すときは、期限の日付を入れてください"); return; }
    const old = dlg.id ? tasks.get(dlg.id) : null;
    const repeatDom = repeat === "monthly"
      ? (old && old.repeatDom && old.due === date ? old.repeatDom : parseYmd(date).getDate())
      : null;
    const data = { title, due: date, dueTime, notify: $("#itemNotify").checked, at: atOf(date, dueTime), repeat, repeatDom };
    if (dlg.id) updateDoc(doc(tasksCol, dlg.id), data).catch(saveError);
    else addDoc(tasksCol, { ...data, done: false, createdAt: serverTimestamp() }).catch(saveError);
  }
  $("#itemDialog").close();
});
$("#itemCancel").onclick = () => $("#itemDialog").close();
$("#itemDelete").onclick = () => {
  if (!dlg.id) return;
  const what = dlg.kind === "event" ? "予定" : "タスク";
  if (!confirm(`この${what}を削除しますか？（元に戻せません）`)) return;
  deleteDoc(doc(dlg.kind === "event" ? eventsCol : tasksCol, dlg.id)).catch(saveError);
  $("#itemDialog").close();
};

// 日付が変わったら「今日」「期限切れ」を更新する
let lastDay = ymd(new Date());
setInterval(() => {
  const d = ymd(new Date());
  if (d !== lastDay) { lastDay = d; renderAll(); }
}, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { renderAll(); if (currentUser) syncNotifyBtn(); } });

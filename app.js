// my-planner：自分専用のスケジュール・タスク管理
// データは Firebase（Googleログイン＋Firestore）に保存し、スマホとPCで同期する。

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp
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

onAuthStateChanged(auth, (user) => {
  unsubs.forEach((u) => u());
  unsubs = [];
  tasks = new Map();
  events = new Map();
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
});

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
  const due = $("#newDue").value || null;
  addDoc(tasksCol, { title, due, done: false, createdAt: serverTimestamp() }).catch(saveError);
  $("#newTitle").value = "";
  $("#newTitle").focus();
});

function toggleDone(id) {
  const t = tasks.get(id);
  if (!t) return;
  updateDoc(doc(tasksCol, id), { done: !t.done, doneAt: t.done ? null : serverTimestamp() }).catch(saveError);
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
    body.append(el("span", cls, dueLabel(t.due)));
  }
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
      cell.onclick = () => { selected = key; renderCalendar(); };
      grid.append(cell);
    }
    renderDayPanel();
    $("#dayPanel").hidden = false;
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
      const lab = el("span", "wdate" + (wd === 0 ? " sun" : wd === 6 ? " sat" : ""), `${d.getMonth() + 1}/${d.getDate()}(${WEEK[wd]})`);
      const add = el("button", "small", "＋");
      add.type = "button";
      add.setAttribute("aria-label", `${d.getMonth() + 1}月${d.getDate()}日に追加`);
      add.onclick = () => openDialog("event", null, key);
      head.append(lab, add);
      row.append(head, dayList(key, today));
      grid.append(row);
    }
    $("#dayPanel").hidden = true;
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

function renderDayPanel() {
  const p = $("#dayPanel");
  p.textContent = "";
  const d = parseYmd(selected);
  const head = el("div", "dhead");
  head.append(el("h2", null, `${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]})`));
  const addEv = el("button", "primary small", "＋ 予定");
  addEv.type = "button";
  addEv.onclick = () => openDialog("event", null, selected);
  const addTk = el("button", "small", "＋ タスク");
  addTk.type = "button";
  addTk.onclick = () => openDialog("task", null, selected);
  head.append(addEv, addTk);
  p.append(head, dayList(selected, ymd(new Date())));
}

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
}
function syncAllDay() { $("#timeRow").hidden = $("#itemAllDay").checked; }
$("#itemAllDay").onchange = syncAllDay;
$("#kindEvent").onclick = () => setKind("event");
$("#kindTask").onclick = () => setKind("task");

function openDialog(kind, id, presetDate) {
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
    const data = { title, date, start, end };
    if (dlg.id) updateDoc(doc(eventsCol, dlg.id), data).catch(saveError);
    else addDoc(eventsCol, { ...data, createdAt: serverTimestamp() }).catch(saveError);
  } else {
    if (dlg.id) updateDoc(doc(tasksCol, dlg.id), { title, due: date }).catch(saveError);
    else addDoc(tasksCol, { title, due: date, done: false, createdAt: serverTimestamp() }).catch(saveError);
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
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderAll(); });

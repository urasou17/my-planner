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
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
function dueLabel(due) {
  const [y, m, d] = due.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const label = `${m}/${d}(${WEEK[date.getDay()]})`;
  return y === new Date().getFullYear() ? label : `${y}/${label}`;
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

// ---------- タスク ----------
let tasks = new Map();
let unsubscribe = null;
let tasksCol = null;

onAuthStateChanged(auth, (user) => {
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  tasks = new Map();
  if (!user) {
    $("#app").hidden = true;
    $("#landing").hidden = false;
    return;
  }
  $("#landing").hidden = true;
  $("#app").hidden = false;
  $("#who").textContent = user.displayName || user.email || "";
  tasksCol = collection(db, "users", user.uid, "tasks");
  $("#syncMsg").textContent = "読み込み中…";
  render();
  unsubscribe = onSnapshot(tasksCol, (snap) => {
    tasks = new Map();
    snap.forEach((d) => tasks.set(d.id, d.data()));
    $("#syncMsg").textContent = "";
    render();
  }, (e) => {
    console.error(e);
    $("#syncMsg").textContent = e && e.code === "permission-denied"
      ? "データを読み込めません（Firestore のルールを確認してください）"
      : "データを読み込めませんでした。ページを開き直してください。";
  });
});

$("#addForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#newTitle").value.trim().slice(0, 100);
  if (!title || !tasksCol) return;
  const due = $("#newDue").value || null;
  addDoc(tasksCol, { title, due, done: false, createdAt: serverTimestamp() }).catch(saveError);
  $("#newTitle").value = "";
  $("#newTitle").focus();
});

function taskRef(id) { return doc(tasksCol, id); }
function toggleDone(id) {
  const t = tasks.get(id);
  if (!t) return;
  updateDoc(taskRef(id), { done: !t.done, doneAt: t.done ? null : serverTimestamp() }).catch(saveError);
}

// 編集ダイアログ
let editingId = null;
function openEdit(id) {
  const t = tasks.get(id);
  if (!t) return;
  editingId = id;
  $("#editTitle").value = t.title || "";
  $("#editDue").value = t.due || "";
  $("#editDialog").showModal();
}
$("#editForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("#editTitle").value.trim().slice(0, 100);
  if (!title || !editingId) return;
  updateDoc(taskRef(editingId), { title, due: $("#editDue").value || null }).catch(saveError);
  $("#editDialog").close();
});
$("#editCancel").onclick = () => $("#editDialog").close();
$("#editDelete").onclick = () => {
  if (!editingId) return;
  if (!confirm("このタスクを削除しますか？（元に戻せません）")) return;
  deleteDoc(taskRef(editingId)).catch(saveError);
  $("#editDialog").close();
};

// ---------- 表示 ----------
function taskRow(id, t, today) {
  const li = el("li", "task" + (t.done ? " done" : ""));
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
  body.onclick = () => openEdit(id);
  li.append(check, body);
  return li;
}

function render() {
  const today = ymd(new Date());
  const groups = { late: [], today: [], later: [], none: [], done: [] };
  for (const [id, t] of tasks) {
    if (t.done) groups.done.push([id, t]);
    else if (!t.due) groups.none.push([id, t]);
    else if (t.due < today) groups.late.push([id, t]);
    else if (t.due === today) groups.today.push([id, t]);
    else groups.later.push([id, t]);
  }
  const created = (t) => (t.createdAt && t.createdAt.toMillis ? t.createdAt.toMillis() : Date.now());
  const byDue = (a, b) => (a[1].due < b[1].due ? -1 : a[1].due > b[1].due ? 1 : created(a[1]) - created(b[1]));
  groups.late.sort(byDue);
  groups.today.sort(byDue);
  groups.later.sort(byDue);
  groups.none.sort((a, b) => created(a[1]) - created(b[1]));
  const doneAt = (t) => (t.doneAt && t.doneAt.toMillis ? t.doneAt.toMillis() : Date.now());
  groups.done.sort((a, b) => doneAt(b[1]) - doneAt(a[1]));

  const sections = [
    ["late", "期限切れ"], ["today", "今日"], ["later", "これから"], ["none", "期限なし"]
  ];
  const list = $("#lists");
  list.textContent = "";
  let open = 0;
  for (const [key, name] of sections) {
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

// 日付が変わったら「今日」「期限切れ」を更新する
let lastDay = ymd(new Date());
setInterval(() => {
  const d = ymd(new Date());
  if (d !== lastDay) { lastDay = d; render(); }
}, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });

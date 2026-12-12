// 通知のしくみの中身（Firebase に依存する部分は index.js から渡す）
// - 60分ごとに「次の約1時間に送る通知」を探して、ちょうどの時刻に予約する
// - タスク・予定が追加/変更されたときも、1時間以内に送る通知があればすぐ予約する
// - 予約した時刻になったら、その時点の内容を確かめてから通知を送る
// - 無料の範囲の8割に近づいたら通知を止め、最後に1回だけ知らせる

const MIN = 60 * 1000;
const OFFSETS = [60, 5];          // タスク・予定は何分前に通知するか
const WINDOW = 65 * MIN;          // 1回の確認で予約する範囲（60分＋予備5分）
const COLS = ["tasks", "events", "memos"];
const MAX_OFFSET = 7 * 24 * 60;   // サブスクは最大1週間前まで選べる（分）
const ITEM_MAX_OFFSET = 2 * 24 * 60; // タスク・予定は最大2日前まで（「1日前」「前日の夜9時」など）
const REC_GRACE = 10 * MIN;       // 繰り返しの予定は、開始から10分たったら次の回へ進める
// サブスクの支払日が過ぎたら、次の支払日に進める（当日の通知を送り終えてから）
const ADVANCE_GRACE = 2 * 60 * MIN;
const APP_URL = "https://urasou17.github.io/my-planner/";

// 無料の範囲（2026年12月時点）。Firestore は1日ごと、それ以外は1か月ごとに戻る。
const FREE = { reads: 50000, writes: 20000, deletes: 20000, invocations: 2000000, taskOps: 1000000 };
const LIMIT_RATIO = 0.8;
// 無料の範囲の「1日」「1か月」は米国太平洋時間で区切られるので、それに合わせて数える
const QUOTA_TZ = "America/Los_Angeles";

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: QUOTA_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
function dayKey(ms) { return dayFmt.format(new Date(ms)); }       // 例: 2026-12-12
function monthKey(ms) { return dayKey(ms).slice(0, 7); }          // 例: 2026-12

// keyFn の値が次に変わる時刻（＝無料の範囲が戻る時刻）を分単位で求める
function nextChange(keyFn, ms) {
  const k = keyFn(ms);
  let t = ms - (ms % MIN);
  while (keyFn(t) === k) t += 60 * MIN;  // 1時間ずつ進める
  t -= 60 * MIN;
  while (keyFn(t) === k) t += MIN;       // 1分ずつ詰める
  return t;
}

function jstLabel(ms) {
  return new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// 何分前に通知するか（本人が選んだタイミング。選んでいない古いデータは1時間前と5分前）
function offsetsOf(col, it) {
  if (col !== "memos" && !Array.isArray(it && it.offsets)) return OFFSETS;
  const max = col === "memos" ? MAX_OFFSET : ITEM_MAX_OFFSET;
  const o = Array.isArray(it && it.offsets) ? it.offsets : [];
  return o.filter((m) => Number.isInteger(m) && m >= 0 && m <= max).slice(0, 4);
}

// 締め切り（開始）時刻 at に対して、(now, now + horizon] に入る通知
function remindersFor(atMs, nowMs, horizon, offsets = OFFSETS) {
  return offsets
    .map((offset) => ({ offset, time: atMs - offset * MIN }))
    .filter((r) => r.time > nowMs && r.time <= nowMs + horizon);
}

function shouldNotify(col, it) {
  if (!(it && it.notify === true && it.at)) return false;
  if (col === "tasks") return !it.done;
  if (col === "memos") return it.kind === "sub" && offsetsOf(col, it).length > 0;
  return true;
}

// 日付 "YYYY-MM-DD" ＋ 時刻 "HH:MM"（日本時間）→ ミリ秒
function jstMs(day, time) { return Date.parse(`${day}T${time || "09:00"}:00+09:00`); }
function ymdJst(ms) { return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10); }
// サブスクの次の支払日（毎月は同じ日、ない日は月末。毎年は同じ月日）
function nextPayDate(day, cycle, dom) {
  const [y, m, d] = day.split("-").map(Number);
  const months = cycle === "yearly" ? 12 : 1;
  const ny = y + Math.floor((m - 1 + months) / 12);
  const nm = ((m - 1 + months) % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(dom || d, last);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

// 繰り返しの予定（アプリの occursOn と同じ考え方。日付は日本時間の "YYYY-MM-DD"）
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const wdOf = (day) => new Date(dayMs(day)).getUTCDay();
const addDay = (day, n) => new Date(dayMs(day) + n * 86400000).toISOString().slice(0, 10);
function occursOn(ev, day) {
  if (!ev.date || day < ev.date) return false;
  if (Array.isArray(ev.skip) && ev.skip.includes(day)) return false; // 「この日だけ削除」した日
  if (day === ev.date) return true;
  if (ev.repeatUntil && day > ev.repeatUntil) return false;
  const wd = wdOf(day);
  if (ev.repeat === "daily") return true;
  if (ev.repeat === "weekdays") return wd !== 0 && wd !== 6;
  if (ev.repeat === "weekly") {
    const days = Array.isArray(ev.repeatDays) && ev.repeatDays.length ? ev.repeatDays : [wdOf(ev.date)];
    if (!days.includes(wd)) return false;
    const every = ev.repeatEvery > 1 ? ev.repeatEvery : 1;
    const a = ev.repeatAnchor || ev.date;
    const weekStart = (d) => dayMs(d) - wdOf(d) * 86400000;
    return Math.round((weekStart(day) - weekStart(a)) / (7 * 86400000)) % every === 0;
  }
  if (ev.repeat === "monthly") {
    const [y, m, d] = day.split("-").map(Number);
    const dom = ev.repeatDom || Number(ev.date.slice(8, 10));
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return d === Math.min(dom, last);
  }
  return false;
}
// 次の回の開始時刻（ミリ秒）。なければ null
function nextOccurrenceMs(ev, fromMs) {
  if (!ev.start || !ev.repeat) return null;
  let day = ymdJst(fromMs - 86400000);
  if (day < ev.date) day = ev.date;
  for (let i = 0; i < 800; i++, day = addDay(day, 1)) {
    if (!occursOn(ev, day)) continue;
    const t = jstMs(day, ev.start);
    if (t > fromMs) return t;
  }
  return null;
}

function yen(n) { return `¥${Number(n || 0).toLocaleString("ja-JP")}`; }

function durLabel(min) {
  if (min < 60) return `${min}分`;
  if (min % 1440 === 0) return `${min / 1440}日`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h}時間${m}分` : `${h}時間`;
}

function messageFor(col, it, offset, atMs) {
  if (col !== "memos" && atMs && offset >= 180) {
    // 3時間以上前の通知は「明日 18:00 締め切り」のように日時で知らせる
    const sendDay = ymdJst(atMs - offset * MIN), day = ymdJst(atMs);
    const tomorrow = ymdJst(Date.parse(`${sendDay}T12:00:00+09:00`) + 24 * 3600 * 1000);
    const [, mm, dd] = day.split("-");
    const dayWord = day === sendDay ? "今日" : day === tomorrow ? "明日" : `${Number(mm)}/${Number(dd)}`;
    const hhmm = new Date(atMs + 9 * 3600 * 1000).toISOString().slice(11, 16);
    if (col === "tasks") return { title: `${dayWord} ${hhmm} 締め切り`, body: it.title || "タスク" };
    return { title: `${dayWord} ${hhmm}から予定があります`, body: it.title || "予定" };
  }
  if (col === "memos") {
    const [, mm, dd] = (it.nextDate || "--").split("-");
    const day = offset === 0 ? "今日" : offset === 1440 ? "明日" : `${Math.round(offset / 1440)}日後`;
    return { title: `${day}はサブスクの支払日です`, body: `${it.title || "サブスク"} ${yen(it.amount)}（${Number(mm)}/${Number(dd)}）` };
  }
  const when = durLabel(offset);
  if (col === "tasks") {
    return { title: `締め切りまであと${when}`, body: `${it.title || "タスク"}（${it.dueTime || ""}締め切り）` };
  }
  return { title: `${when}後に予定があります`, body: `${it.title || "予定"}（${it.start || ""}〜）` };
}

function taskId(uid, col, id, atMs, offset) {
  return `${uid}-${col}-${id}-${atMs}-${offset}`.replace(/[^A-Za-z0-9_-]/g, "_");
}

function createCore({ db, FieldValue, Timestamp, messaging, enqueueTask, now = () => Date.now(), log = console }) {
  const statusRef = db.doc("status/notify");                 // アプリの画面が読む（止まっているか）
  const dayRef = (ms) => db.doc(`system/usage-d-${dayKey(ms)}`);
  const monthRef = (ms) => db.doc(`system/usage-m-${monthKey(ms)}`);

  // 使った量を記録する（この記録自体の書き込み2回と、確認の読み取り3回も含める）
  async function record({ reads = 0, writes = 0, deletes = 0, taskOps = 0 } = {}) {
    const t = now();
    const batch = db.batch();
    batch.set(dayRef(t), {
      reads: FieldValue.increment(reads + 3),
      writes: FieldValue.increment(writes + 2),
      deletes: FieldValue.increment(deletes)
    }, { merge: true });
    batch.set(monthRef(t), {
      invocations: FieldValue.increment(1),
      taskOps: FieldValue.increment(taskOps)
    }, { merge: true });
    await batch.commit();
  }

  async function sendTo(tokenDocs, msg) {
    const tokens = tokenDocs.map((d) => d.get("token") || d.id);
    if (!tokens.length) return { sent: 0, deleted: 0 };
    const res = await messaging.sendEachForMulticast({
      tokens,
      notification: msg,
      webpush: { fcmOptions: { link: APP_URL }, notification: { icon: APP_URL + "icons/icon-192.png" } }
    });
    let deleted = 0;
    await Promise.all(res.responses.map(async (r, i) => {
      const code = r.error && r.error.code;
      if (!r.success && (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token")) {
        await tokenDocs[i].ref.delete(); // もう使われていない端末の登録を消す
        deleted++;
      }
    }));
    return { sent: res.successCount, deleted };
  }

  async function pause(scope, t) {
    const until = scope === "day" ? nextChange(dayKey, t) : nextChange(monthKey, t);
    const changed = await db.runTransaction(async (tx) => {
      const s = await tx.get(statusRef);
      if (s.exists && s.get("paused")) return false;
      tx.set(statusRef, { paused: true, scope, until: Timestamp.fromMillis(until), since: FieldValue.serverTimestamp() });
      return true;
    });
    if (!changed) return;
    log.warn(`無料の範囲の8割に近づいたので通知を止めました（${scope}）`);
    // 最後に1回だけ、全端末に知らせる
    const toks = await db.collectionGroup("tokens").get();
    await sendTo(toks.docs, {
      title: "通知を一時停止しました",
      body: `無料の範囲の8割に近づいたためです。${jstLabel(until)}に自動で再開します。`
    });
  }

  // 通知を送ってよいか確かめる。止まっていれば false
  async function checkUsage() {
    const t = now();
    const [s, d, m] = await db.getAll(statusRef, dayRef(t), monthRef(t));
    const st = s.exists ? s.data() : {};
    if (st.paused) {
      if (st.until && st.until.toMillis() > t) return false;
      await statusRef.set({ paused: false, scope: null, until: null, resumedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    const du = d.exists ? d.data() : {};
    const mu = m.exists ? m.data() : {};
    const over = (key, used) => (used[key] || 0) >= FREE[key] * LIMIT_RATIO;
    const scope =
      over("reads", du) || over("writes", du) || over("deletes", du) ? "day" :
      over("invocations", mu) || over("taskOps", mu) ? "month" : null;
    if (scope) { await pause(scope, t); return false; }
    return true;
  }

  async function enqueue(uid, col, id, atMs, r) {
    await enqueueTask({ uid, col, id, at: atMs, offset: r.offset }, r.time, taskId(uid, col, id, atMs, r.offset));
    return 1;
  }

  // 60分ごとの確認
  async function runSchedule() {
    if (!(await checkUsage())) return { skipped: true };
    const t = now();
    let reads = 0, taskOps = 0, queued = 0;
    let writes = 0, advanced = 0;
    // 繰り返しの予定は、終わった回の通知時刻を次の回へ進める（アプリを開いていなくても次の通知が届くように）
    const recs = await db.collectionGroup("events")
      .where("notify", "==", true)
      .where("rec", "==", true)
      .where("at", "<=", Timestamp.fromMillis(t - REC_GRACE))
      .get();
    reads += Math.max(1, recs.size);
    for (const doc of recs.docs) {
      const next = nextOccurrenceMs(doc.data(), t);
      await doc.ref.update(next ? { at: Timestamp.fromMillis(next) } : { rec: false });
      writes++;
      advanced++;
    }
    for (const col of COLS) {
      const ahead = (col === "memos" ? MAX_OFFSET : ITEM_MAX_OFFSET) * MIN;
      const snap = await db.collectionGroup(col)
        .where("notify", "==", true)
        .where("at", ">", Timestamp.fromMillis(t))
        .where("at", "<=", Timestamp.fromMillis(t + WINDOW + ahead))
        .get();
      reads += Math.max(1, snap.size);
      for (const doc of snap.docs) {
        const it = doc.data();
        if (!shouldNotify(col, it)) continue;
        const uid = doc.ref.parent.parent.id;
        for (const r of remindersFor(it.at.toMillis(), t, WINDOW, offsetsOf(col, it))) {
          taskOps += await enqueue(uid, col, doc.id, it.at.toMillis(), r);
          queued++;
        }
      }
    }
    // 支払日が過ぎたサブスクを、次の支払日に進める（アプリを開いていなくても次の通知が届くように）
    const past = await db.collectionGroup("memos")
      .where("notify", "==", true)
      .where("at", "<=", Timestamp.fromMillis(t - ADVANCE_GRACE))
      .get();
    reads += Math.max(1, past.size);
    for (const doc of past.docs) {
      const it = doc.data();
      if (it.kind !== "sub" || !it.nextDate) continue;
      let day = it.nextDate;
      for (let i = 0; i < 1000 && jstMs(day, it.notifyTime) <= t; i++) day = nextPayDate(day, it.cycle, it.dom);
      await doc.ref.update({ nextDate: day, at: Timestamp.fromMillis(jstMs(day, it.notifyTime)) });
      writes++;
      advanced++;
    }
    await record({ reads, writes, taskOps });
    return { queued, advanced };
  }

  // タスク・予定が追加/変更されたとき
  async function handleWrite(uid, col, id, before, after) {
    if (!shouldNotify(col, after)) return { queued: 0 };
    const atMs = after.at.toMillis();
    const offs = offsetsOf(col, after);
    // 題名だけの変更などでは予約し直さない（送るときに最新の内容を読む）
    if (shouldNotify(col, before) && before.at.toMillis() === atMs &&
        offsetsOf(col, before).join() === offs.join()) return { queued: 0 };
    const rs = remindersFor(atMs, now(), WINDOW, offs);
    if (!rs.length) return { queued: 0 };
    if (!(await checkUsage())) return { skipped: true };
    let taskOps = 0;
    for (const r of rs) taskOps += await enqueue(uid, col, id, atMs, r);
    await record({ taskOps });
    return { queued: rs.length };
  }

  // 予約した時刻になったとき
  async function handleSend(data) {
    const { uid, col, id, at, offset } = data || {};
    if (typeof uid !== "string" || !COLS.includes(col) || typeof id !== "string") return { skipped: true };
    if (!(await checkUsage())) return { skipped: true };
    let reads = 1, deletes = 0, sent = 0;
    const snap = await db.doc(`users/${uid}/${col}/${id}`).get();
    const it = snap.exists ? snap.data() : null;
    // 削除・完了・通知オフ・時刻やタイミングが変更されていたら送らない
    if (shouldNotify(col, it) && it.at.toMillis() === at && offsetsOf(col, it).includes(offset)) {
      const toks = await db.collection(`users/${uid}/tokens`).get();
      reads += Math.max(1, toks.size);
      const r = await sendTo(toks.docs, messageFor(col, it, offset, at));
      sent = r.sent;
      deletes = r.deleted;
    }
    await record({ reads, deletes, taskOps: 1 });
    return { sent };
  }

  return { checkUsage, runSchedule, handleWrite, handleSend, record };
}

module.exports = {
  createCore, remindersFor, nextChange, dayKey, monthKey, messageFor, taskId, jstLabel,
  offsetsOf, nextPayDate, jstMs, ymdJst, occursOn, nextOccurrenceMs, durLabel,
  FREE, LIMIT_RATIO, OFFSETS, WINDOW, MIN
};

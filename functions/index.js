// my-planner の通知を送るサーバー側プログラム（Firebase Cloud Functions）
// 中身の処理は lib.js。ここでは Firebase の各サービスとつなぐだけ。

const { setGlobalOptions } = require("firebase-functions/v2");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onTaskDispatched } = require("firebase-functions/v2/tasks");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getFunctions } = require("firebase-admin/functions");
const { createCore } = require("./lib");

const REGION = "asia-northeast1"; // 東京（Firestore と同じ場所）
setGlobalOptions({ region: REGION, memory: "256MiB", maxInstances: 2 });

initializeApp();

let core;
function getCore() {
  if (!core) {
    const queue = getFunctions().taskQueue(`locations/${REGION}/functions/sendReminder`);
    core = createCore({
      db: getFirestore(),
      FieldValue,
      Timestamp,
      messaging: getMessaging(),
      log: logger,
      // 同じ通知を二重に予約しないよう、決まった名前で予約する
      enqueueTask: async (data, timeMs, id) => {
        try {
          await queue.enqueue(data, { scheduleTime: new Date(timeMs), id });
        } catch (e) {
          if (e && e.code === "functions/task-already-exists") return;
          throw e;
        }
      }
    });
  }
  return core;
}

// 60分ごとに、次の約1時間に送る通知を予約する
exports.scheduleReminders = onSchedule(
  { schedule: "every 60 minutes", timeZone: "Asia/Tokyo" },
  async () => { logger.info(await getCore().runSchedule()); }
);

// 予約した時刻に通知を送る
exports.sendReminder = onTaskDispatched(
  { retryConfig: { maxAttempts: 3, minBackoffSeconds: 30 }, rateLimits: { maxConcurrentDispatches: 5 } },
  async (req) => { logger.info(await getCore().handleSend(req.data)); }
);

// タスク・予定・サブスクが追加/変更されたら、1時間以内に送る通知をすぐ予約する
function onItemWritten(col) {
  return onDocumentWritten(`users/{uid}/${col}/{id}`, async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after.exists ? event.data.after.data() : null;
    const r = await getCore().handleWrite(event.params.uid, col, event.params.id, before, after);
    if (r.queued) logger.info(r);
  });
}
exports.onTaskWritten = onItemWritten("tasks");
exports.onEventWritten = onItemWritten("events");
exports.onMemoWritten = onItemWritten("memos");

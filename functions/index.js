// my-planner の通知を送るサーバー側プログラム（Firebase Cloud Functions）
// 中身の処理は lib.js。ここでは Firebase の各サービスとつなぐだけ。
console.log("my-planner functions: 読み込み開始");

const { setGlobalOptions } = require("firebase-functions/v2");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onTaskDispatched } = require("firebase-functions/v2/tasks");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { createCore } = require("./lib");
const { createDiscord, verifySignature } = require("./discord");
const DISCORD = require("./discord-config");

const REGION = "asia-northeast1"; // 東京（Firestore と同じ場所）
setGlobalOptions({ region: REGION, memory: "256MiB", maxInstances: 2 });

initializeApp();
console.log("my-planner functions: 読み込み完了");

let core;
function getCore() {
  if (!core) {
    // 通知にだけ使う部品は、必要になったときに読み込む（Discord の返事を速くするため）
    const { getMessaging } = require("firebase-admin/messaging");
    const { getFunctions } = require("firebase-admin/functions");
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

// Discord のチャット上のボタン・コマンドを受け取る（Discord の「Interactions Endpoint URL」に、この関数のURLを入れる）
// 東京（asia-northeast1）で新しい関数が起動できない状態が続いたため、大阪（asia-northeast2）に置く。データベースは東京のまま
let discord;
exports.discord = onRequest({ region: "asia-northeast2", invoker: "public", maxInstances: 3, memory: "512MiB", timeoutSeconds: 30 }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("POST only"); return; }
  const ok = verifySignature(DISCORD.PUBLIC_KEY, req.get("X-Signature-Ed25519"), req.get("X-Signature-Timestamp"), req.rawBody);
  if (!ok) { res.status(401).send("invalid request signature"); return; }
  if (!discord) discord = createDiscord({ db: getFirestore(), FieldValue });
  try {
    res.json(await discord.handle(req.body));
  } catch (e) {
    logger.error(e);
    res.json({ type: 4, data: { content: "⚠️ うまく処理できませんでした。少し待ってから、もう一度試してください。", flags: 64 } });
  }
});

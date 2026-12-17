// my-planner の通知を送るサーバー側プログラム（Firebase Cloud Functions）
// 中身の処理は lib.js。ここでは Firebase の各サービスとつなぐだけ。

const { setGlobalOptions } = require("firebase-functions/v2");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onTaskDispatched } = require("firebase-functions/v2/tasks");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { createCore } = require("./lib");
const { createDiscord, verifySignature } = require("./discord");
const { createActivityApi } = require("./activity");
const DISCORD = require("./discord-config");
// Discord の OAuth2 のクライアントシークレット（秘密の値。持ち主のPCで firebase functions:secrets:set DISCORD_CLIENT_SECRET で登録する）
const DISCORD_CLIENT_SECRET = defineSecret("DISCORD_CLIENT_SECRET");
// Claude × Muse 掲示板を読むための GitHub の鍵（秘密の値。持ち主のPCで firebase functions:secrets:set GITHUB_BOARD_TOKEN で登録する）
const GITHUB_BOARD_TOKEN = defineSecret("GITHUB_BOARD_TOKEN");

const REGION = "asia-northeast1"; // 東京（Firestore と同じ場所）
setGlobalOptions({ region: REGION, memory: "256MiB", maxInstances: 2 });

initializeApp();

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
exports.onAlertWritten = onItemWritten("alerts"); // お知らせ（サブスクの支払日の前日・引き落としの残高不足）

// Discord のチャット上のボタン・コマンドを受け取る（Discord の「Interactions Endpoint URL」に、この関数のURLを入れる）
// あわせて、Discord の中で開く画面（アクティビティ）からの通信も受け取る（/token, /state, /marks, /memo-save, /memo-delete）
let discord;
let activity;
exports.discord = onRequest({ invoker: "public", maxInstances: 3, timeoutSeconds: 30, secrets: [DISCORD_CLIENT_SECRET] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("POST only"); return; }
  if (!activity) {
    activity = createActivityApi({ db: getFirestore(), FieldValue, clientId: DISCORD.APP_ID, clientSecret: DISCORD_CLIENT_SECRET.value() });
  }
  if (activity.isApiPath(req.path)) {
    try {
      const r = await activity.handle(req.path, req.body, req.get("Authorization"));
      res.status(r.status).json(r.json);
    } catch (e) {
      logger.error(e);
      res.status(500).json({ error: "うまく処理できませんでした。少し待ってから、もう一度試してください。" });
    }
    return;
  }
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

// Claude × Muse 掲示板：「颯汰さんの判断待ち」の話題ができたら、持ち主のスマホに知らせる（1時間おき・夜は休む）
exports.boardWatch = onSchedule(
  { schedule: "every 60 minutes", timeZone: "Asia/Tokyo", secrets: [GITHUB_BOARD_TOKEN] },
  async () => {
    if (!(await getCore().checkUsage())) return; // 無料の範囲を超えそうなときは止める
    const { getMessaging } = require("firebase-admin/messaging");
    const { createBoardWatch } = require("./board");
    const w = createBoardWatch({ fetch, token: GITHUB_BOARD_TOKEN.value(), db: getFirestore(), messaging: getMessaging() });
    logger.info(await w.run());
  }
);

// Claude × Muse 掲示板。アプリから Firebase のログイン情報を付けて呼ぶ
// GET ?op=list（話題の一覧）／GET ?op=thread&n=番号（その話題のやり取り）／POST ?op=reply { n, text }（持ち主の返事）
let board;
exports.board = onRequest({
  invoker: "public", maxInstances: 2, timeoutSeconds: 30, secrets: [GITHUB_BOARD_TOKEN],
  cors: ["https://urasou17.github.io", /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]
}, async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") { res.status(405).json({ error: "GET / POST only" }); return; }
  if (!board) {
    const { getAuth } = require("firebase-admin/auth");
    const { createBoard } = require("./board");
    board = createBoard({
      fetch, token: GITHUB_BOARD_TOKEN.value(), db: getFirestore(), FieldValue,
      verifyIdToken: (t) => getAuth().verifyIdToken(t)
    });
  }
  try {
    const r = await board.handle(req.query || {}, req.get("Authorization"), req.method, req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {});
    res.set("Cache-Control", "no-store");
    res.status(r.status).json(r.json);
  } catch (e) {
    logger.error(e);
    res.status(500).json({ error: "うまく読み込めませんでした。少し待ってから、もう一度試してください。" });
  }
});

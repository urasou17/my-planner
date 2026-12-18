// my-planner のサーバー側プログラム（Firebase Cloud Functions）
// 2026-12-18 から、Discord の日程調整・共有メモ（関数 discord）だけにした。
// 中身は discord.js（コマンド・ボタン）と activity.js（Discord の中で開くカレンダー画面）。ここではつなぐだけ。

const { setGlobalOptions } = require("firebase-functions/v2");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createDiscord, verifySignature } = require("./discord");
const { createActivityApi } = require("./activity");
const DISCORD = require("./discord-config");
// Discord の OAuth2 のクライアントシークレット（秘密の値。持ち主のPCで firebase functions:secrets:set DISCORD_CLIENT_SECRET で登録する）
const DISCORD_CLIENT_SECRET = defineSecret("DISCORD_CLIENT_SECRET");

const REGION = "asia-northeast1"; // 東京（Firestore と同じ場所）
setGlobalOptions({ region: REGION, memory: "256MiB", maxInstances: 2 });

initializeApp();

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

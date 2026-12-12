// Discord に「/日程」「/メモ」「/連携」のコマンドを登録する（最初に1回だけ。コマンドを変えたときも）
// 使い方（持ち主のPCで）: cd functions → node discord-setup.js → ボットのトークンを貼り付けて Enter
// トークンはどこにも保存しない（この1回の登録に使うだけ）
const readline = require("node:readline");
const { COMMANDS } = require("./discord");
const { APP_ID } = require("./discord-config");

if (!/^\d{5,25}$/.test(APP_ID)) {
  console.error("discord-config.js に APP_ID（Application ID）が入っていません。");
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question("ボットのトークンを貼り付けて Enter を押してください: ", async (answer) => {
  rl.close();
  const token = answer.trim();
  if (!token) { console.error("トークンが空です。"); process.exit(1); }
  const r = await fetch(`https://discord.com/api/v10/applications/${APP_ID}/commands`, {
    method: "PUT",
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(COMMANDS)
  });
  if (!r.ok) {
    console.error(`登録できませんでした（${r.status}）: ${await r.text()}`);
    process.exit(1);
  }
  console.log("コマンドを登録しました（/日程・/メモ・/連携）。");
  console.log("次のURLを開いて、使いたいサーバーにアプリを追加してください:");
  console.log(`https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=applications.commands`);
});

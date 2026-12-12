// 通知を受け取るための Service Worker（アプリを閉じていても通知を表示する）
importScripts("https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging-compat.js");

// app.js と同じ接続先（公開しても問題ない設定値）
firebase.initializeApp({
  apiKey: "AIzaSyBXk4hao_o90101XhK80RLsCd_hK-oODZM",
  authDomain: "my-planner-808b1.firebaseapp.com",
  projectId: "my-planner-808b1",
  storageBucket: "my-planner-808b1.firebasestorage.app",
  messagingSenderId: "983633183783",
  appId: "1:983633183783:web:bc04798b04bd5bc7fcfa02"
});

// サーバーから届いた通知（タイトルと本文つき）は、これだけで自動的に表示される。
// 通知を押すとアプリが開く（サーバー側で開くURLを指定している）。
firebase.messaging();

// 勤怠システム（COMPANY のモバイル版）の「期間勤怠実績一覧」を読み取る
// サーバー（functions/kintai.js）とアプリ（app.js。貼り付け取り込み）の両方で使う。
// アプリからは <script src="functions/kintai-parse.js"> で読み込み、window.KintaiParse として使う。
//
// 一覧の1日分は、文字にするとこういう形（スマホでコピーしても、サーバーで読んでも同じ）:
//   12/3 (木)ｼﾌﾄ勤務
//   所定労働時間：0時間00分 勤務時間：当日17時00分～当日21時30分 打刻時間：当日16時56分～当日21時32分
//   実労働時間：4時間30分 所定外時間：0 承認状況：確認済 承認者コメント： 確認済
// 上には期間の見出し「2026/12/1 -2026/12/31」と、その月の状態（未提出・最終承認済 など）がある。
(function (root) {
  "use strict";

  // 確定した（もう変わらない）とみなす承認状況
  const FINAL = ["確認済", "承認済", "最終承認済"];
  const STATUS_WORDS = ["最終承認済", "承認済", "確認済", "入力済", "申請中", "差戻し", "差戻", "未提出", "エラーあり"];

  // HTML → 文字（タグを改行に、よく出る記号を元の文字に）
  function htmlToText(html) {
    return String(html || "")
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, "\n")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "\n")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&amp;/g, "&");
  }

  const pad = (n) => String(n).padStart(2, "0");
  // 全角の数字・記号を半角に（貼り付けた文字のゆれを吸収）
  function norm(t) {
    return String(t || "")
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/／/g, "/").replace(/：/g, "：").replace(/\r\n?/g, "\n")
      .replace(/[\u00a0\u3000]/g, " ")
      .replace(/[\ue000-\uf8ff]/g, ""); // アイコン用の文字は消す
  }

  // 期間の見出し 2026/12/1 -2026/12/31
  const TERM_RE = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s*[-－〜～~]\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/;
  // 1日の見出し 12/3 (木)ｼﾌﾄ勤務
  const DAY_RE = /(\d{1,2})\/(\d{1,2})\s*[（(]\s*([日月火水木金土])\s*[)）]/g;
  // 勤務時間：当日17時00分～当日21時30分
  const WORK_RE = /勤務時間\s*[：:]\s*(?:(前日|当日|翌日)?\s*(\d{1,2})\s*時\s*(\d{1,2})\s*分\s*[～~〜\-－]\s*(前日|当日|翌日)?\s*(\d{1,2})\s*時\s*(\d{1,2})\s*分)?/;
  const REAL_RE = /実労働時間\s*[：:]\s*(\d{1,2})\s*時間\s*(\d{1,2})\s*分/;
  const STAT_RE = /承認状況\s*[：:]\s*([^\s：:]*)/;

  function firstStatus(t) {
    let best = null, pos = Infinity;
    for (const w of STATUS_WORDS) { const i = t.indexOf(w); if (i >= 0 && i < pos) { pos = i; best = w; } }
    return best;
  }
  function lastStatus(t) {
    let best = null, pos = -1;
    for (const w of STATUS_WORDS) { const i = t.lastIndexOf(w); if (i > pos) { pos = i; best = w; } }
    return best;
  }

  // 文字（または HTML）を読み取る。
  // 返り値: { term: { start, end } | null, monthStatus, days: [{ date, label, start, end, endNext, workMin, status, final }] }
  // today（"YYYY-MM-DD"）は、見出しがないとき（一部だけ貼り付けたとき）の年を決めるのに使う
  // term: 見出しが文字にないとき（画面の部品の値から分かっているとき）の期間 { start, end }
  function parse(input, { today, term: givenTerm } = {}) {
    let text = norm(/<\w[^>]*>/.test(String(input || "")) ? htmlToText(input) : input);
    const tm = text.match(TERM_RE);
    let term = null, baseY, baseM;
    if (tm) {
      term = { start: `${tm[1]}-${pad(tm[2])}-${pad(tm[3])}`, end: `${tm[4]}-${pad(tm[5])}-${pad(tm[6])}` };
      baseY = Number(tm[1]); baseM = Number(tm[2]);
    } else if (givenTerm && givenTerm.start) {
      term = givenTerm;
      baseY = Number(givenTerm.start.slice(0, 4)); baseM = Number(givenTerm.start.slice(5, 7));
    }
    const heads = [];
    DAY_RE.lastIndex = 0;
    let m;
    while ((m = DAY_RE.exec(text))) {
      // 見出しの日付（2026/12/1）の中の「12/1」を1日分と間違えないよう、前が数字や / なら飛ばす
      const prev = text[m.index - 1];
      if (prev && /[\d/]/.test(prev)) continue;
      heads.push({ i: m.index, end: m.index + m[0].length, mo: Number(m[1]), d: Number(m[2]) });
    }
    const monthStatus = firstStatus(text.slice(tm ? tm.index + tm[0].length : 0, heads.length ? heads[0].i : undefined));
    const t0 = today || new Date().toISOString().slice(0, 10);
    const ty = Number(t0.slice(0, 4)), tmo = Number(t0.slice(5, 7));
    const days = [];
    const seen = new Set();
    heads.forEach((h, k) => {
      if (h.mo < 1 || h.mo > 12 || h.d < 1 || h.d > 31) return;
      let y;
      if (baseY) y = h.mo < baseM ? baseY + 1 : baseY;
      else y = h.mo > tmo + 1 ? ty - 1 : ty; // 見出しがないときは、今日より先の月は去年とみなす
      const date = `${y}-${pad(h.mo)}-${pad(h.d)}`;
      if (seen.has(date)) return;
      seen.add(date);
      const block = text.slice(h.end, k + 1 < heads.length ? heads[k + 1].i : undefined);
      const label = (block.split("\n").map((s) => s.trim()).find((s) => s) || "").replace(/所定労働時間[\s\S]*/, "").trim().slice(0, 20);
      const w = block.match(WORK_RE);
      let start = null, end = null, endNext = false;
      if (w && w[2] != null) {
        start = `${pad(w[2])}:${pad(w[3])}`;
        end = `${pad(w[5])}:${pad(w[6])}`;
        endNext = w[4] === "翌日" || (w[4] !== "当日" && end <= start);
        if (w[1] === "前日") { start = null; end = null; } // 前日から続く勤務は扱わない（まれ）
      }
      const r = block.match(REAL_RE);
      const workMin = r ? Number(r[1]) * 60 + Number(r[2]) : 0;
      const s = block.match(STAT_RE);
      let status = s && s[1] && !/^承認者/.test(s[1]) ? s[1] : null;
      if (!status || !STATUS_WORDS.includes(status)) status = lastStatus(block) || status;
      const final = FINAL.includes(status) || monthStatus === "最終承認済";
      days.push({ date, label, start, end, endNext, workMin, status: status || null, final });
    });
    return { term, monthStatus, days };
  }

  // 1日分の実績から、働いた時間・休憩を出す（勤務時間がなければ null）
  function shiftOf(day) {
    if (!day || !day.start || !day.end) return null;
    const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const s = toMin(day.start);
    let e = toMin(day.end);
    if (day.endNext || e <= s) e += 1440;
    const span = e - s;
    const worked = day.workMin > 0 ? Math.min(day.workMin, span) : span;
    return { start: day.start, end: day.end, span, worked, breakMin: span - worked };
  }

  const api = { parse, htmlToText, shiftOf, FINAL, STATUS_WORDS };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KintaiParse = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

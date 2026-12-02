/*
 * LINE「傳送聊天記錄」文字檔解析＋敏感資料遮蔽
 * 網頁（<script src>）和 Node 測試（require）共用同一份。
 *
 * 已知格式（2026-12 iPhone 版實測）：
 *   [LINE] 與王大明的聊天記錄
 *   儲存日期： 2026/12/01 22:23
 *   2026/04/08（三）
 *   09:12<TAB>名字<TAB>內容          ← 多行訊息會用 "..." 包起來跨好幾行
 *   13:04<TAB><TAB>系統訊息          ← 名字空白＝系統訊息（收回、公告）
 */
(function (root) {
  'use strict';

  var HEADER_RE = [/^\[LINE\]\s*與(.+?)的聊天(?:記錄|紀錄)?\s*$/, /^\[LINE\]\s*Chat history (?:with|in) (.+?)\s*$/i];
  var SAVED_RE = /^(?:儲存日期|Saved on)[:：]\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/;
  var DATE_RE = /^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})(?:\s*[（(][^）)]{1,4}[）)]|\s+[A-Za-z]{3,9}\.?)?\s*$/;
  var MSG_RE = /^((?:上午|下午|AM|PM)?\s?\d{1,2}:\d{2}(?:\s?(?:AM|PM))?)\t([^\t]*)\t?(.*)$/;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) { return y + '-' + pad(+m) + '-' + pad(+d); }
  function to24(t) {
    var m = /^(上午|下午|AM|PM)?\s?(\d{1,2}):(\d{2})\s?(AM|PM)?$/.exec(t.trim());
    if (!m) return t.trim();
    var h = +m[2], ap = m[1] || m[4];
    if (ap === '下午' || ap === 'PM') { if (h < 12) h += 12; }
    else if ((ap === '上午' || ap === 'AM') && h === 12) h = 0;
    return pad(h) + ':' + m[3];
  }
  function dayNum(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; }

  function parse(text) {
    text = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var out = { name: '', savedDate: '', messages: [] };
    var date = '', open = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (open) { // 多行訊息還沒結束
        // 結尾是奇數個 " 才算收尾（"" 是內文裡的引號）
        if (/(^|[^"])("")*"$/.test(line)) {
          open.text += '\n' + line.slice(0, -1); open.text = open.text.replace(/""/g, '"'); open = null;
        } else open.text += '\n' + line;
        continue;
      }
      if (!out.name) { for (var h = 0; h < HEADER_RE.length; h++) { var hm = HEADER_RE[h].exec(line); if (hm) { out.name = hm[1].trim(); break; } } if (out.name && i < 3) continue; }
      var sm = SAVED_RE.exec(line); if (sm) { out.savedDate = ymd(sm[1], sm[2], sm[3]); continue; }
      var dm = DATE_RE.exec(line); if (dm) { date = ymd(dm[1], dm[2], dm[3]); continue; }
      var mm = MSG_RE.exec(line);
      if (mm && date) {
        var msg = { date: date, time: to24(mm[1]), sender: mm[2].trim(), text: mm[3], system: !mm[2].trim() };
        if (/^"/.test(msg.text) && !(msg.text.length > 1 && /"$/.test(msg.text))) { msg.text = msg.text.slice(1); open = msg; }
        else if (/^".*"$/.test(msg.text) && msg.text.length > 1) msg.text = msg.text.slice(1, -1).replace(/""/g, '"');
        out.messages.push(msg);
        continue;
      }
      // 其他看不懂的行：接到上一則訊息後面（保險起見）
      if (line.trim() && out.messages.length) out.messages[out.messages.length - 1].text += '\n' + line;
    }
    var senders = {};
    out.messages.forEach(function (m) { if (!m.system) senders[m.sender] = (senders[m.sender] || 0) + 1; });
    out.senders = Object.keys(senders);
    out.isGroup = out.senders.length > 2;
    out.owner = out.isGroup ? '' : (out.senders.filter(function (s) { return s !== out.name; })[0] || '');
    return out;
  }

  // ---------- 敏感資料遮蔽 ----------
  var CONTEXT_RE = /密碼|密码|帳號|帳密|password|passwd|pwd|驗證碼|OTP|PIN/i;
  function redactText(s) {
    return String(s)
      .replace(/(?<![A-Za-z0-9])[A-Z][12]\d{8}(?![0-9])/g, '[身分證已遮]')
      .replace(/(?<!\d)(?:\d{4}[- ]?){3}\d{1,7}(?!\d)/g, '[卡號已遮]')
      .replace(/(?<![\d-])\d{8}(?![\d-])/g, '[8碼數字已遮]')
      .replace(/(^|\s)(?!https?:)(?![^\s@]+@[^\s@]+\.)(?=\S*[A-Za-z])(?=\S*\d)(?=\S*[!-\/:-@\[-`{-~])[!-~]{6,32}(?=\s|$)/g, '$1[疑似密碼已遮]');
  }
  // 「密碼／帳號」之後三則內，只有一個英數字串的訊息整則遮掉
  function redactMessages(msgs) {
    return msgs.map(function (m, i) {
      var t = redactText(m.text);
      var near = msgs.slice(Math.max(0, i - 3), i).some(function (p) { return CONTEXT_RE.test(p.text); });
      if (near && /^[!-~]{3,32}$/.test(m.text.trim())) t = '[疑似帳密已遮]';
      return { date: m.date, time: m.time, sender: m.sender, text: t, system: m.system };
    });
  }

  // ---------- 給小幫手用的摘要 ----------
  // days：只取最後一次聯絡往前幾天的對話（預設 30），其餘不送出
  function summarize(parsed, opts) {
    opts = opts || {};
    var days = opts.days || 30, maxMsgs = opts.maxMessages || 200;
    var real = parsed.messages.filter(function (m) { return !m.system; });
    var last = real.length ? real[real.length - 1] : null;
    var lastClient = null;
    for (var i = real.length - 1; i >= 0; i--) if (real[i].sender === parsed.name) { lastClient = real[i]; break; }
    var recent = [];
    if (last) {
      var cut = dayNum(last.date) - days;
      recent = real.filter(function (m) { return dayNum(m.date) > cut; }).slice(-maxMsgs);
    }
    var red = redactMessages(recent);
    var excerpt = red.map(function (m) {
      return m.date.slice(5).replace('-', '/') + ' ' + m.time + ' ' + (m.sender === parsed.owner ? '我' : m.sender) + '：' + m.text.replace(/\n/g, ' ');
    }).join('\n');
    return {
      name: parsed.name,
      owner: parsed.owner,
      isGroup: parsed.isGroup,
      totalMessages: real.length,
      lastContact: last ? last.date : '',
      lastFromClient: lastClient ? lastClient.date : '',
      recentCount: recent.length,
      excerpt: excerpt
    };
  }

  var api = { parse: parse, redactText: redactText, redactMessages: redactMessages, summarize: summarize };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LineChat = api; // 網頁與後台（Cloudflare）都從這裡拿
})(typeof globalThis !== 'undefined' ? globalThis : this);

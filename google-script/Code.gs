// BUDGEit email import.
//
// Runs inside your own Google account. BUDGEit sends it a list of alert
// addresses; it returns recent emails from exactly those addresses that look
// like transaction alerts. It has read-only access: it cannot send, change or
// delete mail, and it stores nothing.
//
// Anyone holding both the web app link and this key can request alerts, so
// keep them private. To cut off access, delete the deployment in Apps Script.
var SECRET_KEY = "PASTE_YOUR_KEY_HERE";

var MAX_SENDERS = 25;
// Gmail allows 6,000 units a minute and a full email costs 60, so about 100
// emails a minute. These sizes keep one request well inside that.
var MAX_MESSAGES = 90; // per request; the app asks again for the rest
var HISTORY_PAGE = 24; // four of these fit in a minute
var MAX_LISTED = 10000;
var MAX_BODY_CHARS = 3000;

function doGet() {
  return reply({ ok: true, message: "BUDGEit email import is running." });
}

function doPost(e) {
  try {
    var request = JSON.parse(e.postData.contents);
    if (SECRET_KEY.length < 32 || request.key !== SECRET_KEY) {
      return reply({ ok: false, error: "bad_key" });
    }
    if (request.action === "ping") return reply({ ok: true });
    return reply(fetchAlerts(request));
  } catch (err) {
    return reply({ ok: false, error: String((err && err.message) || err) });
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fetchAlerts(request) {
  // Full addresses only, so a request can never ask for "everything".
  var senders = (request.senders || [])
    .map(function (s) { return String(s).trim().toLowerCase(); })
    .filter(function (s) { return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(s); })
    .slice(0, MAX_SENDERS);
  if (!senders.length) return { ok: false, error: "no_senders" };

  var since = Number(request.since) || 0;
  var query = "{" + senders.map(function (s) { return "from:" + s; }).join(" ") + "}";
  if (since > 0) query += " after:" + Math.floor(since / 1000);

  if (!request.history) return readNew(query, senders, since);
  var before = Number(request.before) || 0;
  if (before > 0) query += " before:" + (Math.floor(before / 1000) + 1);
  return readHistoryPage(query, senders, request.pageToken);
}

// One page of an address's whole history, newest first. The app keeps asking
// with nextPageToken until there are no pages left.
function readHistoryPage(query, senders, pageToken) {
  var options = { q: query, maxResults: HISTORY_PAGE };
  if (pageToken) options.pageToken = pageToken;
  var page = Gmail.Users.Messages.list("me", options);
  var ids = (page.messages || []).map(function (m) { return m.id; });
  var result = readMessages(ids, senders);
  return { ok: true, messages: result.messages, scanned: ids.length, oldest: result.oldest, nextPageToken: page.nextPageToken || null };
}

function readNew(query, senders, since) {
  var ids = [];
  var pageToken = null;
  do {
    var options = { q: query, maxResults: 500 };
    if (pageToken) options.pageToken = pageToken;
    var page = Gmail.Users.Messages.list("me", options);
    (page.messages || []).forEach(function (m) { ids.push(m.id); });
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < MAX_LISTED);

  // Gmail lists newest first. Work oldest first, so when there are too many
  // for one request the next one can carry on from where this one stopped.
  ids.reverse();
  var batch = ids.slice(0, MAX_MESSAGES);
  var result = readMessages(batch, senders);
  return {
    ok: true,
    messages: result.messages,
    scanned: batch.length,
    more: ids.length > batch.length,
    newest: Math.max(since, result.newest),
  };
}

function readMessages(ids, senders) {
  var newest = 0;
  var oldest = null;
  var messages = [];
  ids.forEach(function (id) {
    var full = Gmail.Users.Messages.get("me", id, { format: "full" });
    var date = Number(full.internalDate);
    newest = Math.max(newest, date);
    oldest = oldest === null ? date : Math.min(oldest, date);

    var from = senderAddress(header(full.payload, "From"));
    if (senders.indexOf(from) === -1) return;

    var subject = header(full.payload, "Subject");
    var body = messageText(full.payload);
    if (!looksLikeTransaction(subject + "\n" + body)) return;
    messages.push({ id: id, from: from, date: date, subject: subject, body: body.slice(0, MAX_BODY_CHARS) });
  });

  return { messages: messages, newest: newest, oldest: oldest };
}

function header(payload, name) {
  var match = (payload.headers || []).filter(function (h) { return h.name.toLowerCase() === name.toLowerCase(); })[0];
  return match ? match.value : "";
}

function senderAddress(from) {
  var match = from.match(/<([^<>]+)>\s*$/);
  return (match ? match[1] : from).trim().toLowerCase();
}

// Only money alerts leave your account. Login codes and password mail don't.
function looksLikeTransaction(text) {
  var hasAmount = /(?:rs\.?|inr|usd|eur|gbp|aed|sgd|aud|cad|jpy|[₹$€£¥])\s*:?\s*\d|\d\s*(?:inr|usd|eur|gbp|aed|sgd|aud|cad|jpy)\b/i.test(text);
  var hasVerb = /\b(?:debited|credited|spent|paid|payment|withdrawn|withdrawal|purchase|charged|sent|transferred|received|deposited|refund|refunded|reversed|transaction|txn|using your)\b/i.test(text);
  var hasCode = /\b(?:otp|one[\s-]?time password|verification code|passcode)\b[^.\n]{0,60}?(?:\bis\b|:)\s*\d{4,8}\b|\b\d{4,8}\s+is\s+(?:the|your)\b[^.\n]{0,40}\b(?:otp|password|code)\b/i.test(text);
  return hasAmount && hasVerb && !hasCode;
}

function messageText(payload) {
  var found = { plain: "", html: "" };
  collect(payload, found);
  var fromHtml = found.html ? htmlToText(found.html) : "";
  // Some banks send a stub plain part ("view this in HTML") beside the real one.
  var plain = /\d/.test(found.plain) && found.plain.length > 80 ? found.plain : "";
  return (plain || fromHtml || found.plain).replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

function collect(part, found) {
  if (part.body && part.body.data && !part.filename) {
    if (part.mimeType === "text/plain") found.plain += decode(part.body.data);
    else if (part.mimeType === "text/html") found.html += decode(part.body.data);
  }
  (part.parts || []).forEach(function (child) { collect(child, found); });
}

// Apps Script's Gmail service may hand back bytes or a base64 string.
function decode(data) {
  var bytes = typeof data === "string" ? Utilities.base64DecodeWebSafe(data) : data;
  return Utilities.newBlob(bytes).getDataAsString("UTF-8");
}

function htmlToText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&(?:#8377|#x20b9);/gi, "₹")
    .replace(/&rsquo;|&#0?39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

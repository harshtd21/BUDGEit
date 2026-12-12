var App = App || {};

// Turns the text of a bank/card/wallet alert email into a candidate
// transaction. Wording varies by bank, so this looks for general patterns
// (an amount next to a word like "debited") instead of per-bank templates.
// The review screen is where anything misread gets corrected.
App.emailParser = (function () {
  var u = App.utils;

  var CURRENCY_TOKENS = {
    INR: "(?:rs\\.?|inr|₹)",
    USD: "(?:usd|us\\$|\\$)",
    EUR: "(?:eur|€)",
    GBP: "(?:gbp|£)",
    AED: "(?:aed)",
    SGD: "(?:sgd|s\\$)",
    AUD: "(?:aud|a\\$)",
    CAD: "(?:cad|c\\$)",
    JPY: "(?:jpy|¥)",
  };
  var NUMBER = "(\\d[\\d,]*(?:\\.\\d{1,2})?)";

  var DEBIT = /\b(?:debited|spent|paid|withdrawn|withdrawal|purchase|charged|sent|transferred|used|using your|transaction of|txn of)\b/gi;
  var CREDIT = /\b(?:credited|received|deposited|refund|refunded|reversed|cashback)\b/gi;
  var NOT_SPEND = /(?:balance|bal|limit|lmt|outstanding|due|available|avl)\b[^\d\n]{0,25}$/i;
  var FAILED = /\b(?:declined|unsuccessful|has failed|was failed|failed due|could not be (?:processed|completed)|not been processed)\b/i;
  var FUTURE = /\b(?:will be|shall be|to be|scheduled|is due|due on|due date|has requested|request(?:ed)? (?:of|for|money))\b/i;

  function nearestDistance(regex, text, at) {
    var best = Infinity, m;
    regex.lastIndex = 0;
    while ((m = regex.exec(text))) {
      var end = m.index + m[0].length;
      best = Math.min(best, m.index >= at ? m.index - at : Math.max(0, at - end));
    }
    return best;
  }

  function findAmounts(text, currency) {
    var token = CURRENCY_TOKENS[currency] || currency.toLowerCase();
    var regex = new RegExp("(?:^|[^a-z])" + token + "\\s*:?\\s*" + NUMBER + "|(?:^|[^\\d.,])" + NUMBER + "\\s*" + token + "(?![a-z])", "gi");
    var found = [], m;
    while ((m = regex.exec(text))) {
      var value = parseFloat((m[1] || m[2]).replace(/,/g, ""));
      if (value > 0) found.push({ value: value, start: m.index, end: m.index + m[0].length });
    }
    return found;
  }

  function cleanMerchant(raw) {
    var s = raw.replace(/\s+/g, " ").replace(/^[\s\-:*.,]+|[\s\-:*.,]+$/g, "");
    // "swiggy@ybl SWIGGY LIMITED" -> "SWIGGY LIMITED"; a bare UPI id stays.
    var vpa = s.match(/^(?:vpa\s+)?([\w.\-]+@[\w.]+)\s*(.*)$/i);
    if (vpa) s = vpa[2].replace(/^[\s\-(]+|[\s)]+$/g, "") || vpa[1];
    // "UPI/P2M/987654/ZEPTO" -> "ZEPTO"
    if (/^(?:upi|imps|neft|rtgs|pos)\//i.test(s)) {
      var name = s.split("/").slice(1).find(function (part) {
        return /[a-z]{3}/i.test(part) && !/^(?:p2m|p2a|dr|cr|upi)$/i.test(part.trim());
      });
      if (name) s = name;
    }
    return s.slice(0, 60).trim();
  }

  var MERCHANT_END = "(?=\\s+(?:on|dated|ref|via|using|from your|is|was|has|towards|with|at \\d)\\b|\\s*[;\\n,(]|\\.(?:\\s|$)|$)";

  function findMerchant(text, type) {
    var patterns = type === "expense"
      ? [
          "\\b(?:info|merchant(?: name)?|payee|paid to|beneficiary)\\s*:\\s*",
          "\\bto\\s+(?:vpa|upi id)\\s+",
          "\\bat\\s+(?!\\d)",
          "\\btowards\\s+",
          "\\bto\\s+(?!your\\b|the\\b|a\\/c\\b|block\\b|report\\b|know\\b|us\\b)",
        ]
      : [
          "\\bby\\s+(?:vpa|upi id)\\s+",
          "\\b(?:info|remitter|sender)\\s*:\\s*",
          "\\bfrom\\s+(?!your\\b|the\\b)",
          "\\bby\\s+(?!\\d)",
        ];
    for (var i = 0; i < patterns.length; i++) {
      var m = text.match(new RegExp(patterns[i] + "([^\\n]{2,80}?)" + MERCHANT_END, "i"));
      var name = m && cleanMerchant(m[1]);
      if (name && /[a-z]/i.test(name)) return name;
    }
    return "";
  }

  function findLast4(text) {
    var m =
      text.match(/\bending\s*(?:with|in|no\.?)?\s*[:\-]?\s*[x*•.\s]*(\d{3,4})\b/i) ||
      text.match(/\b(?:a\/c|acct|account|card)\s*(?:no\.?|number)?\s*[:\-]?\s*(?:[x*•.\s\-]|\d(?=[\dx*•]*[x*•]))*(\d{3,4})\b/i) ||
      text.match(/(?:x{2,}|\*{2,})\s*-?(\d{3,4})\b/i);
    return m ? m[1] : "";
  }

  function findMode(near, whole) {
    var texts = [near, whole];
    for (var i = 0; i < texts.length; i++) {
      if (/\bcredit card\b/i.test(texts[i])) return "Credit Card";
      if (/\bdebit card\b|\batm\b/i.test(texts[i])) return "Debit Card";
      if (/\bupi\b|\bvpa\b|@(?:ok|ybl|ibl|axl|paytm|upi)/i.test(texts[i])) return "UPI";
    }
    return "UPI";
  }

  function findDate(text, emailDateISO) {
    var normalized = text.replace(/\b(\d{1,2})[-\/ ]?([A-Za-z]{3,9})[-\/ ,']{0,2}(\d{4}|\d{2})\b/g, "$1 $2 $3");
    var token = App.statementImport.parseDateToken(normalized);
    // Trust a date in the text only if it sits close to when the email was
    // sent; otherwise it's a due date, or day and month got swapped.
    if (token && token.iso <= emailDateISO && token.iso >= u.addDays(emailDateISO, -10)) return token.iso;
    return emailDateISO;
  }

  // Returns { ok: true, type, amount, date, merchant, last4, mode, cardCredit }
  // or { ok: false, reason }.
  function parse(message, currency) {
    var text = ((message.subject || "") + "\n" + (message.body || "")).replace(/[ \t ]+/g, " ");
    var amounts = findAmounts(text, currency);
    if (!amounts.length) return { ok: false, reason: "No amount in " + currency };

    var best = null;
    amounts.forEach(function (a) {
      if (NOT_SPEND.test(text.slice(Math.max(0, a.start - 45), a.start + 1))) return;
      var from = Math.max(0, a.start - 160);
      var near = text.slice(from, a.end + 160);
      var at = a.start - from;
      var debit = nearestDistance(DEBIT, near, at);
      var credit = nearestDistance(CREDIT, near, at);
      var distance = Math.min(debit, credit);
      if (distance === Infinity) return;
      if (!best || distance < best.distance) {
        best = { amount: a, near: near, after: text.slice(from), distance: distance, type: credit < debit ? "income" : "expense" };
      }
    });
    if (!best) return { ok: false, reason: "Doesn't read like a completed transaction" };
    if (FAILED.test(best.near)) return { ok: false, reason: "Failed or declined payment" };

    var close = text.slice(Math.max(0, best.amount.start - 80), best.amount.end + 80);
    if (FUTURE.test(close)) return { ok: false, reason: "Upcoming payment or request" };

    var mode = findMode(best.near, text.slice(0, 800));
    var paysCard = /\bcredit card (?:bill )?payment\b|\bpayment (?:of|for|towards)[^.\n]{0,40}credit card\b/i.test(close);
    return {
      ok: true,
      type: best.type,
      amount: u.round2(best.amount.value),
      date: findDate(best.near, u.dateToISO(new Date(message.date))),
      merchant: findMerchant(best.after, best.type) || message.subject || message.from,
      last4: findLast4(best.near) || findLast4(text),
      mode: mode,
      // Money moving onto a credit card isn't income, and paying the card's
      // bill isn't new spending: both belong in the app as a Transfer.
      cardTransfer: (best.type === "income" && mode === "Credit Card") || paysCard,
    };
  }

  return { parse: parse };
})();

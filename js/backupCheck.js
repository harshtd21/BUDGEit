var App = App || {};

// Checks a backup file before it replaces anything. A backup can come from
// anywhere (email, Files, another person), and its contents are shown on
// screen and used in calculations, so nothing in it is trusted until the
// shape of every record has been checked.
App.backupCheck = (function () {
  var MAX_RECORDS = 200000;
  var MAX_TEXT = 5000;
  var ID_RE = /^[\w\-]{1,128}$/;
  var EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

  var LISTS = ["transactions", "accounts", "shortTermEmis", "loans", "creditCards", "budgets", "customCategories", "investments"];
  var TYPES = ["income", "expense", "transfer"];
  // Lists whose records are sorted or matched by this text field.
  var REQUIRED_TEXT = { shortTermEmis: "name", loans: "name", investments: "name", customCategories: "name", budgets: "category" };
  var NUMBERS = [
    "amount", "startingBalance", "startingPrincipal", "startingRemainingMonths", "startingTenureMonths",
    "startingAmount", "startingAmountPayable", "interestRate", "emiAmount", "statementDay",
  ];

  function isObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function isDate(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    var d = new Date(v + "T00:00:00Z");
    return !isNaN(d) && d.toISOString().slice(0, 10) === v;
  }

  function isTimestamp(v) {
    return typeof v === "string" && v.length <= 40 && !isNaN(new Date(v));
  }

  // Every record in the app is flat, so anything nested is a red flag.
  function isFlatRecord(r) {
    return isObject(r) && Object.keys(r).every(function (k) {
      var v = r[k];
      if (v === null || typeof v === "boolean") return true;
      if (NUMBERS.indexOf(k) > -1) return typeof v === "number" && isFinite(v);
      if (k === "createdAt" || k === "updatedAt") return isTimestamp(v);
      if (k === "id" || /Id$/.test(k)) return typeof v === "string" && ID_RE.test(v);
      return typeof v === "number" ? isFinite(v) : typeof v === "string" && v.length <= MAX_TEXT;
    });
  }

  function isRecord(list, r) {
    if (!isFlatRecord(r)) return false;
    if (list !== "budgets" && typeof r.id !== "string") return false;
    if (REQUIRED_TEXT[list] && typeof r[REQUIRED_TEXT[list]] !== "string") return false;
    if (list === "budgets") return typeof r.amount === "number";
    if (list === "transactions") {
      return (
        TYPES.indexOf(r.type) > -1 &&
        isDate(r.date) &&
        typeof r.amount === "number" &&
        r.amount >= 0 &&
        (r.type === "transfer" || typeof r.category === "string")
      );
    }
    return true;
  }

  function isIdList(v) {
    return Array.isArray(v) && v.length <= MAX_RECORDS && v.every(function (id) { return typeof id === "string" && ID_RE.test(id); });
  }

  function isTime(v) {
    return v == null || (typeof v === "number" && isFinite(v));
  }

  // Rebuilt field by field, so a backup can never set the Gmail link or key.
  function cleanEmailImport(e) {
    if (!isObject(e) || !Array.isArray(e.senders) || e.senders.length > 100) return null;
    var sendersOk = e.senders.every(function (s) {
      return isObject(s) && typeof s.email === "string" && EMAIL_RE.test(s.email) && isTime(s.checkedTo) && isTime(s.readTo);
    });
    if (!sendersOk || !isIdList(e.handledIds || []) || !isTime(e.lastChecked)) return null;
    var history = e.lastHistory || null;
    if (history && !(isObject(history) && typeof history.at === "number" && isFinite(history.at) && isIdList(history.ids))) return null;
    return {
      senders: e.senders.map(function (s) { return { email: s.email, checkedTo: s.checkedTo || null, readTo: s.readTo || null }; }),
      handledIds: e.handledIds || [],
      lookbackDays: [7, 30, 90].indexOf(e.lookbackDays) > -1 ? e.lookbackDays : 30,
      lastChecked: e.lastChecked || null,
      lastHistory: history ? { at: history.at, ids: history.ids } : null,
    };
  }

  // Returns { ok: true, data } holding only known, checked content, or
  // { ok: false, reason } with a reason that can be shown to the user.
  function check(text) {
    var raw;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      return { ok: false, reason: "This file isn't a BUDGEit backup, or it's damaged." };
    }
    if (!isObject(raw) || !Array.isArray(raw.transactions)) {
      return { ok: false, reason: "This file isn't a BUDGEit backup." };
    }

    var data = {};
    for (var i = 0; i < LISTS.length; i++) {
      var name = LISTS[i];
      var list = raw[name] == null ? [] : raw[name];
      if (!Array.isArray(list) || list.length > MAX_RECORDS) return { ok: false, reason: "This backup is damaged (" + name + ")." };
      for (var j = 0; j < list.length; j++) {
        if (!isRecord(name, list[j])) return { ok: false, reason: "This backup is damaged or has been altered (" + name + ", item " + (j + 1) + ")." };
      }
      data[name] = list;
    }

    data.profile = null;
    if (raw.profile != null) {
      if (!isFlatRecord(raw.profile)) return { ok: false, reason: "This backup is damaged (profile)." };
      data.profile = Object.assign({}, raw.profile, { id: "self" });
    }

    // An invalid currency code would stop the app from starting.
    data.settings = null;
    if (raw.settings != null) {
      var currency = isObject(raw.settings) ? raw.settings.currency : undefined;
      if (currency != null && !/^[A-Z]{3}$/.test(currency)) return { ok: false, reason: "This backup is damaged (settings)." };
      if (currency) data.settings = { id: "app", currency: currency };
    }

    data.emailImport = null;
    if (raw.emailImport != null) {
      data.emailImport = cleanEmailImport(raw.emailImport);
      if (!data.emailImport) return { ok: false, reason: "This backup is damaged (email import)." };
    }
    return { ok: true, data: data };
  }

  return { check: check };
})();

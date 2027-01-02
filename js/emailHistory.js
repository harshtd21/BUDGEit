var App = App || {};

// One-off import of an alert address's older emails. There can be thousands,
// so unlike the everyday check (js/emailImport.js) it reads page by page,
// newest first, and is reviewed per merchant rather than per transaction.
App.emailHistory = (function () {
  var u = App.utils;
  var DAY_MS = 86400000;
  var RETRIES = 2;
  // Gmail lets one person read 6,000 units a minute: a full email costs 60
  // and each page lookup 5. Staying just under is faster than being refused.
  var UNITS_PER_MINUTE = 5900;
  var UNITS_PER_EMAIL = 60;
  var UNITS_PER_PAGE = 5;
  var WINDOW_MS = 61000;
  var LIMIT_RETRIES = 5;
  var RANGES = [
    { label: "3 months", days: 92 },
    { label: "1 year", days: 366 },
    { label: "3 years", days: 1096 },
    { label: "Everything", days: 0 },
  ];

  function plural(n, word) {
    return n.toLocaleString() + " " + word + (n === 1 ? "" : "s");
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isLimit(err) {
    return /quota|rate.?limit|too many|limit exceeded/i.test(err.message);
  }

  function isDailyLimit(err) {
    return isLimit(err) && /daily|per day|one day/i.test(err.message);
  }

  var spent = []; // [{ at, units }] read in the last minute, across imports

  // How long to hold off so the next page still fits in this minute's limit.
  function paceDelay(nextUnits) {
    var now = Date.now();
    spent = spent.filter(function (s) { return now - s.at < WINDOW_MS; });
    var total = spent.reduce(function (t, s) { return t + s.units; }, 0);
    var room = Math.max(0, UNITS_PER_MINUTE - nextUnits);
    for (var i = 0; i < spent.length && total > room; i++) {
      total -= spent[i].units;
      if (total <= room) return spent[i].at + WINDOW_MS - now;
    }
    return 0;
  }

  function open(container, emails) {
    App.emailImport.getConfig().then(function (config) {
      // Where earlier imports of these addresses got to, if all have one.
      var readTo = emails.map(function (e) {
        var sender = config.senders.find(function (s) { return s.email === e; });
        return (sender && sender.readTo) || 0;
      });
      openSetup(emails, readTo.every(Boolean) ? Math.max.apply(null, readTo) : 0);
    });
  }

  function openSetup(emails, readTo) {
    var range = RANGES[RANGES.length - 1];
    var withIncome = false;
    var overlay = App.emailImport.openModal(
      "Import Older Emails",
      '<button type="button" class="form-save" data-action="start">Start</button>',
      '<label class="field-label">From</label>' +
        '<div class="computed-value ei-email">' + emails.map(u.escapeHtml).join("<br>") + "</div>" +
        '<label class="field-label">How Far Back</label>' +
        '<div class="chip-row" id="eh-range">' +
        RANGES.map(function (r, i) {
          return '<button type="button" class="chip' + (r === range ? " chip-selected" : "") + '" data-i="' + i + '">' + r.label + "</button>";
        }).join("") +
        "</div>" +
        '<label class="field-label">Add</label>' +
        '<div class="chip-row" id="eh-types">' +
        '<button type="button" class="chip chip-selected" data-income="">Expenses only</button>' +
        '<button type="button" class="chip" data-income="1">Expenses and income</button>' +
        "</div>" +
        (readTo
          ? '<label class="recurring-toggle"><input type="checkbox" id="eh-skip" checked> Skip emails already read (after ' + u.formatDate(u.dateToISO(new Date(readTo))) + ")</label>"
          : "") +
        '<p class="field-hint">You review everything before it\'s added. Expenses from before you added an account, card, loan or investment won\'t change its balance.</p>'
    );

    function wireChips(selector, onPick) {
      overlay.querySelector(selector).addEventListener("click", function (e) {
        var btn = e.target.closest(".chip");
        if (!btn) return;
        overlay.querySelectorAll(selector + " .chip").forEach(function (c) { c.classList.toggle("chip-selected", c === btn); });
        onPick(btn);
      });
    }
    wireChips("#eh-range", function (btn) { range = RANGES[parseInt(btn.getAttribute("data-i"), 10)]; });
    wireChips("#eh-types", function (btn) { withIncome = !!btn.getAttribute("data-income"); });

    overlay.querySelector('[data-action="start"]').addEventListener("click", function () {
      var skip = overlay.querySelector("#eh-skip");
      overlay.remove();
      read({
        emails: emails,
        before: skip && skip.checked ? readTo : 0,
        oldest: null,
        done: false,
        since: range.days ? Date.now() - range.days * DAY_MS : 0,
        withIncome: withIncome,
        pageToken: null,
        read: 0,
        rows: [],
        unread: 0,
      });
    });
  }

  // Shows the paused import in Profile as soon as the screen is closed.
  function refreshOnCancel(overlay) {
    overlay.addEventListener("click", function () {
      if (!overlay.isConnected) App.app.refreshActiveTab();
    });
  }

  // ---------- Reading ----------

  function read(job) {
    var overlay = App.emailImport.openModal(
      "Import Older Emails",
      "",
      '<div class="empty-list" id="eh-status"></div>' +
        '<p class="field-hint" id="eh-hint">Google allows about 95 emails a minute, so 1,000 takes around 10 minutes. Keep BUDGEit open and your screen on. Your progress is saved, so you can stop and resume from Profile.</p>' +
        '<div id="eh-actions"></div>'
    );
    refreshOnCancel(overlay);
    var statusEl = overlay.querySelector("#eh-status");
    var wakeLock = null;
    // Not available in every iOS version; the Continue button covers those.
    if (navigator.wakeLock) {
      navigator.wakeLock.request("screen").then(function (lock) {
        wakeLock = lock;
        if (!overlay.isConnected) lock.release();
      }).catch(function () {});
    }
    function releaseLock() {
      if (wakeLock) wakeLock.release();
    }

    function showProgress(note) {
      statusEl.textContent =
        (job.read ? "Read " + plural(job.read, "email") + ", found " + plural(job.rows.length, "transaction") + "…" : "Reading your alerts…") +
        (note ? " " + note : "");
    }

    var known = new Set(job.rows.map(function (r) { return r.emailId; }));
    var lastUnits = 24 * UNITS_PER_EMAIL + UNITS_PER_PAGE; // a guess until the first page
    var limitHits = 0;

    function nextPage(attempt) {
      return App.emailImport.getConfig().then(function (config) {
        var request = { key: config.key, senders: job.emails, since: job.since, before: job.before, history: true, pageToken: job.pageToken };
        return App.emailImport.callScript(config.url, request).then(function (data) {
          limitHits = 0;
          lastUnits = (data.scanned || 0) * UNITS_PER_EMAIL + UNITS_PER_PAGE;
          spent.push({ at: Date.now(), units: lastUnits });
          return App.emailImport.toRows(config, data.messages || []).then(function (parsed) {
            if (!overlay.isConnected) return; // cancelled: resume from the last saved page
            // Resuming by date can bring back a few that were already read.
            var fresh = parsed.rows.filter(function (row) { return !known.has(row.emailId); });
            fresh.forEach(function (row) { known.add(row.emailId); });
            job.rows = job.rows.concat(fresh);
            job.unread += parsed.unread.length;
            job.read += data.scanned || 0;
            job.pageToken = data.nextPageToken || null;
            if (data.oldest) job.oldest = job.oldest ? Math.min(job.oldest, data.oldest) : data.oldest;
            job.done = !job.pageToken;
            return App.db.saveHistoryJob(job);
          });
        });
      }).catch(function (err) {
        if (!overlay.isConnected || isDailyLimit(err)) throw err;
        if (isLimit(err)) {
          if (++limitHits > LIMIT_RETRIES) throw err;
          showProgress("Waiting a minute for Google's limit to reset.");
          return wait(WINDOW_MS).then(function () {
            if (!overlay.isConnected) return;
            showProgress();
            return nextPage(attempt);
          });
        }
        if (attempt >= RETRIES) throw err;
        return wait(2000).then(function () { return nextPage(attempt + 1); });
      });
    }

    function loop() {
      showProgress();
      return wait(paceDelay(lastUnits)).then(function () {
        if (overlay.isConnected) return nextPage(0);
      }).then(function () {
        if (!overlay.isConnected) return releaseLock(); // cancelled
        if (job.pageToken) return loop();
        releaseLock();
        overlay.remove();
        review(job);
      });
    }

    loop().catch(function (err) {
      releaseLock();
      if (!overlay.isConnected) return;
      statusEl.textContent =
        "Stopped after " + plural(job.read, "email") + ". " +
        (isLimit(err) ? "You've reached Google's limit for now. Try again later today or tomorrow." : err.message);
      overlay.querySelector("#eh-hint").textContent = job.read ? "Your progress is saved. You can also resume from Email Import in Profile." : "";
      var actions = overlay.querySelector("#eh-actions");
      actions.innerHTML =
        '<button type="button" class="secondary-btn" data-do="continue">Continue</button>' +
        (job.rows.length ? '<button type="button" class="secondary-btn" data-do="review">Review What Was Found</button>' : "");
      actions.addEventListener("click", function (e) {
        var what = e.target.getAttribute("data-do");
        if (!what) return;
        overlay.remove();
        if (what === "continue") read(job);
        else review(job);
      });
    });
  }

  // Picks up a saved import, even days later. Gmail's page tokens may have
  // expired by then, so carry on by date where the script reported one.
  function resume(job) {
    if (job.done) return review(job);
    if (job.oldest) {
      job.before = job.oldest;
      job.pageToken = null;
    }
    read(job);
  }

  // Remembers how far back these addresses have been read, so a later import
  // can start from there instead of using up the limit on the same emails.
  function noteProgress(config, job) {
    if (!job.oldest) return;
    var reached = job.done && job.since ? Math.min(job.since, job.oldest) : job.oldest;
    config.senders.forEach(function (s) {
      if (job.emails.indexOf(s.email) > -1) s.readTo = s.readTo ? Math.min(s.readTo, reached) : reached;
    });
  }

  // ---------- Reviewing ----------

  function groupRows(rows) {
    var map = {}, groups = [];
    rows.forEach(function (r) {
      var key = r.type + "|" + r.merchant.toLowerCase();
      if (!map[key]) {
        map[key] = { name: r.merchant, type: r.type, category: r.category, included: true, rows: [] };
        groups.push(map[key]);
      }
      map[key].rows.push(r);
    });
    return groups.sort(function (a, b) { return b.rows.length - a.rows.length || a.name.localeCompare(b.name); });
  }

  function sum(rows) {
    return rows.reduce(function (s, r) { return s + r.amount; }, 0);
  }

  function review(job) {
    Promise.all([App.categories.expenseCategoriesAsync("Everyday"), App.db.getAllTransactions()]).then(function (r) {
      var imported = App.emailImport.IMPORTED_CATEGORY;
      var categories = {
        expense: r[0].indexOf(imported) > -1 ? r[0] : r[0].concat(imported),
        income: App.categories.INCOME.concat(imported),
      };
      var candidates = job.rows.filter(function (row) { return !row.cardTransfer && (job.withIncome || row.type === "expense"); });
      App.derived.markDuplicates(candidates, r[1]);
      var duplicates = candidates.filter(function (row) { return row.duplicate; });
      var groups = groupRows(candidates.filter(function (row) { return !row.duplicate; }));
      buildReview(job, groups, duplicates, categories);
    });
  }

  function buildReview(job, groups, duplicates, categories) {
    var transfers = job.rows.filter(function (r) { return r.cardTransfer; }).length;
    var income = job.withIncome ? 0 : job.rows.filter(function (r) { return !r.cardTransfer && r.type === "income"; }).length;
    var dates = groups.reduce(function (all, g) { return all.concat(g.rows.map(function (r) { return r.date; })); }, []).sort();
    var leftOut = [];
    if (income) leftOut.push(income.toLocaleString() + " incoming");
    if (transfers) leftOut.push(transfers.toLocaleString() + " card bill or card refund");
    if (job.unread) leftOut.push(job.unread.toLocaleString() + " not a completed payment");

    var overlay = App.emailImport.openModal(
      "Review",
      groups.length || duplicates.length ? '<button type="button" class="form-save" data-action="add">Add</button>' : "",
      (dates.length
        ? '<div class="computed-value" id="eh-total"></div>' +
          '<p class="field-hint">' + u.formatDate(dates[0]) + " to " + u.formatDate(dates[dates.length - 1]) + ", from " + plural(job.read, "email") + ".</p>"
        : '<div class="empty-list">No new transactions in ' + plural(job.read, "email") + ".</div>") +
        (leftOut.length ? '<p class="field-hint">Left out: ' + leftOut.join(", ") + ".</p>" : "") +
        (duplicates.length
          ? '<label class="recurring-toggle"><input type="checkbox" id="eh-duplicates"> Also add ' + plural(duplicates.length, "possible duplicate") + "</label>"
          : "") +
        '<p class="field-error" id="eh-error"></p>' +
        (groups.length ? '<p class="field-hint">Pick a category for each merchant. Tap a count to see or untick single payments.</p>' : "") +
        '<div class="item-list">' + groups.map(function (g, i) { return groupHtml(g, i, categories); }).join("") + "</div>"
    );

    var saveBtn = overlay.querySelector('[data-action="add"]');
    if (!saveBtn) {
      // Nothing to add, so there's nothing to come back to.
      App.emailImport.updateConfig(function (c) { noteProgress(c, job); })
        .then(App.db.deleteHistoryJob)
        .then(App.app.refreshActiveTab);
      return;
    }
    refreshOnCancel(overlay);
    var duplicatesBox = overlay.querySelector("#eh-duplicates");

    function chosenRows() {
      var rows = [];
      groups.forEach(function (g) {
        if (!g.included) return;
        g.rows.forEach(function (r) {
          if (r.included) rows.push(Object.assign({}, r, { category: g.category }));
        });
      });
      return duplicatesBox && duplicatesBox.checked ? rows.concat(duplicates) : rows;
    }

    function updateTotal() {
      var rows = chosenRows();
      var totalEl = overlay.querySelector("#eh-total");
      if (totalEl) {
        var incomeRows = rows.filter(function (r) { return r.type === "income"; });
        var expenseRows = rows.filter(function (r) { return r.type === "expense"; });
        totalEl.textContent =
          plural(expenseRows.length, "expense") + " · " + u.formatCurrency(sum(expenseRows)) +
          (incomeRows.length ? " and " + incomeRows.length.toLocaleString() + " income · " + u.formatCurrency(sum(incomeRows)) : "");
      }
    }
    updateTotal();
    if (duplicatesBox) duplicatesBox.addEventListener("change", updateTotal);

    groups.forEach(function (g, i) {
      var el = overlay.querySelector('[data-group="' + i + '"]');
      el.querySelector(".si-include").addEventListener("change", function (e) {
        g.included = e.target.checked;
        updateTotal();
      });
      el.querySelector(".ei-category").addEventListener("change", function (e) { g.category = e.target.value; });
      var details = el.querySelector("details");
      // Filled in on first open: there can be thousands of payments in total.
      details.addEventListener("toggle", function () {
        var list = details.querySelector(".eh-payments");
        if (!details.open || list.children.length) return;
        list.innerHTML = g.rows.map(function (r, j) {
          return (
            '<label class="eh-payment"><input type="checkbox" class="si-include" data-j="' + j + '"' + (r.included ? " checked" : "") + ">" +
            "<span>" + u.formatDate(r.date) + "</span><span>" + u.formatCurrency(r.amount) + "</span></label>"
          );
        }).join("");
        list.addEventListener("change", function (e) {
          g.rows[parseInt(e.target.getAttribute("data-j"), 10)].included = e.target.checked;
          updateTotal();
        });
      });
    });

    saveBtn.addEventListener("click", function () {
      var errorEl = overlay.querySelector("#eh-error");
      var chosen = chosenRows();
      if (!chosen.length) {
        errorEl.textContent = "Tick at least one merchant to add.";
        return;
      }
      saveBtn.disabled = true;
      var shown = duplicates.concat.apply(duplicates, groups.map(function (g) { return g.rows; }));
      App.emailImport.saveRows(chosen)
        .then(function () {
          return App.emailImport.updateConfig(function (c) {
            App.emailImport.addHandled(c, shown);
            c.lastHistory = { at: Date.now(), ids: chosen.map(function (r) { return r.emailId; }) };
            noteProgress(c, job);
          });
        })
        .then(function () {
          return App.db.deleteHistoryJob();
        })
        .then(function () {
          overlay.remove();
          App.app.refreshActiveTab();
          App.ui.alert("Added " + plural(chosen.length, "transaction") + ". To reverse this, use Undo under Email Import in Profile.");
        })
        .catch(function (err) {
          errorEl.textContent = "Couldn't save: " + ((err && err.message) || err);
          saveBtn.disabled = false;
        });
    });
  }

  function groupHtml(g, i, categories) {
    return (
      '<div class="item-row import-row" data-group="' + i + '">' +
      '<input type="checkbox" class="si-include" aria-label="Add this merchant" checked>' +
      '<div class="import-row-fields">' +
      '<div class="item-title ei-email">' + u.escapeHtml(g.name) + (g.type === "income" ? ' <span class="badge badge-teal">Income</span>' : "") + "</div>" +
      '<details class="ei-code"><summary>' + plural(g.rows.length, "payment") + " · " + u.formatCurrency(sum(g.rows)) + '</summary><div class="eh-payments"></div></details>' +
      '<select class="field-input ei-category" aria-label="Category">' + App.emailImport.optionsHtml(categories[g.type], g.category) + "</select>" +
      "</div>" +
      "</div>"
    );
  }

  // ---------- Undo ----------

  function undo(container) {
    App.emailImport.getConfig().then(function (config) {
      var ids = (config.lastHistory && config.lastHistory.ids) || [];
      if (!ids.length) return;
      if (!confirm("Remove the " + plural(ids.length, "transaction") + " added by your last older-email import? This includes any you've edited since, and can't be reversed.")) return;
      return App.db.deleteTransactions(ids.map(App.emailImport.transactionId)).then(function () {
        return App.emailImport.updateConfig(function (c) {
          var removed = {};
          ids.forEach(function (id) { removed[id] = true; });
          c.handledIds = c.handledIds.filter(function (id) { return !removed[id]; });
          c.lastHistory = null;
          c.senders.forEach(function (s) { s.readTo = null; }); // so they can be read again
        });
      }).then(function () { App.app.refreshActiveTab(); });
    });
  }

  return { open: open, resume: resume, undo: undo };
})();

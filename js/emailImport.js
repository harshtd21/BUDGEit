var App = App || {};

// Imports transactions from bank alert emails. The app holds the list of
// alert addresses; a small script in the user's own Google account (see
// google-script/) reads matching mail and returns it here, where it's parsed
// and reviewed. Nothing is saved until the user confirms it.
App.emailImport = (function () {
  var u = App.utils;
  var IMPORTED_CATEGORY = "Imported";
  var DAY_MS = 86400000;
  var AUTO_CHECK_GAP_MS = 10 * 60 * 1000;
  var MAX_SENDERS = 25;
  var MAX_HANDLED = 20000;
  var SETUP_PREFIX = "BUDGEIT1.";
  var EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;
  var SCRIPT_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/[\w.\-]+\/)?macros\/(?:[\w.\-]+\/)?s\/[\w\-]+\/exec$/;

  var pending = null; // fetched batch with rows still waiting for review
  var checking = null; // in-flight check, shared by auto and manual checks
  var lastAutoCheck = 0;

  // senders: [{ email, checkedTo }] — checkedTo is tracked per sender so a
  // newly added address still gets its older emails looked up.
  function getConfig() {
    return App.db.getEmailImport().then(function (c) {
      return Object.assign({ url: "", key: "", senders: [], handledIds: [], lookbackDays: 30, lastChecked: null, lastHistory: null }, c || {});
    });
  }

  function updateConfig(change) {
    pending = null; // it was fetched under the old settings
    return getConfig().then(function (config) {
      change(config);
      return App.db.saveEmailImport(config);
    });
  }

  function isConnected(c) {
    return !!(c.url && c.key);
  }

  function newKey() {
    var bytes = crypto.getRandomValues(new Uint8Array(24));
    return Array.prototype.map.call(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }

  // ---------- Fetching ----------

  function callScript(url, body) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 120000);
    // A plain string body keeps this a "simple" request; Apps Script can't
    // answer the CORS preflight that a JSON content type would trigger.
    return fetch(url, { method: "POST", body: JSON.stringify(body), signal: controller.signal, credentials: "omit" })
      .then(function (res) { return res.text(); })
      .catch(function () {
        throw new Error(
          navigator.onLine === false
            ? "You're offline. Connect to the internet and try again."
            : "Couldn't reach your Google script. Check that the link is right and its access is set to \"Anyone\"."
        );
      })
      .then(function (text) {
        var data;
        try {
          data = JSON.parse(text);
        } catch (err) {
          throw new Error("Your Google script returned an error page. Check that it's deployed as a web app and that you approved its Gmail access.");
        }
        if (data.ok) return data;
        if (data.error === "bad_key") throw new Error("The key in your Google script doesn't match this app. Copy the script again, save it and deploy a new version.");
        throw new Error("Google script error: " + data.error);
      })
      .finally(function () { clearTimeout(timer); });
  }

  function check() {
    if (!checking) checking = runCheck().finally(function () { checking = null; });
    return checking;
  }

  function runCheck() {
    return getConfig()
      .then(function (config) {
        if (!isConnected(config)) throw new Error("Connect your Google script first.");
        if (!config.senders.length) throw new Error("Add at least one alert email address first.");
        var firstCheck = Date.now() - config.lookbackDays * DAY_MS;
        var since = Math.min.apply(null, config.senders.map(function (s) {
          return s.checkedTo ? s.checkedTo - DAY_MS : firstCheck;
        }));
        var emails = config.senders.map(function (s) { return s.email; });
        var startedAt = Date.now();
        return callScript(config.url, { key: config.key, senders: emails, since: since }).then(function (data) {
          return buildBatch(config, data, emails, data.more ? data.newest : startedAt);
        });
      })
      .then(function (batch) {
        if (batch.rows.length) {
          pending = batch;
          return batch;
        }
        pending = null;
        return finishBatch(batch).then(function () {
          // A full page of nothing useful: carry on to the next one.
          return batch.more && !batch.unread.length ? runCheck() : batch;
        });
      });
  }

  function buildBatch(config, data, emails, checkedTo) {
    return toRows(config, data.messages || []).then(function (parsed) {
      return { rows: parsed.rows, unread: parsed.unread, scanned: data.scanned || 0, more: !!data.more, checkedTo: checkedTo, emails: emails };
    });
  }

  // Parses emails into review rows, leaving out any already dealt with.
  function toRows(config, messages) {
    return Promise.all([App.db.getAllTransactions(), App.db.getAllBankAccounts(), App.db.getAllCreditCards()]).then(function (r) {
      var txs = r[0], banks = r[1], cards = r[2];
      var rows = [], unread = [];
      var done = new Set(config.handledIds.map(transactionId).concat(txs.map(function (t) { return t.id; })));
      messages.forEach(function (m) {
        if (done.has(transactionId(m.id))) return;
        var p = App.emailParser.parse(m, u.getCurrency());
        if (!p.ok) {
          unread.push({ subject: m.subject || m.from, reason: p.reason });
          return;
        }
        var card = p.mode === "Credit Card" ? matchLinked(cards, p.last4, m, function (c) { return c.last4; }) : null;
        var bank = p.mode !== "Credit Card" ? matchLinked(banks, p.last4, m, function (b) { return b.accountNumber; }) : null;
        rows.push({
          emailId: m.id,
          from: m.from,
          type: p.type,
          date: p.date,
          amount: p.amount,
          merchant: p.merchant,
          mode: p.mode,
          cardId: card ? card.id : null,
          bankAccountId: bank ? bank.id : null,
          linkedLabel: card ? App.derived.creditCardLabel(card) : bank ? bank.bankName : "",
          cardTransfer: p.cardTransfer,
          category: p.type === "expense" ? lastCategoryFor(p.merchant, txs) : IMPORTED_CATEGORY,
          included: !p.cardTransfer,
        });
      });
      return { rows: rows, unread: unread };
    });
  }

  // Saving under the email's own id means it can never be added twice. The
  // prefix also marks it as emailed for App.derived, so don't change it.
  function transactionId(emailId) {
    return "email-" + emailId;
  }

  // Links by the digits in the alert; failing that, by bank name, but only
  // when a single account or card could be meant.
  function matchLinked(items, last4, message, numberOf) {
    function digitsOf(item) { return String(numberOf(item) || "").replace(/\D/g, ""); }
    if (last4) {
      var byNumber = items.filter(function (i) { return digitsOf(i).slice(-last4.length) === last4; });
      if (byNumber.length) return byNumber.length === 1 ? byNumber[0] : null;
    }
    var haystack = (message.from + " " + message.subject).toLowerCase();
    var byBank = items.filter(function (i) {
      if (last4 && digitsOf(i).length >= 4) return false; // known to be a different number
      var word = (i.bankName || "").trim().toLowerCase().split(/\s+/)[0];
      return word.length >= 3 && haystack.indexOf(word) > -1;
    });
    return byBank.length === 1 ? byBank[0] : null;
  }

  // Reuses whatever category this merchant was last filed under.
  function lastCategoryFor(merchant, txs) {
    var name = merchant.toLowerCase();
    var past = txs
      .filter(function (t) {
        return t.type === "expense" && t.expenseType !== "Trip" && t.category !== IMPORTED_CATEGORY && (t.note || "").toLowerCase() === name;
      })
      .sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    return past.length ? past[0].category : IMPORTED_CATEGORY;
  }

  function addHandled(config, rows) {
    config.handledIds = config.handledIds.concat(rows.map(function (r) { return r.emailId; })).slice(-MAX_HANDLED);
  }

  // Records how far this batch got, so its emails aren't offered again.
  function finishBatch(batch) {
    return getConfig().then(function (config) {
      addHandled(config, batch.rows);
      config.lastChecked = Date.now();
      config.senders.forEach(function (s) {
        if (batch.emails.indexOf(s.email) > -1) s.checkedTo = Math.max(s.checkedTo || 0, batch.checkedTo);
      });
      return App.db.saveEmailImport(config);
    });
  }

  function autoCheck() {
    if (pending || Date.now() - lastAutoCheck < AUTO_CHECK_GAP_MS) return;
    getConfig().then(function (config) {
      if (!isConnected(config) || !config.senders.length || navigator.onLine === false) return;
      lastAutoCheck = Date.now();
      return check().then(function (batch) {
        // Don't redraw underneath an open form.
        if (batch.rows.length && !document.querySelector(".sheet-backdrop")) App.app.refreshActiveTab();
      });
    }).catch(function (err) {
      lastAutoCheck = 0; // try again next time the app is opened
      console.warn("emailImport: background check failed", err);
    });
  }

  function pendingCount() {
    return pending ? pending.rows.length : 0;
  }

  // ---------- Profile section ----------

  function openModal(title, rightHtml, bodyHtml) {
    var overlay = document.createElement("div");
    overlay.className = "sheet-backdrop";
    overlay.innerHTML =
      '<div class="form-modal">' +
      '<div class="form-header">' +
      '<button type="button" class="form-cancel" data-action="close">Cancel</button>' +
      "<h2>" + title + "</h2>" +
      (rightHtml || '<span style="width:52px;"></span>') +
      "</div>" +
      '<div class="form-body">' + bodyHtml + "</div>" +
      "</div>";
    document.body.appendChild(overlay);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay || e.target.getAttribute("data-action") === "close") overlay.remove();
    });
    return overlay;
  }

  function render(container) {
    Promise.all([getConfig(), App.db.getHistoryJob()]).then(function (r) {
      var config = r[0], job = r[1];
      var connected = isConnected(config);
      var resumable = job && connected && job.emails.every(function (e) {
        return config.senders.some(function (s) { return s.email === e; });
      });
      var lastChecked = config.lastChecked
        ? new Date(config.lastChecked).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
        : "";
      container.innerHTML =
        '<div class="section-header">Email Import</div>' +
        '<div class="item-list">' +
        (config.senders.length
          ? config.senders.map(function (s, i) {
              return (
                '<div class="item-row">' +
                '<div class="item-main ei-email"><div class="item-title">' + u.escapeHtml(s.email) + "</div>" +
                (connected ? '<button type="button" class="ei-older" data-older="' + i + '">Import older emails</button>' : "") +
                "</div>" +
                '<button type="button" class="ei-remove" data-remove="' + i + '">Remove</button>' +
                "</div>"
              );
            }).join("")
          : '<div class="empty-list">No alert emails yet. Add the addresses your bank sends transaction alerts from.</div>') +
        "</div>" +
        '<button type="button" class="secondary-btn" id="ei-add-btn">' + App.ui.icon("plus") + 'Add Alert Email</button>' +
        '<div class="item-row standalone" id="ei-connection-row">' +
        '<div class="item-main"><div class="item-title">Gmail Connection</div>' +
        (lastChecked ? '<div class="item-sub">Last checked ' + u.escapeHtml(lastChecked) + "</div>" : "") +
        "</div>" +
        '<div class="item-value">' + (connected ? "Connected" : "Set up") + "</div>" +
        "</div>" +
        (connected && config.senders.length ? '<button type="button" class="secondary-btn" id="ei-check-btn">Check Email Now</button>' : "") +
        (resumable
          ? '<div class="item-row standalone"><div class="item-main ei-email"><div class="item-title">Older emails paused</div>' +
            '<div class="item-sub">' + u.escapeHtml(job.emails.join(", ")) + " · " + job.read.toLocaleString() + " read so far</div>" +
            '<button type="button" class="ei-older" id="ei-resume-btn">' + (job.done ? "Review" : "Resume") + "</button></div>" +
            '<button type="button" class="ei-remove" id="ei-discard-btn">Discard</button></div>'
          : "") +
        (config.lastHistory
          ? '<div class="item-row standalone"><div class="item-main"><div class="item-title">Older emails imported</div>' +
            '<div class="item-sub">' + config.lastHistory.ids.length.toLocaleString() + " added on " + u.formatDate(u.dateToISO(new Date(config.lastHistory.at))) + "</div></div>" +
            '<button type="button" class="ei-remove" id="ei-undo-btn">Undo</button></div>'
          : "");

      container.querySelector("#ei-add-btn").addEventListener("click", function () { openAddSender(container); });
      container.querySelector("#ei-connection-row").addEventListener("click", function () { openConnection(container); });
      var checkBtn = container.querySelector("#ei-check-btn");
      if (checkBtn) checkBtn.addEventListener("click", openCheck);
      if (resumable) {
        container.querySelector("#ei-resume-btn").addEventListener("click", function () { App.emailHistory.resume(job); });
        container.querySelector("#ei-discard-btn").addEventListener("click", function () {
          App.ui.confirm("Discard this paused import? Nothing from it has been added yet.", "Discard", true).then(function (ok) {
            if (ok) App.db.deleteHistoryJob().then(function () { render(container); });
          });
        });
      }
      var undoBtn = container.querySelector("#ei-undo-btn");
      if (undoBtn) undoBtn.addEventListener("click", function () { App.emailHistory.undo(container); });
      container.querySelectorAll("[data-older]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          App.emailHistory.open(container, [config.senders[parseInt(btn.getAttribute("data-older"), 10)].email]);
        });
      });
      container.querySelectorAll("[data-remove]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var email = config.senders[parseInt(btn.getAttribute("data-remove"), 10)].email;
          if (!confirm("Stop importing from " + email + "? Transactions already added stay.")) return;
          updateConfig(function (c) {
            c.senders = c.senders.filter(function (s) { return s.email !== email; });
          }).then(function () { render(container); });
        });
      });
    });
  }

  // Adds any addresses not already listed; returns false if that's too many.
  function addSenders(config, emails) {
    emails.forEach(function (e) {
      if (!config.senders.some(function (s) { return s.email === e; })) config.senders.push({ email: e, checkedTo: null });
    });
    return config.senders.length <= MAX_SENDERS;
  }

  function openAddSender(container) {
    // type="text", not "email": email inputs silently strip some characters,
    // which would hide a bad paste from the check below.
    var overlay = openModal(
      "Add Alert Email",
      '<button type="button" class="form-save" data-action="save">Save</button>',
      '<label class="field-label">Sender Address</label>' +
        '<input type="text" inputmode="email" class="field-input" id="ei-email" placeholder="alerts@yourbank.com" autocapitalize="none" autocorrect="off" spellcheck="false">' +
        '<p class="field-hint">Open a transaction alert in your mail app and copy the full address it came from. To add several, separate them with commas. Once Gmail is connected, you can import an address\'s older emails too.</p>' +
        '<p class="field-error" id="ei-error"></p>'
    );
    overlay.querySelector('[data-action="save"]').addEventListener("click", function () {
      var errorEl = overlay.querySelector("#ei-error");
      var emails = overlay.querySelector("#ei-email").value.toLowerCase().split(/[\s,;]+/).filter(Boolean);
      var invalid = emails.filter(function (e) { return !EMAIL_RE.test(e); });
      if (!emails.length) {
        errorEl.textContent = "Please enter an email address.";
        return;
      }
      if (invalid.length) {
        errorEl.textContent = "This isn't a full email address: " + invalid[0];
        return;
      }
      getConfig().then(function (config) {
        var known = config.senders.map(function (s) { return s.email; });
        var added = emails.filter(function (e, i) { return known.indexOf(e) === -1 && emails.indexOf(e) === i; });
        if (!addSenders(config, emails)) {
          errorEl.textContent = "You can add up to " + MAX_SENDERS + " addresses.";
          return;
        }
        return updateConfig(function (c) { addSenders(c, emails); }).then(function () {
          overlay.remove();
          render(container);
          if (isConnected(config) && added.length) App.emailHistory.open(container, added);
        });
      });
    });
  }

  // ---------- Gmail connection ----------

  function encodeSetupCode(config) {
    return SETUP_PREFIX + btoa(JSON.stringify({ u: config.url, k: config.key, s: config.senders.map(function (s) { return s.email; }) }));
  }

  function decodeSetupCode(text) {
    try {
      var data = JSON.parse(atob(text.slice(SETUP_PREFIX.length)));
      if (!SCRIPT_URL_RE.test(data.u) || !/^[0-9a-f]{48}$/.test(data.k)) return null;
      return { url: data.u, key: data.k, senders: data.s.filter(function (e) { return EMAIL_RE.test(e); }) };
    } catch (err) {
      return null;
    }
  }

  function loadScriptFiles() {
    return Promise.all(["google-script/Code.gs", "google-script/appsscript.json"].map(function (path) {
      return fetch(path).then(function (res) {
        if (!res.ok) throw new Error("missing " + path);
        return res.text();
      });
    }));
  }

  function wireCopy(btn, getText) {
    var label = btn.textContent;
    btn.addEventListener("click", function () {
      navigator.clipboard.writeText(getText()).then(function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = label; }, 2000);
      }).catch(function () {
        prompt("Copy this text:", getText());
      });
    });
  }

  function openConnection(container) {
    Promise.all([getConfig(), loadScriptFiles()])
      .then(function (r) {
        var config = r[0];
        if (config.key) return buildConnection(container, config, r[1]);
        config.key = newKey();
        return updateConfig(function (c) { c.key = config.key; }).then(function () {
          buildConnection(container, config, r[1]);
        });
      })
      .catch(function () {
        App.ui.alert("Couldn't load the setup files. Connect to the internet and try again.");
      });
  }

  function buildConnection(container, config, files) {
    var script = files[0].replace("PASTE_YOUR_KEY_HERE", config.key);
    var manifest = files[1];
    var lookback = config.lookbackDays;

    var overlay = openModal(
      "Gmail Connection",
      '<button type="button" class="form-save" data-action="save">Save</button>',
      (config.url
        ? '<button type="button" class="secondary-btn" id="ei-copy-code">Copy Setup Code</button>' +
          '<p class="field-hint">To connect another device, open this screen there and paste the setup code in the box below. The code contains your private key, so only send it to yourself.</p>'
        : "") +
        '<label class="field-label">Web App URL or Setup Code</label>' +
        '<input type="text" class="field-input" id="ei-url" placeholder="https://script.google.com/…/exec" autocapitalize="none" autocorrect="off" spellcheck="false" value="' + u.escapeHtml(config.url) + '">' +
        '<p class="field-error" id="ei-error"></p>' +
        '<label class="field-label">First Check Looks Back</label>' +
        '<div class="chip-row" id="ei-lookback">' +
        [7, 30, 90].map(function (d) {
          return '<button type="button" class="chip' + (d === lookback ? " chip-selected" : "") + '" data-days="' + d + '">' + d + " days</button>";
        }).join("") +
        "</div>" +
        '<label class="field-label">How to Get the URL (once, on a computer)</label>' +
        '<ol class="ei-steps">' +
        "<li>Open BUDGEit on the computer and go to this screen. Then open <b>script.google.com</b> in another tab, signed in to the Gmail account that gets your alerts, and start a <b>New project</b>.</li>" +
        '<li>Replace everything in <b>Code.gs</b> with the script.<button type="button" class="secondary-btn" id="ei-copy-script">Copy Script</button></li>' +
        '<li>In <b>Project Settings</b> (gear icon), tick <b>Show "appsscript.json" manifest file in editor</b>. Back in the editor, replace everything in <b>appsscript.json</b> with these settings, then save.<button type="button" class="secondary-btn" id="ei-copy-manifest">Copy Settings</button></li>' +
        "<li>Choose <b>Deploy → New deployment → Web app</b>. Set <b>Execute as</b> to <b>Me</b> and <b>Who has access</b> to <b>Anyone</b>, then deploy.</li>" +
        "<li>Approve the Gmail access. Google warns that the app isn't verified because it's your own private script. Check that the developer shown is your own address, then choose <b>Advanced</b> and continue.</li>" +
        "<li>Copy the <b>Web app URL</b>, paste it above and tap <b>Save</b>. Then use <b>Copy Setup Code</b> to connect your phone.</li>" +
        "</ol>" +
        '<details class="ei-code"><summary>Read the script first</summary><textarea class="field-input" id="ei-script-text" readonly rows="12"></textarea></details>' +
        '<p class="field-hint">The script can read your whole mailbox, because Google can\'t limit access to certain senders. It can\'t send, change or delete anything, and it only returns transaction alerts from the addresses you list. Keep the URL and the script private.</p>' +
        (config.url ? '<button type="button" class="delete-btn" data-action="disconnect">Disconnect This Device</button>' : "")
    );

    overlay.querySelector("#ei-script-text").value = script;
    wireCopy(overlay.querySelector("#ei-copy-script"), function () { return script; });
    wireCopy(overlay.querySelector("#ei-copy-manifest"), function () { return manifest; });

    overlay.querySelector("#ei-lookback").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-days]");
      if (!btn) return;
      lookback = parseInt(btn.getAttribute("data-days"), 10);
      overlay.querySelectorAll("#ei-lookback .chip").forEach(function (c) { c.classList.toggle("chip-selected", c === btn); });
    });

    if (config.url) {
      wireCopy(overlay.querySelector("#ei-copy-code"), function () { return encodeSetupCode(config); });
      overlay.querySelector('[data-action="disconnect"]').addEventListener("click", function () {
        if (!confirm("Disconnect this device? To switch the script off completely, also delete its deployment at script.google.com.")) return;
        updateConfig(function (c) { c.url = ""; c.key = ""; }).then(function () {
          overlay.remove();
          render(container);
        });
      });
    }

    var saveBtn = overlay.querySelector('[data-action="save"]');
    saveBtn.addEventListener("click", function () {
      var errorEl = overlay.querySelector("#ei-error");
      var value = overlay.querySelector("#ei-url").value.trim();
      var setup = { url: value, key: config.key, senders: [] };
      if (value.indexOf(SETUP_PREFIX) === 0) {
        setup = decodeSetupCode(value);
        if (!setup) {
          errorEl.textContent = "That setup code is incomplete. Copy it again from your other device.";
          return;
        }
      } else if (!SCRIPT_URL_RE.test(value)) {
        errorEl.textContent = "Paste the Web app URL. It starts with https://script.google.com/ and ends with /exec.";
        return;
      }
      errorEl.textContent = "";
      saveBtn.disabled = true;
      saveBtn.textContent = "Testing…";
      callScript(setup.url, { key: setup.key, action: "ping" })
        .then(function () {
          return updateConfig(function (c) {
            c.url = setup.url;
            c.key = setup.key;
            c.lookbackDays = lookback;
            addSenders(c, setup.senders);
            c.senders = c.senders.slice(0, MAX_SENDERS);
          });
        })
        .then(function () {
          overlay.remove();
          render(container);
        })
        .catch(function (err) {
          errorEl.textContent = err.message;
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
        });
    });
  }

  // ---------- Check and review ----------

  // Entry point for the Home button, the Home banner and "Check Email Now".
  function openCheck() {
    if (pending) {
      openReview(pending);
      return;
    }
    getConfig().then(function (config) {
      if (!isConnected(config) || !config.senders.length) {
        App.ui.alert("Set up Email Import in Profile first: add your bank's alert addresses and connect Gmail.");
        App.app.switchTab("accounts");
        return;
      }
      var overlay = openModal("Email Import", "", '<div class="empty-list" id="ei-status">Checking your alerts…</div>');
      check()
        .then(function (batch) {
          if (!overlay.isConnected) {
            App.app.refreshActiveTab(); // cancelled: leave it waiting on Home
            return;
          }
          overlay.remove();
          openReview(batch);
        })
        .catch(function (err) {
          overlay.querySelector("#ei-status").textContent = err.message;
        });
    });
  }

  function openReview(batch) {
    Promise.all([App.categories.expenseCategoriesAsync("Everyday"), App.db.getAllTransactions()]).then(function (r) {
      var expense = r[0].indexOf(IMPORTED_CATEGORY) > -1 ? r[0] : r[0].concat(IMPORTED_CATEGORY);
      // Checked now, not when fetched: the batch may have been waiting while
      // the same purchases were typed in by hand.
      App.derived.markDuplicates(batch.rows, r[1]);
      buildReview(batch, { expense: expense, income: App.categories.INCOME.concat(IMPORTED_CATEGORY) });
    });
  }

  function buildReview(batch, categories) {
    var rows = batch.rows;
    var overlay = openModal(
      "Review",
      rows.length ? '<button type="button" class="form-save" data-action="import">Add</button>' : "",
      '<p class="field-hint">' +
        (rows.length
          ? "Found " + rows.length + " transaction" + (rows.length === 1 ? "" : "s") + ". Fix anything that looks wrong, then tap Add. Rows you leave unticked are skipped and won't be shown again."
          : "No new transactions. Checked " + batch.scanned + " recent email" + (batch.scanned === 1 ? "" : "s") + " from your alert addresses.") +
        "</p>" +
        (batch.more ? '<p class="field-hint">There are more emails to go through, so check again afterwards.</p>' : "") +
        '<div class="item-list">' + rows.map(function (row, i) { return rowHtml(row, i, categories); }).join("") + "</div>" +
        '<p class="field-error" id="ei-error"></p>' +
        (batch.unread.length
          ? '<label class="field-label">Not Added (' + batch.unread.length + ")</label>" +
            '<div class="item-list">' +
            batch.unread.map(function (m) {
              return '<div class="item-row"><div class="item-main"><div class="import-row-line">' + u.escapeHtml(m.subject) + '</div><div class="item-sub">' + u.escapeHtml(m.reason) + "</div></div></div>";
            }).join("") +
            "</div>"
          : "")
    );
    if (!rows.length) return;

    rows.forEach(function (row, i) {
      var el = overlay.querySelector('[data-row-idx="' + i + '"]');
      var categorySelect = el.querySelector(".ei-category");
      el.querySelector(".si-include").addEventListener("change", function (e) { row.included = e.target.checked; });
      el.querySelector(".ei-merchant").addEventListener("input", function (e) { row.merchant = e.target.value; });
      el.querySelector(".si-date").addEventListener("input", function (e) { row.date = e.target.value; });
      el.querySelector(".si-amount").addEventListener("input", function (e) { row.amount = parseFloat(e.target.value); });
      categorySelect.addEventListener("change", function () { row.category = categorySelect.value; });
      el.querySelector(".ei-type").addEventListener("change", function (e) {
        row.type = e.target.value;
        row.category = IMPORTED_CATEGORY;
        categorySelect.innerHTML = optionsHtml(categories[row.type], row.category);
      });
    });

    var saveBtn = overlay.querySelector('[data-action="import"]');
    saveBtn.addEventListener("click", function () {
      var errorEl = overlay.querySelector("#ei-error");
      var chosen = rows.filter(function (r) { return r.included; });
      if (chosen.some(function (r) { return !r.date || !(r.amount > 0); })) {
        errorEl.textContent = "One or more ticked rows has an invalid date or amount.";
        return;
      }
      if (!chosen.length && !confirm("Nothing is ticked. Skip all of these emails?")) return;
      saveBtn.disabled = true;
      saveRows(chosen)
        .then(function () { return finishBatch(batch); })
        .then(function () {
          if (pending === batch) pending = null;
          overlay.remove();
          App.app.refreshActiveTab();
        })
        .catch(function (err) {
          errorEl.textContent = "Couldn't save: " + ((err && err.message) || err);
          saveBtn.disabled = false;
        });
    });
  }

  function saveRows(rows) {
    var usesImported = rows.some(function (r) { return r.type === "expense" && r.category === IMPORTED_CATEGORY; });
    var ready = usesImported ? App.categories.resolveOrCreateCustomCategory(IMPORTED_CATEGORY, "Everyday", false) : Promise.resolve();
    return ready.then(function () {
      return App.db.addTransactions(rows.map(function (r) {
        var record = {
          id: transactionId(r.emailId),
          type: r.type,
          date: r.date,
          amount: u.round2(r.amount),
          category: r.category,
          note: r.merchant.trim(),
          createdAt: new Date().toISOString(),
        };
        if (r.type === "expense") {
          record.expenseType = "Everyday";
          record.place = null;
          record.mode = r.mode;
          record.cardId = r.cardId;
          record.bankAccountId = r.bankAccountId;
        }
        return record;
      }));
    });
  }

  function optionsHtml(list, selected) {
    return list.map(function (c) {
      return '<option value="' + u.escapeHtml(c) + '"' + (c === selected ? " selected" : "") + ">" + u.escapeHtml(c) + "</option>";
    }).join("");
  }

  function rowHtml(row, i, categories) {
    var flag = row.duplicate
      ? "Possible duplicate: " + row.duplicate
      : row.cardTransfer
        ? "Card bill payment or refund. Log it as a Transfer instead."
        : "";
    return (
      '<div class="item-row import-row" data-row-idx="' + i + '">' +
      '<input type="checkbox" class="si-include" aria-label="Add this transaction"' + (row.included ? " checked" : "") + ">" +
      '<div class="import-row-fields">' +
      (flag ? '<div class="ei-flag">' + u.escapeHtml(flag) + "</div>" : "") +
      '<input type="text" class="field-input ei-merchant" aria-label="Note" value="' + u.escapeHtml(row.merchant) + '">' +
      '<div class="import-row-line ei-meta">' + u.escapeHtml(row.mode + " · " + (row.linkedLabel || "not linked") + " · " + row.from) + "</div>" +
      '<div class="import-row-inputs">' +
      '<input type="date" class="field-input si-date" aria-label="Date" value="' + row.date + '">' +
      '<input type="number" inputmode="decimal" step="0.01" class="field-input si-amount" aria-label="Amount" value="' + u.formatPlain(row.amount) + '">' +
      "</div>" +
      '<div class="import-row-inputs">' +
      '<select class="field-input ei-type" aria-label="Type">' +
      '<option value="expense"' + (row.type === "expense" ? " selected" : "") + ">Expense</option>" +
      '<option value="income"' + (row.type === "income" ? " selected" : "") + ">Income</option>" +
      "</select>" +
      '<select class="field-input ei-category" aria-label="Category">' + optionsHtml(categories[row.type], row.category) + "</select>" +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  return {
    render: render,
    openCheck: openCheck,
    autoCheck: autoCheck,
    pendingCount: pendingCount,
    // Shared with App.emailHistory
    IMPORTED_CATEGORY: IMPORTED_CATEGORY,
    getConfig: getConfig,
    updateConfig: updateConfig,
    callScript: callScript,
    toRows: toRows,
    saveRows: saveRows,
    addHandled: addHandled,
    transactionId: transactionId,
    openModal: openModal,
    optionsHtml: optionsHtml,
  };
})();

var App = App || {};

App.home = (function () {
  var u = App.utils;
  var BOM = String.fromCharCode(0xfeff);
  var mode = "day"; // day | month | ytd
  var anchor = u.todayISO(); // reference date within the current period

  function periodRange() {
    if (mode === "day") return { start: anchor, end: anchor };
    if (mode === "month") return { start: u.startOfMonth(anchor), end: u.endOfMonth(anchor) };
    // ytd: Jan 1 of anchor's year -> today if current year, else Dec 31 of that year
    var yearStart = u.startOfYear(anchor);
    var isCurrentYear = anchor.slice(0, 4) === u.todayISO().slice(0, 4);
    var yearEnd = isCurrentYear ? u.todayISO() : u.endOfYear(anchor);
    return { start: yearStart, end: yearEnd };
  }

  function periodLabel() {
    if (mode === "day") return u.dayLabel(anchor);
    if (mode === "month") return u.monthLabel(anchor);
    var isCurrentYear = anchor.slice(0, 4) === u.todayISO().slice(0, 4);
    return anchor.slice(0, 4) + (isCurrentYear ? " (Year to Date)" : "");
  }

  function navigate(delta) {
    if (mode === "day") anchor = u.addDays(anchor, delta);
    else if (mode === "month") anchor = u.addMonths(anchor, delta);
    else anchor = u.addYears(anchor, delta);
    render();
  }

  function setMode(newMode) {
    mode = newMode;
    render();
  }

  function render() {
    var root = document.getElementById("tab-home");
    var range = periodRange();
    var ui = App.ui;

    // First paint: show the page chrome with a skeleton list while the
    // database answers, instead of a blank screen.
    if (!root.querySelector(".nav-bar")) {
      root.innerHTML = headerHtml() + '<div class="tx-list">' + ui.skeleton(5) + "</div>";
    }

    Promise.all([
      App.db.getTransactionsInRange(range.start, range.end),
      App.db.getAllBankAccounts(),
      App.db.getAllCreditCards(),
    ]).then(function (r) {
      var txs = r[0];
      var bankMap = {}, cardMap = {};
      r[1].forEach(function (a) { bankMap[a.id] = a.bankName; });
      r[2].forEach(function (c) { cardMap[c.id] = App.derived.creditCardLabel(c); });
      var income = 0, expense = 0;
      txs.forEach(function (t) {
        if (t.type === "income") income += t.amount;
        else if (t.type === "expense") expense += t.amount;
      });
      var net = u.round2(income - expense);

      var grouped = groupByDate(txs);
      var listHtml = txs.length
        ? grouped
            .map(function (g) {
              return (
                '<div class="section-header">' + u.escapeHtml(u.dayLabel(g.date) === "Today" || u.dayLabel(g.date) === "Yesterday" ? u.dayLabel(g.date) : u.groupHeaderLabel(g.date)) + "</div>" +
                '<div class="group">' +
                g.items.map(function (t) { return rowHtml(t, bankMap, cardMap); }).join("") +
                "</div>"
              );
            })
            .join("")
        : ui.emptyState({
            icon: "inbox",
            title: "No Transactions",
            text: "Nothing recorded " + (mode === "day" ? "on this day" : mode === "month" ? "this month" : "this year") + " yet.",
            actionLabel: "Add Transaction",
            actionId: "empty-add-btn",
          });

      var netCls = net > 0 ? "income" : net < 0 ? "expense" : "";

      root.innerHTML =
        headerHtml() +
        '<div class="summary">' +
        '<div class="summary-label">Net</div>' +
        '<div class="summary-hero ' + netCls + '">' + u.formatCurrency(net) + "</div>" +
        '<div class="summary-split">' +
        '<div><div class="summary-label">Income</div><div class="summary-value income">' + u.formatCurrency(income) + "</div></div>" +
        '<div><div class="summary-label">Expense</div><div class="summary-value expense">' + u.formatCurrency(expense) + "</div></div>" +
        "</div>" +
        "</div>" +
        '<div class="tx-list">' + listHtml + "</div>";

      wire(root, txs);
    }).catch(function (err) {
      console.warn("home: render failed", err);
      root.innerHTML = headerHtml() + App.ui.errorState("home-retry-btn");
      wire(root, []);
      root.querySelector("#home-retry-btn").addEventListener("click", render);
    });
  }

  function headerHtml() {
    return (
      App.ui.navBar("Home", [
        { id: "email-import-btn", icon: "mail", label: "Import from email", badge: App.emailImport.pendingCount() > 0 },
        { id: "export-csv-btn", icon: "share", label: "Export to Excel" },
        { id: "add-btn", icon: "plus", label: "Add" },
      ]) +
      emailBarHtml() +
      '<div class="seg" role="tablist">' +
      modeBtn("day", "Day") +
      modeBtn("month", "Month") +
      modeBtn("ytd", "Year to Date") +
      "</div>" +
      App.ui.periodNav(u.escapeHtml(periodLabel()))
    );
  }

  function wire(root, txs) {
    root.querySelectorAll("#email-import-btn, #email-review-btn").forEach(function (btn) {
      btn.addEventListener("click", App.emailImport.openCheck);
    });
    root.querySelector("#export-csv-btn").addEventListener("click", exportToExcel);
    root.querySelectorAll("#add-btn, #empty-add-btn").forEach(function (btn) {
      btn.addEventListener("click", function () { App.forms.openActionSheet(); });
    });
    root.querySelectorAll("[data-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setMode(btn.getAttribute("data-mode"));
      });
    });
    root.querySelectorAll("[data-nav]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        navigate(parseInt(btn.getAttribute("data-nav"), 10));
      });
    });
    root.querySelectorAll("[data-tx-id]").forEach(function (row) {
      row.addEventListener("click", function () {
        var tx = txs.find(function (t) { return t.id === row.getAttribute("data-tx-id"); });
        if (!tx) return;
        if (tx.type === "transfer") App.forms.openTransferForm(tx);
        else App.forms.openTransactionForm(tx.type, tx);
      });
    });
  }

  function emailBarHtml() {
    var n = App.emailImport.pendingCount();
    if (!n) return "";
    return (
      '<div class="filter-active-bar"><span>' + n + " new transaction" + (n === 1 ? "" : "s") + " from email</span>" +
      '<button type="button" id="email-review-btn">Review</button></div>'
    );
  }

  function modeBtn(val, label) {
    return '<button type="button" role="tab" class="seg-btn' + (mode === val ? " selected" : "") + '" data-mode="' + val + '">' + label + "</button>";
  }

  function groupByDate(txs) {
    var map = {};
    var order = [];
    txs.forEach(function (t) {
      if (!map[t.date]) {
        map[t.date] = [];
        order.push(t.date);
      }
      map[t.date].push(t);
    });
    return order.map(function (date) {
      return { date: date, items: map[date] };
    });
  }

  function rowHtml(t, bankMap, cardMap) {
    if (t.type === "transfer") {
      var fromLabel = t.from === "Bank Account" ? (bankMap[t.fromAccountId] || "Bank Account") : "Bank Refund";
      var toLabel = t.to === "Bank Account" ? (bankMap[t.toAccountId] || "Bank Account") : (cardMap[t.toCardId] || "Credit Card");
      return (
        '<button type="button" class="tx-row" data-tx-id="' + t.id + '">' +
        '<div class="tx-main">' +
        '<div class="tx-category">' + (t.note ? u.escapeHtml(t.note) : "Transfer") + "</div>" +
        '<div class="tx-note">' + u.escapeHtml(fromLabel) + " to " + u.escapeHtml(toLabel) + "</div>" +
        "</div>" +
        '<div class="tx-amount transfer">' + u.formatCurrency(t.amount) + "</div>" +
        "</button>"
      );
    }
    // Income keeps its "+" and green; expenses are amber with no sign.
    var sign = t.type === "income" ? "+" : "";
    var cls = t.type === "income" ? "income" : "expense";
    var meta = t.type === "expense" ? u.escapeHtml(t.category) + " · " + u.escapeHtml(t.mode) : u.escapeHtml(t.category);
    if (t.type === "expense" && t.expenseType === "Trip") meta = '<span class="trip-tag">' + App.ui.icon("plane") + (t.place ? u.escapeHtml(t.place) : "Trip") + "</span> · " + meta;
    var title = t.note ? u.escapeHtml(t.note) : u.escapeHtml(t.category);
    return (
      '<button type="button" class="tx-row" data-tx-id="' + t.id + '">' +
      '<div class="tx-main">' +
      '<div class="tx-category">' + title + "</div>" +
      '<div class="tx-note">' + meta + "</div>" +
      "</div>" +
      '<div class="tx-amount ' + cls + '">' + sign + u.formatCurrency(t.amount) + "</div>" +
      "</button>"
    );
  }

  function csvField(v) {
    var s = v == null ? "" : String(v);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function buildCsv(txs, bankMap, cardMap) {
    var rows = [["Date", "Type", "Category", "Expense Type", "Trip Place", "Mode of Payment", "Account / Card", "Amount", "Note"]];
    txs.forEach(function (t) {
      if (t.type === "transfer") {
        var fromLabel = t.from === "Bank Account" ? (bankMap[t.fromAccountId] || "Bank Account") : "Bank Refund";
        var toLabel = t.to === "Bank Account" ? (bankMap[t.toAccountId] || "Bank Account") : (cardMap[t.toCardId] || "Credit Card");
        rows.push([t.date, "Transfer", "", "", "", "", fromLabel + " -> " + toLabel, u.formatPlain(t.amount), t.note || ""]);
      } else if (t.type === "expense") {
        var linked = "";
        if (t.mode === "Credit Card") linked = cardMap[t.cardId] || "";
        else if (t.mode === "Debit Card" || t.mode === "UPI") linked = bankMap[t.bankAccountId] || "";
        rows.push([t.date, "Expense", t.category, t.expenseType || "Everyday", t.place || "", t.mode || "", linked, u.formatPlain(t.amount), t.note || ""]);
      } else {
        rows.push([t.date, "Income", t.category, "", "", "", "", u.formatPlain(t.amount), t.note || ""]);
      }
    });
    return rows.map(function (r) { return r.map(csvField).join(","); }).join("\r\n");
  }

  function exportToExcel() {
    Promise.all([
      App.db.getAllTransactions(),
      App.db.getAllBankAccounts(),
      App.db.getAllCreditCards(),
    ]).then(function (r) {
      var txs = r[0].slice().sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return a.createdAt < b.createdAt ? -1 : 1;
      });
      var bankMap = {}, cardMap = {};
      r[1].forEach(function (a) { bankMap[a.id] = a.bankName; });
      r[2].forEach(function (c) { cardMap[c.id] = App.derived.creditCardLabel(c); });

      var csv = buildCsv(txs, bankMap, cardMap);
      var blob = new Blob([BOM + csv], { type: "text/csv;charset=utf-8;" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "budgeit-export-" + u.todayISO() + ".csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  return {
    render: render,
  };
})();

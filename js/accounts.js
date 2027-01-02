var App = App || {};

App.accounts = (function () {
  var u = App.utils;

  function render() {
    var root = document.getElementById("tab-accounts");
    root.innerHTML =
      App.ui.navBar("Profile", []) +
      '<div id="section-profile"></div>' +
      '<div id="section-net-worth"></div>' +
      '<div id="section-bank-accounts"></div>' +
      '<div id="section-investments"></div>' +
      '<div id="section-loans"></div>' +
      '<div id="section-credit-cards"></div>' +
      '<div id="section-email-import"></div>' +
      '<div class="section-header">Backup</div>' +
      '<div class="group">' +
      '<button type="button" class="row row-action" id="export-btn">' + App.ui.icon("share") + "Export Data (JSON)</button>" +
      '<button type="button" class="row row-action" id="import-btn">' + App.ui.icon("download") + "Import Data (JSON)</button>" +
      "</div>" +
      '<div class="section-footer">Importing replaces everything in BUDGEit with the contents of the file.</div>' +
      '<input type="file" id="import-file" accept="application/json" style="display:none">' +
      '<div id="section-about"></div>';

    App.profile.render(document.getElementById("section-profile"));
    App.bankAccounts.render(document.getElementById("section-bank-accounts"));
    renderNetWorthBanner(document.getElementById("section-net-worth"));
    App.investments.render(document.getElementById("section-investments"));
    App.loans.render(document.getElementById("section-loans"));
    App.creditCards.render(document.getElementById("section-credit-cards"));
    App.emailImport.render(document.getElementById("section-email-import"));
    App.about.render(document.getElementById("section-about"));

    root.querySelector("#export-btn").addEventListener("click", exportData);
    var importInput = root.querySelector("#import-file");
    root.querySelector("#import-btn").addEventListener("click", function () {
      importInput.click();
    });
    importInput.addEventListener("change", function (e) {
      if (e.target.files && e.target.files[0]) importData(e.target.files[0]);
      importInput.value = ""; // so the same file can be picked again
    });
  }

  function renderNetWorthBanner(container) {
    App.derived.computeNetWorth().then(function (n) {
      container.innerHTML =
        '<div class="section-header">Net Worth</div>' +
        '<div class="group">' +
        '<div class="summary">' +
        '<div class="summary-hero' + (n.net < 0 ? " expense" : "") + '">' + u.formatCurrency(n.net) + "</div>" +
        '<div class="summary-split">' +
        '<div><div class="summary-label">Assets</div><div class="summary-value income">' + u.formatCurrency(n.assets) + "</div></div>" +
        '<div><div class="summary-label">Liabilities</div><div class="summary-value expense">' + u.formatCurrency(n.liabilities) + "</div></div>" +
        "</div>" +
        "</div>" +
        "</div>";
    });
  }

  function exportData() {
    App.db.exportAll().then(function (data) {
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "budget-backup-" + u.todayISO() + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  function importData(file) {
    file.text().then(function (text) {
      var result = App.backupCheck.check(text);
      if (!result.ok) return App.ui.alert(result.reason + " Nothing was changed.");
      var n = result.data.transactions.length;
      return App.ui.confirm(
        "This backup has " + n.toLocaleString() + " transaction" + (n === 1 ? "" : "s") + ". Importing it will replace ALL current data. Continue?",
        "Replace",
        true
      ).then(function (ok) {
        if (!ok) return;
        return App.db.importReplace(result.data).then(function () {
          u.setCurrency((result.data.settings && result.data.settings.currency) || "INR");
          render();
          return App.ui.alert("Import complete.");
        });
      });
    }).catch(function () {
      App.ui.alert("The backup couldn't be imported. Your existing data hasn't been changed.");
    });
  }

  return {
    render: render,
  };
})();

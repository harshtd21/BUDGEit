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
    App.ui.confirm("Importing will replace ALL current data with the contents of this file. Continue?", "Replace", true).then(function (ok) {
      if (ok) readImportFile(file);
    });
  }

  function readImportFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(reader.result);
        App.db.importReplace(data).then(function () {
          return App.db.getSettings();
        }).then(function (settings) {
          u.setCurrency((settings && settings.currency) || "INR");
          App.ui.alert("Import complete.");
          render();
        });
      } catch (err) {
        App.ui.alert("Could not read this file. Make sure it's a valid export from this app.");
      }
    };
    reader.readAsText(file);
  }

  return {
    render: render,
  };
})();

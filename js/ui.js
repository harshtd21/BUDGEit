var App = App || {};

// Shared presentation helpers: one line-icon set, page chrome, and the
// empty / loading / error states. No data access or calculations here.
App.ui = (function () {
  function svg(body, cls) {
    return '<svg class="icon' + (cls ? " " + cls : "") + '" viewBox="0 0 24 24" aria-hidden="true">' + body + "</svg>";
  }

  var ICONS = {
    chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
    chevronRight: '<polyline points="9 18 15 12 9 6"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22 6 12 13 2 6"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
    plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
    transfer: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  };

  function icon(name, cls) {
    return svg(ICONS[name] || "", cls);
  }

  // Large-title page header with optional trailing icon buttons:
  // actions = [{ id, icon, label, badge }]
  function navBar(title, actions) {
    return (
      '<header class="nav-bar">' +
      '<div class="nav-row">' +
      (actions || [])
        .map(function (a) {
          return (
            '<button type="button" class="nav-btn" id="' + a.id + '" aria-label="' + a.label + '" title="' + a.label + '">' +
            icon(a.icon) +
            (a.badge ? '<span class="nav-badge"></span>' : "") +
            "</button>"
          );
        })
        .join("") +
      "</div>" +
      '<h1 class="large-title">' + title + "</h1>" +
      "</header>"
    );
  }

  function periodNav(label) {
    return (
      '<div class="period-nav">' +
      '<button type="button" class="period-btn" data-nav="-1" aria-label="Previous">' + icon("chevronLeft") + "</button>" +
      '<div class="period-label">' + label + "</div>" +
      '<button type="button" class="period-btn" data-nav="1" aria-label="Next">' + icon("chevronRight") + "</button>" +
      "</div>"
    );
  }

  function skeleton(rows) {
    var out = '<div class="group skeleton" aria-busy="true" aria-label="Loading">';
    for (var i = 0; i < (rows || 4); i++) {
      out += '<div class="row"><div class="row-main"><div class="sk-line sk-wide"></div><div class="sk-line sk-narrow"></div></div><div class="sk-line sk-amount"></div></div>';
    }
    return out + "</div>";
  }

  // opts: { icon, title, text, actionLabel, actionId }
  function emptyState(opts) {
    return (
      '<div class="state">' +
      (opts.icon ? '<div class="state-icon">' + icon(opts.icon) + "</div>" : "") +
      (opts.title ? '<div class="state-title">' + opts.title + "</div>" : "") +
      (opts.text ? '<div class="state-text">' + opts.text + "</div>" : "") +
      (opts.actionLabel ? '<button type="button" class="state-action" id="' + opts.actionId + '">' + opts.actionLabel + "</button>" : "") +
      "</div>"
    );
  }

  function errorState(retryId) {
    return emptyState({
      icon: "alert",
      title: "Couldn't load this screen",
      text: "Your data is safe on this device. Try again.",
      actionLabel: "Try Again",
      actionId: retryId,
    });
  }

  // iOS-style alert. buttons = [{ label, value, style: "cancel" | "destructive" | "default" }]
  function dialog(message, buttons) {
    return new Promise(function (resolve) {
      var overlay = document.createElement("div");
      overlay.className = "sheet-backdrop dialog-backdrop";
      overlay.innerHTML =
        '<div class="dialog" role="alertdialog">' +
        '<div class="dialog-message">' + App.utils.escapeHtml(message) + "</div>" +
        '<div class="dialog-buttons' + (buttons.length > 2 ? " stacked" : "") + '">' +
        buttons
          .map(function (b, i) {
            return '<button type="button" class="dialog-btn ' + (b.style || "default") + '" data-i="' + i + '">' + App.utils.escapeHtml(b.label) + "</button>";
          })
          .join("") +
        "</div></div>";
      document.body.appendChild(overlay);
      overlay.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-i]");
        if (!btn) return;
        overlay.remove();
        resolve(buttons[parseInt(btn.getAttribute("data-i"), 10)].value);
      });
    });
  }

  function confirmAction(message, actionLabel, destructive) {
    return dialog(message, [
      { label: "Cancel", value: false, style: "cancel" },
      { label: actionLabel || "OK", value: true, style: destructive ? "destructive" : "default" },
    ]);
  }

  function alertMessage(message) {
    return dialog(message, [{ label: "OK", value: true, style: "cancel" }]);
  }

  function initials(name) {
    var parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "";
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  }

  return {
    icon: icon,
    navBar: navBar,
    periodNav: periodNav,
    skeleton: skeleton,
    emptyState: emptyState,
    errorState: errorState,
    confirm: confirmAction,
    alert: alertMessage,
    initials: initials,
  };
})();

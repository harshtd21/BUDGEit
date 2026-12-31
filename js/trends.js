var App = App || {};

App.trends = (function () {
  var u = App.utils;
  var anchor = u.todayISO();

  var showAllCategories = false;

  // Active filter selections (module-scoped so they persist across month
  // navigation within the tab, and reset on a full app reload).
  var selectedCategories = [];
  var selectedModes = [];
  var selectedTrips = [];

  function hasActiveFilters() {
    return selectedCategories.length > 0 || selectedModes.length > 0 || selectedTrips.length > 0;
  }

  // Every expense-driven chart on this tab derives its numbers from this
  // predicate instead of a bare `t.type === "expense"` check, so a single
  // filter selection changes every graph at once.
  function matchesFilter(t) {
    if (t.type !== "expense") return false;
    if (selectedCategories.length && selectedCategories.indexOf(t.category) === -1) return false;
    if (selectedModes.length && selectedModes.indexOf(t.mode) === -1) return false;
    if (selectedTrips.length && (t.expenseType !== "Trip" || selectedTrips.indexOf(t.place) === -1)) return false;
    return true;
  }

  function filterSummaryText() {
    var parts = [];
    if (selectedCategories.length) parts.push(selectedCategories.length + (selectedCategories.length === 1 ? " category" : " categories"));
    if (selectedModes.length) parts.push(selectedModes.join(", "));
    if (selectedTrips.length) parts.push(selectedTrips.join(", "));
    return "Filtered by " + parts.join(" · ");
  }

  function render() {
    var root = document.getElementById("tab-trends");
    var ui = App.ui;
    var filtersActive = hasActiveFilters();
    root.innerHTML =
      ui.navBar("Trends", [{ id: "filter-btn", icon: "filter", label: "Filter", badge: filtersActive }]) +
      ui.periodNav(u.escapeHtml(u.monthLabel(anchor))) +
      (filtersActive
        ? '<div class="filter-active-bar"><span>' + u.escapeHtml(filterSummaryText()) + '</span><button type="button" data-action="clear-filters-inline">Clear</button></div>'
        : "") +
      '<div id="budget-banner"></div>' +
      '<div class="section-header">Spending by Category</div>' +
      '<div id="category-list">' + ui.skeleton(3) + "</div>" +
      '<div class="section-header">Budget vs Actual</div>' +
      '<div id="budget-variance-card">' + ui.skeleton(2) + "</div>" +
      '<div class="section-header">Income vs Expense, 6 Months</div>' +
      '<div class="group chart-group">' +
      '<div class="legend"><span class="legend-item"><span class="legend-dot income"></span>Income</span><span class="legend-item"><span class="legend-dot expense"></span>Expense</span></div>' +
      '<canvas id="chart-6mo" class="chart-canvas" role="img" aria-label="Income and expense for the last six months"></canvas>' +
      "</div>" +
      '<div class="section-header">Mode of Payment</div>' +
      '<div id="payment-list">' + ui.skeleton(2) + "</div>";

    root.querySelectorAll("[data-nav]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        anchor = u.addMonths(anchor, parseInt(btn.getAttribute("data-nav"), 10));
        render();
      });
    });

    var filterBtn = root.querySelector("#filter-btn");
    filterBtn.classList.toggle("active", filtersActive);
    filterBtn.addEventListener("click", openFilterSheet);
    var clearInline = root.querySelector('[data-action="clear-filters-inline"]');
    if (clearInline) {
      clearInline.addEventListener("click", function () {
        selectedCategories = [];
        selectedModes = [];
        selectedTrips = [];
        render();
      });
    }

    renderBudgetBanner();
    getCategoryTotals().then(renderCategoryList).catch(function (err) {
      showError("category-list", err);
    });
    renderBudgetVariance();
    draw6MonthChart();
    drawPaymentChart();
  }

  function showError(id, err) {
    console.warn("trends: render failed", err);
    var el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = '<div class="group">' + App.ui.errorState(id + "-retry") + "</div>";
    el.querySelector("#" + id + "-retry").addEventListener("click", render);
  }

  function barRowHtml(title, valueHtml, fillPct, fillCls, metaLeft, metaRight) {
    return (
      '<div class="row bar-row">' +
      '<div class="bar-top"><span class="row-title">' + title + '</span><span class="row-value strong amount">' + valueHtml + "</span></div>" +
      '<div class="progress-track"><div class="progress-fill' + (fillCls ? " " + fillCls : "") + '" style="width:' + fillPct + '%;"></div></div>' +
      '<div class="bar-meta"><span>' + metaLeft + "</span><span>" + (metaRight || "") + "</span></div>" +
      "</div>"
    );
  }

  function renderBudgetBanner() {
    App.budgets.computeBudgetSummary().then(function (s) {
      var el = document.getElementById("budget-banner");
      if (!el) return;
      el.innerHTML =
        '<div class="group budget-summary">' +
        '<div class="summary">' +
        '<div class="summary-label">Remaining This Month</div>' +
        '<div class="summary-hero' + (s.remaining < 0 ? " expense" : "") + '">' + u.formatCurrency(s.remaining) + "</div>" +
        "</div>" +
        '<button type="button" class="row row-link" id="budget-planning-btn"><span class="row-title">Budget Planning</span><span class="row-value amount">' + u.formatCurrency(s.totalBudget) + "</span></button>" +
        "</div>";
      el.querySelector("#budget-planning-btn").addEventListener("click", function () {
        App.budgets.openPlanningScreen();
      });
    }).catch(function (err) {
      showError("budget-banner", err);
    });
  }

  function getCategoryTotals() {
    var start = u.startOfMonth(anchor), end = u.endOfMonth(anchor);
    return App.db.getTransactionsInRange(start, end).then(function (txs) {
      var totals = {};
      txs.forEach(function (t) {
        if (!matchesFilter(t)) return;
        totals[t.category] = (totals[t.category] || 0) + t.amount;
      });
      return Object.keys(totals)
        .map(function (cat) { return { category: cat, value: totals[cat] }; })
        .sort(function (a, b) { return b.value - a.value; });
    });
  }

  // One ranked list replaces the old heat map and Top 5 card.
  function renderCategoryList(totals) {
    var el = document.getElementById("category-list");
    if (!el) return;
    if (!totals.length) {
      el.innerHTML = '<div class="group">' + App.ui.emptyState({ icon: "chart", title: "No Spending", text: hasActiveFilters() ? "Nothing matches these filters this month." : "No expenses recorded this month." }) + "</div>";
      return;
    }
    var total = totals.reduce(function (s, t) { return s + t.value; }, 0) || 1;
    var max = totals[0].value || 1;
    var shown = showAllCategories ? totals : totals.slice(0, 5);
    el.innerHTML =
      '<div class="group">' +
      shown
        .map(function (t) {
          return barRowHtml(
            u.escapeHtml(t.category),
            u.formatCurrency(t.value),
            Math.max(1, Math.round((t.value / max) * 100)),
            "",
            Math.round((t.value / total) * 100) + "% of spending"
          );
        })
        .join("") +
      (totals.length > 5
        ? '<button type="button" class="row row-action" id="toggle-categories">' + (showAllCategories ? "Show Top 5" : "Show All " + totals.length + " Categories") + "</button>"
        : "") +
      "</div>";
    var toggle = el.querySelector("#toggle-categories");
    if (toggle) {
      toggle.addEventListener("click", function () {
        showAllCategories = !showAllCategories;
        renderCategoryList(totals);
      });
    }
  }

  function renderBudgetVariance() {
    var start = u.startOfMonth(anchor), end = u.endOfMonth(anchor);
    var card = document.getElementById("budget-variance-card");
    if (!card) return;
    Promise.all([App.db.getAllBudgets(), App.db.getTransactionsInRange(start, end)]).then(function (r) {
      var budgets = r[0].filter(function (b) {
        if (b.amount <= 0) return false;
        if (selectedCategories.length && selectedCategories.indexOf(b.category) === -1) return false;
        return true;
      });
      var spentByCategory = {};
      r[1].forEach(function (t) {
        if (!matchesFilter(t)) return;
        spentByCategory[t.category] = (spentByCategory[t.category] || 0) + t.amount;
      });

      if (!budgets.length) {
        card.innerHTML =
          '<div class="group">' +
          App.ui.emptyState({ icon: "chart", title: "No Budgets", text: "Set monthly budgets to compare them with what you spend.", actionLabel: "Set Budgets", actionId: "empty-budget-btn" }) +
          "</div>";
        card.querySelector("#empty-budget-btn").addEventListener("click", function () {
          App.budgets.openPlanningScreen();
        });
        return;
      }
      card.innerHTML =
        '<div class="group">' +
        budgets
          .map(function (b) {
            var spent = spentByCategory[b.category] || 0;
            var pct = Math.min(100, Math.round((spent / b.amount) * 100));
            var over = spent > b.amount;
            var variance = u.round2(b.amount - spent);
            return barRowHtml(
              u.escapeHtml(b.category),
              '<span class="' + (over ? "expense" : "") + '">' + u.formatCurrency(Math.abs(variance)) + (over ? " over" : " left") + "</span>",
              Math.max(1, pct),
              over ? "over" : "under",
              u.formatCurrency(spent) + " of " + u.formatCurrency(b.amount),
              ""
            );
          })
          .join("") +
        "</div>";
    }).catch(function (err) {
      showError("budget-variance-card", err);
    });
  }

  function draw6MonthChart() {
    var months = [];
    for (var i = 5; i >= 0; i--) {
      months.push(u.addMonths(anchor, -i));
    }
    Promise.all(
      months.map(function (m) {
        return App.db.getTransactionsInRange(u.startOfMonth(m), u.endOfMonth(m)).then(function (txs) {
          var income = 0, expense = 0;
          txs.forEach(function (t) {
            if (t.type === "income") income += t.amount;
            else if (matchesFilter(t)) expense += t.amount;
          });
          return { label: u.shortMonthLabel(m), income: income, expense: expense };
        });
      })
    ).then(function (data) {
      App.charts.groupedBars(document.getElementById("chart-6mo"), data);
    });
  }

  function drawPaymentChart() {
    var start = u.startOfMonth(anchor), end = u.endOfMonth(anchor);
    App.db.getTransactionsInRange(start, end).then(function (txs) {
      var modesToShow = selectedModes.length ? selectedModes : App.categories.MODES;
      var totals = {};
      modesToShow.forEach(function (m) { totals[m] = 0; });
      txs.forEach(function (t) {
        if (!matchesFilter(t)) return;
        if (totals.hasOwnProperty(t.mode)) totals[t.mode] += t.amount;
      });
      var items = modesToShow.map(function (m) {
        return { label: m, value: totals[m] };
      });
      var total = items.reduce(function (s, i) { return s + i.value; }, 0);
      var el = document.getElementById("payment-list");
      if (!el) return;
      if (!total) {
        el.innerHTML = '<div class="group">' + App.ui.emptyState({ text: "No payments this month." }) + "</div>";
        return;
      }
      var max = Math.max.apply(null, items.map(function (i) { return i.value; })) || 1;
      el.innerHTML =
        '<div class="group">' +
        items
          .slice()
          .sort(function (a, b) { return b.value - a.value; })
          .map(function (i) {
            return barRowHtml(
              u.escapeHtml(i.label),
              u.formatCurrency(i.value),
              i.value ? Math.max(1, Math.round((i.value / max) * 100)) : 0,
              "",
              Math.round((i.value / total) * 100) + "%"
            );
          })
          .join("") +
        "</div>";
    }).catch(function (err) {
      showError("payment-list", err);
    });
  }

  // ---------- Filter sheet ----------

  // Ranked (by total spend) category and trip-place names across all
  // transactions ever recorded, in a single pass, so the filter offers the
  // whole universe of values rather than just this month's.
  function getFilterOptions() {
    return App.db.getAllTransactions().then(function (all) {
      var catTotals = {}, tripTotals = {};
      all.forEach(function (t) {
        if (t.type !== "expense") return;
        catTotals[t.category] = (catTotals[t.category] || 0) + t.amount;
        if (t.expenseType === "Trip" && t.place) {
          tripTotals[t.place] = (tripTotals[t.place] || 0) + t.amount;
        }
      });
      function rank(totals) {
        return Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; });
      }
      return { categories: rank(catTotals), trips: rank(tripTotals) };
    });
  }

  function openFilterSheet() {
    var overlay = document.createElement("div");
    overlay.className = "sheet-backdrop";
    document.body.appendChild(overlay);

    getFilterOptions().then(function (options) {
      renderFilterSheet(overlay, options);
    });

    overlay.addEventListener("click", function (e) {
      if (e.target === overlay || e.target.getAttribute("data-action") === "close") {
        overlay.remove();
        render();
      }
    });
  }

  function toggleValue(arr, val) {
    var idx = arr.indexOf(val);
    if (idx > -1) arr.splice(idx, 1);
    else arr.push(val);
  }

  function renderFilterSheet(overlay, options) {
    var hasFilters = hasActiveFilters();
    overlay.innerHTML =
      '<div class="form-modal">' +
      '<div class="form-header">' +
      '<button type="button" class="form-cancel" data-action="close">Close</button>' +
      "<h2>Filter</h2>" +
      (hasFilters ? '<button type="button" class="form-save" data-action="clear-filters">Clear</button>' : '<span style="width:52px;"></span>') +
      "</div>" +
      '<div class="form-body">' +
      '<div class="section-header">Mode of Payment</div>' +
      '<div class="chip-row chip-list" id="filter-modes">' +
      App.categories.MODES.map(function (m) {
        return '<button type="button" class="chip' + (selectedModes.indexOf(m) > -1 ? " chip-selected" : "") + '" data-mode="' + u.escapeHtml(m) + '">' + u.escapeHtml(m) + "</button>";
      }).join("") +
      "</div>" +
      '<div class="section-header">Category</div>' +
      (options.categories.length
        ? '<div class="chip-row chip-list" id="filter-categories">' +
          options.categories
            .map(function (c) {
              return '<button type="button" class="chip' + (selectedCategories.indexOf(c) > -1 ? " chip-selected" : "") + '" data-category="' + u.escapeHtml(c) + '">' + u.escapeHtml(c) + "</button>";
            })
            .join("") +
          "</div>"
        : '<div class="empty-list">No expenses recorded yet.</div>') +
      (options.trips.length
        ? '<div class="section-header">Trip</div>' +
          '<div class="chip-row chip-list" id="filter-trips">' +
          options.trips
            .map(function (p) {
              return '<button type="button" class="chip' + (selectedTrips.indexOf(p) > -1 ? " chip-selected" : "") + '" data-trip="' + u.escapeHtml(p) + '">' + u.escapeHtml(p) + "</button>";
            })
            .join("") +
          "</div>"
        : "") +
      "</div>" +
      "</div>";

    overlay.querySelectorAll("[data-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        toggleValue(selectedModes, btn.getAttribute("data-mode"));
        renderFilterSheet(overlay, options);
      });
    });
    overlay.querySelectorAll("[data-category]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        toggleValue(selectedCategories, btn.getAttribute("data-category"));
        renderFilterSheet(overlay, options);
      });
    });
    overlay.querySelectorAll("[data-trip]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        toggleValue(selectedTrips, btn.getAttribute("data-trip"));
        renderFilterSheet(overlay, options);
      });
    });
    var clearBtn = overlay.querySelector('[data-action="clear-filters"]');
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        selectedCategories = [];
        selectedModes = [];
        selectedTrips = [];
        renderFilterSheet(overlay, options);
      });
    }
  }

  return {
    render: render,
  };
})();

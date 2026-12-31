var App = App || {};

App.charts = (function () {
  var u = App.utils;

  function setupCanvas(canvas) {
    var ratio = window.devicePixelRatio || 1;
    var rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    var ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { ctx: ctx, w: rect.width, h: rect.height };
  }

  // Grouped bar chart for income vs expense per month: months = [{label, income, expense}]
  function groupedBars(canvas, months) {
    var s = setupCanvas(canvas);
    var ctx = s.ctx, w = s.w, h = s.h;
    ctx.clearRect(0, 0, w, h);
    if (!months.length) {
      emptyState(ctx, w, h);
      return;
    }
    var padBottom = 22;
    var padTop = 10;
    var chartH = h - padBottom - padTop;
    var max = Math.max.apply(null, months.map(function (m) { return Math.max(m.income, m.expense); })) || 1;
    var groupW = w / months.length;
    var barW = Math.min(16, groupW * 0.28);

    ctx.font = "11px -apple-system, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    months.forEach(function (m, idx) {
      var cx = groupW * idx + groupW / 2;
      var incH = (m.income / max) * chartH;
      var expH = (m.expense / max) * chartH;

      ctx.fillStyle = getCss("--income");
      roundRect(ctx, cx - barW - 2, padTop + (chartH - incH), barW, Math.max(incH, 1), 3);
      ctx.fill();

      ctx.fillStyle = getCss("--expense");
      roundRect(ctx, cx + 2, padTop + (chartH - expH), barW, Math.max(expH, 1), 3);
      ctx.fill();

      ctx.fillStyle = getCss("--text-secondary");
      ctx.fillText(m.label, cx, padTop + chartH + 4);
    });
  }

  function emptyState(ctx, w, h) {
    ctx.font = "13px -apple-system, system-ui, sans-serif";
    ctx.fillStyle = getCss("--text-secondary");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("No data yet", w / 2, h / 2);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function getCss(varName) {
    return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || "#888";
  }

  return {
    groupedBars: groupedBars,
  };
})();

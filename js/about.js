var App = App || {};

App.about = (function () {
  function render(container) {
    container.innerHTML =
      '<div class="section-header">About</div>' +
      '<div class="group"><div class="row"><span class="row-title">BUDGEit</span></div></div>' +
      '<div class="section-footer">Personal, private expense tracker. No ads, no accounts, and your data stays on your device. If you turn on Email Import, the app connects only to your own Google script.</div>';
  }

  return { render: render };
})();

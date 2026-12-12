var App = App || {};

App.about = (function () {
  function render(container) {
    container.innerHTML =
      '<div class="section-header">About</div>' +
      '<div class="about-card">' +
      '<div class="about-title">BUDGEit</div>' +
      '<div class="about-tagline">Personal, private expense tracker. No ads, no accounts, and your data stays on your device. If you turn on Email Import, the app connects only to your own Google script.</div>' +
      "</div>";
  }

  return { render: render };
})();

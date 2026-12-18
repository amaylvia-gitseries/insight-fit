(function () {
  var root = document.documentElement;
  root.classList.add("js");
  try {
    if (localStorage.getItem("insight-large") === "1") root.dataset.text = "large";
    if (localStorage.getItem("insight-contrast") === "1") root.dataset.contrast = "high";
    var theme = localStorage.getItem("insight-theme");
    if (theme === "dark" || theme === "auto") root.dataset.theme = theme;
  } catch (e) { /* storage may be blocked */ }
})();

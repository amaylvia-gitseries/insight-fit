"use strict";

(function () {
  var root = document.documentElement;
  function $(id) { return document.getElementById(id); }
  function read(key) { try { return localStorage.getItem(key) === "1"; } catch (e) { return false; } }
  function write(key, on) { try { localStorage.setItem(key, on ? "1" : "0"); } catch (e) { /* ignore */ } }

  // Display settings: larger text and high contrast, remembered on this device.
  var large = $("pref-large");
  var contrast = $("pref-contrast");
  function apply() {
    if (large.checked) root.dataset.text = "large"; else delete root.dataset.text;
    if (contrast.checked) root.dataset.contrast = "high"; else delete root.dataset.contrast;
  }
  large.checked = read("insight-large");
  contrast.checked = read("insight-contrast");
  apply();
  large.addEventListener("change", function () { write("insight-large", large.checked); apply(); });
  contrast.addEventListener("change", function () { write("insight-contrast", contrast.checked); apply(); });

  // Colour theme: light by default; dark or "match my device" only when chosen.
  function getTheme() { try { var v = localStorage.getItem("insight-theme"); return v === "dark" || v === "auto" ? v : "light"; } catch (e) { return "light"; } }
  function applyTheme(v) { if (v === "light") delete root.dataset.theme; else root.dataset.theme = v; }
  var themeNow = getTheme();
  var radios = document.querySelectorAll("input[name=theme]");
  Array.prototype.forEach.call(radios, function (r) {
    r.checked = r.value === themeNow;
    r.addEventListener("change", function () {
      if (!r.checked) return;
      try { localStorage.setItem("insight-theme", r.value); } catch (e) { /* ignore */ }
      applyTheme(r.value);
    });
  });
  applyTheme(themeNow);

  // Disclosure buttons for the menu (small screens) and the display panel.
  function disclosure(button, target, openAttr) {
    function set(open) {
      button.setAttribute("aria-expanded", open ? "true" : "false");
      if (openAttr) target.setAttribute("data-open", open ? "true" : "false");
      else target.hidden = !open;
    }
    button.addEventListener("click", function () { set(button.getAttribute("aria-expanded") !== "true"); });
    return set;
  }
  var setMenu = disclosure($("menu-btn"), $("site-menu"), true);
  var setDisplay = disclosure($("display-btn"), $("display-panel"), false);
  setMenu(false);
  setDisplay(false);

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    if ($("display-btn").getAttribute("aria-expanded") === "true") {
      setDisplay(false);
      $("display-btn").focus();
    }
  });
})();

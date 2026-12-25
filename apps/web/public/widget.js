/* ProjectFlow help button. <script src="https://YOUR-APP/widget.js" data-portal="slug" data-color="#0e1a2b" data-label="Help" async></script> */
(function () {
  "use strict";
  var me = document.currentScript;
  var slug = me && me.getAttribute("data-portal");
  if (!slug || !/^[a-z0-9-]{3,40}$/.test(slug) || document.getElementById("pf-widget-button")) return;
  var origin = new URL(me.src).origin;
  var fr = (document.documentElement.lang || navigator.language || "").toLowerCase().indexOf("fr") === 0;
  var color = /^#[0-9a-f]{6}$/i.test(me.getAttribute("data-color") || "") ? me.getAttribute("data-color") : "#0e1a2b";
  // black or white text, whichever reads better on the colour
  var lum = [1, 3, 5].reduce(function (sum, i, k) {
    var c = parseInt(color.slice(i, i + 2), 16) / 255;
    return sum + (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * [0.2126, 0.7152, 0.0722][k];
  }, 0);
  var label = me.getAttribute("data-label") || (fr ? "Aide" : "Help");

  function start() {
    var button = document.createElement("button"), panel = null;
    button.id = "pf-widget-button";
    button.type = "button";
    button.textContent = label; // never HTML
    button.setAttribute("aria-expanded", "false");
    button.style.cssText = "all:initial;box-sizing:border-box;position:fixed;right:16px;bottom:16px;z-index:2147483000;min-height:44px;padding:10px 20px;border-radius:22px;cursor:pointer;" +
      "font:600 15px/24px system-ui,sans-serif;box-shadow:0 8px 24px -6px rgba(0,0,0,.4);background:" + color + ";color:" + (lum > 0.179 ? "#000" : "#fff");
    button.onfocus = function () { if (button.matches(":focus-visible")) { button.style.outline = "3px solid #2f5fd0"; button.style.outlineOffset = "3px"; } };
    button.onblur = function () { button.style.outline = "none"; };

    function toggle(open) {
      if (open && !panel) {
        panel = document.createElement("iframe");
        panel.title = label;
        // same-origin here means the portal's own origin (its API needs it), never the page around it
        panel.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox");
        panel.referrerPolicy = "origin";
        panel.src = origin + "/embed/" + slug;
        panel.style.cssText = "position:fixed;right:16px;bottom:72px;z-index:2147483000;width:min(400px,calc(100vw - 32px));height:min(640px,calc(100vh - 96px));border:1px solid rgba(0,0,0,.15);border-radius:14px;background:#fff;box-shadow:0 24px 64px -16px rgba(0,0,0,.45)";
        document.body.insertBefore(panel, button);
      }
      if (panel) panel.style.display = open ? "block" : "none";
      button.textContent = open ? (fr ? "Fermer" : "Close") : label;
      button.setAttribute("aria-expanded", String(open));
      if (open) panel.focus(); else button.focus();
    }
    button.onclick = function () { toggle(button.getAttribute("aria-expanded") !== "true"); };
    function isOpen() { return button.getAttribute("aria-expanded") === "true"; }
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && isOpen()) toggle(false); });
    window.addEventListener("message", function (e) {
      if (panel && e.source === panel.contentWindow && e.origin === origin && e.data === "pf-widget:close" && isOpen()) toggle(false);
    });
    document.body.appendChild(button);
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();

/**
 * Cómo se pasan en Linky las láminas de una presentación en HTML que subió la persona. Los guiones del archivo no corren, así que las
 * pasa este, que es fijo y el único que la página permite (por su huella). No sabe nada de Linky: no manda ni recibe mensajes.
 */
export const PLAYER_JS = `(function () {
  "use strict";
  var d = document, root = d.documentElement;
  if (d.readyState === "loading") { d.addEventListener("DOMContentLoaded", start); return; }
  start();
  function start() {
  var slides = [].slice.call(d.querySelectorAll("[data-linky-lamina]")).sort(function (a, b) { return a.getAttribute("data-linky-lamina") - b.getAttribute("data-linky-lamina"); });
  if (!slides.length) return;
  var at = 0, keep = [];
  slides.forEach(function (s) { for (var p = s.parentElement; p && p !== d.body; p = p.parentElement) if (keep.indexOf(p) < 0) keep.push(p); });
  keep.forEach(function (p) { p.setAttribute("data-linky-camino", ""); });

  var host = d.createElement("div");
  host.setAttribute("style", "all:initial!important;position:fixed!important;inset:auto 0 0 0!important;z-index:2147483647!important;display:block!important;height:44px!important");
  var box = host.attachShadow({ mode: "open" });
  var css = d.createElement("style");
  css.textContent = "nav{display:flex;align-items:center;justify-content:center;gap:4px;height:44px;background:#16181d;color:#f4f5f7;font:15px system-ui,sans-serif}button{width:56px;height:44px;border:0;background:none;color:inherit;font:22px/1 system-ui;cursor:pointer}button:disabled{opacity:.35}button:focus-visible{outline:3px solid #fff;outline-offset:-3px}span{min-width:80px;text-align:center}";
  var nav = d.createElement("nav"), prev = d.createElement("button"), next = d.createElement("button"), count = d.createElement("span");
  nav.setAttribute("aria-label", "Láminas"); prev.setAttribute("aria-label", "Anterior"); next.setAttribute("aria-label", "Siguiente");
  prev.textContent = "\\u2039"; next.textContent = "\\u203a"; count.setAttribute("role", "status");
  nav.append(prev, count, next); box.append(css, nav); d.body.append(host);

  function fit() {
    var s = slides[at], w = root.clientWidth, h = root.clientHeight - 44;
    s.style.removeProperty("width"); s.style.removeProperty("zoom");
    root.removeAttribute("data-linky-mide");
    if (s.tagName === "svg" && s.viewBox.baseVal && s.viewBox.baseVal.height) {
      /* De pie, encogida al ancho no se leería: conserva un tamaño legible y se desplaza de lado. */
      s.style.setProperty("width", (w < h ? Math.max(w, 640) : Math.min(w, h * s.viewBox.baseVal.width / s.viewBox.baseVal.height)) + "px", "important");
      return;
    }
    /* En una pantalla ancha se ve entera, como se proyectaría. En una angosta ocupa el ancho y se desplaza: encogida no se lee. */
    if (w < 700 || w < h) return;
    root.setAttribute("data-linky-mide", "");
    s.style.setProperty("width", "960px", "important");
    var k = Math.min(w / 960, h / Math.max(540, s.scrollHeight), 2.2);
    s.style.setProperty("zoom", String(Math.max(0.35, k)), "important");
  }
  function go(n) {
    at = Math.max(0, Math.min(slides.length - 1, n));
    slides.forEach(function (s, i) { if (i === at) { s.removeAttribute("data-linky-oculta"); s.setAttribute("data-linky-actual", ""); } else { s.removeAttribute("data-linky-actual"); s.setAttribute("data-linky-oculta", ""); } });
    count.textContent = at + 1 + " / " + slides.length;
    prev.disabled = at === 0; next.disabled = at === slides.length - 1;
    scrollTo(0, 0); fit();
  }
  prev.addEventListener("click", function () { go(at - 1); });
  next.addEventListener("click", function () { go(at + 1); });
  addEventListener("keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key, low = scrollY + innerHeight < root.scrollHeight - 2;
    if ((k === " " || k === "ArrowDown" || k === "PageDown") && low) return;
    if ((k === "ArrowUp" || k === "PageUp") && scrollY > 2) return;
    if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || k === " ") go(at + 1);
    else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp") go(at - 1);
    else if (k === "Home") go(0);
    else if (k === "End") go(slides.length - 1);
    else return;
    e.preventDefault();
  }, true);
  var from = null;
  addEventListener("touchstart", function (e) { from = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  addEventListener("touchend", function (e) {
    if (!from) return;
    var x = e.changedTouches[0].clientX - from[0], y = e.changedTouches[0].clientY - from[1];
    from = null;
    if (Math.abs(x) > 45 && Math.abs(x) > Math.abs(y) * 1.5) go(at + (x < 0 ? 1 : -1));
  }, { passive: true });
  addEventListener("resize", fit);
  go(0);
    /* Lista cuando ya se pintó: desde ahí, un toque o una tecla ya pasan la lámina. */
    requestAnimationFrame(function () { requestAnimationFrame(function () { root.setAttribute("data-linky-listo", ""); }); });
  }
})();
`;

/** Lo que hace falta para ver una lámina a la vez sin los estilos ni los guiones de su biblioteca. */
export const PLAYER_CSS = `
[data-linky-oculta]{display:none!important}
html:has([data-linky-lamina]),html:has([data-linky-lamina]) body{height:auto!important;min-height:100%!important;overflow:auto!important;position:static!important;margin:0!important}
body:has([data-linky-lamina]){padding-bottom:44px!important}
[data-linky-camino]{display:block!important;position:static!important;transform:none!important;width:auto!important;height:auto!important;max-width:none!important;inset:auto!important;margin:0!important;opacity:1!important;visibility:visible!important;overflow:visible!important;perspective:none!important;zoom:1!important;left:auto!important;top:auto!important}
[data-linky-actual]{display:block!important;position:relative!important;transform:none!important;opacity:1!important;visibility:visible!important;inset:auto!important;left:auto!important;top:auto!important;margin:0 auto!important;max-width:100%!important;height:auto!important;min-height:0!important;box-sizing:border-box!important;padding:max(24px,var(--linky-p,0px))!important;overflow-wrap:break-word}
svg[data-linky-actual]{padding:0!important;max-width:none!important}
[data-linky-mide] [data-linky-actual]{max-width:none!important;min-height:540px!important}
[data-linky-actual] .fragment{opacity:1!important;visibility:visible!important;transform:none!important}
[data-linky-actual] aside.notes,[data-linky-actual] .speaker-note{display:none!important}
[data-linky-actual] :is(img,svg,video,canvas,table){max-width:100%}
:where([data-linky-actual]){font-size:26px;line-height:1.35}
@media(max-width:699px){:where([data-linky-actual]){font-size:18px}[data-linky-actual] :is(img,video){height:auto!important}}
`;

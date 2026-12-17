/**
 * El guion de una presentación en HTML. Es fijo: no lleva nada del contenido ni se arma con datos, y la propia página solo permite
 * este (por su huella). Pasa las láminas con teclado, clic y dedo; ajusta la letra a la pantalla; muestra las notas y la vista del
 * orador; y prepara la impresión. Sin él, la página sigue siendo legible: las láminas quedan una debajo de otra.
 */
import { createHash } from "node:crypto";

export const DECK_JS = `(function () {
  "use strict";
  var d = document, root = d.documentElement;
  var slides = [].slice.call(d.querySelectorAll(".lamina"));
  if (!slides.length) return;
  var bar = d.querySelector(".barra"), live = d.querySelector(".anuncio"), count = d.querySelector(".cuenta");
  var notes = d.querySelector(".notas"), notesText = d.querySelector(".notas div");
  var words = root.dataset, at = 0, other = null, started = Date.now(), clock = 0;
  var by = function (n) { return d.querySelector('[data-hace="' + n + '"]'); };
  root.classList.add("pasa");
  bar.hidden = false;

  function fits(s) {
    var t = s.querySelector(".tabla");
    return s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1 && (!t || t.scrollWidth <= t.clientWidth + 1);
  }
  /* La letra más grande con la que la lámina cabe. Nunca por debajo de lo que se lee: si ni así cabe, la lámina se desplaza. */
  function fit(s, floor) {
    s.classList.remove("sigue");
    var sizes = [1.18, 1.1, 1.04, 1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4];
    /* Con una figura, lo que sobra es para ella y no para la letra. */
    if (s.querySelector(".figura,.foto")) sizes = sizes.slice(3);
    var best = 1;
    for (var i = 0; i < sizes.length; i++) {
      s.style.setProperty("--k", sizes[i]);
      if (floor && parseFloat(getComputedStyle(s).fontSize) < floor) break;
      best = sizes[i];
      if (fits(s)) return true;
    }
    s.style.setProperty("--k", best);
    if (!fits(s)) s.classList.add("sigue");
    return false;
  }
  function title(s) { return s ? s.getAttribute("data-titulo") || "" : ""; }
  function fill(node, text) {
    node.textContent = "";
    (text || words.sin || "").split("\\n").forEach(function (line) { var p = node.ownerDocument.createElement("p"); p.textContent = line; node.appendChild(p); });
  }
  function noteOf(s) { var n = s.querySelector(".orador"); return n ? n.textContent : ""; }

  function go(n, quiet) {
    n = Math.max(0, Math.min(slides.length - 1, n));
    var same = n === at && !slides[n].hidden;
    at = n;
    slides.forEach(function (s, i) { s.hidden = i !== at; });
    var s = slides[at];
    if (!same) s.scrollTop = 0;
    fit(s, 16);
    count.textContent = at + 1 + " / " + slides.length;
    by("antes").disabled = at === 0;
    by("sigue").disabled = at === slides.length - 1;
    fill(notesText, noteOf(s));
    if (!quiet) live.textContent = words.lamina.replace("{n}", at + 1).replace("{t}", slides.length) + ": " + title(s);
    try { history.replaceState(null, "", "#" + (at + 1)); } catch (e) {}
    speaker();
  }

  /* ---- vista del orador: otra ventana con las notas, lo que sigue y el tiempo */
  function speaker() {
    if (!other || other.closed) return;
    var o = other.document;
    if (!o.getElementById("ahora")) return;
    o.getElementById("ahora").textContent = at + 1 + " / " + slides.length + " · " + title(slides[at]);
    o.getElementById("luego").textContent = slides[at + 1] ? title(slides[at + 1]) : "—";
    fill(o.getElementById("notas"), noteOf(slides[at]));
  }
  function openSpeaker() {
    if (other && !other.closed) { other.focus(); return; }
    try { other = window.open("", "", "width=720,height=560"); } catch (e) { other = null; }
    if (!other) { showNotes(true); return; }
    var o = other.document, b = o.body;
    o.title = words.orador;
    o.documentElement.lang = root.lang;
    b.setAttribute("style", "margin:0;padding:24px;background:#14161a;color:#f4f5f7;font:20px/1.5 system-ui,sans-serif");
    var put = function (id, css, label) {
      if (label) { var t = o.createElement("p"); t.textContent = label; t.setAttribute("style", "margin:20px 0 4px;font-size:15px;color:#b9bec8"); b.appendChild(t); }
      var x = o.createElement("div"); x.id = id; x.setAttribute("style", css); b.appendChild(x); return x;
    };
    put("reloj", "float:right;font-variant-numeric:tabular-nums;color:#b9bec8");
    put("ahora", "font-weight:700;font-size:24px");
    put("notas", "margin-top:16px;font-size:24px");
    put("luego", "", words.luego);
    o.addEventListener("keydown", keys);
    clearInterval(clock);
    clock = setInterval(function () {
      if (other.closed) { clearInterval(clock); return; }
      var s = Math.floor((Date.now() - started) / 1000);
      o.getElementById("reloj").textContent = Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2);
    }, 500);
    speaker();
  }
  function showNotes(on) {
    notes.hidden = on === undefined ? !notes.hidden : !on;
    by("notas").setAttribute("aria-expanded", String(!notes.hidden));
    go(at, true);
  }
  function full() {
    if (d.fullscreenElement) d.exitFullscreen();
    else if (root.requestFullscreen) root.requestFullscreen().catch(function () {});
  }

  /* ---- teclado, clic y dedo */
  function keys(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var s = slides[at], k = e.key, on = e.target && e.target.closest ? e.target.closest("button,a,summary,[tabindex='0']") : null;
    var below = s.scrollTop + s.clientHeight < s.scrollHeight - 2, above = s.scrollTop > 2;
    if ((k === " " || k === "Enter") && on) return;
    if (k === "ArrowDown" && below) { s.scrollBy({ top: 80 }); e.preventDefault(); return; }
    if (k === "ArrowUp" && above) { s.scrollBy({ top: -80 }); e.preventDefault(); return; }
    if ((k === "PageDown" || (k === " " && !e.shiftKey)) && below) { s.scrollBy({ top: s.clientHeight * 0.85 }); e.preventDefault(); return; }
    if ((k === "PageUp" || (k === " " && e.shiftKey)) && above) { s.scrollBy({ top: -s.clientHeight * 0.85 }); e.preventDefault(); return; }
    if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || (k === " " && !e.shiftKey) || k === "Enter") go(at + 1);
    else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === " " || k === "Backspace") go(at - 1);
    else if (k === "Home") go(0);
    else if (k === "End") go(slides.length - 1);
    else if (k === "f" || k === "F") full();
    else if (k === "n" || k === "N") showNotes();
    else if (k === "o" || k === "O" || k === "s" || k === "S") openSpeaker();
    else if (k === "Escape" && !notes.hidden) showNotes(false);
    else return;
    e.preventDefault();
  }
  d.addEventListener("keydown", keys);
  var from = null, swiped = false;
  d.addEventListener("touchstart", function (e) {
    var t = e.target;
    from = e.touches.length === 1 && !(t.closest && t.closest(".corre,.barra,.notas")) ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    swiped = false;
  }, { passive: true });
  d.addEventListener("touchend", function (e) {
    if (!from) return;
    var x = e.changedTouches[0].clientX - from.x, y = e.changedTouches[0].clientY - from.y;
    from = null;
    if (Math.abs(x) > 45 && Math.abs(x) > Math.abs(y) * 1.5) { swiped = true; go(at + (x < 0 ? 1 : -1)); }
  }, { passive: true });
  d.querySelector("main").addEventListener("click", function (e) {
    if (swiped) { swiped = false; return; }
    if (e.target.closest("a,button,summary,.corre") || String(getSelection()).length) return;
    var x = e.clientX / innerWidth, touch = e.pointerType === "touch";
    /* Con el dedo solo cuentan los bordes: al leer se toca la pantalla sin querer pasar. */
    if (x < 0.22) go(at - 1);
    else if (!touch || x > 0.78) go(at + 1);
  });
  by("antes").addEventListener("click", function () { go(at - 1); });
  by("sigue").addEventListener("click", function () { go(at + 1); });
  by("notas").addEventListener("click", function () { showNotes(); });
  by("orador").addEventListener("click", openSpeaker);
  by("imprime").addEventListener("click", function () { print(); });
  if (d.fullscreenEnabled) by("pantalla").addEventListener("click", full);
  else by("pantalla").hidden = true;
  /* Dentro de un marco aislado no hay otra ventana ni impresión: quedan las notas. */
  if (window.parent !== window) { by("orador").hidden = true; by("imprime").hidden = true; }

  /* Al presentar, la barra se quita sola y vuelve al mover el ratón. */
  var idle = 0;
  function awake() {
    root.classList.remove("quieta");
    clearTimeout(idle);
    if (d.fullscreenElement) idle = setTimeout(function () { if (notes.hidden) root.classList.add("quieta"); }, 2200);
  }
  d.addEventListener("mousemove", awake);
  d.addEventListener("focusin", awake);
  d.addEventListener("fullscreenchange", function () { root.classList.toggle("llena", !!d.fullscreenElement); awake(); go(at, true); });

  var wait = 0;
  addEventListener("resize", function () { clearTimeout(wait); wait = setTimeout(function () { go(at, true); }, 80); });
  addEventListener("hashchange", function () { var n = parseInt(location.hash.slice(1), 10); if (n && n - 1 !== at) go(n - 1); });
  /* Impresión: todas las láminas, cada una medida en una hoja apaisada. */
  addEventListener("beforeprint", function () {
    root.classList.add("imprime");
    slides.forEach(function (s) { s.hidden = false; fit(s, 0); });
  });
  addEventListener("afterprint", function () { root.classList.remove("imprime"); go(at, true); });
  if (d.fonts && d.fonts.ready) d.fonts.ready.then(function () { go(at, true); });
  go((parseInt(location.hash.slice(1), 10) || 1) - 1, true);
  /* Lista cuando ya se pintó: desde ahí, un toque o una tecla ya pasan la lámina. */
  requestAnimationFrame(function () { requestAnimationFrame(function () { root.setAttribute("data-lista", ""); }); });
})();
`;

/** La huella de un guion, como la pide una política de contenido. */
export const hashOf = (js: string) => `'sha256-${createHash("sha256").update(js, "utf8").digest("base64")}'`;

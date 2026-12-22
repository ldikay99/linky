// Pone el tema elegido antes del primer pintado. Archivo aparte (no en línea) porque la CSP solo permite scripts propios.
// La clave y los colores son los de src/ui/theme.ts (theme.test.ts comprueba que coincidan).
try {
  if (localStorage.getItem("linky.tema") === "linktic") {
    document.documentElement.setAttribute("data-theme", "linktic");
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#001d33");
  }
} catch {
  // Sin almacenamiento (modo privado estricto) queda Grafito.
}

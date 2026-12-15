import { describe, expect, it } from "vitest";
import { codeBars, keepLang, tableToTsv } from "../client/src/ui/codeBlocks.js";

describe("bloques de código y tablas del chat", () => {
  it("cada bloque conserva su lenguaje y trae su barra con el botón de copiar", () => {
    const html = codeBars(keepLang('<p>Así:</p><pre><code class="language-SQL">SELECT 1;\n</code></pre><pre><code>sin lenguaje</code></pre>'));
    expect(html).toContain('<div class="blk blk--code"><div class="blk__bar"><span class="blk__lang">sql</span><button type="button" class="blk__copy" data-copy="code"');
    expect(html).toContain('<pre data-lang="sql"><code>SELECT 1;');
    expect(html).toContain('<span class="blk__lang">código</span>');
    expect(html.match(/data-copy="code"/g)).toHaveLength(2);
    expect(html.match(/<\/pre><\/div>/g)).toHaveLength(2);
  });

  it("las tablas también traen su botón y se copian por columnas", () => {
    const html = codeBars("<table><tr><th>A</th></tr></table>");
    expect(html).toBe(`${html.slice(0, html.indexOf("<figure>"))}<figure><table><tr><th>A</th></tr></table></figure></div>`);
    expect(html).toContain('data-copy="table"');
    expect(tableToTsv([["Día", "Horas"], ["lun 7", " 8,5\n h "]])).toBe("Día\tHoras\nlun 7\t8,5 h");
  });

  it("un lenguaje con caracteres raros no se escribe en la barra", () => {
    const html = codeBars(keepLang('<pre><code class="language-x&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">a</code></pre>'));
    expect(html).not.toContain("onerror");
    expect(html).toContain('<span class="blk__lang">código</span>');
  });
});

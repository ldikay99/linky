import { describe, expect, it } from "vitest";
import { codeBars, keepLang } from "../client/src/ui/codeBlocks.js";

describe("bloques de código del chat", () => {
  it("conserva el lenguaje y pone la barra con Copiar en cada bloque", () => {
    const html = codeBars(keepLang('<p>Así:</p><pre><code class="language-SQL">SELECT 1;\n</code></pre><pre><code>sin lenguaje</code></pre>'));
    expect(html).toContain('<div class="code"><div class="code__bar"><span class="code__lang">sql</span><button type="button" class="code__copy" data-copy>Copiar</button></div><pre data-lang="sql"><code>SELECT 1;');
    expect(html).toContain('<span class="code__lang">código</span>');
    expect(html.match(/<div class="code">/g)).toHaveLength(2);
    expect(html.match(/<\/pre><\/div>/g)).toHaveLength(2);
  });

  it("un lenguaje con caracteres raros no se escribe en la barra", () => {
    const html = codeBars(keepLang('<pre><code class="language-x&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">a</code></pre>'));
    expect(html).not.toContain("onerror");
    expect(html).toContain('<span class="code__lang">código</span>');
  });
});

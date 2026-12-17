/** Despacho por formato: qué se pudo leer de un archivo, sin inventar nada de lo que no. */
import { readDoc, readMsg, readPpt, readXls } from "./ole.ts";
import { readDocx, readIwork, readOdf, readPptx, readXlsx } from "./office.ts";
import { readEml } from "./email.ts";
import { guessSeparator, parseDelimited, readRtf, readText, decodeText } from "./text.ts";
import { MAX_TEXT_CHARS, type Derived } from "./types.ts";

export async function derive(bytes: Uint8Array, ext: string, name: string): Promise<Derived> {
  switch (ext) {
    case "docx":
      return readDocx(bytes);
    case "xlsx":
      return readXlsx(bytes);
    case "pptx":
      return readPptx(bytes);
    case "odt":
    case "ods":
    case "odp":
      return readOdf(bytes, ext);
    case "pages":
    case "numbers":
    case "key":
      return readIwork(bytes, ext);
    case "doc":
      return readDoc(bytes);
    case "xls":
      return readXls(bytes);
    case "ppt":
      return readPpt(bytes);
    case "msg":
      return readMsg(bytes);
    case "eml":
      return readEml(bytes);
    case "rtf":
      return readRtf(bytes);
    case "xlsb":
      return { notes: ["El libro de Excel está en formato binario (.xlsb), que no se lee. Guárdalo como .xlsx para poder verlo."] };
    case "csv":
    case "tsv": {
      const text = decodeText(bytes);
      if (text === null) return { notes: ["No se pudo leer el contenido como texto."] };
      const sheet = parseDelimited(text, guessSeparator(text, ext === "csv" ? "," : "\t"), name);
      return { sheets: [sheet], notes: [] };
    }
    case "html":
    case "htm": {
      // Solo se carga al leer una página: los demás archivos no esperan al analizador.
      const { readHtml } = await import("../html/read.ts");
      return readHtml(bytes);
    }
    case "svg": {
      // Un SVG es XML: el asistente lo lee como texto (formas, rótulos y colores); el servidor no lo dibuja.
      const d = readText(bytes);
      return { ...d, notes: [...d.notes, "El SVG se lee como texto: no se dibuja."] };
    }
    default: {
      const d = readText(bytes);
      return d.text && d.text.length > MAX_TEXT_CHARS ? { ...d, text: d.text.slice(0, MAX_TEXT_CHARS) } : d;
    }
  }
}

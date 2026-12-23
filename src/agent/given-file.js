// Reads a file the owner gives the Assistant, in this browser: the file itself is never sent anywhere. Only its first
// sheet's words go on, after reading.js has taken people's details out.
// The website has the same reader in src/app/admin/assistant/givenFile.ts.
import { readMessage, readSheet, splitCsv } from "./reading.js";

export class UnreadableFile extends Error {
  name = 'UnreadableFile';
}
const MB = 1024 * 1024;
const BROKEN = "That spreadsheet couldn't be opened. Save it again as .xlsx or .csv and try that one.";

async function inflate(data) {
  return new Uint8Array(await new Response(new Response(data).body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}
/** An .xlsx is a zip of small XML files: name → its text, only when asked for. */
function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new UnreadableFile(BROKEN);
  const files = new Map();
  for (let i = 0, at = v.getUint32(end + 16, true); i < v.getUint16(end + 10, true); i += 1) {
    const [name, extra, note] = [28, 30, 32].map((o) => v.getUint16(at + o, true));
    files.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)), { at: v.getUint32(at + 42, true), size: v.getUint32(at + 20, true), full: v.getUint32(at + 24, true), packed: v.getUint16(at + 10, true) === 8 });
    at += 46 + name + extra + note;
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    if (f.full > 40 * MB) throw new UnreadableFile("That spreadsheet is too big to read here. Give me only the rows you need.");
    const from = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
    const data = bytes.slice(from, from + f.size);
    return new DOMParser().parseFromString(new TextDecoder().decode(f.packed ? await inflate(data) : data), "application/xml");
  };
}

const all = (node, tag) => [...(node?.getElementsByTagNameNS("*", tag) || [])];
const words = (node) => all(node, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent).join("");
/** Which cell styles show a date: Excel keeps a date as a count of days. */
function dateStyles(styles) {
  const own = new Map(all(styles, "numFmt").map((f) => [f.getAttribute("numFmtId"), f.getAttribute("formatCode") || ""]));
  const isDate = (id) => {
    const n = Number(id);
    return (n >= 14 && n <= 17) || n === 22 || /[dy]/i.test((own.get(id) || "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));
  };
  return all(all(styles, "cellXfs")[0] || null, "xf").map((x) => isDate(x.getAttribute("numFmtId")));
}
const column = (ref) => [...ref.replace(/[^A-Z]/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(bytes) {
  const open = unzip(bytes);
  const [book, rels, shared, styles] = await Promise.all(["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml", "xl/styles.xml"].map(open));
  if (!book) throw new UnreadableFile(BROKEN);
  const strings = all(shared, "si").map(words);
  const dates = dateStyles(styles);
  const epoch = all(book, "workbookPr")[0]?.getAttribute("date1904") === "1" ? 24107 : 25569;
  const paths = new Map(all(rels, "Relationship").map((r) => [r.getAttribute("Id"), r.getAttribute("Target") || ""]));
  for (const sheet of all(book, "sheet")) {
    if (/hidden/i.test(sheet.getAttribute("state") || "")) continue;
    const id = [...sheet.attributes].find((a) => a.localName === "id" && a.name !== "id")?.value || "";
    const target = paths.get(id) || "";
    const page = await open(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    const rows = all(page, "row").map((row) => {
      const out = [];
      for (const c of all(row, "c")) {
        const kind = c.getAttribute("t"), raw = all(c, "v")[0]?.textContent ?? "";
        const value = kind === "s" ? strings[Number(raw)] || "" : kind === "inlineStr" ? words(c) : kind === "b" ? (raw === "1" ? "yes" : "no") : kind === "e" ? "" : (kind && kind !== "n") || raw === "" || Number.isNaN(Number(raw)) ? raw
          : dates[Number(c.getAttribute("s"))] ? new Date(Math.round((Number(raw) - epoch) * 86400000)).toISOString().slice(0, 10) : String(Number(Number(raw).toPrecision(14)));
        const at = column(c.getAttribute("r") || "");
        if (at < 200) out[at >= 0 ? at : out.length] = value;
      }
      return Array.from(out, (v) => v ?? "");
    });
    if (rows.some((r) => r.some((v) => v.trim()))) return rows;
  }
  return [];
}

/** Throws UnreadableFile with words for the owner. */
export async function readGivenFile(file) {
  const kind = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  if (["xls", "numbers", "ods"].includes(kind)) throw new UnreadableFile("I can't open that kind of spreadsheet. Save it as .xlsx or .csv first.");
  if (!["xlsx", "csv", "tsv", "txt"].includes(kind)) throw new UnreadableFile("I can read spreadsheets (.xlsx or .csv) and text files. For anything else, copy its words and paste them here.");
  if (file.size > 5 * MB) throw new UnreadableFile("That file is over 5 MB. Give me only the rows you need.");
  let given;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Excel on Windows still saves some CSV files in its older alphabet.
    const text = () => { try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); } };
    given = kind === "xlsx" ? readSheet(await readXlsx(bytes), file.name) : kind === "txt" ? readMessage(text(), file.name) : readSheet(splitCsv(text()), file.name);
  } catch (err) { throw err instanceof UnreadableFile ? err : new UnreadableFile(BROKEN); }
  if (!given.lines.length) throw new UnreadableFile("There is nothing to read in that file.");
  return given;
}

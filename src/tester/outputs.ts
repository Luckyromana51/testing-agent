import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { unzipSync } from "fflate";
import type { OutputCheck, OutputExpectation } from "./types.js";

const run = promisify(execFile);

/*
 * Opens what the site produced and checks it like a tester would: is it really a PDF (not an
 * error page saved as .pdf), how many pages, are they in the order the pictures were uploaded,
 * is any page blank, how big is it. PDF pages are drawn with Poppler (pdftoppm, in GLV's Docker
 * image); without it, the page count is still read from the file itself.
 */

/** The file's real type, from its first bytes. */
export function sniff(buf: Buffer): string {
  const h = buf.subarray(0, 16);
  const s = h.toString("latin1");
  if (s.startsWith("%PDF")) return "pdf";
  if (h[0] === 0x89 && s.slice(1, 4) === "PNG") return "png";
  if (h[0] === 0xff && h[1] === 0xd8) return "jpg";
  if (s.startsWith("GIF8")) return "gif";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "webp";
  if (h[0] === 0x50 && h[1] === 0x4b) {
    const tail = buf.toString("latin1", 0, Math.min(buf.length, 4000));
    if (tail.includes("word/")) return "docx";
    if (tail.includes("xl/")) return "xlsx";
    if (tail.includes("ppt/")) return "pptx";
    return "zip";
  }
  if (/^\s*<(!doctype html|html)/i.test(s)) return "html";
  if (/^[\x09\x0a\x0d\x20-\x7e]*$/.test(buf.toString("latin1", 0, Math.min(buf.length, 512)))) return "text";
  return "unknown";
}

/** Width and height of a picture, from its header. */
export function imageSize(buf: Buffer): { w: number; h: number } | null {
  const t = sniff(buf);
  if (t === "png" && buf.length > 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (t === "gif" && buf.length > 10) return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  if (t === "jpg") {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

/** Page count of a PDF read from its own structure (also inside compressed object streams). */
export function pdfPageCount(buf: Buffer): number {
  const text = buf.toString("latin1");
  let best = 0;
  const count = (s: string) => {
    for (const m of s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) best = Math.max(best, Number(m[1] ?? m[2]));
    return (s.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  };
  let leaves = count(text);
  // Object streams (PDF 1.5+) hide the page objects inside compressed streams.
  for (const m of text.matchAll(/\/Type\s*\/ObjStm[\s\S]*?stream\r?\n/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) continue;
    try {
      leaves += count(inflateSync(buf.subarray(start, end)).toString("latin1"));
    } catch {
      /* not deflated: skip */
    }
  }
  return best || leaves;
}

async function has(cmd: string): Promise<boolean> {
  try {
    await run(cmd, ["-v"], { timeout: 5000 });
    return true;
  } catch (e) {
    // pdftoppm -v prints its version and exits 0 or 99 depending on the build.
    return (e as { code?: number | string }).code === 99;
  }
}

/** Reads a binary PPM (P6) picture. */
function readPpm(buf: Buffer): { w: number; h: number; px: Buffer } {
  const head: string[] = [];
  let i = 0;
  while (head.length < 4) {
    while (/\s/.test(String.fromCharCode(buf[i]))) i++;
    if (buf[i] === 0x23) {
      while (buf[i] !== 0x0a) i++;
      continue;
    }
    let tok = "";
    while (!/\s/.test(String.fromCharCode(buf[i]))) tok += String.fromCharCode(buf[i++]);
    head.push(tok);
  }
  i++;
  return { w: Number(head[1]), h: Number(head[2]), px: buf.subarray(i) };
}

/** The main colour of a page (the most common colour bucket, ignoring white and near-white), and how empty it is. */
export function pageColour(ppm: { w: number; h: number; px: Buffer }): { rgb: [number, number, number] | null; blank: boolean } {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let inked = 0;
  const total = ppm.w * ppm.h;
  for (let p = 0; p < total; p++) {
    const r = ppm.px[p * 3];
    const g = ppm.px[p * 3 + 1];
    const b = ppm.px[p * 3 + 2];
    if (r > 235 && g > 235 && b > 235) continue;
    inked++;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(key, e);
  }
  const blank = inked / Math.max(1, total) < 0.003;
  let top: { n: number; r: number; g: number; b: number } | undefined;
  for (const e of buckets.values()) if (!top || e.n > top.n) top = e;
  return { rgb: top && !blank ? [Math.round(top.r / top.n), Math.round(top.g / top.n), Math.round(top.b / top.n)] : null, blank };
}

const near = (a: [number, number, number], b: [number, number, number]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 90;
const kb = (n: number) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

/**
 * Checks one output file against what it should be. `previewDir` gets small pictures of the
 * pages (named with `prefix`), for the report.
 */
/** Round 11: a picture so small for its size that it can only be one flat colour. Pure, for tests. */
export function looksBlank(type: string, bytes: number, pixels: number): boolean {
  if (pixels < 40_000) return false;
  const perPixel = bytes / pixels;
  return type === "png" ? perPixel < 0.004 && bytes < 4_000 : type === "jpg" ? perPixel < 0.006 && bytes < 6_000 : false;
}

export async function checkOutput(file: string, expect: OutputExpectation, previewDir: string, prefix: string): Promise<OutputCheck> {
  const buf = await readFile(file);
  const type = sniff(buf);
  const out: OutputCheck = { file: path.basename(file), name: path.basename(file), bytes: buf.length, type, checks: [] };
  const ok = (cond: boolean, text: string) => out.checks.push({ ok: cond, text });

  ok(buf.length > 0, buf.length > 0 ? `The file downloaded (${kb(buf.length)})` : "The downloaded file is empty (0 bytes)");
  if (expect.type) {
    const same = type === expect.type || (expect.type === "jpg" && type === "jpeg");
    ok(same, same ? `It really is a ${expect.type.toUpperCase()} file` : `It should be a ${expect.type.toUpperCase()} file, but it is ${type === "html" ? "a web page (an error page saved under the file's name)" : `a ${type.toUpperCase()} file`}`);
  }
  if (expect.minBytes !== undefined && buf.length < expect.minBytes) ok(false, `It is suspiciously small (${kb(buf.length)})`);
  if (expect.maxBytes !== undefined && buf.length > expect.maxBytes) ok(false, `It is very large (${kb(buf.length)})`);
  if (expect.smallerThan !== undefined) ok(buf.length < expect.smallerThan, buf.length < expect.smallerThan ? `It is smaller than the original (${kb(buf.length)} vs ${kb(expect.smallerThan)})` : `It is not smaller than the original (${kb(buf.length)} vs ${kb(expect.smallerThan)})`);

  if (type === "pdf") {
    let pages = pdfPageCount(buf);
    const sizes: string[] = [];
    const colours: ({ rgb: [number, number, number] | null; blank: boolean })[] = [];
    if (await has("pdftoppm")) {
      try {
        const info = await run("pdfinfo", ["-f", "1", "-l", "50", file], { timeout: 30_000 }).catch((e: Error & { stderr?: string }) => {
          // Round 11 (B8): a PDF that still asks for a password is not "damaged": say so.
          if (/password/i.test(`${e.message} ${e.stderr ?? ""}`)) {
            ok(!expect.unlocked, expect.unlocked ? "The PDF is still locked with a password" : "The PDF asks for a password to open");
            return { stdout: "" };
          }
          throw e;
        });
        const m = /Pages:\s+(\d+)/.exec(info.stdout);
        if (m) pages = Number(m[1]);
        for (const s of info.stdout.matchAll(/Page\s+\d+\s+size:\s+([\d.]+) x ([\d.]+) pts(?: \(([^)]+)\))?/g)) sizes.push(s[3] ? s[3] : `${Math.round(Number(s[1]))} x ${Math.round(Number(s[2]))} pt`);
        // Round 11 (Lucky B8): a rotate tool turns the pages; an unlock tool gives a file with no password.
        if (expect.rotated) {
          // Turned by a rotation flag, or drawn landscape (the test files are upright A4).
          const size1 = /Page\s+1\s+size:\s+([\d.]+) x ([\d.]+)/.exec(info.stdout);
          const turned = /Page\s+1\s+rot:\s+(90|180|270)\b/.test(info.stdout) || (size1 ? Number(size1[1]) > Number(size1[2]) : false);
          ok(turned, turned ? "The pages are turned (rotated)" : "The pages are not turned: the file looks the same way up as the original");
        }
        if (expect.unlocked) ok(!/Encrypted:\s+yes/.test(info.stdout), /Encrypted:\s+yes/.test(info.stdout) ? "The PDF is still locked with a password" : "The PDF opens without a password");
      } catch {
        /* pdfinfo missing or the file is damaged: the page count above stays */
      }
      const tmp = await mkdtemp(path.join(os.tmpdir(), "glv-pdf-"));
      try {
        const last = Math.min(pages || 20, 20);
        await run("pdftoppm", ["-r", "18", "-f", "1", "-l", String(last), file, path.join(tmp, "p")], { timeout: 60_000 });
        const ppms = (await readdir(tmp)).filter((f) => f.endsWith(".ppm")).sort();
        for (const f of ppms) colours.push(pageColour(readPpm(await readFile(path.join(tmp, f)))));
        await run("pdftoppm", ["-png", "-r", "30", "-f", "1", "-l", String(Math.min(last, 6)), file, path.join(previewDir, `${prefix}-page`)], { timeout: 60_000 });
        out.previews = (await readdir(previewDir)).filter((f) => f.startsWith(`${prefix}-page`) && f.endsWith(".png")).sort();
      } catch (e) {
        ok(false, `The PDF could not be opened to look at its pages: ${(e as Error).message.split("\n")[0]}`);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
    out.pages = pages;
    if (sizes.length) out.pageSizes = [...new Set(sizes)];
    // Round 8: the check says why that many pages were expected ("3 files of 2 pages each").
    const why = expect.pagesWhy ?? "one for each file uploaded";
    if (expect.pages !== undefined) ok(pages === expect.pages, pages === expect.pages ? `${pages} page${pages === 1 ? "" : "s"}, as expected (${why})` : `It has ${pages} page${pages === 1 ? "" : "s"}, but ${expect.pages} ${expect.pages === 1 ? "was" : "were"} expected (${why})`);
    else ok(pages > 0, pages > 0 ? `${pages} page(s)` : "The PDF has no pages");
    if (colours.length) {
      const blanks = colours.map((c, i) => (c.blank ? i + 1 : 0)).filter(Boolean);
      if (expect.noBlankPages !== false) ok(!blanks.length, blanks.length ? `Page ${blanks.join(", ")} ${blanks.length > 1 ? "are" : "is"} blank` : "No page is blank");
      if (expect.pageColours?.length) {
        const wrong: number[] = [];
        expect.pageColours.forEach((want, i) => {
          if (i >= colours.length) return;
          const got = colours[i]?.rgb;
          if (!got || !near(got, want)) wrong.push(i + 1);
        });
        const order = expect.coloursWhy ?? "the order the pictures were uploaded";
        ok(!wrong.length, wrong.length ? `The pages do not follow ${order} (page ${wrong.join(", ")} show${wrong.length > 1 ? "" : "s"} the wrong content)` : `The pages follow ${order}`);
      }
    }
  } else if (["png", "jpg", "gif", "webp"].includes(type)) {
    const size = imageSize(buf);
    if (size) ok(size.w > 1 && size.h > 1, `Picture ${size.w} x ${size.h} pixels`);
    // Round 11 (Lucky B8: "JPG and PNG: size right, not blank"): a picture of one flat colour packs into
    // almost nothing; a real picture of this size cannot. Only a near-certain case is called blank.
    if (size && looksBlank(type, buf.length, size.w * size.h)) ok(false, `The picture looks blank (one flat colour: ${kb(buf.length)} for ${size.w} x ${size.h} pixels)`);
    if (size && expect.width && expect.height) {
      const same = size.w === expect.width && size.h === expect.height;
      ok(same, same ? `The picture is ${size.w} x ${size.h}, the size asked for` : `The picture is ${size.w} x ${size.h}, but ${expect.width} x ${expect.height} was asked for`);
    }
  } else if (["zip", "docx", "xlsx", "pptx"].includes(type)) {
    try {
      const files = unzipSync(new Uint8Array(buf));
      const entries = Object.keys(files);
      ok(entries.length > 0, `The ${type.toUpperCase()} opens and holds ${entries.length} file(s)`);
      // Round 11 (Lucky B8): what is inside, not only that it opens.
      if (type === "zip") {
        const shown = entries.filter((e) => !e.endsWith("/")).slice(0, 8);
        if (shown.length) ok(true, `Inside: ${shown.join(", ")}${entries.length > 8 ? ` and ${entries.length - 8} more` : ""}`);
      }
      if (type === "docx") {
        const xml = Buffer.from(files["word/document.xml"] ?? new Uint8Array()).toString("utf8");
        const words = (xml.match(/<w:t[^>]*>[^<]+<\/w:t>/g) ?? []).length;
        const tables = (xml.match(/<w:tbl>/g) ?? []).length;
        ok(words > 0, words > 0 ? `The Word file has text${tables ? ` and ${tables} table${tables === 1 ? "" : "s"}` : ""}` : "The Word file opens but has no text in it");
      }
      if (type === "xlsx") {
        const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e));
        const cells = sheets.reduce((n, e) => n + (Buffer.from(files[e]).toString("utf8").match(/<c [^>]*>(?:<f>[^<]*<\/f>)?<v>/g) ?? []).length, 0);
        ok(cells > 0, cells > 0 ? `The spreadsheet has ${sheets.length} sheet${sheets.length === 1 ? "" : "s"} and ${cells} filled cell${cells === 1 ? "" : "s"}` : "The spreadsheet opens but every cell is empty");
      }
    } catch {
      ok(false, `The ${type.toUpperCase()} file is damaged and does not open`);
    }
  }
  // Round 11 (Lucky B8: "the download name and extension"): the name says what the file is.
  const ext = path.extname(out.name).slice(1).toLowerCase();
  const sameKind = (e: string) => e === type || (e === "jpeg" && type === "jpg") || (e === "jpg" && type === "jpeg");
  if (out.name && !/^(output|file opened in a new tab)$/.test(out.name) && type !== "html" && type !== "unknown") {
    if (!ext) ok(false, `The file's name ("${out.name}") has no extension, so the computer may not know how to open it`);
    else if (!sameKind(ext) && ["pdf", "png", "jpg", "jpeg", "webp", "gif", "zip", "docx", "xlsx", "pptx"].includes(ext)) ok(false, `The file is named .${ext} but it is a ${type.toUpperCase()} file`);
  }
  return out;
}

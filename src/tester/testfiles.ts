import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

/*
 * Test files the AI tester uploads, made here so nothing comes from outside: pictures with a known
 * colour and number (so the output can be checked page by page and in order), small PDFs, a Word
 * file, text and CSV, and files that are wrong on purpose (a text file named .png, an empty file).
 */

/** Distinct, easy-to-tell-apart colours: picture 1 is red, 2 green, 3 blue, 4 orange, 5 purple. */
export const TEST_COLOURS: [number, number, number][] = [
  [220, 40, 40],
  [30, 160, 70],
  [40, 80, 220],
  [240, 150, 20],
  [140, 50, 170],
];

/** A PNG picture: a solid colour with a white square in the middle (so it is never mistaken for a blank page). */
export function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const row = 1 + width * 3;
  const raw = Buffer.alloc(row * height);
  const sq = { x0: Math.floor(width * 0.4), x1: Math.floor(width * 0.6), y0: Math.floor(height * 0.08), y1: Math.floor(height * 0.18) };
  for (let y = 0; y < height; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x++) {
      const white = x >= sq.x0 && x < sq.x1 && y >= sq.y0 && y < sq.y1;
      const o = y * row + 1 + x * 3;
      raw[o] = white ? 255 : rgb[0];
      raw[o + 1] = white ? 255 : rgb[1];
      raw[o + 2] = white ? 255 : rgb[2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A small PDF with one coloured page per colour (for merge, split and compress tools). */
export function makePdf(colours: [number, number, number][], label = "GLV test"): Buffer {
  const objs: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs.
  let id = 4;
  const pageObjs: string[] = [];
  colours.forEach((c, i) => {
    const pageId = id++;
    const contentId = id++;
    pageIds.push(pageId);
    const [r, g, b] = c.map((v) => (v / 255).toFixed(3));
    const stream = `${r} ${g} ${b} rg 0 0 595 842 re f 1 1 1 rg 0 0 0 RG BT /F1 36 Tf 120 700 Td (${label} page ${i + 1}) Tj ET`;
    pageObjs.push(`${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`);
    pageObjs.push(`${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
  });
  objs.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] /Count ${pageIds.length} >>\nendobj\n`);
  objs.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  objs.push(...pageObjs);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  // Objects are numbered in order 1..n, so write them sorted by id.
  const sorted = objs.map((o) => ({ n: Number(o.slice(0, o.indexOf(" "))), o })).sort((a, b) => a.n - b.n);
  for (const { o } of sorted) {
    offsets.push(Buffer.byteLength(out));
    out += o;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${sorted.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${sorted.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A minimal Word document with one line of text. */
export function makeDocx(text: string): Buffer {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      "_rels/.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      "word/document.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${esc}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    }),
  );
}

export interface TestFile {
  path: string;
  name: string;
  /** What it is, for the report ("Picture 1: red, 800 x 1000 PNG"). */
  label: string;
  colour?: [number, number, number];
  bytes: number;
}

export interface FileSet {
  /** The files a real user would upload, in order. */
  good: TestFile[];
  /** A file of the wrong kind (to check the tool refuses it politely). */
  wrong: TestFile;
  /** Round 8: for PDF page tools (remove, extract, rotate pages): one PDF of 4 pages, red, green, blue, orange. */
  pages4?: TestFile;
  /** What the good files are: images, pdf, docx, text. */
  family: "image" | "pdf" | "docx" | "text" | "other";
  /** Round 11 (B9): the awkward files real users upload (password, damaged, empty, long, odd names...). */
  edge?: import("./edge-files.js").EdgeFile[];
  /** Round 11 (B10): the limits the tool's page states ("Up to 10 files · 50 MB"). */
  limits?: import("./tool-coverage.js").ToolLimits;
  /** Round 11 (B12): the promises the tool's page makes ("works in your browser", "no sign-up"). */
  claims?: import("./tool-coverage.js").Claim[];
  /** The format of the good files. */
  format: string;
}

/** What a file input takes, from its accept list ("image/*", ".jpg,.png", "application/pdf"). */
export function familyOf(accept: string, hint = ""): { family: FileSet["family"]; format: string } {
  const a = accept.toLowerCase();
  const h = hint.toLowerCase();
  const takes = (re: RegExp) => re.test(a);
  if (takes(/image|\.png|\.jpe?g|\.webp|\.gif|\.bmp|\.heic/) || (!a && /image|photo|jpg|png|picture/.test(h))) {
    const format = !a || takes(/image\/\*|image\/png|\.png/) ? "png" : "png";
    return { family: "image", format };
  }
  if (takes(/pdf/) || (!a && /pdf/.test(h))) return { family: "pdf", format: "pdf" };
  if (takes(/docx?|word|officedocument\.word/) || (!a && /word|docx/.test(h))) return { family: "docx", format: "docx" };
  if (takes(/text|csv|\.txt|\.csv/)) return { family: "text", format: takes(/csv/) ? "csv" : "txt" };
  return { family: a ? "other" : "image", format: a ? "txt" : "png" };
}

/** Writes the test files for one file input into `dir`. */
export async function makeFileSet(dir: string, accept: string, count = 3, hint = ""): Promise<FileSet> {
  const { family, format } = familyOf(accept, hint);
  const good: TestFile[] = [];
  const n = Math.max(1, Math.min(count, TEST_COLOURS.length));
  const save = async (name: string, data: Buffer, label: string, colour?: [number, number, number]) => {
    const p = path.join(dir, name);
    await writeFile(p, data);
    return { path: p, name, label, bytes: data.length, ...(colour ? { colour } : {}) };
  };
  const names = ["red", "green", "blue", "orange", "purple"];
  for (let i = 0; i < n; i++) {
    const c = TEST_COLOURS[i];
    if (family === "image") good.push(await save(`glv-test-${i + 1}-${names[i]}.png`, makePng(400 + i * 40, 500 + i * 30, c), `Picture ${i + 1}: ${names[i]}, PNG`, c));
    else if (family === "pdf") good.push(await save(`glv-test-${i + 1}.pdf`, makePdf([c, TEST_COLOURS[(i + 1) % 5]], `GLV test file ${i + 1}`), `PDF ${i + 1}: 2 pages (${names[i]} first)`, c));
    else if (family === "docx") good.push(await save(`glv-test-${i + 1}.docx`, makeDocx(`GLV test document ${i + 1}`), `Word file ${i + 1}`));
    else good.push(await save(`glv-test-${i + 1}.${format === "csv" ? "csv" : "txt"}`, Buffer.from(format === "csv" ? `name,amount\nGLV test ${i + 1},${i + 1}00\n` : `GLV test file ${i + 1}\n`), `Text file ${i + 1}`));
  }
  // The wrong file: text pretending to be the right kind (named like one), which a careful tool refuses.
  const wrongExt = family === "image" ? "png" : family === "pdf" ? "pdf" : family === "docx" ? "docx" : "exe";
  const wrong = await save(`glv-not-really-a-file.${wrongExt}`, Buffer.from("This is plain text, not a real file. GLV test.\n"), `A text file named .${wrongExt} (not a real ${wrongExt})`);
  const pages4 = family === "pdf" ? await save("glv-test-4-pages.pdf", makePdf(TEST_COLOURS.slice(0, 4), "GLV 4-page file"), "PDF of 4 pages: red, green, blue, orange", TEST_COLOURS[0]) : undefined;
  return { good, wrong, family, format, ...(pages4 ? { pages4 } : {}) };
}

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", txt: "text/plain", csv: "text/csv", zip: "application/zip" };

/**
 * Round 11: the files to hand a file picker. The test browser drops a file whose path is not plain
 * ASCII (a Hindi or Chinese name arrives as no file at all), which would blame the site for our own
 * miss. Such files go in as their bytes, under their real name, so the page gets exactly what a
 * person's browser sends.
 */
export async function pickerFiles(paths: string | string[]): Promise<string[] | { name: string; mimeType: string; buffer: Buffer }[]> {
  const list = Array.isArray(paths) ? paths : [paths];
  if (list.every((p) => /^[\x20-\x7e]*$/.test(p))) return list;
  return Promise.all(
    list.map(async (p) => ({ name: path.basename(p), mimeType: MIME[path.extname(p).slice(1).toLowerCase()] ?? "application/octet-stream", buffer: await readFile(p) })),
  );
}

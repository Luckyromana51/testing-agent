import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeDocx, makePdf, makePng, TEST_COLOURS, type FileSet, type TestFile } from "./testfiles.js";

/*
 * Round 11 (Lucky B9: "a test-file library"): the awkward files real users upload, made by the tool
 * itself (nothing downloaded). For each kind of tool:
 *  - PDF tools: a password-protected PDF, a damaged PDF, an empty (0-byte) file, a scanned PDF (a
 *    picture of a page, no text), a long PDF (150 pages), a file with a Hindi, Chinese and Spanish
 *    name, a very long name, and two different files with the same name.
 *  - Picture tools: JPG, WebP, a damaged PNG, an empty file, the names above.
 *  - Word tools: a damaged DOCX, an empty file, the names above.
 * HEIC pictures need libheif in the server image: they are left out (and the report says so) until then.
 */

/** A 2-page PDF locked with the password "glv-test" (made once with pypdf, RC4 128-bit). */
const LOCKED_PDF =
  "JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDRmNzljNjE5MjM+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMgovS2lkcyBbIDQgMCBSIDcgMCBSIF0KPj4KZW5k" +
  "b2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9NZWRpYUJveCBbIDAgMCA1OTUgODQyIF0KL1Jlc291cmNlcyA8PAovRm9u" +
  "dCA8PAovRjEgNSAwIFIKPj4KPj4KL0NvbnRlbnRzIDYgMCBSCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNh" +
  "Cj4+CmVuZG9iago2IDAgb2JqCjw8Ci9MZW5ndGggMTEyCj4+CnN0cmVhbQrHY6twC2F+Lb9Kbc0hLO1YpxGx3nsGIDuSJYzRdY302mJGKf17VyUy0EMoidBB24CixS7hPJqhshpQmoihO6Ehk9GjwLat1tXnkr2N" +
  "wndwKePDCY20A0p9/oRa0XlBo4AY+fn8KPy/jb7opWoS7psVCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PAovVHlwZSAvUGFnZQovTWVkaWFCb3ggWyAwIDAgNTk1IDg0MiBdCi9SZXNvdXJjZXMgPDwKL0Zv" +
  "bnQgPDwKL0YxIDUgMCBSCj4+Cj4+Ci9Db250ZW50cyA4IDAgUgovUGFyZW50IDIgMCBSCj4+CmVuZG9iago4IDAgb2JqCjw8Ci9MZW5ndGggMTEyCj4+CnN0cmVhbQoGonjljKt3+1hFAwBYUi/l8zi2dcCeBwHH" +
  "MoDtsQ9BuI6h3TbzPmE5DNKJu0gqzkgmNaGKlHbrzFB5pKi266kFQ/Rv7pxySoWVIzwdO9o/kUWvwVC56Hqbu9mjQ19iKPAdMLqcfOogfwO9naUibdUACmVuZHN0cmVhbQplbmRvYmoKOSAwIG9iago8PAovViAy" +
  "Ci9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8YzkzNGM5OTg0Y2M5ZGI3ZmVjZGUzZjIzYjI5YWJiYWQzYTFiMzYwZTQ1ZDlkM2QwYWYyYjFiODc5MTJjNjljNT4K" +
  "L1UgPDEzM2RjMzc3NzUwNzUyNGIxMWM0Y2QwM2IyNGIxNDU5MjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgMTAKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1" +
  "IDAwMDAwIG4gCjAwMDAwMDAwNTkgMDAwMDAgbiAKMDAwMDAwMDEyNCAwMDAwMCBuIAowMDAwMDAwMTczIDAwMDAwIG4gCjAwMDAwMDAzMDEgMDAwMDAgbiAKMDAwMDAwMDM3MSAwMDAwMCBuIAowMDAwMDAwNTM0" +
  "IDAwMDAwIG4gCjAwMDAwMDA2NjIgMDAwMDAgbiAKMDAwMDAwMDgyNSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDEwCi9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDwzMjY2MzczNjY2MzU2MTM4NjU2" +
  "MTMyNjMzOTMzMzAzMzYzNjQ2NDM0MzU2MTM1Mzg2NjYyMzU2MzM3NjEzMjY2PiA8MzI2NjM3MzY2NjM1NjEzODY1NjEzMjYzMzkzMzMwMzM2MzY0NjQzNDM1NjEzNTM4NjY2MjM1NjMzNzYxMzI2Nj4gXQovRW5j" +
  "cnlwdCA5IDAgUgo+PgpzdGFydHhyZWYKMTA0MAolJUVPRgo=";

const TEST_JPG =
  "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";

const TEST_WEBP =
  "UklGRjgGAABXRUJQVlA4ICwGAADQJgCdASpAAcgAPpFGn0ylo6KiIRn4iLASCWlu/HyZyAYNUJMTE2XXX7fQB/fN0TzrPoA6JT1IvQA6VH/EYJB/SesV4O+OkC+0f6HIp+RE6D04ajqpjQA8S3QI9XA/hJS/nyXT" +
  "j5Lpx8l04+S6cfJdOPkunHyXTj5Lpx8l04+S6cfJdOPkunHyXTj4jC3DVTqYUK/JJCRd0bmix5HzBoBafDfTm8iy8zs1ZcREUAAg4vRjmjOlIUjXuHOPTdXyhLfTTWsksgN6fO6PFENY/Z3VxB2z/iVbXfUPz0mo" +
  "jACnimpXldIUqTHwAeLmdWMWw8j/KHyBVfO1BSHOKsSeHhszs1BPmYv5+zmgPZQAbQD4x+zg/58l04+S6cfJdOPkunHyXTj5Lpx8l04+S6cfJdOPkunHyXTj5Lpx8l04+S1gAP793P/MvvH6QLQ/+X/kR/IjeIAA" +
  "AAAEF9Ogrus/izzhaafP5QLQqx0I4APSDqzyZL5fMzrLXeCbAQeJR5785ELt80eMrk2Np/eA76gJK5qmwKje70grg3CXDZDb4eilAU5k+aTLk3xPQrZlWZZh9OUYYljXCMkI+yve7L1YY+oa4x3Bzxr3Cvsmu/Sp" +
  "ShTxmVjYSEsNugVJDDIK0mCt6SAWmPi1kj7L4cNacn38JS0mS2cIOob8dkEJoaFEaun7MOOhg71WrYi5xpJ3p2P+c+s8oASG9yfe/Q5TKGh1YkHx29zoxpXz9ih4Ku0L26asZA/5SHwNtGvKeMMOIksrklviiCbp" +
  "TnV/T3H80ZIhZ++BFNglYQj7ol7X6Tp2WyPtdXsIX4+PHx0raniYYBx0EGwB8dk3dVX0LWWv/sLYvfKvcn6dpS7DrfU91APxSgGofRq5RwqLOgrRQiX1W4MWBr2o/75nsc/vlPdsd07Wua8yX8zqERnuoE/n+b+l" +
  "9swJ+z/BLmFX1C4vS7BB8MOLJbhIRNJIg7NeFhvUHYKwIJsPCjxQHZbvtZkkfW/iZDLJTwQerdEMLdXsn7Ztc2TF63ypMU/nwHrfaltn4dX+C9/wLxBh22b99pUuItoyfLjKoGeeHlUVJgHAvQMJQmp/WI8ZkYd9" +
  "2BPqfDsNQcYpgh3JS3ul36TLeDIVv1k9w8c1C/sW3mAeABd5NC3H9ipHUYdms69zm7UrDGJSqnqL3kZb4RGPedaEa9LAIZXbNWRetp2B1lQA94WAteHa0T7hRP2BEdABljs4cXJp/0auA5n+l+FFiHNl3dmt7zaV" +
  "ZDmCKQX9HAfQU3z8SUz9kSvfQOlP1/OzaO4wHRXdUyblu2QSw9Im1jTDh/Ugij7rrdbUyo6MGjZRNqEGRLBZ/8lrTHaT+VQ6OrZqca2i6PJ/6TxGE3r1KU8tOSD/hqmhE1AUqKbr4vJCwp6uPs3cd6Lmd10xzHd1" +
  "Ro855A7rogruxTDS41kjmMUPHWVvk8n1a6uwg3U/D3bHA5AQe1R1AMx4tHa422xIFwrTDWtNJD7Xo8VHBxm0Cp/+l8t7LVDD+1Bevhv5NBx2/gImfcyqtub7Cj8Uiu0DmObBBzRDD5SsOQpq9BErhR9aY6VvXhFB" +
  "fegr3zozzcnIAdaR2CEXwdu/C9iZ7ly0nmHe44PUHEv6TOkvtTyqgH2WvXCkl7rjYe/gW1cU9b48b1BwaCXlOAQxWkm9Fv36rxFxv8OWmpO+HoaHdzRmnkRRV9py9+naWBI3xJ326Ivetb5yUcSYHuSKPNRwSeSL" +
  "UxINJYH+Rs1l/iYdejjr0DOKXnOVbQNtQI9whqcNpdIVCiF8Fv9PnhmKw3M2GpNyud7PcJYm5zGn+r95OHKyFx3YgyOn8zTZHf3cFTq03Lpb86SHgbbOIcWBgo9f0u7iX7z8seewEMaWHxoJ7IlhErPhrH9EbXWi" +
  "rGVAMAnjvNTqZrKpmmq4fRjpJCWsXcME1FlnNpwqzbBiEFsXH9A79PHf3ZwTd3cmBd7bjx3FaMmjlpltSgU0+gvUPNLiv2tY96SSqtQHIlLwyRXmW+a3cb93bnLpBjJIdo8Jy5f72vhnaPC9SeWH9CewIRknwCqb" +
  "GmqFKZ5ZOThiEBcWwWlbUDyY41YivtlK/kxqjL0AAAAAAAAAAAAAAA==";

/** The password of LOCKED_PDF, for the report ("the tool should ask for it"). */
export const LOCKED_PASSWORD = "glv-test";

export type EdgeKind = "password" | "damaged" | "empty" | "scanned" | "long" | "unicode-name" | "long-name" | "same-name" | "jpg" | "webp" | "near-limit" | "over-limit" | "over-pages" | "many";

export interface EdgeFile {
  kind: EdgeKind;
  /** The file(s) to upload together (two for "same-name", several for "many"). */
  files: TestFile[];
  /** What a careful tool does with it, in a person's words. */
  expected: string;
  /** "result": the tool should give a good result. "refuse": a clear message, never a crash or a broken file. */
  want: "result" | "refuse" | "either";
}

/** A PDF whose only page is a picture of a page (no text layer), as a scanner makes. */
export function makeScannedPdf(): Buffer {
  const w = 240;
  const h = 320;
  const px = Buffer.alloc(w * h * 3, 0xf4);
  // Grey "lines of text" drawn as pixels: a picture of writing, not text.
  for (let y = 40; y < h - 40; y += 18) for (let x = 30; x < w - 30 - ((y * 7) % 60); x++) for (let t = 0; t < 6; t++) px.fill(0x55, ((y + t) * w + x) * 3, ((y + t) * w + x) * 3 + 3);
  const head = "%PDF-1.4\n";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
  ];
  const content = "q 595 0 0 842 0 0 cm /Im1 Do Q";
  const parts: Buffer[] = [Buffer.from(head, "latin1")];
  const offsets: number[] = [];
  let at = head.length;
  const push = (b: Buffer) => {
    parts.push(b);
    at += b.length;
  };
  objs.forEach((o, i) => {
    offsets.push(at);
    push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1"));
  });
  offsets.push(at);
  push(Buffer.from(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${px.length} >>\nstream\n`, "latin1"));
  push(px);
  push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  offsets.push(at);
  push(Buffer.from(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`, "latin1"));
  const xref = at;
  push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** A file that starts like the real thing and then breaks off (a download that stopped half way). */
export function damaged(good: Buffer): Buffer {
  const cut = good.subarray(0, Math.max(16, Math.floor(good.length * 0.45)));
  return Buffer.concat([cut, Buffer.from("\u0000\u0013GLV damaged file: the rest is missing\u0000", "latin1")]);
}

/** A name with Hindi, Chinese and Spanish letters and a space (a real name from a phone). */
export const UNICODE_NAME = "रिपोर्ट 测试 año GLV";

/**
 * The awkward files for one tool (its FileSet), written next to its good files. `limits` are the
 * tool's own limits read from its page (round 11 B10): a file near the size limit, and "many" files
 * at the count limit, are added when the page states them.
 */
export async function makeEdgeFiles(set: FileSet, dir: string, limits: { files?: number; mb?: number; pages?: number } = {}): Promise<EdgeFile[]> {
  const out: EdgeFile[] = [];
  const base = set.good[0];
  if (!base) return out;
  const ext = path.extname(base.name) || `.${set.format}`;
  const edgeDir = path.join(dir, "edge");
  await mkdir(edgeDir, { recursive: true });
  const save = async (name: string, data: Buffer, label: string, sub = ""): Promise<TestFile> => {
    const folder = sub ? path.join(edgeDir, sub) : edgeDir;
    await mkdir(folder, { recursive: true });
    const p = path.join(folder, name);
    await writeFile(p, data);
    return { path: p, name, label, bytes: data.length };
  };
  const copy = async (name: string, label: string, sub = ""): Promise<TestFile> => {
    const folder = sub ? path.join(edgeDir, sub) : edgeDir;
    await mkdir(folder, { recursive: true });
    const p = path.join(folder, name);
    await copyFile(base.path, p);
    return { path: p, name, label, bytes: base.bytes };
  };
  const goodBytes = set.family === "pdf" ? makePdf([TEST_COLOURS[0], TEST_COLOURS[1]], "GLV edge file") : set.family === "image" ? makePng(400, 500, TEST_COLOURS[2]) : set.family === "docx" ? makeDocx("GLV edge document") : Buffer.from("GLV edge file\n");

  out.push({ kind: "empty", files: [await save(`glv-empty${ext}`, Buffer.alloc(0), `An empty file (0 bytes) named ${ext}`)], expected: "A clear message that the file is empty, never a crash or a broken file.", want: "refuse" });
  out.push({ kind: "damaged", files: [await save(`glv-damaged${ext}`, damaged(goodBytes), `A damaged ${ext.slice(1).toUpperCase()} (cut off half way)`)], expected: "A clear message that the file is damaged, never a crash or a broken file.", want: "refuse" });
  if (set.family === "pdf") {
    out.push({ kind: "password", files: [await save("glv-password-protected.pdf", Buffer.from(LOCKED_PDF, "base64"), `A password-protected PDF (password "${LOCKED_PASSWORD}")`)], expected: "The tool asks for the password, or says plainly that locked PDFs are not supported. Never a crash or a broken file.", want: "either" });
    out.push({ kind: "scanned", files: [await save("glv-scanned-page.pdf", makeScannedPdf(), "A scanned PDF (a picture of a page, no text)")], expected: "The tool works on it like any PDF (a text tool may say it has no text).", want: "either" });
    const colours = Array.from({ length: 150 }, (_, i) => TEST_COLOURS[i % TEST_COLOURS.length]);
    out.push({ kind: "long", files: [await save("glv-long-150-pages.pdf", makePdf(colours, "GLV long file"), "A long PDF (150 pages)")], expected: "The tool handles a long PDF (or says its page limit), without freezing.", want: "either" });
  }
  if (set.family === "image") {
    out.push({ kind: "jpg", files: [await save("glv-test-photo.jpg", Buffer.from(TEST_JPG, "base64"), "A JPG photo (320 x 200)")], expected: "The tool takes a JPG like a PNG.", want: "result" });
    out.push({ kind: "webp", files: [await save("glv-test-picture.webp", Buffer.from(TEST_WEBP, "base64"), "A WebP picture (320 x 200)")], expected: "The tool takes a WebP picture, or says plainly it does not.", want: "either" });
  }
  out.push({ kind: "unicode-name", files: [await copy(`${UNICODE_NAME}${ext}`, `A good file with a Hindi, Chinese and Spanish name ("${UNICODE_NAME}${ext}")`)], expected: "The name does not matter: the tool works as with any file.", want: "result" });
  out.push({ kind: "long-name", files: [await copy(`GLV-${"very-long-file-name-".repeat(9)}end${ext}`, "A good file with a 190-character name")], expected: "The name does not matter: the tool works (the name may be shortened).", want: "result" });
  if (set.good.length > 1 || set.family === "pdf" || set.family === "image") {
    const a = await copy(`glv-same-name${ext}`, "A good file", "first");
    const second = set.good[1] ?? set.good[0];
    const folder = path.join(edgeDir, "second");
    await mkdir(folder, { recursive: true });
    const bp = path.join(folder, `glv-same-name${ext}`);
    await copyFile(second.path, bp);
    out.push({ kind: "same-name", files: [a, { path: bp, name: `glv-same-name${ext}`, label: "A different file with the same name", bytes: second.bytes }], expected: "Both files are kept (two files with one name are not merged into one or dropped).", want: "either" });
  }
  // Round 11 (B10): at the page's own limits.
  if (limits.mb && limits.mb <= 60 && set.family !== "docx") {
    const target = Math.floor(limits.mb * 1_000_000 * 0.9);
    const padded = Buffer.concat([goodBytes, Buffer.alloc(Math.max(0, target - goodBytes.length), 0x20)]);
    out.push({ kind: "near-limit", files: [await save(`glv-near-limit-${Math.round(target / 1_000_000)}mb${ext}`, padded, `A ${Math.round(target / 1_000_000)} MB file (just under the page's ${limits.mb} MB limit)`)], expected: `A file under the stated ${limits.mb} MB limit is accepted.`, want: "result" });
  }
  // One over the limit, where the file stays small enough to send (25 MB and under).
  if (limits.mb && limits.mb <= 25 && set.family !== "docx") {
    const over = Math.ceil((limits.mb + 1) * 1_000_000);
    const padded = Buffer.concat([goodBytes, Buffer.alloc(Math.max(0, over - goodBytes.length), 0x20)]);
    out.push({ kind: "over-limit", files: [await save(`glv-over-limit-${limits.mb + 1}mb${ext}`, padded, `A ${limits.mb + 1} MB file (1 MB over the page's ${limits.mb} MB limit)`)], expected: `A file over the stated ${limits.mb} MB limit gets a clear message, never a crash or a server error.`, want: "refuse" });
  }
  if (limits.pages && limits.pages <= 300 && set.family === "pdf") {
    const colours = Array.from({ length: limits.pages + 1 }, (_, i) => TEST_COLOURS[i % TEST_COLOURS.length]);
    out.push({ kind: "over-pages", files: [await save(`glv-over-pages-${limits.pages + 1}.pdf`, makePdf(colours, "GLV page limit"), `A PDF of ${limits.pages + 1} pages (one over the page's ${limits.pages}-page limit)`)], expected: `A PDF over the stated ${limits.pages}-page limit gets a clear message (or only ${limits.pages} pages are used).`, want: "either" });
  }
  if (limits.files && limits.files >= 2 && limits.files <= 30) {
    const many: TestFile[] = [];
    for (let i = 0; i < limits.files + 1; i++) many.push(await copy(`glv-many-${i + 1}${ext}`, `File ${i + 1}`, "many"));
    out.push({ kind: "many", files: many, expected: `The page says "up to ${limits.files} files": ${limits.files + 1} files get a clear message (or only ${limits.files} are taken).`, want: "refuse" });
  }
  return out;
}

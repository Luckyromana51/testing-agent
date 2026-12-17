import type { IncomingMessage, ServerResponse } from "node:http";
import { makePdf } from "../tester/testfiles.js";

/*
 * Round 8 (Lucky, December 2026): copies of the two file tools the AI tester could not finish on
 * imgtopdftools.com (they work by hand). Merge PDF reads each file before its button turns on
 * (about 1 to 3 seconds for 3 files), so a tester that presses too early sees a disabled button.
 * Remove pages has no button to press until a page is chosen: its hint says "Select at least one
 * page", and a page is chosen by clicking its picture or typing its number. Both answer with a
 * "Download" button for the new file. The work is done on our server, so the "server fails (500)"
 * and "slow server" tests have something to act on. /tools/broken-merge drops the last file's
 * pages: a planted bug that only a tester who opens the output can find.
 */

const PAGE = (title: string, body: string, script: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} | Known-bug PDF tools</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${title}: a PDF tool of the GLV known-bug test site.">
<style>
body{font-family:system-ui,sans-serif;max-width:760px;margin:0 auto;padding:16px;color:#111;background:#fff}
.drop{display:block;border:2px dashed #667;border-radius:12px;padding:28px;text-align:center;cursor:pointer}
.btn{display:inline-block;padding:12px 22px;border-radius:8px;border:0;background:#1d4ed8;color:#fff;font-size:16px;cursor:pointer;text-decoration:none}
.btn[disabled]{background:#9aa3b5;cursor:not-allowed}
.thumbs{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}
.thumb{border:2px solid #ccd;border-radius:6px;padding:6px;text-align:center;cursor:pointer;width:72px}
.thumb.selected{border-color:#b91c1c;background:#fde8e8}
.thumb canvas{display:block;width:60px;height:80px;background:#eef}
.hint{color:#92400e}
#list li{margin:4px 0}
</style></head><body><nav><a href="/">Home</a> · <a href="/tools/merge-pdf">Merge PDF</a> · <a href="/tools/remove-pages">Remove pages</a></nav>
<main><h1>${title}</h1>${body}</main><script>${script}</script></body></html>`;

const SAVE = `function save(r, name) {
  if (!r.ok) return r.text().then(function (t) { var why = ""; try { why = JSON.parse(t).error || ""; } catch (e) {} throw new Error(why || "Something went wrong on our server while making your file. Please try again."); });
  return r.blob().then(function (b) {
    var dl = document.getElementById("dl");
    dl.href = URL.createObjectURL(b);
    dl.setAttribute("download", name);
    document.getElementById("result").hidden = false;
  });
}`;

/*
 * Round 11 (B13): the good copies' drop zone takes the keyboard (Tab to it, Enter or Space opens the
 * picker), as a real accessible tool does. The broken copy keeps the pattern the keyboard-only task
 * found on the good copies at first: a hidden picker inside a label nobody can Tab to (planted bug).
 */
const KEYS = `document.querySelectorAll(".drop[tabindex]").forEach(function (d) { d.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); d.querySelector("input[type=file]").click(); } }); });`;
const DROP = (input: string, keys: boolean) =>
  `<label class="drop"${keys ? ' tabindex="0" role="button" aria-label="Select PDF files"' : ""}>Select PDF files or drop PDFs here<br><small>PDF · up to 25 MB each</small>${input}</label>`;

const MERGE = (endpoint: string) =>
  PAGE(
    endpoint.includes("broken") ? "Merge PDF files" : "Merge PDF",
    `<p>Add 2–10 PDFs, up to 200 pages combined. Processing happens on our server.</p>
<p><b>1 Choose your PDF</b> · <b>2 Set your options</b></p>
${DROP('<input id="files" type="file" accept="application/pdf" multiple hidden>', !endpoint.includes("broken"))}
<ul id="list"></ul>
<p id="status" role="status" aria-live="polite">Add at least 2 PDFs to merge.</p>
<button id="go" class="btn" disabled>Merge PDF</button>
<div id="result" hidden><p>Your merged PDF is ready.</p><a id="dl" class="btn" href="#">Download</a></div>`,
    `${SAVE}
${KEYS}
var input = document.getElementById("files"), list = document.getElementById("list"), go = document.getElementById("go"), msg = document.getElementById("status");
var files = [], busy = 0;
function update() {
  go.disabled = busy > 0 || files.length < 2;
  msg.textContent = busy > 0 ? "Reading " + busy + " file(s)…" : files.length < 2 ? "Add at least 2 PDFs to merge." : files.length + " files ready to merge.";
}
input.addEventListener("change", function () {
  Array.prototype.forEach.call(input.files, function (f, i) {
    var li = document.createElement("li");
    li.textContent = f.name + " — reading…";
    list.appendChild(li);
    files.push(f);
    busy++;
    setTimeout(function () { busy--; li.textContent = f.name + " — ready"; update(); }, 1200 + 600 * i);
  });
  input.value = "";
  update();
});
go.addEventListener("click", function () {
  go.disabled = true;
  msg.textContent = "Merging your files…";
  var fd = new FormData();
  files.forEach(function (f) { fd.append("files", f, f.name); });
  fetch("${endpoint}", { method: "POST", body: fd })
    .then(function (r) { return save(r, "merged.pdf"); })
    .then(function () { msg.textContent = "Done: your merged PDF is ready."; })
    .catch(function (e) { msg.textContent = e.message; msg.setAttribute("role", "alert"); go.disabled = false; });
});`,
  );

const REMOVE = PAGE(
  "Remove pages",
  `<p>Choose one file up to 25 MB. Your original stays unchanged.</p>
<p><b>1 Choose your PDF</b> · <b>2 Set your options</b></p>
${DROP('<input id="file" type="file" accept="application/pdf" hidden>', true)}
<div id="pages" class="thumbs"></div>
<p><label>Or type page numbers to remove <input id="nums" placeholder="e.g. 2, 4-5"></label></p>
<p id="hint" class="hint">Select at least one page</p>
<p id="kept"></p>
<button id="go" class="btn" disabled>Remove pages</button>
<p id="status" role="status" aria-live="polite"></p>
<div id="result" hidden><p>Your new PDF is ready.</p><a id="dl" class="btn" href="#">Download</a></div>`,
  `${SAVE}
${KEYS}
var input = document.getElementById("file"), box = document.getElementById("pages"), nums = document.getElementById("nums"), hint = document.getElementById("hint"), kept = document.getElementById("kept"), go = document.getElementById("go"), msg = document.getElementById("status");
var file = null, count = 0, picked = {};
function chosen() { return Object.keys(picked).filter(function (k) { return picked[k]; }).map(Number).sort(function (a, b) { return a - b; }); }
function update() {
  var n = chosen().length;
  go.disabled = !file || n < 1 || n >= count;
  hint.textContent = !file ? "Choose a PDF first" : n < 1 ? "Select at least one page" : n >= count ? "Keep at least one page" : "";
  kept.textContent = file ? (count - n) + " of " + count + " pages will be kept" : "";
  Array.prototype.forEach.call(box.children, function (t) { var on = !!picked[t.getAttribute("data-page")]; t.classList.toggle("selected", on); t.setAttribute("aria-pressed", String(on)); });
}
input.addEventListener("change", function () {
  file = input.files[0];
  if (!file) return;
  msg.textContent = "Reading " + file.name + "…";
  var reader = new FileReader();
  reader.onload = function () {
    count = (String(reader.result).match(/\\/Type \\/Page[^s]/g) || []).length;
    if (!count) { file = null; msg.textContent = "This file could not be read as a PDF. Please choose a PDF file."; msg.setAttribute("role", "alert"); update(); return; }
    setTimeout(function () {
      box.innerHTML = "";
      for (var i = 1; i <= count; i++) {
        var t = document.createElement("div");
        t.className = "thumb"; t.setAttribute("data-page", String(i)); t.setAttribute("role", "button"); t.setAttribute("tabindex", "0"); t.setAttribute("aria-label", "Page " + i);
        t.innerHTML = '<canvas width="60" height="80"></canvas><span>Page ' + i + '</span>';
        t.addEventListener("click", function (e) { var p = e.currentTarget.getAttribute("data-page"); picked[p] = !picked[p]; nums.value = chosen().join(", "); update(); });
        box.appendChild(t);
      }
      msg.textContent = file.name + ": " + count + " pages. Click the pages to remove.";
      update();
    }, 1500);
  };
  reader.readAsBinaryString(file);
});
nums.addEventListener("input", function () {
  picked = {};
  nums.value.split(",").forEach(function (part) {
    var m = part.trim().match(/^(\\d+)(?:-(\\d+))?$/);
    if (!m) return;
    for (var i = +m[1]; i <= +(m[2] || m[1]); i++) if (i >= 1 && i <= count) picked[i] = true;
  });
  update();
});
go.addEventListener("click", function () {
  go.disabled = true;
  msg.textContent = "Removing pages…";
  var fd = new FormData();
  fd.append("file", file, file.name);
  fd.append("pages", chosen().join(","));
  fetch("/api/tools/remove-pages", { method: "POST", body: fd })
    .then(function (r) { return save(r, "pages-removed.pdf"); })
    .then(function () { msg.textContent = "Done: your new PDF is ready."; })
    .catch(function (e) { msg.textContent = e.message; msg.setAttribute("role", "alert"); go.disabled = false; });
});`,
);

export const TOOL_PAGES: Record<string, string> = {
  "/tools/merge-pdf": MERGE("/api/tools/merge"),
  "/tools/remove-pages": REMOVE,
  "/tools/broken-merge": MERGE("/api/tools/broken-merge"),
};

/** The parts of a multipart form: files (by field name) and plain fields. */
function parts(body: Buffer, type: string): { name: string; filename?: string; data: Buffer }[] {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
  if (!boundary) return [];
  const sep = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  const out: { name: string; filename?: string; data: Buffer }[] = [];
  let at = body.indexOf(sep);
  while (at >= 0) {
    const next = body.indexOf(sep, at + sep.length);
    if (next < 0) break;
    const chunk = body.subarray(at + sep.length + 2, next - 2);
    const split = chunk.indexOf("\r\n\r\n");
    if (split > 0) {
      const head = chunk.subarray(0, split).toString("utf8");
      const name = /name="([^"]*)"/i.exec(head)?.[1] ?? "";
      const filename = /filename="([^"]*)"/i.exec(head)?.[1];
      out.push({ name, ...(filename !== undefined ? { filename } : {}), data: chunk.subarray(split + 4) });
    }
    at = next;
  }
  return out;
}

/** The page colours of one of our own test PDFs, in page order. */
function coloursOf(pdf: Buffer): [number, number, number][] {
  return [...pdf.toString("latin1").matchAll(/([\d.]+) ([\d.]+) ([\d.]+) rg 0 0 595 842 re f/g)].map((m) => [1, 2, 3].map((i) => Math.round(Number(m[i]) * 255)) as [number, number, number]);
}

/** Answers the tools' server calls. Returns false when the request is not one of them. */
export function toolApi(path: string, req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== "POST" || !/^\/api\/tools\/(merge|broken-merge|remove-pages)$/.test(path)) return false;
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (c: Buffer) => {
    size += c.length;
    if (size < 80_000_000) chunks.push(c);
  });
  req.on("end", () => {
    const got = parts(Buffer.concat(chunks), req.headers["content-type"] ?? "");
    const fail = (why: string, code = 422) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify({ error: why }));
    // Round 11 (B10): the page says "up to 25 MB each", and the server keeps to it.
    const big = got.find((p) => p.filename !== undefined && p.data.length > 25_000_000);
    if (size >= 80_000_000 || big) return fail(`${big?.filename ?? "A file"} is larger than 25 MB. Please choose a smaller file.`, 413);
    const pdfs = got.filter((p) => p.filename && p.data.subarray(0, 5).toString("latin1") === "%PDF-");
    let pages: [number, number, number][];
    if (path.endsWith("/remove-pages")) {
      if (pdfs.length !== 1) return fail("Choose one PDF.");
      const all = coloursOf(pdfs[0].data);
      const drop = new Set(
        String(got.find((p) => p.name === "pages")?.data ?? "")
          .split(",")
          .map(Number)
          .filter((n) => n >= 1),
      );
      pages = all.filter((_, i) => !drop.has(i + 1));
      if (!drop.size || !pages.length) return fail("Select at least one page, and keep at least one.");
    } else {
      if (pdfs.length < 2) return fail("Add at least 2 PDFs to merge.");
      // The planted bug: the broken copy leaves out the last file's pages.
      const used = path.endsWith("/broken-merge") ? pdfs.slice(0, -1) : pdfs;
      pages = used.flatMap((p) => coloursOf(p.data));
    }
    if (!pages.length) return fail("These PDFs could not be read.");
    res.writeHead(200, { "content-type": "application/pdf" }).end(makePdf(pages, "Known-bug tools"));
  });
  return true;
}

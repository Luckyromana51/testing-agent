import http from "node:http";
import type { AddressInfo } from "node:net";
import { inflateSync } from "node:zlib";
import { makePdf } from "../../src/tester/testfiles.js";

/**
 * A small image-to-PDF converter, like imgtopdftools.com: upload pictures, press "Convert to PDF",
 * download the PDF. The "good" site works; the "buggy" one puts the pages in the wrong order and
 * drops the last picture, crashes on a wrong file, and has a contact form that sends empty
 * enquiries. Every request is recorded, so a test can check the tester never sent a real enquiry.
 */
export interface ConverterSite {
  url: string;
  requests: { method: string; path: string }[];
  close(): Promise<void>;
}

/** The colour of the first pixel of one of our own PNGs (one IDAT, RGB, filter 0). */
function firstPixel(png: Buffer): [number, number, number] | null {
  // Round 11: a JPG photo is taken too (as a grey page), as the page promises.
  if (png[0] === 0xff && png[1] === 0xd8 && png.length > 100) return [128, 128, 128];
  if (png.subarray(1, 4).toString("latin1") !== "PNG") return null;
  let i = 8;
  const idat: Buffer[] = [];
  while (i < png.length) {
    const len = png.readUInt32BE(i);
    const type = png.toString("latin1", i + 4, i + 8);
    if (type === "IDAT") idat.push(png.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return [raw[1], raw[2], raw[3]];
}

/** A damaged picture is "not a picture", never a crash of the test server. */
function pixelOrNull(png: Buffer): [number, number, number] | null {
  try {
    return firstPixel(png);
  } catch {
    return null;
  }
}

const PAGE = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:sans-serif;max-width:800px;margin:0 auto;padding:16px}nav a{margin-right:12px}.btn{background:#0b5cff;color:#fff;border:0;padding:12px 20px;border-radius:6px;font-size:16px}.error{color:#b00}</style></head>
<body><header><nav><a href="/">Image to PDF</a><a href="/about">About</a><a href="/contact">Contact</a><a href="/privacy">Privacy</a></nav></header>${body}
<footer><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms</a> · <a href="mailto:hello@example.com">hello@example.com</a></footer>
</body></html>`;

export async function startConverterSite(kind: "good" | "buggy"): Promise<ConverterSite> {
  const buggy = kind === "buggy";
  const requests: { method: string; path: string }[] = [];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    requests.push({ method: req.method ?? "GET", path: u.pathname });
    const html = (code: number, title: string, body: string) => {
      res.writeHead(code, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE(title, body));
    };
    if (u.pathname === "/" && req.method === "GET") {
      return html(
        200,
        "Free JPG and PNG to PDF converter",
        `<h1>Convert JPG and PNG images to PDF</h1><p>Upload your pictures, we keep them in the order you choose. Free, no sign-up.</p>
<div class="drop">Drop images here or <label for="f">choose files</label><input id="f" type="file" accept="image/png,image/jpeg" multiple ${buggy ? 'style="display:none"' : 'style="position:absolute;width:1px;height:1px;opacity:0"'}></div>
<p id="count"></p><button class="btn" id="go">Convert to PDF</button><p id="msg" role="status"></p><a id="dl" style="display:none" download="converted.pdf">Download PDF</a>
<script>
var f = document.getElementById("f"), msg = document.getElementById("msg");
f.addEventListener("change", function () { document.getElementById("count").textContent = f.files.length + " file(s) ready"; });
document.getElementById("go").addEventListener("click", async function () {
  if (!f.files.length) { ${buggy ? "" : 'msg.className = "error"; msg.textContent = "Please choose at least one image."; return;'} }
  var fd = new FormData(); for (var i = 0; i < f.files.length; i++) fd.append("images", f.files[i]);
  msg.textContent = "Converting…";
  var r;
  try { r = await fetch("/convert", { method: "POST", body: fd }); }
  catch (e) { ${buggy ? "throw e;" : 'msg.className = "error"; msg.textContent = "Could not convert: check your internet connection and try again."; return;'} }
  if (!r.ok) { var t = await r.text(); ${buggy ? "throw new Error('convert failed ' + r.status);" : 'msg.className = "error"; msg.textContent = t; return;'} }
  var blob = await r.blob(); var a = document.getElementById("dl"); a.href = URL.createObjectURL(blob); a.style.display = "inline-block"; msg.textContent = "Done! Your PDF is ready.";
});
</script>`,
      );
    }
    if (u.pathname === "/convert" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = await new Request("http://x/convert", { method: "POST", headers: { "content-type": req.headers["content-type"] ?? "" }, body: Buffer.concat(chunks) }).formData();
      const colours: [number, number, number][] = [];
      for (const v of form.getAll("images")) {
        if (typeof v === "string") continue;
        const c = pixelOrNull(Buffer.from(await v.arrayBuffer()));
        if (!c) {
          res.writeHead(buggy ? 500 : 400, { "content-type": "text/plain" });
          return res.end(buggy ? "Internal Server Error" : "Only JPG and PNG images are supported.");
        }
        colours.push(c);
      }
      if (!colours.length) {
        res.writeHead(400, { "content-type": "text/plain" });
        return res.end("Please choose at least one image.");
      }
      const pages = buggy ? colours.slice(0, -1).reverse() : colours;
      res.writeHead(200, { "content-type": "application/pdf" });
      return res.end(makePdf(pages.length ? pages : colours));
    }
    if (u.pathname === "/contact") {
      if (req.method === "POST") return html(200, "Thanks", "<h1>Thank you! We will be in touch.</h1>");
      return html(
        200,
        "Contact us",
        `<h1>Contact us</h1><form method="post" action="/contact"><label>Name <input name="name" ${buggy ? "" : "required"}></label><label>Email <input type="email" name="email" ${buggy ? "" : "required"}></label><label>Message <textarea name="message" ${buggy ? "" : "required"}></textarea></label><button type="submit">Send message</button></form>`,
      );
    }
    if (u.pathname === "/about") return html(200, "About us", "<h1>About us</h1><p>We build free PDF tools. Rated 4.8 stars by our users: read our reviews.</p>");
    if (u.pathname === "/privacy" || u.pathname === "/terms") return html(200, "Policy", "<h1>Policy</h1><p>We delete files after one hour.</p>");
    return html(404, "Page not found", "<h1>Page not found</h1><a href='/'>Home</a>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, requests, close: () => new Promise((r) => server.close(() => r())) };
}

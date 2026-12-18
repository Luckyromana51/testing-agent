import type { ServerResponse } from "node:http";

/*
 * Round 12 (Lucky, 18 December 2026): the known-bug site's pages for the fixes from the two runs on
 * GLV's demo gallery. Planted: a search that puts typed tags into the page and shows a database
 * error, a 3D view that only a mouse can turn (and that breaks with WebGL off), a category filter
 * that does nothing, buttons hidden under a gallery bar when they get keyboard focus. Known-good: a
 * search that shows odd text safely, a 3D view with a keyboard way and a WebGL-off message, a
 * full-screen 3D showcase (canvases, an app box, a side rail: not pop-ups or bars), a page whose
 * console has only harmless browser notices, a noindex demo page (search advice is information
 * there), and one page opened with ?os=ios, ?os=android and ?os=web (one page, three views).
 */

const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The links the home page gives to these pages. */
export const GALLERY_LINKS = ["/search-bad", "/search-good", "/3d-mouse", "/3d-good", "/controls-dead", "/gallery-3d", "/gallery-sticky", "/console-notices", "/demo/watch-studio", "/apps?os=ios", "/apps?os=android", "/apps?os=web", "/seat-hold"];

const SEARCH_FORM = (to: string) =>
  `<main><h1>Search the gallery</h1><p>Find a demo by its name: shop, clinic, watch, school.</p><form role="search" action="${to}" method="get"><input type="search" name="q" aria-label="Search the gallery"><button>Search</button></form></main>`;

/** A 3D view drawn with WebGL. The good one has a keyboard way and a message when WebGL is off. */
const GL_PAGE = (good: boolean) => `<main><h1>Watch studio</h1><p>Drag to turn the watch, and use the wheel to zoom.</p>
<canvas id="v" width="600" height="400" style="max-width:100%;height:auto" ${good ? 'tabindex="0" aria-label="3D watch: use the arrow keys to turn it"' : ""}></canvas><p id="msg"></p></main>
<script>
  var c = document.getElementById("v"), a = 0, gl = c.getContext("webgl");
  ${good ? 'if (!gl) document.getElementById("msg").textContent = "Your browser does not support WebGL, so the 3D watch cannot show. Here is a photo instead.";' : ""}
  function draw() { ${good ? "if (!gl) return;" : ""} gl.clearColor((a % 360) / 360, 0.3, 1 - (a % 360) / 360, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
  draw();
  var down = false, lx = 0;
  c.addEventListener("mousedown", function (e) { down = true; lx = e.clientX; });
  addEventListener("mouseup", function () { down = false; });
  c.addEventListener("mousemove", function (e) { if (down) { a += e.clientX - lx; lx = e.clientX; draw(); } });
  c.addEventListener("wheel", function (e) { e.preventDefault(); a += 40; draw(); }, { passive: false });
  ${good ? 'c.addEventListener("keydown", function (e) { if (e.key.indexOf("Arrow") === 0) { e.preventDefault(); a += 30; draw(); } });' : ""}
</script>`;

/** Category filters (Games does nothing), a Save button and an AI assistant that answers. */
const CONTROLS = `<main><h1>Apps</h1><p>Our app demos, by category.</p>
<div class="filters"><button data-c="all" aria-pressed="true">All</button> <button data-c="web" aria-pressed="false">Web</button> <button data-c="ios" aria-pressed="false">iOS</button> <button>Games</button></div>
<ul id="cards"><li data-c="web">Shop app</li><li data-c="ios">Watch app</li><li data-c="web">Clinic app</li></ul>
<p><button id="save" aria-pressed="false">Save</button> <button id="ai">Ask AI assistant</button></p><div id="panel" hidden><textarea aria-label="Your question"></textarea><div id="log" role="status"></div></div></main>
<script>
  document.querySelectorAll(".filters button[data-c]").forEach(function (b) { b.onclick = function () {
    document.querySelectorAll("#cards li").forEach(function (li) { li.hidden = b.dataset.c !== "all" && li.dataset.c !== b.dataset.c; });
    document.querySelectorAll(".filters button[data-c]").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
  }; });
  var save = document.getElementById("save"), panel = document.getElementById("panel");
  save.onclick = function () { save.setAttribute("aria-pressed", String(save.getAttribute("aria-pressed") !== "true")); };
  document.getElementById("ai").onclick = function () { panel.hidden = !panel.hidden; };
  panel.querySelector("textarea").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); document.getElementById("log").textContent = "Assistant: I can help you find the right app demo for your business."; } });
</script>`;

const words = (n: number) => Array.from({ length: n }, (_, i) => ["gallery", "demo", "scene", "watch", "studio", "drag"][i % 6]).join(" ");

/** A full-screen 3D showcase as the demo gallery builds them: canvases, an app box, a side rail. */
const GALLERY_3D = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Live 3D watch</title><meta name="description" content="Live 3D watch: a full-screen showcase page of the GLV known-bug test site.">
<style>body{margin:0;font:16px system-ui} #cv,#gl{position:fixed;inset:0;width:100vw;height:100vh} #app{position:fixed;inset:0;overflow:auto}
#stage{position:fixed;inset:0;pointer-events:none} #rail{position:fixed;left:0;top:0;bottom:0;width:72px;background:#111}
#rail button{display:block;width:60px;height:40px;margin:6px} main{position:relative;padding:24px 24px 24px 90px;color:#fff;background:#223}</style></head>
<body><canvas id="cv"></canvas><canvas id="gl"></canvas><div id="stage"></div>
<div id="app"><main><h1>Live 3D watch</h1><p>Drag to turn it. ${words(40)}</p><p><button>Gold</button> <button>Steel</button></p><p><a href="/" style="color:#fff">Back to the gallery</a></p></main>
<section id="studio" style="padding-left:90px;background:#223;color:#fff"><p>${words(20)}</p></section></div>
<aside id="rail"><button>Front</button><button>Side</button><button>Back</button></aside></body></html>`;

/** The real case: a gallery bar that stays on screen hides buttons as they get keyboard focus. */
const GALLERY_STICKY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>All demos</title><meta name="description" content="All demos: a gallery page of the GLV known-bug test site.">
<style>body{margin:0;font:16px system-ui} header{position:sticky;top:0;height:80px;background:#123;color:#fff} footer{position:fixed;bottom:0;left:0;right:0;height:120px;background:#123;color:#fff} .row{height:60px} a{color:#fff}</style></head>
<body><header>All demos · Websites · Software · Mobile · <a href="/">Home</a></header><footer>Compare demos</footer><main><h1>All demos</h1>${Array.from({ length: 30 }, (_, i) => `<div class="row"><button>Open demo ${i + 1}</button></div>`).join("")}</main></body></html>`;

/** Harmless browser notices that a page's own error reporter copies to the console. */
const CONSOLE_NOTICES = `<main><h1>Haptic demo</h1><p>Tap the watch to feel it buzz on a phone.</p><div id="w" style="width:120px;height:60px;background:#ddd"></div></main>
<script>
  // The page's own error reporter copies window errors to the console, as many sites do.
  addEventListener("error", function (e) { if (e.message) console.error(e.message); });
  console.error("[Intervention] Blocked call to navigator.vibrate because user hasn't tapped on the frame or any embedded frame yet: https://www.chromestatus.com/feature/5644273861001216.");
  try { navigator.vibrate && navigator.vibrate(200); } catch (e) {}
  var n = 0, w = document.getElementById("w");
  new ResizeObserver(function () { if (n++ < 3) w.style.width = 120 + n * 10 + "px"; }).observe(w);
  console.error("[Deprecation] Listener added for a 'DOMNodeInserted' mutation event. Support for this event type has been removed, and this event will no longer be fired.");
</script>`;

/** The gallery's app list: one page, opened with three ?os= views. */
const APPS = `<main><h1>Mobile apps</h1><p>Pick a platform to see its demos: <a href="/apps?os=ios">iOS</a> · <a href="/apps?os=android">Android</a> · <a href="/apps?os=web">Web</a>.</p><ul><li>Shop app</li><li>Watch app</li><li>Clinic app</li></ul></main>`;

/** The pages, given the site's own head and menu. */
export function galleryPages(head: (title: string, extra?: string) => string, nav: string): Record<string, string> {
  const page = (title: string, body: string, extra = "") => `${head(title, extra)}<body>${nav}${body}</body></html>`;
  return {
    "/search-bad": page("Search the gallery", SEARCH_FORM("/results-bad")),
    "/search-good": page("Find a demo", SEARCH_FORM("/results-good")),
    "/3d-mouse": page("Watch studio", GL_PAGE(false)),
    "/3d-good": page("Watch studio (accessible)", GL_PAGE(true)),
    "/controls-dead": page("Apps by category", CONTROLS),
    "/gallery-3d": GALLERY_3D,
    "/gallery-sticky": GALLERY_STICKY,
    "/console-notices": page("Haptic demo", CONSOLE_NOTICES),
    // A demo page that asks search engines not to list it: no description, no share tags.
    "/demo/watch-studio": `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Demo</title></head><body>${nav}<main><h1>Watch studio demo</h1><p>A demo for clients. It is not meant to be found in search.</p></main></body></html>`,
    "/apps": page("Mobile apps", APPS),
    // The demo's cinema admin: a booking's seat hold counts down from 5:00 and starts again with each
    // new booking (each visit). A hold by design, not false urgency.
    "/seat-hold": page(
      "Cinema admin panel",
      `<main><h1>Screen 1 · 11:30</h1><p>Doors open · 30 sold · 37% booked</p><p>Booking RH-6871 · Seats E8, E9 held for <span id="hold">05:00</span></p><p><button>Manage screening</button></p></main><script>var s = 300; setInterval(function () { s--; document.getElementById("hold").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 1000);</script>`,
    ),
  };
}

/** The demo index the good search looks in. */
const INDEX = ["Search tips for the demo gallery", "Watch studio demo", "Shop app demo", "Clinic app demo", "School app demo"];

/**
 * The two search answers. The bad one puts the words into the page as HTML, and a quote breaks its
 * database query (a raw SQL error). The good one shows the words as text, at most 200 characters.
 */
export function galleryApi(path: string, query: URLSearchParams, res: ServerResponse, page: (title: string, body: string) => string): boolean {
  if (path !== "/results-bad" && path !== "/results-good") return false;
  const q = query.get("q") ?? "";
  const hits = INDEX.filter((t) => q.trim().length > 1 && t.toLowerCase().includes(q.trim().toLowerCase()));
  const list = hits.length ? `<ul>${hits.map((t) => `<li>${t}</li>`).join("")}</ul>` : "<p>No results found. Try another word.</p>";
  let body: string;
  if (path === "/results-bad") body = q.includes("'") ? "<p>Warning: mysqli_query(): You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near ''' at line 1</p>" : `<main><h1>Results for ${q}</h1>${list}</main>`;
  else body = `<main><h1>Results for "${esc(q.trim().slice(0, 200))}"</h1>${list}</main>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Search results", body));
  return true;
}

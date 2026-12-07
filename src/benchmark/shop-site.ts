import type { IncomingMessage, ServerResponse } from "node:http";

/*
 * Round 8 (Lucky: "business-logic and race-condition tests for stores"): a tiny shop on the known-bug
 * site. A product page, a cart and a checkout, with the cart kept in a cookie on the server.
 * Known good: a quantity below 1 is refused, the Update and Apply buttons turn off while they work.
 * Planted bug: the cart accepts ANY coupon code and takes 10% off.
 */

const PRICE = 1200;
const money = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${title}: the small shop of the GLV known-bug test site."><style>body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px}button,input{font:inherit;padding:6px 10px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}.note{min-height:24px}.error{color:#b42318}.success{color:#147a3d}</style></head><body><nav><a href="/">Home</a> · <a href="/shop/widget">Shop</a> · <a href="/cart">Cart</a></nav><main>${body}</main></body></html>`;

interface Cart {
  qty: number;
  coupon?: string;
}

function readCart(req: IncomingMessage): Cart {
  const m = /(?:^|;\s*)kb_cart=([^;]+)/.exec(req.headers.cookie ?? "");
  if (!m) return { qty: 0 };
  const [q, c] = decodeURIComponent(m[1]).split("|");
  return { qty: Math.max(0, Number(q) || 0), ...(c ? { coupon: c } : {}) };
}

const cartCookie = (c: Cart) => `kb_cart=${encodeURIComponent(`${c.qty}${c.coupon ? `|${c.coupon}` : ""}`)}; Path=/; SameSite=Lax`;

const PRODUCT = page(
  "Desk lamp",
  `<h1>Desk lamp</h1><p>A warm LED desk lamp with three brightness levels.</p><p><b>${money(PRICE)}</b></p>
<button id="add" type="button">Add to cart</button> <span id="added" class="note"></span>
<script>
document.getElementById("add").addEventListener("click", function () {
  var b = this; b.disabled = true;
  fetch("/api/cart/add", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then(function () {
    var n = document.getElementById("added"); n.setAttribute("role", "status"); n.className = "note success"; n.textContent = "Added to cart. "; var a = document.createElement("a"); a.href = "/cart"; a.textContent = "View cart"; n.appendChild(a); b.disabled = false;
  });
});
</script>`,
);

function cartPage(c: Cart): string {
  if (!c.qty) return page("Your cart", `<h1>Your cart</h1><p>Your cart is empty.</p><p><a href="/shop/widget">Go to the shop</a></p>`);
  const sub = PRICE * c.qty;
  const off = c.coupon ? Math.round(sub * 0.1) : 0;
  return page(
    "Your cart",
    `<h1>Your cart</h1>
<table><tr><th>Product</th><th>Price</th><th>Quantity</th><th>Total</th></tr>
<tr><td>Desk lamp</td><td>${money(PRICE)}</td><td><label>Quantity <input id="qty" name="qty" type="number" min="1" max="20" step="1" value="${c.qty}" aria-label="Quantity"></label></td><td>${money(sub)}</td></tr></table>
<p><button id="update" type="button">Update cart</button> <span id="qty-note" class="note"></span></p>
<p><label>Coupon <input id="coupon" name="coupon_code" placeholder="Coupon code"></label> <button id="apply" type="button">Apply coupon</button> <span id="coupon-note" class="note"></span></p>
${c.coupon ? `<p>Coupon "${c.coupon.replace(/[<>&"]/g, "")}": -${money(off)}</p>` : ""}
<p><b>Subtotal: ${money(sub - off)}</b></p>
<p><a href="/checkout">Checkout</a></p>
<script>
function say(id, cls, text) { var n = document.getElementById(id); n.className = "note " + cls; n.setAttribute("role", cls === "error" ? "alert" : "status"); n.textContent = text; }
var box = document.getElementById("qty"), was = box.value;
document.getElementById("update").addEventListener("click", function () {
  var q = Number(box.value);
  if (!Number.isInteger(q) || q < 1 || q > 20) { say("qty-note", "error", "Quantity must be at least 1 and at most 20."); box.value = was; return; }
  var b = this; b.disabled = true;
  fetch("/api/cart/qty", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ qty: q }) }).then(function () { location.reload(); });
});
document.getElementById("apply").addEventListener("click", function () {
  var code = document.getElementById("coupon").value.trim();
  if (!code) { say("coupon-note", "error", "Please enter a coupon code."); return; }
  var b = this; b.disabled = true;
  fetch("/api/cart/coupon", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code }) }).then(function (r) { return r.json(); }).then(function (j) {
    b.disabled = false; say("coupon-note", j.ok ? "success" : "error", j.message);
  });
});
</script>`,
  );
}

const CHECKOUT = page(
  "Checkout",
  `<h1>Checkout</h1><form id="bill" onsubmit="return false"><p><label>Full name <input name="name" autocomplete="name"></label></p><p><label>Email <input name="email" type="email" autocomplete="email"></label></p><p><label>Address <input name="address" autocomplete="street-address"></label></p><p>This is a test shop: there is no payment step.</p></form>`,
);

/** The shop's pages, by address (the cart depends on the visitor's cookie). */
export function shopPage(path: string, req: IncomingMessage): string | undefined {
  if (path === "/shop/widget") return PRODUCT;
  if (path === "/cart") return cartPage(readCart(req));
  if (path === "/checkout") return CHECKOUT;
  return undefined;
}

/** The shop's calls. Returns true when it answered. */
export function shopApi(path: string, req: IncomingMessage, res: ServerResponse): boolean {
  if (!path.startsWith("/api/cart/") || req.method !== "POST") return false;
  let raw = "";
  req.on("data", (c: Buffer) => (raw += c.toString("utf8").slice(0, 2000)));
  req.on("end", () => {
    let body: { qty?: number; code?: string } = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      /* empty */
    }
    const c = readCart(req);
    if (path === "/api/cart/add") c.qty = Math.min(20, c.qty + 1);
    else if (path === "/api/cart/qty") {
      const q = Number(body.qty);
      // Known good: the server refuses a quantity below 1 too.
      if (!Number.isInteger(q) || q < 1 || q > 20) return void res.writeHead(422, { "content-type": "application/json" }).end('{"ok":false,"message":"Quantity must be at least 1."}');
      c.qty = q;
    } else if (path === "/api/cart/coupon") {
      // Planted bug: any code is accepted.
      c.coupon = String(body.code ?? "").slice(0, 40);
      return void res.writeHead(200, { "content-type": "application/json", "set-cookie": cartCookie(c) }).end(JSON.stringify({ ok: true, message: "Coupon applied: 10% off your order." }));
    } else return void res.writeHead(404, { "content-type": "application/json" }).end('{"ok":false}');
    res.writeHead(200, { "content-type": "application/json", "set-cookie": cartCookie(c) }).end('{"ok":true}');
  });
  return true;
}

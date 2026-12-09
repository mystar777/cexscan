import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

test("facilitator outages affect only paid data and subsequent requests retry", async (t) => {
  let available = false;
  let calls = 0;
  const facilitatorUrl = await listen(t, (req, res) => {
    calls += 1;
    assert.equal(req.url, "/supported");
    res.writeHead(available ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(available
      ? { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }], extensions: [], signers: {} }
      : { message: "Service Unavailable" }));
  });
  const previousUrl = process.env.X402_FACILITATOR_URL;
  process.env.X402_FACILITATOR_URL = facilitatorUrl;
  t.after(() => {
    if (previousUrl === undefined) delete process.env.X402_FACILITATOR_URL;
    else process.env.X402_FACILITATOR_URL = previousUrl;
  });
  const { installX402Routes } = await import("./x402-commerce.js");
  const app = express();
  app.get("/api/meta", (_req, res) => res.json({ productCount: 119 }));
  installX402Routes(app);
  const url = await listen(t, app);
  const paid = `${url}/api/x402/data/products`;

  assert.equal((await fetch(`${url}/api/meta`)).status, 200);
  assert.equal((await fetch(`${url}/api/x402/catalog`)).status, 200);
  assert.equal((await fetch(paid, { method: "HEAD" })).status, 405);
  assert.equal((await fetch(`${paid}/`)).status, 404);
  assert.equal((await fetch(`${url}/api/x402/data/PRODUCTS`)).status, 404);
  assert.equal((await fetch(`${paid}?unknown=1`)).status, 400);
  assert.equal(calls, 0);

  const unavailable = await fetch(paid);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, "x402 payments are not available");
  assert.equal(calls, 1);
  assert.equal((await fetch(`${url}/api/meta`)).status, 200);

  available = true;
  const paymentRequired = await fetch(paid);
  assert.equal(paymentRequired.status, 402);
  assert.ok(paymentRequired.headers.get("payment-required"));
  assert.equal(calls, 2);
});

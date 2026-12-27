import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A search is running when the server restarts (as on a deploy). No real AI is used:
// a fake API that never answers keeps the search busy.
// Creates an account and returns its session cookie.
let n = 0;
async function signUp(base) {
  const res = await fetch(`${base}/api/signup`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "T", country: "IN", phone: "9000000001", email: `t${++n}@x.example`, password: "long enough", confirm: "long enough" }) });
  return res.headers.getSetCookie()[0].split(";")[0];
}

test("a restart mid-search keeps the search and lets the visitor continue", async () => {
  const fake = http.createServer(() => {}).listen(0);
  const dir = await mkdtemp(join(tmpdir(), "scoutly-restart-"));
  const PORT = 4900 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
  const env = { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}` };
  const boot = async () => {
    const p = spawn(process.execPath, ["server.js"], { env, stdio: "pipe" });
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); return p; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error("server did not start");
  };
  let t;
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: t, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) }).then((r) => r.json());
  try {
    let server = await boot();
    t = await signUp(base);
    await call("/api/company", { name: "C Co", website: "", description: "A company used for testing restarts.", offerings: "Things", senderName: "Cy" });
    const { search } = await call("/api/searches", { persona: "Gym owners with 1-3 locations", location: "Pune", count: 5 });
    assert.equal(search.status, "searching");
    await new Promise((r) => setTimeout(r, 300));
    const exited = new Promise((r) => server.on("exit", r));
    server.kill("SIGTERM");
    await exited;
    server = await boot();
    const after = (await call(`/api/searches/${search.id}`)).search;
    assert.equal(after.status, "stopped");
    assert.match(after.error, /restarted.*Press Continue/);
    // The 5 leads were counted once, and a restart does not count them again.
    assert.equal((await call("/api/state")).limits.leadsLeft, 5);
    const resumed = await call(`/api/searches/${search.id}/resume`, {});
    assert.equal(resumed.search.id, search.id);
    assert.equal((await call("/api/state")).limits.leadsLeft, 5);
    server.kill("SIGTERM");
    await new Promise((r) => server.on("exit", r));
    assert.equal(JSON.parse(await readFile(join(dir, "usage.json"), "utf8")).leads, 5);
  } finally {
    fake.close(); fake.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// The API key is wrong. The search must say so, give back its leads, and count them again on Continue.
test("a broken key gives the leads back and explains", async () => {
  const fake = http.createServer((req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
  }).listen(0);
  const dir = await mkdtemp(join(tmpdir(), "scoutly-auth-"));
  const PORT = 5100 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
  const server = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}` }, stdio: "pipe" });
  let t;
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: t, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) }).then((r) => r.json());
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    t = await signUp(base);
    await call("/api/company", { name: "E Co", website: "", description: "A company used for testing keys.", offerings: "Things", senderName: "Ed" });
    const { search } = await call("/api/searches", { persona: "Gym owners with 1-3 locations", location: "Pune", count: 5 });
    let s;
    for (let i = 0; i < 50; i++) { s = (await call(`/api/searches/${search.id}`)).search; if (s.status === "stopped") break; await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(s.status, "stopped");
    assert.match(s.error, /not set up correctly/);
    assert.equal((await call("/api/state")).limits.leadsLeft, 10);
    await call(`/api/searches/${search.id}/resume`, {});
    assert.equal((await call("/api/state")).limits.leadsLeft, 5);
  } finally {
    server.kill(); fake.close(); fake.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// The owner's spend limit is reached. The API answers 400; Scoutly must say so plainly and keep the search.
test("a reached spend limit pauses research with a clear message", async () => {
  const fake = http.createServer((req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC." } }));
  }).listen(0);
  const dir = await mkdtemp(join(tmpdir(), "scoutly-spend-"));
  const PORT = 5000 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
  const server = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}` }, stdio: "pipe" });
  let t;
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: t, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    t = await signUp(base);
    await call("/api/company", { name: "D Co", website: "", description: "A company used for testing limits.", offerings: "Things", senderName: "Di" });
    const { search } = await (await call("/api/searches", { persona: "Gym owners with 1-3 locations", location: "Pune", count: 5 })).json();
    let s;
    for (let i = 0; i < 50; i++) { s = (await (await call(`/api/searches/${search.id}`)).json()).search; if (s.status === "stopped") break; await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(s.status, "stopped");
    assert.match(s.error, /reached its spending limit/);
    const next = await call("/api/searches", { persona: "Gym owners with 1-3 locations", location: "Pune", count: 5 });
    assert.equal(next.status, 503);
    assert.match((await next.json()).error, /reached its spending limit/);
  } finally {
    server.kill(); fake.close(); fake.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

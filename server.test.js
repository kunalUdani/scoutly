import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Two accounts, A and B, both logged in. A has saved a company and a search that a restart interrupted.
const token = () => randomBytes(32).toString("base64url");
const hash = (t) => createHash("sha256").update(t).digest("hex");
const A = token(), B = token();
const PORT = 4300 + Math.floor(Math.random() * 600);
const base = `http://127.0.0.1:${PORT}`;
const UA = "aaaaaaaa-0000-4000-8000-000000000001", UB = "bbbbbbbb-0000-4000-8000-000000000002";
const SID = "11111111-2222-3333-4444-555555555555";
let dir, server;

const lead = (id, status, extra = {}) => ({ id, status, error: "", sent: {}, org: { name: `Org ${id}`, city: "Pune", country: "India", website: `https://${id}.example`, fit: "strong" }, ...extra });
const ready = { website: "https://r.example", person: { name: "Asha Rao", role: "Founder", source: "", linkedin: "", facebook: "" }, links: { linkedin: "", facebook: "" }, contact: { email: "hello@r.example", emailOwner: "organisation", whatsapp: "", whatsappBasis: "not found", phone: "" }, activity: "Opened a branch.", whyNow: "", sources: [], draft: { to: "hello@r.example", subject: "Hi", body: "Hello", phone: "", whatsapp: "Hi" } };

test.before(async () => {
  dir = await mkdtemp(join(tmpdir(), "scoutly-test-"));
  await mkdir(join(dir, "companies")); await mkdir(join(dir, "searches")); await mkdir(join(dir, "users"));
  for (const [id, email] of [[UA, "a@x.example"], [UB, "b@x.example"]]) await writeFile(join(dir, "users", `${id}.json`), JSON.stringify({ id, name: "T", email, password: "scrypt$AA$AA" }));
  const expires = Date.now() + 1e8;
  await writeFile(join(dir, "sessions.json"), JSON.stringify({ [hash(A)]: { user: UA, expires }, [hash(B)]: { user: UB, expires } }));
  await writeFile(join(dir, "companies", `${UA}.json`), JSON.stringify({ name: "A Co", website: "", description: "A private company for testing.", offerings: "Things", senderName: "Ann" }));
  await writeFile(join(dir, "searches", `${SID}.json`), JSON.stringify({
    id: SID, owner: UA, createdAt: new Date().toISOString(), persona: "Gym owners in Pune", location: "Pune", count: 5,
    company: { name: "A Co" }, status: "researching", error: "", listComplete: true, charged: 2, chargedDay: "2000-01-01",
    leads: [lead("r", "ready", ready), lead("q", "researching")],
  }));
  server = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "" }, stdio: "pipe" });
  for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error("server did not start");
});
test.after(async () => { server.kill(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const as = (t, path, body) => fetch(base + path, {
  method: body ? "POST" : "GET",
  headers: { cookie: `scoutly_session=${t}`, ...(body && { "content-type": "application/json", origin: base }) },
  body: body && JSON.stringify(body),
});

test("an account sees its own company and search, with finished leads kept after a restart", async () => {
  const st = await (await as(A, "/api/state")).json();
  assert.equal(st.company.name, "A Co");
  assert.deepEqual(st.searches.map((s) => s.id), [SID]);
  const { search } = await (await as(A, `/api/searches/${SID}`)).json();
  assert.equal(search.status, "stopped");
  assert.match(search.error, /Press Continue/);
  assert.deepEqual(search.leads.map((l) => l.status), ["ready", "queued"]);
  assert.equal(search.owner, undefined);
  assert.equal(search.leads[0].contact.email, "hello@r.example");
});

test("another account sees none of it", async () => {
  const st = await (await as(B, "/api/state")).json();
  assert.equal(st.company, null);
  assert.deepEqual(st.searches, []);
  assert.equal((await as(B, `/api/searches/${SID}`)).status, 404);
  assert.equal((await as(B, `/export/${SID}.csv`)).status, 404);
  for (const p of [`/api/searches/${SID}/stop`, `/api/searches/${SID}/resume`, `/api/searches/${SID}/leads/r/sent`, `/api/searches/${SID}/leads/q/retry`]) {
    assert.equal((await as(B, p, { channel: "email", sent: true })).status, 404, p);
  }
  assert.equal((await as(B, `/api/searches/${SID}/leads/r/draft`, { to: "x@evil.example", subject: "", body: "", phone: "", whatsapp: "" })).status, 404);
  // B saving a company does not touch A's.
  assert.equal((await as(B, "/api/company", { name: "B Co", website: "", description: "Another company for testing.", offerings: "Stuff", senderName: "Bo" })).status, 200);
  assert.equal((await (await as(A, "/api/state")).json()).company.name, "A Co");
  assert.equal((await (await as(B, "/api/state")).json()).company.name, "B Co");
});

test("without logging in there is no data, and the app sends you to log in", async () => {
  for (const p of ["/api/state", `/api/searches/${SID}`]) assert.equal((await fetch(base + p)).status, 401, p);
  for (const p of ["/app", `/export/${SID}.csv`]) {
    const res = await fetch(base + p, { redirect: "manual" });
    assert.equal(res.status, 302, p);
    assert.equal(res.headers.get("location"), "/login");
  }
  for (const p of ["/", "/signup", "/login"]) assert.equal((await fetch(base + p)).status, 200, p);
});

test("changes from another website are refused", async () => {
  const res = await fetch(`${base}/api/company`, { method: "POST", headers: { cookie: `scoutly_session=${A}`, "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
  assert.equal(res.status, 403);
});

test("a search may not ask for more than the per-search cap, and the choices fit what is left", async () => {
  const res = await as(A, "/api/searches", { persona: "Gym owners with 1-3 locations", location: "Pune", count: 15 });
  assert.equal(res.status, 400);
  assert.deepEqual((await (await as(A, "/api/state")).json()).counts, [5, 8]);
});

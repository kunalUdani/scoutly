import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needContacts, planUse } from "./plans.js";

const lead = (status) => ({ id: randomBytes(4).toString("hex"), status, error: "", sent: {}, org: { name: `Org ${Math.random()}`, website: "" } });
const search = (status, leads, extra = {}) => ({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), status, count: 5, listComplete: status !== "searching", leads: leads.map(lead), company: { name: "Co" }, persona: "Gym owners", location: "Pune", error: "", charged: 5, chargedDay: "2000-01-01", ...extra });
const free = { email: "f@x.example" }, pro = { email: "p@x.example", plan: "pro" };

test("counts found contacts, holds a running search, and leaves out failed ones", () => {
  assert.equal(planUse(free, []).left, 10);
  assert.equal(planUse(free, [search("done", ["ready", "ready", "error"])]).left, 8);
  assert.equal(planUse(free, [search("searching", [])]).left, 5);
  assert.equal(planUse(free, [search("stopped", [], { listComplete: false })]).left, 10);
});

test("Free is for the life of the account; Pro starts again each month", () => {
  const old = search("done", ["ready", "ready", "ready"], { createdAt: "2020-01-05T00:00:00.000Z" });
  assert.equal(planUse(free, [old]).left, 7);
  assert.equal(planUse(pro, [old]).left, 100);
  assert.throws(() => needContacts(planUse(free, [old]), 8), /7 contacts left on the Free plan/);
});

test("the server refuses an eleventh free contact, whichever way it is asked for", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scoutly-plans-"));
  const PORT = 5300 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
  const token = randomBytes(32).toString("base64url"), id = "aaaaaaaa-0000-4000-8000-000000000001";
  for (const d of ["users", "companies", "searches"]) await mkdir(join(dir, d));
  const put = (f, v) => writeFile(join(dir, f), JSON.stringify(v));
  await put(`users/${id}.json`, { id, name: "T", email: "a@x.example", password: "scrypt$AA$AA" });
  await put("sessions.json", { [createHash("sha256").update(token).digest("hex")]: { user: id, expires: Date.now() + 1e8 } });
  await put(`companies/${id}.json`, { name: "Co" });
  const full = search("done", [...Array(10).fill("ready"), "error"], { owner: id, count: 11 });
  const half = search("stopped", [], { owner: id, listComplete: false, charged: 0 });
  await put(`searches/${full.id}.json`, full); await put(`searches/${half.id}.json`, half);
  const boot = async (env = {}) => {
    const p = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "", ...env }, stdio: "pipe" });
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); return p; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error("server did not start");
  };
  const stop = async (p) => { const gone = new Promise((r) => p.on("exit", r)); p.kill("SIGTERM"); await gone; };
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: `scoutly_session=${token}`, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) });
  let server = await boot();
  try {
    const st = await (await call("/api/state")).json();
    assert.deepEqual([st.plan.name, st.plan.used, st.plan.left, st.counts], ["Free", 10, 0, []]);
    const res = await call("/api/searches", { persona: "Gym owners in Pune", location: "Pune", count: 1 });
    assert.equal(res.status, 402);
    assert.match((await res.json()).error, /used all 10 contacts/);
    assert.equal((await call(`/api/searches/${half.id}/resume`, {})).status, 402);
    assert.equal((await call(`/api/searches/${full.id}/leads/${full.leads[10].id}/retry`, {})).status, 402);
    assert.equal((await call(`/export/${full.id}.csv`)).status, 200);
    await stop(server);
    server = await boot({ SCOUTLY_PRO_EMAILS: "A@x.example" });
    const now = await (await call("/api/state")).json();
    assert.deepEqual([now.plan.name, now.plan.left], ["Pro", 90]);
  } finally {
    await stop(server);
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

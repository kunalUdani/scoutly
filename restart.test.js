import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A search is running when the server restarts (as on a deploy). No real AI is used:
// a fake API that never answers keeps the search busy.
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
  const t = randomBytes(32).toString("base64url");
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie: `scoutly=${t}`, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) }).then((r) => r.json());
  try {
    let server = await boot();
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
    await rm(dir, { recursive: true, force: true });
  }
});

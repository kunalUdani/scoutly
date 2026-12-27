import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 5200 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
const oldCookie = randomBytes(32).toString("base64url"), oldOwner = createHash("sha256").update(oldCookie).digest("hex");
let dir, server;
const boot = async () => {
  server = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "" }, stdio: "pipe" });
  for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error("server did not start");
};
const stop = async () => { const gone = new Promise((r) => server.on("exit", r)); server.kill("SIGTERM"); await gone; };
test.before(async () => {
  dir = await mkdtemp(join(tmpdir(), "scoutly-accounts-"));
  await mkdir(join(dir, "companies"));
  await writeFile(join(dir, "companies", `${oldOwner}.json`), JSON.stringify({ name: "Old Co" }));
  await boot();
});
test.after(async () => { await stop(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const post = (path, body, cookie = "") => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body) });
const session = (res) => res.headers.getSetCookie().find((c) => c.startsWith("scoutly_session="))?.split(";")[0];
const me = { name: "Asha", country: "IN", phone: "+91 90000 00001", email: "Asha@X.example", password: "correct horse", confirm: "correct horse" };

test("sign-up checks every field", async () => {
  for (const [change, field] of [[{ name: " " }, "name"], [{ country: "XX" }, "country"], [{ phone: "12345" }, "phone"], [{ email: "nope" }, "email"], [{ password: "short", confirm: "short" }, "password"], [{ confirm: "different" }, "confirm"]]) {
    const res = await post("/api/signup", { ...me, ...change });
    assert.equal(res.status, 400, field);
    assert.equal((await res.json()).field, field);
  }
});

test("sign up, stay logged in after a restart, log out, log in again", async () => {
  const res = await post("/api/signup", me);
  assert.equal(res.status, 200);
  assert.match(res.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
  const cookie = session(res);
  const file = await readFile(join(dir, "users", (await readdir(join(dir, "users")))[0]), "utf8");
  assert.ok(!file.includes(me.password));
  assert.deepEqual([JSON.parse(file).countryCode, JSON.parse(file).phone, JSON.parse(file).email], ["+91", "9000000001", "asha@x.example"]);
  assert.ok(!(await readFile(join(dir, "sessions.json"), "utf8")).includes(cookie.split("=")[1]));
  await stop(); await boot();
  const state = () => fetch(`${base}/api/state`, { headers: { cookie } });
  assert.equal((await (await state()).json()).user.name, "Asha");
  assert.equal((await post("/api/logout", {}, cookie)).status, 200);
  assert.equal((await state()).status, 401);
  assert.equal((await post("/api/login", { email: me.email, password: "wrong horse" })).status, 401);
  assert.equal((await post("/api/login", { email: "nobody@x.example", password: "wrong horse" })).status, 401);
  const again = await post("/api/login", { email: " ASHA@x.example ", password: me.password });
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: session(again) } })).status, 200);
});

test("one email makes one account, even on a double click", async () => {
  const twin = { ...me, email: "twin@x.example" };
  const codes = (await Promise.all([post("/api/signup", twin), post("/api/signup", twin)])).map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 409]);
});

test("what a browser saved before accounts moves into the account made there", async () => {
  const res = await post("/api/signup", { ...me, email: "old@x.example" }, `scoutly=${oldCookie}`);
  const st = await (await fetch(`${base}/api/state`, { headers: { cookie: session(res) } })).json();
  assert.equal(st.company.name, "Old Co");
  const next = await post("/api/signup", { ...me, email: "next@x.example" }, `scoutly=${oldCookie}`);
  assert.equal((await (await fetch(`${base}/api/state`, { headers: { cookie: session(next) } })).json()).company, null);
});

test("password guessing is slowed down", async () => {
  let last;
  for (let i = 0; i < 11; i++) last = await post("/api/login", { email: "twin@x.example", password: `guess ${i}` });
  assert.equal(last.status, 429);
});

test("another website cannot log someone in", async () => {
  const res = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify(me) });
  assert.equal(res.status, 403);
});

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The AI hands back 14 companies although only 10 were asked for. No real AI is used.
test("a free account is never shown more than 10 contacts, even if the AI returns more", async () => {
  const orgs = Array.from({ length: 14 }, (_, i) => ({ name: `Org ${i}`, city: "Pune", country: "India", website: `https://org${i}.example`, what_they_do: "", size: "", why_it_matches: "", fit: "strong", not_confirmed: "" }));
  const contact = { website: "", decision_maker_name: "A", decision_maker_role: "Owner", decision_maker_source_url: "", person_linkedin: "", person_facebook: "", company_linkedin: "", company_facebook: "", email: "", email_belongs_to: "not found", whatsapp_number: "", whatsapp_basis: "not found", phone: "", current_activity: "", activity_source_urls: [], why_now: "", email_subject: "Hi", email_body: "Hi", whatsapp_message: "Hi" };
  const fake = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const schema = JSON.stringify(JSON.parse(raw).output_config?.format?.schema ?? "");
    const text = schema.includes("organisations") ? JSON.stringify({ organisations: orgs }) : schema.includes("decision_maker_name") ? JSON.stringify(contact) : "notes";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    res.end();
  }).listen(0);
  const dir = await mkdtemp(join(tmpdir(), "scoutly-cap-"));
  const PORT = 5400 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${PORT}`;
  const server = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), SCOUTLY_DATA_DIR: dir, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}` }, stdio: "pipe" });
  let cookie = "";
  const call = (path, body) => fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie, ...(body && { "content-type": "application/json", origin: base }) }, body: body && JSON.stringify(body) });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${base}/healthz`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const res = await call("/api/signup", { name: "T", country: "IN", phone: "9000000001", email: "t@x.example", password: "long enough", confirm: "long enough" });
    cookie = res.headers.getSetCookie()[0].split(";")[0];
    await call("/api/company", { name: "Co", website: "", description: "A company used for testing limits.", offerings: "Things", senderName: "T" });
    const ask = (count) => call("/api/searches", { persona: "Gym owners in Pune", location: "Pune", count });
    for (const n of [11, 15, 25, 1000, 0, -1, 2.5]) assert.equal((await ask(n)).status, 400, String(n));
    const { search } = await (await ask(10)).json();
    let s;
    for (let i = 0; i < 80; i++) { s = (await (await call(`/api/searches/${search.id}`)).json()).search; if (s.status === "done") break; await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(s.status, "done");
    assert.equal(s.leads.length, 10);
    assert.ok(s.leads.every((l) => l.status === "ready"));
    const { plan } = await (await call("/api/state")).json();
    assert.deepEqual([plan.used, plan.left], [10, 0]);
    assert.equal((await ask(1)).status, 402);
  } finally {
    const gone = new Promise((r) => server.on("exit", r));
    server.kill("SIGTERM"); await gone;
    fake.close(); fake.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

import http from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as store from "./store.js";
import { findOrganisations, researchLead, friendlyError, StoppedError, newUsage, costOf, isSpendLimit, SPEND_LIMIT } from "./claude.js";
import { AccountError, SESSION_COOKIE, SESSION_SECONDS, adoptBrowserData, closeSession, logIn, openSession, signUp, userOf } from "./accounts.js";
import { PlanError, needContacts, planUse } from "./plans.js";
import { LIMITS, COUNTS, LimitError, limiter } from "./limits.js";

const PORT = Number(process.env.PORT) || 4310;
// On Render (or with HOST set) listen on every interface; on a laptop, only on this machine.
const HOST = process.env.HOST || (process.env.RENDER ? "0.0.0.0" : "127.0.0.1");
const PARALLEL = 4;
const { searches, saveSearch, companies } = store;
const limits = limiter(store.usage, store.saveUsage);

// After the spend limit is reached, new research waits a while instead of failing lead after lead.
let pausedUntil = 0;
const PAUSE_MS = 15 * 60_000;
function spendLimitHit(s) {
  pausedUntil = Date.now() + PAUSE_MS;
  s.status = "stopped";
  s.error = SPEND_LIMIT;
  running.get(s.id)?.control.abort();
}
const checkPaused = () => { if (Date.now() < pausedUntil) throw new UserError(SPEND_LIMIT, 503); };

class UserError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

// ---- Running a search ----

const running = new Map(); // search id -> { control, done }
const save = (s) => saveSearch(s).catch(() => {});
const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");
const siteOf = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };

async function research(s, lead, signal) {
  Object.assign(lead, { status: "researching", error: "" });
  const usage = newUsage();
  try {
    const d = await researchLead({ company: s.company, persona: s.persona, location: s.location, org: lead.org, signal, usage });
    Object.assign(lead, d, { status: "ready" });
  } catch (e) {
    if (e instanceof StoppedError) lead.status = "queued";
    else if (isSpendLimit(e)) {
      console.error(`Spend limit reached: ${e.message}`);
      lead.status = "queued"; // not a failed lead: Continue picks it up later
      spendLimitHit(s);
    } else {
      console.error(`Lead ${lead.id}:`, e);
      Object.assign(lead, { status: "error", error: friendlyError(e) });
    }
  }
  lead.cost = (lead.cost ?? 0) + costOf(usage);
  await save(s);
}

// Names this account already has for this company, so a repeat search brings new leads.
const knownNames = (s) => [...new Set([...searches.values()]
  .filter((x) => x.owner === s.owner && (x.id === s.id || norm(x.company.name) === norm(s.company.name)))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  .flatMap((x) => x.leads.map((l) => l.org.name)))].slice(0, 150);

async function runSearch(s, signal) {
  s.error = "";
  try {
    // A second pass tops up the list if the first finds too few.
    for (let pass = 0; pass < 2 && s.leads.length < s.count && !s.listComplete; pass++) {
      s.status = "searching";
      await save(s);
      const usage = newUsage();
      const orgs = await findOrganisations({
        company: s.company, persona: s.persona, location: s.location,
        count: s.count - s.leads.length, exclude: knownNames(s), signal, usage,
      }).finally(() => { s.findCost = (s.findCost ?? 0) + costOf(usage); });
      const names = new Set(knownNames(s).map(norm));
      const sites = new Set(s.leads.map((l) => siteOf(l.org.website)).filter(Boolean));
      for (const org of orgs) {
        const site = siteOf(org.website);
        if (!org.name.trim() || names.has(norm(org.name)) || (site && sites.has(site)) || s.leads.length >= s.count) continue;
        names.add(norm(org.name));
        if (site) sites.add(site);
        s.leads.push({ id: randomUUID(), org, status: "queued", error: "", sent: {} });
      }
    }
    s.listComplete = true;
    // Leads asked for but not found are given back to today's allowance.
    await limits.refund(s.owner, s.charged - s.leads.length, s.chargedDay);
    s.charged = s.leads.length;
    s.status = "researching";
    await save(s);
    const queue = s.leads.filter((l) => l.status === "queued");
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let l; !signal.aborted && (l = queue.shift()); ) await research(s, l, signal);
    }));
    s.status = signal.aborted ? "stopped" : "done";
  } catch (e) {
    s.status = "stopped";
    if (isSpendLimit(e)) spendLimitHit(s);
    if (!(e instanceof StoppedError)) {
      console.error(`Search ${s.id}:`, e);
      s.error = friendlyError(e);
      // A search that failed before its list was ready gives back the leads it never found,
      // so a broken search does not use up the day. Continue counts them again.
      if (!s.listComplete) {
        await limits.refund(s.owner, s.charged - s.leads.length, s.chargedDay);
        s.charged = s.leads.length;
      }
    }
  }
  const cost = (s.findCost ?? 0) + s.leads.reduce((a, l) => a + (l.cost ?? 0), 0);
  console.log(`Search ${s.id} ${s.status}: ${s.leads.filter((l) => l.status === "ready").length} ready of ${s.leads.length}, AI cost $${cost.toFixed(2)}`);
  await save(s);
}

function start(s, work = runSearch) {
  checkPaused();
  const all = [...running.keys()].map((id) => searches.get(id));
  if (all.some((x) => x?.owner === s.owner)) throw new UserError("One of your searches is still running. Wait for it to finish, or stop it first.", 409);
  if (running.size >= LIMITS.running) throw new UserError("Scoutly is busy with other searches. Please try again in a few minutes.", 503);
  const control = new AbortController();
  const entry = { control };
  running.set(s.id, entry);
  entry.done = work(s, control.signal).finally(() => running.delete(s.id));
}

// ---- Checking input ----

function field(body, key, label, { min = 0, max }) {
  const v = String(body?.[key] ?? "").trim();
  if (v.length < min) throw new UserError(min > 1 ? `${label}: please write at least ${min} characters.` : `${label} is required.`);
  if (v.length > max) throw new UserError(`${label} is too long (${max} characters at most).`);
  return v;
}

const readCompany = (b) => ({
  name: field(b, "name", "Company name", { min: 1, max: 120 }),
  website: field(b, "website", "Website", { max: 200 }),
  description: field(b, "description", "Company description", { min: 20, max: 2000 }),
  offerings: field(b, "offerings", "Products and services", { min: 5, max: 3000 }),
  senderName: field(b, "senderName", "Your name", { min: 1, max: 80 }),
});

function readDraft(b) {
  const out = {};
  for (const k of ["to", "subject", "body", "phone", "whatsapp"]) {
    if (typeof b?.[k] !== "string" || b[k].length > 10000) throw new UserError("That draft is not valid.");
    out[k] = b[k];
  }
  return out;
}

// ---- Export ----

function toCsv(s) {
  // A leading quote stops spreadsheets from running web text as a formula.
  const cell = (v) => { const t = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
  const rows = [["Organisation", "City", "Country", "Website", "Size", "Fit", "Why it matches", "Not confirmed", "Decision-maker", "Role", "LinkedIn (person)", "Facebook (person)", "LinkedIn (company)", "Facebook (company)", "Email", "Email belongs to", "WhatsApp", "WhatsApp basis", "Phone", "What they are doing now", "Sources", "Email subject", "Email message", "WhatsApp message", "Email sent on", "WhatsApp sent on"]];
  for (const l of s.leads) {
    const { org: o, person: p = {}, links: k = {}, contact: c = {}, draft: d = {} } = l;
    rows.push([o.name, o.city, o.country, l.website || o.website, o.size, o.fit, o.why_it_matches, o.not_confirmed, p.name, p.role, p.linkedin, p.facebook, k.linkedin, k.facebook, d.to ?? c.email, c.emailOwner, d.phone ?? c.whatsapp, c.whatsappBasis, c.phone, l.activity, (l.sources ?? []).join(" "), d.subject, d.body, d.whatsapp, l.sent.email, l.sent.whatsapp]);
  }
  return "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

// ---- API ----

const summary = (s) => ({
  id: s.id, createdAt: s.createdAt, persona: s.persona, location: s.location, status: s.status, company: s.company.name,
  total: s.leads.length, ready: s.leads.filter((l) => l.status === "ready").length,
});
// What the owner sees of a search: no owner, no costs.
const view = (s) => ({ ...s, owner: undefined, charged: undefined, chargedDay: undefined, findCost: undefined, leads: s.leads.map(leadView) });
const leadView = (l) => ({ ...l, cost: undefined });
const mine = (v) => // v is the account id
   [...searches.values()].filter((s) => s.owner === v);

async function readBody(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new UserError("Expected JSON.", 415);
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) if ((raw += chunk).length > 100_000) throw new UserError("Too large.", 413);
  try { return JSON.parse(raw || "{}"); } catch { throw new UserError("Bad JSON."); }
}

// How many contacts this account can ask for: the usual choices, plus exactly what is left.
function choices(left) {
  const max = Math.min(left, LIMITS.perSearch);
  return [...new Set([...COUNTS.filter((n) => n <= max), ...(max ? [max] : [])])].sort((a, b) => a - b);
}

async function api(req, path, user) {
  const v = user.id;
  const [, , a, id, b, leadId, c] = path.split("/");
  if (req.method === "GET") {
    if (path === "/api/state") {
      const plan = planUse(user, mine(v)), today = limits.leadsLeft(v);
      return {
        user: { name: user.name, email: user.email },
        company: companies.get(v) ?? null, plan, counts: choices(Math.min(plan.left, today)),
        limits: { leadsLeft: today, perSearch: LIMITS.perSearch },
        searches: mine(v).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).map(summary),
      };
    }
    const s = a === "searches" && id && !b && searches.get(id);
    if (s && s.owner === v) return { search: view(s) };
    throw new UserError("Not found.", 404);
  }
  if (req.method !== "POST") throw new UserError("Not found.", 404);
  const body = await readBody(req);

  if (path === "/api/company") {
    await store.saveCompany(v, readCompany(body));
    return { company: companies.get(v) };
  }
  if (path === "/api/searches") {
    const company = companies.get(v);
    if (!company) throw new UserError("Add your company details first.");
    const count = Number(body.count);
    if (!Number.isInteger(count) || count < 1 || count > LIMITS.perSearch) throw new UserError(`Choose how many contacts to find (${LIMITS.perSearch} at most).`);
    const s = {
      id: randomUUID(), owner: v, createdAt: new Date().toISOString(),
      persona: field(body, "persona", "Target persona", { min: 10, max: 1500 }),
      location: field(body, "location", "Location", { min: 2, max: 300 }),
      count, company: { ...company }, // a copy, so later company edits do not change old searches
      status: "searching", error: "", leads: [],
    };
    checkPaused();
    if (running.size >= LIMITS.running) throw new UserError("Scoutly is busy with other searches. Please try again in a few minutes.", 503);
    if (mine(v).some((x) => running.has(x.id) || x.status === "searching")) throw new UserError("One of your searches is still running. Wait for it to finish, or stop it first.", 409);
    needContacts(planUse(user, mine(v)), count);
    s.charged = count;
    searches.set(s.id, s); // holds the contacts on the plan before anything is awaited
    try { s.chargedDay = await limits.charge(v, count, { isSearch: true }); }
    catch (e) { searches.delete(s.id); throw e; }
    await saveSearch(s);
    start(s);
    return { search: view(s) };
  }

  const s = a === "searches" && searches.get(id);
  if (!s || s.owner !== v) throw new UserError("Not found.", 404);
  if (b === "stop" && !leadId) {
    running.get(s.id)?.control.abort();
    return { search: view(s) };
  }
  if (b === "resume" && !leadId) {
    if (s.status !== "stopped" || running.has(s.id)) throw new UserError("This search is not stopped.", 409);
    checkPaused();
    if (!s.listComplete) {
      const use = planUse(user, mine(v));
      if (!use.left) needContacts(use, 1);
      s.count = Math.min(s.count, s.leads.length + use.left);
    }
    // Leads already counted are not counted again; leads given back after a failure are.
    if (!s.listComplete && s.charged < s.count) {
      s.status = "searching"; // holds the contacts on the plan while this waits
      try { s.chargedDay = await limits.charge(v, s.count - s.charged); }
      catch (e) { s.status = "stopped"; throw e; }
      s.charged = s.count;
    }
    start(s);
    return { search: view(s) };
  }
  const lead = b === "leads" && s.leads.find((l) => l.id === leadId);
  if (!lead) throw new UserError("Not found.", 404);
  if (c === "retry") {
    if (lead.status !== "error") throw new UserError("Nothing to retry.", 409);
    if (running.has(s.id)) throw new UserError("Wait for this search to finish first.", 409);
    needContacts(planUse(user, mine(v)), 1);
    await limits.charge(v, 1); // a retry is a fresh piece of research
    start(s, (x, signal) => research(x, lead, signal));
  } else if (c === "draft" || c === "sent") {
    if (lead.status !== "ready") throw new UserError("This contact is not ready yet.", 409);
    if (c === "draft") lead.draft = readDraft(body);
    else {
      if (!["email", "whatsapp"].includes(body.channel)) throw new UserError("Not found.", 404);
      if (body.sent) lead.sent[body.channel] = new Date().toISOString();
      else delete lead.sent[body.channel];
    }
    await saveSearch(s);
  } else throw new UserError("Not found.", 404);
  return { lead: leadView(lead) };
}

// ---- Web server ----

const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"], "/signup": ["signup.html", "text/html; charset=utf-8"],
  "/pricing": ["pricing.html", "text/html; charset=utf-8"], "/login": ["login.html", "text/html; charset=utf-8"], "/app": ["app.html", "text/html; charset=utf-8"],
  "/auth.js": ["auth.js", "text/javascript; charset=utf-8"], "/landing.js": ["landing.js", "text/javascript; charset=utf-8"],
  "/countries.js": ["countries.js", "text/javascript; charset=utf-8"], "/site.css": ["site.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"], "/logo.svg": ["logo.svg", "image/svg+xml"], "/inter.woff2": ["inter.woff2", "font/woff2"],
};

await store.load();
if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set, so searches will fail.");

const server = http.createServer(async (req, res) => {
  const send = (status, type, body, extra = {}) => {
    res.writeHead(status, {
      "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'", ...extra,
    });
    res.end(body);
  };
  const json = (status, value) => send(status, "application/json; charset=utf-8", JSON.stringify(value));
  try {
    const path = req.url.split("?")[0];
    if (path === "/healthz") return send(200, "text/plain", "ok");
    const https = req.headers["x-forwarded-proto"] === "https";
    const cookie = (name, value, seconds) => `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${https ? "; Secure" : ""}`;
    const user = userOf(req);
    const redirect = (to) => send(302, "text/plain", "", { Location: to });
    // Changes must come from this site's own pages, never from another website.
    if (req.method !== "GET") {
      let ok = false;
      try { ok = new URL(req.headers.origin).host === req.headers.host; } catch {}
      if (!ok) throw new UserError("Forbidden.", 403);
    }
    if (req.method === "POST" && (path === "/api/signup" || path === "/api/login")) {
      const body = await readBody(req);
      const account = path === "/api/signup" ? await signUp(body) : await logIn(body);
      if (path === "/api/signup") await adoptBrowserData(req, account);
      await closeSession(req); // whoever was logged in here before
      const token = await openSession(account);
      const cookies = [cookie(SESSION_COOKIE, token, SESSION_SECONDS)];
      if (path === "/api/signup") cookies.push(cookie("scoutly", "", 0));
      res.setHeader("Set-Cookie", cookies);
      return json(200, { user: { name: account.name, email: account.email } });
    }
    if (req.method === "POST" && path === "/api/logout") {
      await closeSession(req);
      res.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
      return json(200, {});
    }
    if (path.startsWith("/api/") && !user) throw new UserError("Please log in.", 401);
    if (req.method === "GET" && !user && (path === "/app" || path.startsWith("/export/"))) return redirect("/login");
    if (req.method === "GET" && user && (path === "/login" || path === "/signup")) return redirect("/app");
    const csv = req.method === "GET" && path.match(/^\/export\/([\w-]+)\.csv$/);
    if (csv) {
      const s = searches.get(csv[1]);
      if (!s || s.owner !== user.id) throw new UserError("Not found.", 404);
      return send(200, "text/csv; charset=utf-8", toCsv(s), { "Content-Disposition": `attachment; filename="scoutly-contacts-${csv[1].slice(0, 8)}.csv"` });
    }
    if (path.startsWith("/api/")) return json(200, await api(req, path, user));
    const f = req.method === "GET" && STATIC[path];
    if (!f) throw new UserError("Not found.", 404);
    let file = await readFile(new URL(`./public/${f[0]}`, import.meta.url));
    // The public pages show "Open Scoutly" instead of the sign-up buttons to someone logged in.
    if ((path === "/" || path === "/pricing") && user) file = file.toString().replace('<html lang="en">', '<html lang="en" class="logged-in">');
    send(200, f[1], file);
  } catch (e) {
    const known = e instanceof UserError || e instanceof LimitError || e instanceof AccountError || e instanceof PlanError;
    if (!known) console.error(e);
    json(e.status ?? 500, { error: known ? e.message : "Something went wrong. Please try again.", field: known && e.field || undefined });
  }
}).listen(PORT, HOST, () => console.log(`Scoutly is running at http://localhost:${PORT}`));

// A restart (such as a new deploy) stops running searches cleanly. Finished leads are kept,
// and the owner can press Continue for the rest.
async function shutdown() {
  const ids = [...running.keys()];
  for (const { control } of running.values()) control.abort();
  await Promise.race([Promise.allSettled([...running.values()].map((r) => r.done)), new Promise((r) => setTimeout(r, 8000))]);
  for (const s of ids.map((id) => searches.get(id))) {
    s.status = "stopped";
    s.error = store.RESTARTED;
    for (const l of s.leads) if (l.status === "researching") l.status = "queued";
    save(s);
  }
  await store.flush();
  server.close();
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

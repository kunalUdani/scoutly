import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";

// All saved data, as JSON files:
//   users/<id>.json           each account, with its password as a salted hash
//   sessions.json             who is logged in, by a hash of the session cookie
//   companies/<user>.json     each account's company details
//   searches/<id>.json        each search, with the account that owns it
//   usage.json                today's lead counts, for the daily limits
// Data saved before accounts existed is owned by a hash of that browser's cookie instead.
const DATA = new URL(`${process.env.SCOUTLY_DATA_DIR ? `file://${process.env.SCOUTLY_DATA_DIR}` : new URL("./data", import.meta.url).href}/`);
const at = (p) => new URL(p, DATA);

export const users = new Map(); // id -> account
export const sessions = {}; // hash of cookie -> { user, expires }
export const companies = new Map(); // owner -> company
export const searches = new Map(); // id -> search
export const usage = { day: "", leads: 0, searches: 0, visitors: {} };
export const RESTARTED = "Scoutly restarted while this search was running. Your finished contacts are kept. Press Continue to finish the rest.";

const queues = new Map(); // one write at a time per file
function writeJson(path, value) {
  const json = JSON.stringify(value, null, 2);
  const next = (queues.get(path) ?? Promise.resolve()).then(async () => {
    await mkdir(new URL("./", at(path)), { recursive: true });
    await writeFile(at(`${path}.tmp`), json, { mode: 0o600 });
    await rename(at(`${path}.tmp`), at(path));
  });
  queues.set(path, next.catch((e) => console.error(`Could not save ${path}:`, e.message)));
  return next;
}
export const flush = () => Promise.allSettled([...queues.values()]);

async function readJson(path) {
  try { return JSON.parse(await readFile(at(path), "utf8")); }
  catch (e) {
    if (e.code !== "ENOENT") console.error(`Could not read ${path}:`, e.message);
    return null;
  }
}
const jsonFiles = async (dir) => (await readdir(at(dir)).catch(() => [])).filter((f) => f.endsWith(".json"));

export async function saveUser(u) {
  await writeJson(`users/${u.id}.json`, u);
  users.set(u.id, u);
}
export const saveSessions = () => writeJson("sessions.json", sessions);

export async function moveCompany(from, to) {
  await saveCompany(to, companies.get(from));
  companies.delete(from);
  await rm(at(`companies/${from}.json`), { force: true });
}
export async function saveCompany(visitor, c) {
  await writeJson(`companies/${visitor}.json`, c);
  companies.set(visitor, c);
}
export const saveSearch = (s) => writeJson(`searches/${s.id}.json`, s);
export const saveUsage = () => writeJson("usage.json", usage);

export async function load() {
  for (const f of await jsonFiles("./users/")) {
    const u = await readJson(`users/${f}`);
    if (u?.id) users.set(u.id, u);
  }
  Object.assign(sessions, await readJson("sessions.json"));
  for (const f of await jsonFiles("./companies/")) {
    const c = await readJson(`companies/${f}`);
    if (c) companies.set(f.slice(0, -5), c);
  }
  for (const f of await jsonFiles("./searches/")) {
    const s = await readJson(`searches/${f}`);
    if (!s?.owner) continue;
    // Work in flight when the server stopped goes back in the queue. Finished leads stay.
    if (s.status === "searching" || s.status === "researching") {
      s.status = "stopped";
      s.error = RESTARTED;
    }
    for (const l of s.leads) if (l.status === "researching") l.status = "queued";
    searches.set(s.id, s);
  }
  Object.assign(usage, await readJson("usage.json"));
}

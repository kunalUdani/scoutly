import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";

// All saved data, as JSON files:
//   companies/<visitor>.json  each visitor's company details
//   searches/<id>.json        each search, with the visitor that owns it
//   usage.json                today's lead counts, for the daily limits
// A visitor is a hash of the random cookie their browser holds, never the cookie itself.
const DATA = new URL(`${process.env.SCOUTLY_DATA_DIR ? `file://${process.env.SCOUTLY_DATA_DIR}` : new URL("./data", import.meta.url).href}/`);
const at = (p) => new URL(p, DATA);

export const companies = new Map(); // visitor -> company
export const searches = new Map(); // id -> search
export const usage = { day: "", leads: 0, searches: 0, visitors: {} };
export const RESTARTED = "Scoutly restarted while this search was running. Your finished leads are kept. Press Continue to finish the rest.";

const queues = new Map(); // one write at a time per file
function writeJson(path, value) {
  const json = JSON.stringify(value, null, 2);
  const next = (queues.get(path) ?? Promise.resolve()).then(async () => {
    await mkdir(new URL("./", at(path)), { recursive: true });
    await writeFile(at(`${path}.tmp`), json);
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

export async function saveCompany(visitor, c) {
  await writeJson(`companies/${visitor}.json`, c);
  companies.set(visitor, c);
}
export const saveSearch = (s) => writeJson(`searches/${s.id}.json`, s);
export const saveUsage = () => writeJson("usage.json", usage);

export async function load() {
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

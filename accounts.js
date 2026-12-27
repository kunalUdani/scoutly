import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import * as store from "./store.js";
import { DIAL } from "./public/countries.js";

// Accounts and log-ins. Passwords are stored only as salted scrypt hashes, and a session
// is stored only as a hash of its cookie, so the saved files cannot be used to log in.
const SESSION_DAYS = 30;
const DAY = 24 * 3600_000;
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const scryptAsync = promisify(scrypt);
const sha = (t) => createHash("sha256").update(t).digest("hex");

export class AccountError extends Error {
  constructor(message, status = 400, field = "") { super(message); this.status = status; this.field = field; }
}

// One at a time, because each hash needs 32 MB and the server is small.
let line = Promise.resolve();
function derive(password, salt) {
  const next = line.then(() => scryptAsync(password.normalize("NFKC"), salt, 32, SCRYPT));
  line = next.catch(() => {});
  return next;
}
async function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${(await derive(password, salt)).toString("base64url")}`;
}
async function matches(password, saved) {
  const [, salt, hash] = saved.split("$");
  return timingSafeEqual(await derive(password, Buffer.from(salt, "base64url")), Buffer.from(hash, "base64url"));
}
const DUMMY = `scrypt$${randomBytes(16).toString("base64url")}$${randomBytes(32).toString("base64url")}`;

// ---- Slowing down guessing and mass sign-ups ----

const tries = new Map(); // key -> times
function tooMany(key, max, ms) {
  const now = Date.now();
  if (tries.size > 5000) for (const [k, t] of tries) if (now - t.at(-1) > DAY) tries.delete(k);
  const recent = (tries.get(key) ?? []).filter((t) => now - t < ms);
  if (recent.length >= max) return true;
  recent.push(now);
  tries.set(key, recent);
  return false;
}

// ---- Sign up and log in ----

const cleanEmail = (e) => String(e ?? "").trim().toLowerCase();
const EMAIL_RE = /^[^\s@<>,;:"()]+@[^\s@<>,;:"()]+\.[^\s@<>,;:"().]{2,}$/;

function readSignUp(b) {
  const name = String(b?.name ?? "").trim();
  if (!name) throw new AccountError("Enter your name.", 400, "name");
  if (name.length > 80) throw new AccountError("Your name can be 80 characters at most.", 400, "name");
  const country = String(b?.country ?? "");
  if (!Object.hasOwn(DIAL, country)) throw new AccountError("Choose your country code.", 400, "country");
  const dial = String(DIAL[country]);
  const raw = String(b?.phone ?? "").trim();
  let phone = raw.replace(/\D/g, "");
  if (raw.startsWith("+") && phone.startsWith(dial)) phone = phone.slice(dial.length);
  phone = phone.replace(/^0+/, "");
  if (/[^\d\s()+.-]/.test(raw) || phone.length < 5 || dial.length + phone.length > 15 || (country === "IN" && phone.length !== 10)) {
    throw new AccountError(country === "IN" ? "Enter a 10-digit phone number." : "Enter a valid phone number, without the country code.", 400, "phone");
  }
  const email = cleanEmail(b?.email);
  if (email.length > 200 || !EMAIL_RE.test(email)) throw new AccountError("Enter a valid email address.", 400, "email");
  const password = b?.password;
  if (typeof password !== "string" || password.length < 8) throw new AccountError("Use at least 8 characters.", 400, "password");
  if (password.length > 200) throw new AccountError("Use 200 characters at most.", 400, "password");
  if (b.confirm !== password) throw new AccountError("The two passwords do not match.", 400, "confirm");
  return { name, country, countryCode: `+${dial}`, phone, email, password };
}

const byEmail = (email) => [...store.users.values()].find((u) => u.email === email);
const signingUp = new Set(); // so a double click cannot make two accounts

export async function signUp(body) {
  const { password, ...details } = readSignUp(body);
  const taken = () => new AccountError("An account with this email already exists. Log in instead.", 409, "email");
  if (byEmail(details.email) || signingUp.has(details.email)) throw taken();
  if (tooMany("sign-up", 60, 3600_000)) throw new AccountError("Too many people are signing up right now. Please try again in an hour.", 429);
  signingUp.add(details.email);
  try {
    const user = { id: randomUUID(), createdAt: new Date().toISOString(), ...details, password: await hashPassword(password) };
    await store.saveUser(user);
    return user;
  } finally { signingUp.delete(details.email); }
}

export async function logIn(body) {
  const email = cleanEmail(body?.email).slice(0, 200);
  const password = typeof body?.password === "string" ? body.password.slice(0, 201) : "";
  if (!email || !password) throw new AccountError("Enter your email and password.");
  if (tooMany(`log-in ${email}`, 10, 15 * 60_000)) throw new AccountError("Too many attempts. Please wait 15 minutes and try again.", 429);
  const user = byEmail(email);
  // An unknown email takes just as long, so it cannot be told apart from a wrong password.
  const ok = await matches(password, user?.password ?? DUMMY);
  if (!user || !ok) throw new AccountError("That email and password do not match. Check them and try again.", 401);
  tries.delete(`log-in ${email}`);
  return user;
}

// ---- Sessions ----

export const SESSION_COOKIE = "scoutly_session";
export const SESSION_SECONDS = SESSION_DAYS * 86400;
export const readCookie = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.cookie ?? "")?.[1];

export async function openSession(user) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  for (const [k, s] of Object.entries(store.sessions)) if (s.expires < now) delete store.sessions[k];
  store.sessions[sha(token)] = { user: user.id, expires: now + SESSION_DAYS * DAY };
  await store.saveSessions();
  return token;
}
export function userOf(req) {
  const token = readCookie(req, SESSION_COOKIE);
  const key = token && sha(token);
  const s = key && Object.hasOwn(store.sessions, key) && store.sessions[key];
  return s && s.expires > Date.now() ? store.users.get(s.user) ?? null : null;
}
export async function closeSession(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token && delete store.sessions[sha(token)]) await store.saveSessions();
}

// Before accounts, each browser had its own cookie. Signing up in that browser
// moves what it had saved into the new account.
export async function adoptBrowserData(req, user) {
  const token = readCookie(req, "scoutly");
  if (!token) return;
  const old = sha(token);
  const company = store.companies.get(old);
  if (company) await store.moveCompany(old, user.id);
  for (const s of store.searches.values()) {
    if (s.owner !== old) continue;
    s.owner = user.id;
    await store.saveSearch(s);
  }
  if (store.usage.visitors[old]) {
    store.usage.visitors[user.id] = store.usage.visitors[old];
    delete store.usage.visitors[old];
    await store.saveUsage();
  }
}

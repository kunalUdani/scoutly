import { DIAL } from "/countries.js";

const form = document.querySelector("form");
const signup = form.id === "signup";
const el = form.elements;

if (signup) {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const countries = Object.keys(DIAL).map((c) => [names.of(c), c]).sort((a, b) => a[0].localeCompare(b[0]));
  el.country.append(...countries.map(([name, c]) => new Option(`${name} (+${DIAL[c]})`, c, c === "IN", c === "IN")));
}

function show(name, message) {
  document.getElementById(`${name}-error`).textContent = message;
  if (name !== "form") el[name].setAttribute("aria-invalid", String(Boolean(message)));
}

function problems() {
  const out = {};
  if (signup && !el.name.value.trim()) out.name = "Enter your name.";
  if (signup && !el.phone.value.trim()) out.phone = "Enter your phone number.";
  if (!el.email.value.trim() || !el.email.checkValidity()) out.email = "Enter a valid email address.";
  if (!el.password.value) out.password = "Enter your password.";
  else if (signup && el.password.value.length < 8) out.password = "Use at least 8 characters.";
  if (signup && !out.password && el.confirm.value !== el.password.value) out.confirm = "The two passwords do not match.";
  return out;
}

const fields = [...form.querySelectorAll("input, select")].map((f) => f.name);
form.addEventListener("input", (ev) => { show(ev.target.name, ""); show("form", ""); if (ev.target.name === "password" && signup) show("confirm", ""); });
// Say so as soon as the second password is finished, not only on submit.
if (signup) el.confirm.addEventListener("change", () => { if (el.password.value && el.confirm.value !== el.password.value) show("confirm", "The two passwords do not match."); });

form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const bad = problems();
  for (const n of fields) show(n, bad[n] ?? "");
  show("form", "");
  const first = fields.find((n) => bad[n]);
  if (first) { el[first].focus(); return; }
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const res = await fetch(signup ? "/api/signup" : "/api/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const data = await res.json();
    if (res.ok) { location.replace(signup ? "/app#/company" : "/app"); return; }
    show(fields.includes(data.field) ? data.field : "form", data.error);
    if (fields.includes(data.field)) el[data.field].focus();
  } catch { show("form", "Could not reach Scoutly. Check your connection and try again."); }
  button.disabled = false;
});

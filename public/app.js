const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
let state = { user: null, company: null, searches: [], counts: [], plan: null, limits: { leadsLeft: 0, perSearch: 0 } };
let search = null, selected = null, timer = null, flushDraft = null;

// ---- Helpers ----

// Everything goes in as text, never as HTML, because it comes from web pages.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in el && k !== "list") el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== "" && x != null && x !== false));
  return el;
}
async function call(path, body) {
  let res;
  try {
    res = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch { throw new Error("Lost contact with Scoutly. Check your connection and try again."); }
  const data = await res.json();
  if (res.status === 401) { location.href = "/login"; return new Promise(() => {}); } // logged out: leave the page
  if (!res.ok) throw new Error(data.error);
  return data;
}
const isWeb = (u) => /^https?:\/\//i.test(u ?? "");
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const link = (url, text = host(url)) => (isWeb(url) ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text) : text);
const button = (text, onclick, cls = "") => h("button", { type: "button", className: `btn ${cls}`, onclick }, text);
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const digits = (s) => s.replace(/\D/g, "");
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").textContent = ""; }, 3500);
}
const copy = (text, what) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast("Could not copy. Select the text instead."));

// ---- Sidebar ----

const STATUS = { searching: "Finding companies", researching: "Researching", stopped: "Stopped", done: "" };
function drawNav() {
  const here = location.hash;
  $("#nav").replaceChildren(...(state.searches.length ? state.searches.map((s) => h("a", { href: `#/search/${s.id}`, className: here === `#/search/${s.id}` ? "on" : "" },
    h("b", {}, s.persona),
    h("span", {}, [s.location.length > 24 ? `${s.location.slice(0, 24)}…` : s.location, STATUS[s.status] || `${s.ready} contacts`, day(s.createdAt)].filter(Boolean).join(" · "))))
    : [h("p", { className: "soft small" }, "Your searches will appear here.")]));
  $("#company-link").className = here === "#/company" ? "on" : "";
  $("#company-link").replaceChildren(h("b", {}, state.company?.name ?? "Your company"), h("span", {}, state.company ? "Company details" : "Add your details"));
}
const upgrade = () => $("#upgrade").showModal(); // there is no payment yet, so this only says so
function drawAccount() {
  const p = state.plan;
  const used = Math.min(p.used, p.contacts);
  $("#usage").replaceChildren(
    h("b", {}, `${p.name} plan`),
    h("span", {}, `You have explored ${p.left ? `${used} of` : "all"} ${p.contacts} contacts${p.monthly ? " this month" : ""}.`),
    h("progress", { max: p.contacts, value: used, "aria-label": "Contacts used" }),
    ...(p.monthly ? [] : [button("Upgrade now", upgrade)]));
  $("#account").replaceChildren(h("div", {}, h("b", {}, state.user.name), h("span", { title: state.user.email }, state.user.email)),
    button("Log out", async () => { flushDraft?.(); await call("/api/logout", {}).catch(() => {}); location.href = "/"; }));
}
async function refresh() { state = await call("/api/state"); drawNav(); drawAccount(); }

// ---- Company and new search ----

function input(label, name, value, { hint, rows, ...props } = {}) {
  return h("label", {}, label, hint && h("small", {}, hint), h(rows ? "textarea" : "input", { name, value: value ?? "", ...(rows && { rows }), ...props }));
}
function form(fields, submitText, onSubmit) {
  const error = h("p", { className: "error", role: "alert" });
  const go = h("button", { className: "btn primary" }, submitText);
  return h("form", {
    onsubmit: async (ev) => {
      ev.preventDefault();
      error.textContent = "";
      go.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(ev.target))); }
      catch (e) { error.textContent = e.message; }
      go.disabled = false;
    },
  }, fields, error, h("div", {}, go));
}

function companyPage() {
  const c = state.company ?? {};
  main.replaceChildren(h("div", { className: "page" },
    h("h1", {}, state.company ? "Company details" : "First, tell Scoutly about your company"),
    h("p", {}, "Scoutly uses this to choose who to look for and to write your messages. It only claims what you write here."),
    form([
      h("div", { className: "two" },
        input("Company name", "name", c.name, { required: true, maxLength: 120 }),
        input("Website", "website", c.website, { maxLength: 200, placeholder: "https://" })),
      input("What does your company do?", "description", c.description, { rows: 4, required: true, minLength: 20, maxLength: 2000 }),
      input("Products and services", "offerings", c.offerings, { rows: 6, required: true, minLength: 5, maxLength: 3000, hint: "One per line. Real projects and results make the messages stronger." }),
      input("Your name", "senderName", c.senderName ?? state.user.name, { required: true, maxLength: 80, hint: "Used to sign the emails and WhatsApp messages." }),
    ], state.company ? "Save changes" : "Save and continue", async (v) => {
      const first = !state.company;
      await call("/api/company", v);
      await refresh();
      toast("Company details saved");
      if (first) location.hash = "#/new";
    })));
}

function newPage() {
  if (!state.company) { location.hash = "#/company"; return; }
  const { plan, counts } = state;
  if (!plan.left) {
    main.replaceChildren(h("div", { className: "page" },
      h("h1", {}, plan.monthly ? `You have used this month's ${plan.contacts} contacts` : `You have explored all ${plan.contacts} free contacts`),
      h("p", {}, plan.monthly ? "You get a new set on the 1st of next month. Everything you found is still here." : "Everything you found is still here, and you can keep editing, sending and downloading it. The Pro plan, with 100 contacts a month, is coming soon."),
      h("div", { className: "row gap" }, !plan.monthly && button("Upgrade now", upgrade, "primary"), h("a", { className: "btn", href: "/pricing" }, "See plans"))));
    return;
  }
  if (!counts.length) {
    main.replaceChildren(h("div", { className: "page" }, h("h1", {}, "That is all for today"),
      h("p", {}, `Scoutly has reached today's limit. You still have ${plan.left} contacts left on your plan, so please come back tomorrow.`)));
    return;
  }
  const count = h("select", { name: "count" }, counts.map((n) => h("option", { value: n, selected: n === counts[0] }, n === 1 ? "1 contact" : `${n} contacts`)));
  main.replaceChildren(h("div", { className: "page" },
    h("h1", {}, "Who do you want to reach?"),
    h("p", {}, `Selling for ${state.company.name}. `, h("a", { href: "#/company" }, "Change company details")),
    form([
      input("Target persona", "persona", "", { rows: 5, required: true, minLength: 10, maxLength: 1500, hint: "The role, the type and size of company, and anything they should need. Say who to leave out too.", placeholder: "Owners or directors of privately owned manufacturing companies with 50 to 500 staff that still run on spreadsheets. No government bodies." }),
      h("div", { className: "two" },
        input("Location", "location", "", { required: true, minLength: 2, maxLength: 300, hint: "Cities, states or countries", placeholder: "Ahmedabad, Surat, Vadodara" }),
        h("label", {}, "How many", count)),
    ], "Find contacts", async (v) => {
      const { search: s } = await call("/api/searches", v);
      await refresh();
      location.hash = `#/search/${s.id}`;
    }),
    h("p", { className: "small" }, "Research takes a few minutes and runs on its own, so you can close this page and come back."),
    h("p", { className: "small soft" }, "Your company details and searches are private to your account.")));
}

// ---- Search results ----

const isBusy = (s) => ["searching", "researching"].includes(s.status) || s.leads.some((l) => l.status === "researching");
const act = (fn) => async (ev) => {
  const b = ev.currentTarget;
  b.disabled = true;
  try { await fn(); } catch (e) { toast(e.message); }
  b.disabled = false;
};

async function searchPage(id) {
  const { search: s } = await call(`/api/searches/${id}`);
  search = s;
  selected = null;
  main.replaceChildren(h("div", { className: "search" },
    h("div", { className: "top", id: "top" }),
    h("div", { className: "split" }, h("div", { id: "leads" }), h("div", { id: "detail" }))));
  drawSearch();
  poll(id);
}
function poll(id) {
  clearTimeout(timer);
  if (!search || search.id !== id || !isBusy(search)) return;
  timer = setTimeout(async () => {
    try {
      const { search: s } = await call(`/api/searches/${id}`);
      if (search?.id !== id) return;
      const ended = isBusy(search) && !isBusy(s);
      search = s;
      drawSearch();
      if (ended) await refresh();
    } catch (e) { toast(e.message); }
    poll(id);
  }, 2000);
}

// Each part redraws only when its own content changes, so typing, focus and scroll are kept.
const drawn = new WeakMap();
function redraw(el, key, build) {
  if (drawn.get(el) === key) return;
  drawn.set(el, key);
  el.replaceChildren(...build().filter(Boolean));
}

function drawSearch() {
  const s = search;
  const finished = s.leads.filter((l) => ["ready", "error"].includes(l.status)).length;
  const ready = s.leads.filter((l) => l.status === "ready").length;
  const strong = s.leads.filter((l) => l.status === "ready" && l.org.fit === "strong").length;
  const line = s.status === "searching" ? `Finding companies that match${s.leads.length ? `, ${s.leads.length} so far` : ""}. This can take several minutes.`
    : s.status === "researching" ? `Researched ${finished} of ${s.leads.length}`
    : s.status === "stopped" ? `Stopped. ${ready} of ${s.leads.length || s.count} contacts ready.`
    : !s.leads.length ? "No matching companies found. Try a broader persona or location."
    : `${ready} contacts ready${strong ? `. Strong fit: ${strong}` : ""}${s.leads.length < s.count ? `. Only ${s.leads.length} good matches found out of ${s.count} asked for.` : ""}`;
  redraw($("#top"), JSON.stringify([s.status, line, s.error]), () => [
    h("div", { className: "row" },
      h("div", {}, h("h1", { title: s.persona }, s.persona), h("p", { className: "soft small" }, [s.location, `Selling for ${s.company.name}`, day(s.createdAt)].filter(Boolean).join(" · "))),
      h("div", { className: "row" },
        ["searching", "researching"].includes(s.status) && button("Stop", act(async () => { await call(`/api/searches/${s.id}/stop`, {}); toast("Stopping…"); })),
        s.status === "stopped" && button("Continue", act(async () => { search = (await call(`/api/searches/${s.id}/resume`, {})).search; drawSearch(); poll(s.id); refresh(); }), "primary"),
        ready > 0 && h("a", { className: "btn", href: `/export/${s.id}.csv` }, "Download for Excel"))),
    s.status === "searching" ? h("progress", {}) : s.status === "researching" && h("progress", { max: s.leads.length, value: finished }),
    h("p", { className: "small", role: "status" }, line),
    s.error && h("p", { className: "notice bad" }, s.error),
    s.note && h("p", { className: "notice" }, s.note),
  ]);

  if (!s.leads.some((l) => l.id === selected)) selected = (s.leads.find((l) => l.status === "ready") ?? s.leads[0])?.id ?? null;
  redraw($("#leads"), JSON.stringify([selected, s.leads.map((l) => [l.id, l.status, l.sent, l.person?.name])]), () => (s.leads.length ? s.leads.map(leadRow) : [h("p", { className: "empty" }, isBusy(s) ? "Companies will appear here as soon as they are found." : "No contacts yet.")]));
  const lead = s.leads.find((l) => l.id === selected);
  redraw($("#detail"), JSON.stringify([selected, lead?.status, lead?.error]), () => { flushDraft?.(); flushDraft = null; return lead ? leadDetail(lead) : []; });
}

function tags(l) {
  const t = (text, cls = "") => h("span", { className: `tag ${cls}` }, text);
  if (l.status === "queued") return [t("Waiting")];
  if (l.status === "researching") return [t("Researching", "busy")];
  if (l.status === "error") return [t("Failed", "bad")];
  return [
    l.org.fit === "strong" ? t("Strong fit", "good") : t("Possible fit"),
    !l.contact.email && !l.contact.whatsapp && !l.contact.phone && t("No contact found", "warn"),
    l.sent.email && t("Email sent", "good"), l.sent.whatsapp && t("WhatsApp sent", "good"),
  ].filter(Boolean);
}
function leadRow(l) {
  return h("button", {
    type: "button", className: `lead ${l.id === selected ? "on" : ""}`,
    onclick: () => { const top = $("#leads").scrollTop; selected = l.id; drawSearch(); $("#leads").scrollTop = top; $("#detail").scrollTop = 0; },
  }, h("b", {}, l.org.name), h("span", { className: "soft" }, l.person?.name ? [l.person.name, l.person.role].filter(Boolean).join(", ") : [l.org.city, l.org.country].filter(Boolean).join(", ")), h("div", {}, tags(l)));
}

function facts(rows) {
  return h("dl", { className: "facts" }, rows.filter(Boolean).flatMap(([k, ...v]) => [h("dt", {}, k), h("dd", {}, v)]));
}
const none = (text = "Not found") => h("span", { className: "soft" }, text);

function leadDetail(l) {
  const { org } = l;
  const head = [
    h("h1", {}, org.name),
    h("p", { className: "soft" }, [[org.city, org.country].filter(Boolean).join(", "), org.what_they_do].filter(Boolean).join(" · ")),
    h("p", {}, org.why_it_matches),
    org.not_confirmed && h("p", { className: "soft small" }, `Not confirmed: ${org.not_confirmed}`),
  ];
  if (l.status === "queued") return [...head, h("section", { className: "soft" }, "Waiting to be researched.")];
  if (l.status === "researching") return [...head, h("section", { className: "soft" }, "Finding the decision-maker, contact details and latest news…")];
  if (l.status === "error") {
    return [...head, h("section", {}, h("p", { className: "notice bad" }, l.error)),
      h("section", {}, button("Try again", act(async () => { Object.assign(l, (await call(`/api/searches/${search.id}/leads/${l.id}/retry`, {})).lead); drawSearch(); poll(search.id); }), "primary"))];
  }
  const { person: p, links: k, contact: c } = l;
  const find = (q) => link(`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`, "search LinkedIn");
  return [...head,
    h("section", {}, h("h2", {}, "Decision-maker"), facts([
      ["Name", p.name || none(), p.name && (p.source ? [" (", link(p.source, "source"), ")"] : h("span", { className: "tag warn" }, "No source, check first"))],
      ["Role", p.role || none()],
      ["LinkedIn", p.linkedin ? link(p.linkedin, "Open profile") : [none(), " · ", find([p.name || p.role, org.name].join(" "))]],
      ["Facebook", p.facebook ? link(p.facebook, "Open profile") : none()],
    ])),
    h("section", {}, h("h2", {}, "Contact details"), facts([
      ["Email", c.email || none(), c.email && h("span", { className: "soft" }, c.emailOwner === "decision-maker" ? " (their own address)" : " (general address)")],
      ["WhatsApp", c.whatsapp ? `+${c.whatsapp}` : none(), c.whatsapp && h("span", { className: "soft" }, c.whatsappBasis === "published as WhatsApp" ? " (listed as WhatsApp)" : " (mobile, WhatsApp not confirmed)")],
      ["Phone", c.phone ? `+${c.phone}` : none()],
      ["Website", isWeb(l.website) ? link(l.website) : none()],
      ["Company LinkedIn", k.linkedin ? link(k.linkedin, "Open page") : none()],
      ["Company Facebook", k.facebook ? link(k.facebook, "Open page") : none()],
      org.size && ["Size", org.size],
    ])),
    h("section", {}, h("h2", {}, "What they are doing now"), h("p", {}, l.activity), l.whyNow && h("p", {}, l.whyNow),
      l.sources.length ? h("p", { className: "soft small" }, "Sources: ", l.sources.flatMap((u, i) => [i ? ", " : "", link(u)])) : h("p", { className: "soft small" }, "No source links found.")),
    ...drafts(l)];
}

function drafts(l) {
  const sid = search.id;
  const d = { ...l.draft };
  let pending = null;
  const saveNow = () => {
    if (!pending) return;
    clearTimeout(pending);
    pending = null;
    l.draft = { ...d };
    const live = search?.leads.find((x) => x.id === l.id);
    if (live) live.draft = l.draft;
    call(`/api/searches/${sid}/leads/${l.id}/draft`, d).catch((e) => toast(`Not saved. ${e.message}`));
  };
  flushDraft = saveNow;
  const field = (label, key, rows, props = {}) => h("label", {}, label, h(rows ? "textarea" : "input", {
    value: d[key], ...(rows && { rows }), ...props,
    oninput: (ev) => { d[key] = ev.target.value; clearTimeout(pending); pending = setTimeout(saveNow, 600); },
  }));
  const open = (url) => { saveNow(); window.open(url, "_blank", "noopener"); };
  const q = encodeURIComponent;
  const sentButton = (channel, name) => {
    const b = button("", act(async () => {
      Object.assign(l, { sent: (await call(`/api/searches/${sid}/leads/${l.id}/sent`, { channel, sent: !l.sent[channel] })).lead.sent });
      const live = search?.leads.find((x) => x.id === l.id);
      if (live) live.sent = l.sent;
      label();
      drawSearch();
    }));
    const label = () => { b.textContent = l.sent[channel] ? `Sent ${day(l.sent[channel])} · Undo` : `Mark ${name} as sent`; };
    label();
    return b;
  };
  return [
    h("section", {}, h("h2", {}, "Email"), h("div", { className: "draft" },
      field("To", "to", 0, { type: "email", placeholder: "No email found. Add one if you have it." }),
      field("Subject", "subject"),
      field("Message", "body", 13),
      h("div", { className: "row" },
        button("Open in Gmail", () => open(`https://mail.google.com/mail/?view=cm&fs=1&to=${q(d.to.trim())}&su=${q(d.subject)}&body=${q(d.body)}`), "primary"),
        button("Open in my email app", () => { saveNow(); location.href = `mailto:${q(d.to.trim())}?subject=${q(d.subject)}&body=${q(d.body)}`; }),
        button("Copy email", () => copy(`${d.subject}\n\n${d.body}`, "Email")),
        sentButton("email", "email")))),
    h("section", {}, h("h2", {}, "WhatsApp"), h("div", { className: "draft" },
      field("Number, with country code", "phone", 0, { inputMode: "tel", placeholder: "No number found. Leave empty to pick a contact." }),
      field("Message", "whatsapp", 6),
      h("div", { className: "row" },
        button("Open in WhatsApp", () => {
          const n = digits(d.phone);
          if (n && (n.length < 10 || n.startsWith("0"))) return toast("Enter the number with its country code, for example 91 98765 43210.");
          open(`https://wa.me/${n}?text=${q(d.whatsapp)}`);
        }, "primary"),
        button("Copy message", () => copy(d.whatsapp, "Message")),
        sentButton("whatsapp", "WhatsApp")))),
  ];
}

// ---- Pages ----

async function route() {
  clearTimeout(timer);
  flushDraft?.();
  flushDraft = null;
  search = null;
  const [, page, id] = location.hash.split("/");
  try {
    await refresh();
    if (page === "company") companyPage();
    else if (page === "search" && id) await searchPage(id);
    else newPage();
  } catch (e) { main.replaceChildren(h("div", { className: "page" }, h("p", { className: "notice bad" }, e.message))); }
  window.scrollTo(0, 0);
}
addEventListener("hashchange", route);
addEventListener("pagehide", () => flushDraft?.());
route();

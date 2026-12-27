// Daily limits, enforced on the server. A lead is counted when a search asks for it,
// and given back if the search finds fewer companies than asked for.
const num = (name, fallback) => Number(process.env[name]) || fallback;
export const LIMITS = {
  perSearch: num("SCOUTLY_MAX_LEADS_PER_SEARCH", 10), // leads one search may ask for
  siteLeads: num("SCOUTLY_DAILY_LEADS", 15), // leads a day, all visitors together
  visitorLeads: num("SCOUTLY_DAILY_LEADS_PER_VISITOR", 10),
  siteSearches: num("SCOUTLY_DAILY_SEARCHES", 15), // a search that finds nothing still costs a little
  visitorSearches: num("SCOUTLY_DAILY_SEARCHES_PER_VISITOR", 4),
  running: num("SCOUTLY_MAX_RUNNING_SEARCHES", 3), // searches running at once, all visitors together
};
export const COUNTS = [5, 10, 15, 25].filter((n) => n <= LIMITS.perSearch);

export class LimitError extends Error { constructor(message) { super(message); this.status = 429; } }

// The day resets at midnight UTC (5:30 am in India).
export const today = () => new Date().toISOString().slice(0, 10);

export function limiter(usage, save) {
  const fresh = () => {
    if (usage.day !== today()) Object.assign(usage, { day: today(), leads: 0, searches: 0, visitors: {} });
    return usage;
  };
  const mine = (v) => (fresh().visitors[v] ??= { leads: 0, searches: 0 });
  const leadsLeft = (v) => Math.max(0, Math.min(LIMITS.siteLeads - fresh().leads, LIMITS.visitorLeads - mine(v).leads));

  function check(v, leads, isSearch) {
    const u = fresh(), me = mine(v);
    if (isSearch && u.searches >= LIMITS.siteSearches) throw new LimitError("Scoutly has run as many searches as it can for today. Please come back tomorrow.");
    if (isSearch && me.searches >= LIMITS.visitorSearches) throw new LimitError(`You have used your ${LIMITS.visitorSearches} searches for today. Please come back tomorrow.`);
    if (u.leads + leads > LIMITS.siteLeads) {
      const left = Math.max(0, LIMITS.siteLeads - u.leads);
      throw new LimitError(left ? `Scoutly can find only ${left} more contacts today, for everyone. Choose fewer contacts, or come back tomorrow.` : "Scoutly has found as many contacts as it can for today. Please come back tomorrow.");
    }
    if (me.leads + leads > LIMITS.visitorLeads) {
      const left = Math.max(0, LIMITS.visitorLeads - me.leads);
      throw new LimitError(left ? `You can find ${left} more contacts today. Choose fewer contacts, or come back tomorrow.` : `You have used your ${LIMITS.visitorLeads} contacts for today. Please come back tomorrow.`);
    }
  }
  return {
    leadsLeft,
    // Counts the leads, or throws a LimitError and counts nothing. Returns the day it counted on.
    async charge(v, leads, { isSearch = false } = {}) {
      check(v, leads, isSearch);
      const u = fresh(), me = mine(v);
      u.leads += leads; me.leads += leads;
      if (isSearch) { u.searches++; me.searches++; }
      await save();
      return u.day;
    },
    // Gives back leads that were counted but never researched, if it is still the same day.
    async refund(v, leads, day) {
      if (leads <= 0 || day !== fresh().day) return;
      const me = mine(v);
      usage.leads = Math.max(0, usage.leads - leads);
      me.leads = Math.max(0, me.leads - leads);
      await save();
    },
  };
}

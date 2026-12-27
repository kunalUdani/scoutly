// The plans. Free is a total for the life of the account; Pro starts again each calendar month (UTC).
// There is no payment code yet. Until there is, the owner can give an account Pro by listing its
// email in SCOUTLY_PRO_EMAILS, separated by commas.
export const PLANS = {
  free: { name: "Free", contacts: 10, monthly: false },
  pro: { name: "Pro", contacts: 100, monthly: true },
};
const PRO_EMAILS = new Set((process.env.SCOUTLY_PRO_EMAILS ?? "").toLowerCase().split(",").map((e) => e.trim()).filter(Boolean));
export const planOf = (user) => (user.plan === "pro" || PRO_EMAILS.has(user.email) ? PLANS.pro : PLANS.free);

export class PlanError extends Error { constructor(message) { super(message); this.status = 402; } }

// Worked out from the saved searches, so it can never drift from what the account really has.
// While companies are being found, all the contacts asked for are held. Failed ones are not counted.
const counted = (s) => (s.status === "searching" ? s.count : s.leads.length) - s.leads.filter((l) => l.status === "error").length;

export function planUse(user, searches) {
  const plan = planOf(user);
  const month = new Date().toISOString().slice(0, 7);
  const used = searches.filter((s) => !plan.monthly || s.createdAt.startsWith(month)).reduce((n, s) => n + counted(s), 0);
  return { ...plan, used, left: Math.max(0, plan.contacts - used) };
}

export function needContacts(use, wanted) {
  if (wanted <= use.left) return;
  if (use.left) throw new PlanError(`You have ${use.left} ${use.left === 1 ? "contact" : "contacts"} left on the ${use.name} plan. Choose ${use.left} or fewer.`);
  throw new PlanError(use.monthly ? `You have used your ${use.contacts} contacts for this month.` : `You have used all ${use.contacts} contacts on the Free plan. Everything you found is still here.`);
}

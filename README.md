# Scoutly

Scoutly finds organisations that match a target persona, researches the decision-maker and their published contact details, and drafts an email and a WhatsApp message. Approving a draft opens it in the user's own Gmail, email app or WhatsApp. Scoutly never sends anything itself.

Research runs on the Claude API (Claude Sonnet 5.6) with web search and web fetch. Contact details are kept only if they appear on a page the research really opened.

## Run it on your computer

Needs Node.js 22.9 or later.

```sh
npm ci
cp .env.example .env   # then add your own ANTHROPIC_API_KEY to .env
npm start              # http://localhost:4310
npm test
```

## Plans

| Plan | Contacts | Price |
|---|---|---|
| Free | 10 in total for the account | $0 |
| Pro (coming soon) | 100 each calendar month | $10 a month |

The numbers are in `plans.js`, and the page is `public/pricing.html`. There is no payment code yet. To give an account Pro by hand, sign up first, then add its email to `SCOUTLY_PRO_EMAILS` (separate several with commas) and restart. Contacts whose research fails are not counted.

## Limits

These protect the AI bill and apply on top of the plans.

All limits are enforced on the server and reset at midnight UTC. Defaults, each changeable with an environment variable:

| Limit | Default | Variable |
|---|---|---|
| Leads per search | 10 | `SCOUTLY_MAX_LEADS_PER_SEARCH` |
| Leads per day, whole site | 15 | `SCOUTLY_DAILY_LEADS` |
| Leads per day, per account | 10 | `SCOUTLY_DAILY_LEADS_PER_VISITOR` |
| Searches per day, whole site | 15 | `SCOUTLY_DAILY_SEARCHES` |
| Searches per day, per account | 4 | `SCOUTLY_DAILY_SEARCHES_PER_VISITOR` |
| Searches running at once | 3 | `SCOUTLY_MAX_RUNNING_SEARCHES` |

## Accounts and data

People sign up at `/signup` with a name, phone number, email and password, and log in at `/login`. Everything an account saves (company details, searches, leads) is visible only to that account. Passwords are stored as salted scrypt hashes. A log-in lasts 30 days.

Anything saved in a browser before accounts existed moves into the account that is created in that browser.

There is no email check and no "forgot password" yet, because Scoutly does not send email.

Data is stored as JSON files in `SCOUTLY_DATA_DIR` (`./data` by default). It includes names, phone numbers and email addresses, so keep it private.

## Deploy

`render.yaml` describes the Render service. Create it from the Render dashboard as a Blueprint, and enter `ANTHROPIC_API_KEY` there when asked.

# Scoutly

Scoutly finds organisations that match a target persona, researches the decision-maker and their published contact details, and drafts an email and a WhatsApp message. Approving a draft opens it in the visitor's own Gmail, email app or WhatsApp. Scoutly never sends anything itself.

Research runs on the Claude API (Claude Sonnet 5.6) with web search and web fetch. Contact details are kept only if they appear on a page the research really opened.

## Run it on your computer

Needs Node.js 22.9 or later.

```sh
npm ci
cp .env.example .env   # then add your own ANTHROPIC_API_KEY to .env
npm start              # http://localhost:4310
npm test
```

## Limits

All limits are enforced on the server and reset at midnight UTC. Defaults, each changeable with an environment variable:

| Limit | Default | Variable |
|---|---|---|
| Leads per search | 10 | `SCOUTLY_MAX_LEADS_PER_SEARCH` |
| Leads per day, whole site | 15 | `SCOUTLY_DAILY_LEADS` |
| Leads per day, per visitor | 10 | `SCOUTLY_DAILY_LEADS_PER_VISITOR` |
| Searches per day, whole site | 15 | `SCOUTLY_DAILY_SEARCHES` |
| Searches per day, per visitor | 4 | `SCOUTLY_DAILY_SEARCHES_PER_VISITOR` |
| Searches running at once | 3 | `SCOUTLY_MAX_RUNNING_SEARCHES` |

## Visitors and data

There is no sign-in. Each browser gets a random cookie, and everything it saves (company details, searches, leads) is visible only to that browser. Data is stored as JSON files in `SCOUTLY_DATA_DIR` (`./data` by default).

## Deploy

`render.yaml` describes the Render service. Create it from the Render dashboard as a Blueprint, and enter `ANTHROPIC_API_KEY` there when asked.

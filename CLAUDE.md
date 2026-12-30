# Sedem BZN Bot: instructions for agents

Small Fastify + PostgreSQL + React app. Read `README.md` first. UI text is Slovenian with formal address (vikanje).

| Area | Code |
| --- | --- |
| Webhook parsing, Graph calls | `src/meta` |
| Storing events, sending, suggestions | `src/core/inbox.ts` |
| Pulling comments from Graph | `src/core/sync.ts` |
| Posts: draft, approve, publish, metrics | `src/core/content.ts` |
| Ads: draft, confirm, schedule, pause | `src/core/ads.ts` |
| Public mentions (RSS) | `src/core/mentions.ts` |
| Routes for content, ads, mentions | `src/api/modules.ts` |
| Data retention and erasure | `src/core/retention.ts` |
| Routes, login, roles | `src/api/app.ts` |
| Interface | `admin/src` |

## Rules

- A person sends every reply. Do not add automatic sending without the owner's explicit approval.
- A send is attempted once. An unclear result becomes `unknown` and blocks further sends until a person checks. Never retry it automatically.
- A post is published only after approval, once per network; `unknown` works as for replies.
- The owner role confirms every ad and amount (approved 2026-12-30). Do not add publishing or budget changes without that confirmation. Everything is created under a PAUSED campaign and only the last call activates it; keep that order, the lifetime budget, the end date and `AD_MAX_BUDGET`.
- The comment pull window (14 days) must stay shorter than the 30-day `seen_events` retention, or erased people come back.
- Feed URLs are user input: keep the public-IP check in `fetchFeed`. Missing metrics stay `null`, never 0.
- Retention must match the published policy at https://sedem.biz/sedem-bot-zasebnost/ (12 months, 30 days). Change both or neither.
- Never put message text, names or tokens in logs or `audit_log`. Redact text before any AI call.
- Page tokens stay encrypted; no API response may contain one.
- Never edit an applied migration; add a new file in `db/migrations`.
- Request only Meta permissions the code uses (`DEFAULT_SCOPES`).
- Inside `db.tx` use only the passed `q`; the embedded database has one connection.
- Run `npm run check` before committing. Deployment is done by a person.

# Sedem BZN Bot: instructions for agents

Small Fastify + PostgreSQL + React app. Read `README.md` first. UI text is Slovenian with formal address (vikanje).

| Area | Code |
| --- | --- |
| Webhook parsing, Graph calls | `src/meta` |
| Storing events, sending, suggestions | `src/core/inbox.ts` |
| Data retention and erasure | `src/core/retention.ts` |
| Routes, login, roles | `src/api/app.ts` |
| Interface | `admin/src` |

## Rules

- A person sends every reply. Do not add automatic sending without the owner's explicit approval.
- A send is attempted once. An unclear result becomes `unknown` and blocks further sends until a person checks. Never retry it automatically.
- Retention must match the published policy at https://sedem.biz/sedem-bot-zasebnost/ (12 months, 30 days). Change both or neither.
- Never put message text, names or tokens in logs or `audit_log`. Redact text before any AI call.
- Page tokens stay encrypted; no API response may contain one.
- Never edit an applied migration; add a new file in `db/migrations`.
- Request only Meta permissions the code uses (`DEFAULT_SCOPES`).
- Inside `db.tx` use only the passed `q`; the embedded database has one connection.
- Run `npm run check` before committing. Deployment is done by a person.

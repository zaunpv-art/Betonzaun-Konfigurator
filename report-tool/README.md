# Report-Tool (Wochenbericht + Aufgaben + Claude-Connector)

Small, self-contained service for the company intranet:

- **Weekly e-mail to the boss** (default Monday 08:00): shop sales, ad spend per
  channel, other costs, ROAS, cost per order, week-over-week change, further
  figures, task status and notes.
- **Dashboard** for the intranet: same numbers live, any week, task board,
  forms to add costs/notes, e-mail preview, "send now".
- **Claude connector (MCP)**: Claude can create tasks, update their status with a
  progress note, file the ads performance report and other figures, read the
  report and (when asked) send it.

Node ≥ 22.13, three dependencies (nodemailer, MCP SDK, zod), SQLite built in. No
build step.

```bash
cd report-tool
npm install
cp .env.example .env   # fill in at least REPORT_API_KEY, DASHBOARD_PASSWORD, SMTP_*, REPORT_RECIPIENTS
npm start              # http://localhost:8787
npm test
```

## Look

Styled after wattstone.de: near-black `#1b1b1b`, signal yellow `#ffe24d`, warm
off-white `#f4f4f1`, Inter, rounded corners. Logo: `src/web/logo.png` (light
backgrounds) and `src/web/logo-light.png` (dark backgrounds, used in the e-mail,
where it is embedded so it shows without loading anything). Replace those two
files to change the logo; `COMPANY_NAME` sets the name.

## Where the numbers come from

| Figure | Live source (if configured) | Otherwise |
| --- | --- | --- |
| Shop sales, orders, Ø order value | Shopify Admin API (`read_orders`) | Claude/people post `kind: "sales"` |
| …of which via the Zaun-Konfigurator | orders with a line carrying `_konfig_set` | `configurator_orders` in the posted sales |
| Google Ads spend, clicks, conversions | Google Ads API | Claude posts the ads report (`post_ads_performance`) |
| Meta Ads spend | Meta Marketing API | Claude posts the ads report |
| Other spend (agency, print, tools …) | – | "Kosten erfassen" in the dashboard, `add_cost` |
| Further figures (CTR, Beratungsanfragen …) | – | `data.metrics` on any posted update |

Every source is optional: start with nothing connected and let Claude post the
numbers from the reports you already get; connect the APIs later and the live
figures take over automatically. Posting the same channel twice for a week
replaces the earlier figures instead of adding them.

Revenue = Shopify's current order total (gross incl. VAT and shipping, after
refunds); test and cancelled orders are excluded. ROAS = revenue ÷ ad spend.

## Putting it into Fabian's intranet

The intranet's code/stack is not in this repository, so the tool runs as its own
service and is plugged in one of these ways (pick what fits the intranet):

1. **Link / iframe (simplest).** Run it (e.g. `docker build -t report . && docker run -p 8787:8787 -v report-data:/data --env-file .env report`)
   and add a menu entry pointing to it. `/embed` is the same dashboard without
   the header brand, for an `<iframe src="https://report…/embed">`.
2. **Behind the intranet's reverse proxy** under a sub-path, e.g. `/report/` →
   `http://localhost:8787/`. The dashboard uses relative URLs, so a sub-path works.
   If the proxy already makes people log in, set `TRUST_PROXY_AUTH=true` (and
   make sure the port is not reachable from outside); otherwise keep
   `DASHBOARD_PASSWORD`.
3. **Use the JSON API from the intranet's own pages** (Bearer `REPORT_API_KEY`):

| Method | Path | |
| --- | --- | --- |
| GET | `/api/report?week=YYYY-MM-DD` | whole report for the week containing that date (default: last week) |
| POST | `/api/report/send` | `{ "week"?, "to"?: [..] }` send now |
| GET | `/api/reports` | e-mails already sent |
| GET/POST | `/api/tasks` | list (`?status=&owner=`) / create `{title, description, status, owner, due_date, note}` |
| GET/PATCH/DELETE | `/api/tasks/:id` | `PATCH {status?, note?, …}` – each change is logged with its source |
| GET/POST | `/api/updates` | notes/reports `{kind, channel, title, body, data, period_start}` |
| GET/POST | `/api/costs` | `{date, category, amount, note}` |
| DELETE | `/api/updates/:id`, `/api/costs/:id` | |
| GET | `/preview?week=` | the e-mail as HTML |

If the intranet already has its own task list, the task part can instead read
from it – tell me what it uses and I'll wire it in.

## Connecting Claude

The tool exposes these MCP tools: `list_tasks`, `create_task`, `update_task`,
`post_ads_performance`, `post_update`, `add_cost`, `get_weekly_report`,
`send_weekly_report`.

**Claude Code:**

```bash
claude mcp add --transport http betonzaun-report https://report.example.de/mcp \
  --header "Authorization: Bearer <REPORT_API_KEY>"
```

**Claude Desktop** (local bridge, `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "betonzaun-report": {
      "command": "node",
      "args": ["/path/to/report-tool/src/mcp/stdio.js"],
      "env": { "REPORT_URL": "https://report.example.de", "REPORT_API_KEY": "<REPORT_API_KEY>" }
    }
  }
}
```

**claude.ai custom connector** (Settings → Connectors → Add custom connector):
URL `https://report.example.de/mcp/<REPORT_API_KEY>`. The key is part of the URL
here because that form cannot send a header – treat the URL like a password.
The server must be reachable over HTTPS from the internet for this option.

Then just tell Claude things like:

- "Ich arbeite jetzt an der Winterkampagne – leg das als Aufgabe an, in Arbeit."
- "Die Produktfotos sind fertig, Aufgabe auf erledigt."
- *(paste or attach the Google Ads report)* "Trag die Ads-Performance für letzte
  Woche ins Report-Tool ein, mit kurzer Zusammenfassung."
- "Wie sieht der Wochenbericht für KW 49 aus?"

Everything Claude writes is marked "von Claude" in the dashboard and logged in
the task history.

## Weekly e-mail

The server sends last week's report once the configured weekday/hour has passed
and records it, so restarts never send twice; if the server was down at 08:00 it
catches up when it starts (a fresh install also sends last week's report right
away once SMTP and recipients are set). Alternative: `SCHEDULE_ENABLED=false`
and a system cron `0 8 * * 1 cd /app && npm run send-weekly`.

`npm run preview -- 2026-11-30` writes the e-mail to `data/preview.html`.

## Getting the credentials

- **Shopify:** Admin → Settings → Apps and sales channels → Develop apps → create
  app → Admin API scopes `read_orders` (+ `read_all_orders` for older than 60
  days) → install → copy the Admin API access token.
- **Google Ads:** developer token (Google Ads → Tools → API Center), an OAuth
  client (Google Cloud console, type "Desktop"), a refresh token for a user
  with access to the account (e.g. via the OAuth Playground with scope
  `https://www.googleapis.com/auth/adwords`). Check that `GOOGLE_ADS_API_VERSION`
  is still supported (Google retires versions about yearly).
- **Meta:** Business Manager → System users → generate token with `ads_read`
  for the ad account.
- **SMTP:** the mailbox the report is sent from (e.g. Microsoft 365
  `smtp.office365.com:587`, Google Workspace `smtp.gmail.com:587` with an app
  password).

# Report tool (weekly report + tasks + Claude connector)

Everything – dashboard, e-mails, step templates, what Claude writes – is in English.

Small, self-contained service for the company intranet:

- **Weekly e-mail per company** (default Monday 08:00): Wattstone GmbH's report
  goes to `bm@wattstone.de` in the wattstone.de look, Betonga GmbH's to
  `bm@betonga.de` in the betonzaun.de look. Each has its own shop sales, ad
  spend per channel, other costs, ROAS, cost per order, week-over-week change,
  further figures, notes, and the company's projects (plus those for both).
- **Projects** for both companies (Wattstone GmbH – wattstone.de, Betonga GmbH – betonzaun.de), each on its own tab in its website's colours, plus an "All" tab in neutral colours, grouped by topic.
  Every project is split into ordered steps; the progress bar is the share of
  steps done. Steps can be ticked off, reordered, noted and commented on. The
  project status follows the steps (first step done → "In progress", all done →
  "Done"; "Blocked" is set by hand with a reason).
- **Dashboard** for the intranet: tabs "All" (neutral), "Wattstone GmbH" and
  "Betonga GmbH" (each in its website's colours). A company tab has "Projects"
  and "Reports": any week, month or custom period (optionally tasks only), with
  ▲▼ against the period before, highlights, forms to add costs/notes, e-mail
  preview, "send now", the schedule and what goes into the next report.
- **Reports by e-mail:** per company weekly, monthly or both, on the day and hour
  you choose, to the recipients you choose, with a reminder e-mail beforehand
  (listing what is still missing). Claude can plan the next report (`plan_report`).
- **People & permissions:** who can open the workspace is set in the intranet
  (`reports.view`; `reports.manage` = owner). Owners tick per person on the
  People page: comment, create, edit, files, delete, reports – or turn access off.
- **Files** on projects (briefs, drafts, photos; up to 20 MB each), stored next to
  the database (`FILES_DIR` to change).
- **Staying on top of it:** due dates show as "Due in 3 days" / "Overdue 2 days"
  on the cards; **Up next** lists the next step of each active project, most
  urgent first (click to jump to it); the counters (in progress, blocked,
  overdue, planned) filter the board. Finished projects get a **Result** and a
  **Link** (live page, PDF, ad preview) that the boss sees.
- **For the boss:** each weekly e-mail starts with **Needs attention** (blocked
  with the reason, overdue) and ends with **Coming up** (due in the next 14
  days). With `VIEW_TOKEN` set there is a **read-only link**
  (`<PUBLIC_URL>/view/<VIEW_TOKEN>/`): the boss sees projects, progress and
  weekly reports any time without a login and can't change anything; the
  e-mail's "Open live view" button uses it. Anyone with the link can read, so
  share it only with the boss and change the token to revoke it.
- **Claude connector (MCP)**: Claude creates projects and breaks them into
  steps, ticks steps off and comments while you work, files the ads performance
  report and other figures, reads the report and (when asked) sends it.

Node ≥ 22.13, three dependencies (nodemailer, MCP SDK, zod), SQLite built in. No
build step.

```bash
cd report-tool
npm install
cp .env.example .env   # fill in at least REPORT_API_KEY, DASHBOARD_PASSWORD, SMTP_*
npm start              # http://localhost:8787
npm test
```

## Look

- **Wattstone GmbH** (dashboard tab and e-mail) after wattstone.de: near-black
  `#1b1b1b`, signal yellow `#ffe24d`, warm off-white `#f4f4f1`, Inter. Logos
  `src/web/logo.png` / `logo-light.png` (for dark backgrounds).
- **Betonga GmbH** after betonzaun.de: navy `#0d1f3c`, magenta call to action
  `#e91e8c`, blue highlight `#1e88e5`, cyan `#45d9fd` on navy, Ubuntu headings
  and DM Sans text. Logos `src/web/logo-betonga.svg` / `logo-betonga-light.png`.
- **All** in neutral greys.

The e-mail logo is embedded, so it shows without loading anything.

**Colour coding:** each topic has its own colour (`src/catalog.js`), used for the
topic marker, the card's left edge, the progress bar and the topic legend, which
also filters. Eight hues from a colourblind-checked palette plus grey for
"Other"; everything else stays neutral, so colour always means "topic".
Status (Planned, In progress, Blocked, Done) uses its own icon + label, never
colour alone. Don't add a ninth hue: give a new topic one of the eight or put it
under "Other".

## Projects and steps

Topics and step templates are in `src/catalog.js`, built from the kind of work in
past invoices (configurator, landing pages, sales actions, Meta ads, renders,
content/SEO, newsletters, legal). Edit them freely.

"New project" in the dashboard: title, company, topic, then either
**✨ Break down with Claude** (needs `ANTHROPIC_API_KEY`; Claude proposes the steps,
which you can edit before saving) or a template. Through the Claude connector
Claude always splits a new task itself, no key needed for that.


## Agent office

The **Office** tab (owners only) shows the AI workers in a 3D office with their task board. Add tasks, approve
finished work or send it back, and edit a worker's standing instructions by clicking a desk. The workers do not run
on their own: ask Claude for a worker by name; through the connector it reads the office (`get_office`), works by
that worker's instructions and updates the board (`save_office_task`). Page: `src/web/office.html`, data and rules:
`src/office.js`. Worker instructions and tasks live in the database, not in this repository.

## Where the numbers come from

| Figure | Live source (if configured) | Otherwise |
| --- | --- | --- |
| Shop sales, orders, average order value | Shopify Admin API (`read_orders`) | Claude/people post `kind: "sales"` |
| …of which via the Zaun-Konfigurator | orders with a line carrying `_konfig_set` | `configurator_orders` in the posted sales |
| Google Ads spend, clicks, conversions | Google Ads API | Claude posts the ads report (`post_ads_performance`) |
| Meta Ads spend | Meta Marketing API | Claude posts the ads report |
| Other spend (agency, print, tools …) | – | "Record cost" in the dashboard, `add_cost` |
| Further figures (CTR, Beratungsanfragen …) | – | `data.metrics` on any posted update |

Every source is optional: start with nothing connected and let Claude post the
numbers from the reports you already get; connect the APIs later and the live
figures take over automatically. Posting the same channel twice for a week
replaces the earlier figures instead of adding them.

Revenue = Shopify's current order total (gross incl. VAT and shipping, after
refunds); test and cancelled orders are excluded. ROAS = revenue ÷ ad spend.

## Putting it into Fabian's intranet

**Set up: a tile "Projects & reports" in the Wattstone Intranet with single sign-on.**
Step by step: [docs/setup-render-and-intranet.md](docs/setup-render-and-intranet.md).

- The tool runs as its own Render service (`render.yaml` in the repository root, with a disk for the data).
- The intranet tile signs people in (`INTRANET_URL`, `INTRANET_SSO_SECRET` = the intranet's `SSO_REPORTS_SECRET`).
- Who sees the workspace is set per person in the intranet: **reports.manage** makes an owner, **reports.view** a member; owners set what each member may do on the People page (default: look only).
  Comments carry the signed-in name.
- Without a session, `/` redirects to the intranet tile. Scripts and Claude keep using `REPORT_API_KEY`.

Other ways to plug it in:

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
| GET | `/api/report?company=&period=week\|month\|custom&date=YYYY-MM-DD&start=&end=&sections=a,b&tasks_only=true` | one company's report (default: last week) |
| POST | `/api/report/send` | `{ company, period?, date?, start?, end?, sections?, highlights?, intro?, tasks_only?, to? }` send now (without `to`: the company's recipients) |
| GET/PUT | `/api/report-settings/:company` | schedule (`frequency`, `weekday`, `hour`, `month_day`), `recipients`, `cc`, default `sections`, `reminder {enabled, days_before, hour, to}` |
| GET/PUT | `/api/report-plan` | what goes into one week's / month's report: `{ company, period, date?, highlights, intro, sections, task_ids, clear? }` |
| GET | `/api/sections` | the report sections |
| GET/PUT | `/api/people`, `/api/people/:id` | owners only: members and `{perms: [...], blocked}` |
| GET/POST | `/api/tasks/:id/files` | list / upload (body = the file, name in `X-Filename`, ≤ 20 MB) |
| GET/DELETE | `/api/files/:id` | download / delete |
| GET | `/api/reports` | e-mails already sent |
| GET/POST | `/api/tasks` | list (`?company=&topic=&status=&owner=&comments=true`) / create `{title, company, topic, description, owner, due_date, subtasks: [...]}` |
| GET/PATCH/DELETE | `/api/tasks/:id` | `PATCH {status?, note?, …}` – each change is logged with its source |
| POST | `/api/tasks/:id/subtasks` | `{subtasks: [{title, note}], position?}` add steps |
| PATCH/DELETE | `/api/subtasks/:id` | `{status?, note?, title?, move?: "up"\|"down", position?}` |
| POST | `/api/tasks/:id/comments` | `{body, author?, subtask_id?}`; `PATCH /api/comments/:id {body}`, `DELETE /api/comments/:id` |
| GET | `/api/catalog` | companies, topics, step templates |
| POST | `/api/breakdown` | `{title, description?, company?}` → steps proposed by Claude |
| GET/POST | `/api/updates` | notes/reports `{company, kind, channel, title, body, data, period_start}` (`?company=&week=`) |
| GET/POST | `/api/costs` | `{company, date, category, amount, note}` (`?company=&week=`) |
| DELETE | `/api/updates/:id`, `/api/costs/:id` | |
| GET | `/preview?company=&week=` | the e-mail as HTML |

If the intranet already has its own task list, the task part can instead read
from it – tell me what it uses and I'll wire it in.

## Connecting Claude

The tool exposes these MCP tools: `list_tasks`, `get_task`, `create_task` (always
with steps), `update_task`, `add_subtasks`, `update_subtask`, `delete_subtask`,
`add_comment`, `post_ads_performance`, `post_update`, `add_cost`,
`get_report`, `send_report` (week, month or any period, tasks only, chosen sections),
`plan_report` (highlights, note, sections for the next scheduled report),
`get_report_settings`, `update_report_settings` (schedule, recipients, reminder).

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

- "I'm doing the Betonzaun Product Catalogue 2027 – create the project." → Claude
  creates it with the steps (images, copy, layout, review, print files, upload …).
- "Images and copy for the catalogue are done." → Claude ticks those steps off.
- "Comment on the catalogue: Fabian wants wood-concrete further up front."
- *(paste or attach the Google Ads report)* "Add last week's Betonga ads
  performance to the report tool, with a short summary."
- "What does the Wattstone weekly report for week 49 look like?"

Everything Claude writes is marked "from Claude" in the dashboard and logged in
the task history.

## Weekly e-mail

There is one report per company. Recipients (comma-separated, defaults shown):

```
WATTSTONE_REPORT_RECIPIENTS=bm@wattstone.de
BETONGA_REPORT_RECIPIENTS=bm@betonga.de
```

Each company also has its own data sources: `WATTSTONE_SHOPIFY_STORE_DOMAIN`,
`WATTSTONE_SHOPIFY_ADMIN_TOKEN`, `WATTSTONE_GOOGLE_ADS_CUSTOMER_ID`,
`WATTSTONE_META_AD_ACCOUNT_ID` and the same with `BETONGA_`. Google Ads developer
token / OAuth and the Meta token are shared (unprefixed) unless set per company.
Figures that Claude or people post always name the company.

The schedule is set per company in the dashboard (Reports → Schedule) or by
Claude; `SCHEDULE_WEEKDAY` / `SCHEDULE_HOUR` are only the defaults. Each report
sent is recorded, so restarts never send twice (if one company's e-mail fails, the
other still goes out and the failed one is retried); a server that was down
catches up within two days. A slot that had already passed when the schedule was
changed is skipped. The reminder goes to the address in the settings, else to the
owners who have signed in, else `REPORT_REMINDER_TO`.

`npm run send-weekly -- betonga` sends one company only; `npm run preview --
2026-11-30` writes both e-mails to `data/preview-<company>.html`.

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

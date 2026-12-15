/**
 * All settings come from environment variables (or a .env file next to
 * package.json). Every data source is optional: a source without credentials
 * is reported as "not connected" and the report falls back to what Claude or
 * a person entered by hand.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const envFile = path.join(ROOT, '.env')
if (existsSync(envFile) && !process.env.REPORT_SKIP_DOTENV) process.loadEnvFile(envFile)

const env = (key, fallback = '') => (process.env[key] ?? fallback).trim()

export const config = {
  port:      Number(env('PORT', '8787')),
  // On Render, RENDER_EXTERNAL_URL is set automatically
  publicUrl: env('PUBLIC_URL', env('RENDER_EXTERNAL_URL', 'http://localhost:8787')).replace(/\/$/, ''),
  dbPath:    env('DB_PATH', path.join(ROOT, 'data', 'report.sqlite')),
  filesDir:  env('FILES_DIR'), // project files; default: "files" next to the database
  timeZone:  env('TIMEZONE', 'Europe/Berlin'),
  currency:  env('CURRENCY', 'EUR'),

  // Access
  apiKey:        env('REPORT_API_KEY'),           // Bearer token for the API and for Claude (MCP)
  dashboardUser: env('DASHBOARD_USER', 'admin'),
  dashboardPass: env('DASHBOARD_PASSWORD'),
  // true when the intranet's reverse proxy already checks who is logged in
  trustProxyAuth: env('TRUST_PROXY_AUTH') === 'true',
  // Read-only link for the boss: <PUBLIC_URL>/view/<VIEW_TOKEN>/ – no login, can't change anything
  viewToken: env('VIEW_TOKEN'),
  // Sign-in through the intranet tile "Projects & reports" (see src/sso.js)
  intranet: {
    url:           env('INTRANET_URL').replace(/\/$/, ''),   // e.g. https://wattstone-intranet-beta.onrender.com
    ssoSecret:     env('INTRANET_SSO_SECRET'),              // same value as SSO_REPORTS_SECRET in the intranet
    sessionSecret: env('SESSION_SECRET'),                   // optional; derived from the SSO secret otherwise
  },

  // Weekly e-mail
  schedule: {
    enabled: env('SCHEDULE_ENABLED', 'true') !== 'false',
    weekday: Number(env('SCHEDULE_WEEKDAY', '1')), // 1 = Monday … 7 = Sunday
    hour:    Number(env('SCHEDULE_HOUR', '8')),     // local hour in TIMEZONE
    // Who gets the reminder e-mail when the report settings name nobody and no owner has signed in yet
    reminderTo: env('REPORT_REMINDER_TO').split(',').map((s) => s.trim()).filter(Boolean),
  },
  // Who gets the "What's going on" recap when nobody has been sent one yet
  recapTo: env('RECAP_TO').split(',').map((s) => s.trim()).filter(Boolean),
  smtp: {
    host:   env('SMTP_HOST'),
    port:   Number(env('SMTP_PORT', '587')),
    secure: env('SMTP_SECURE') === 'true',
    user:   env('SMTP_USER'),
    pass:   env('SMTP_PASS'),
    from:   env('SMTP_FROM', env('SMTP_USER')),
  },

  // Claude for "Mit Claude aufteilen" (the SDK reads ANTHROPIC_API_KEY itself)
  claudeModel: env('CLAUDE_MODEL', 'claude-opus-5-5'),

  // One weekly report per company: own recipients, shop and ad accounts.
  // Variables are prefixed WATTSTONE_ / BETONGA_. Credentials that can be
  // shared (Google Ads developer token and OAuth, Meta token) fall back to the
  // unprefixed variable.
  reports: {
    wattstone: companyReport('WATTSTONE', { name: 'Wattstone GmbH', recipients: 'bm@wattstone.de' }),
    betonga:   companyReport('BETONGA',   { name: 'Betonga GmbH',   recipients: 'bm@betonga.de' }),
  },
}

function companyReport(prefix, defaults) {
  const own = (key, fallback = '') => env(`${prefix}_${key}`, fallback)
  const shared = (key, fallback = '') => own(key, env(key, fallback))
  return {
    name:       own('NAME', defaults.name),
    recipients: own('REPORT_RECIPIENTS', defaults.recipients).split(',').map((s) => s.trim()).filter(Boolean),
    cc:         own('REPORT_CC').split(',').map((s) => s.trim()).filter(Boolean),
    shopify: {
      domain:     own('SHOPIFY_STORE_DOMAIN'),      // e.g. betonzaun.myshopify.com
      token:      own('SHOPIFY_ADMIN_TOKEN'),       // Admin API access token (read_orders)
      apiVersion: shared('SHOPIFY_API_VERSION', '2025-10'),
    },
    googleAds: {
      developerToken:  shared('GOOGLE_ADS_DEVELOPER_TOKEN'),
      clientId:        shared('GOOGLE_ADS_CLIENT_ID'),
      clientSecret:    shared('GOOGLE_ADS_CLIENT_SECRET'),
      refreshToken:    shared('GOOGLE_ADS_REFRESH_TOKEN'),
      customerId:      own('GOOGLE_ADS_CUSTOMER_ID').replace(/-/g, ''),
      loginCustomerId: shared('GOOGLE_ADS_LOGIN_CUSTOMER_ID').replace(/-/g, ''),
      apiVersion:      shared('GOOGLE_ADS_API_VERSION', 'v22'),
    },
    meta: {
      accessToken: shared('META_ACCESS_TOKEN'),
      adAccountId: own('META_AD_ACCOUNT_ID').replace(/^act_/, ''),
      apiVersion:  shared('META_API_VERSION', 'v23.0'),
    },
  }
}

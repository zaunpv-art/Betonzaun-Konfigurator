/**
 * All settings come from environment variables (or a .env file next to
 * package.json). Every data source is optional: a source without credentials
 * is reported as "nicht verbunden" and the report falls back to what Claude or
 * a person entered by hand.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const envFile = path.join(ROOT, '.env')
if (existsSync(envFile) && !process.env.REPORT_SKIP_DOTENV) process.loadEnvFile(envFile)

const env = (key, fallback = '') => (process.env[key] ?? fallback).trim()
const list = (key) => env(key).split(',').map((s) => s.trim()).filter(Boolean)

export const config = {
  port:      Number(env('PORT', '8787')),
  publicUrl: env('PUBLIC_URL', 'http://localhost:8787').replace(/\/$/, ''),
  dbPath:    env('DB_PATH', path.join(ROOT, 'data', 'report.sqlite')),
  timeZone:  env('TIMEZONE', 'Europe/Berlin'),
  currency:  env('CURRENCY', 'EUR'),
  company:   env('COMPANY_NAME', 'Wattstone'),

  // Access
  apiKey:        env('REPORT_API_KEY'),           // Bearer token for the API and for Claude (MCP)
  dashboardUser: env('DASHBOARD_USER', 'admin'),
  dashboardPass: env('DASHBOARD_PASSWORD'),
  // true when the intranet's reverse proxy already checks who is logged in
  trustProxyAuth: env('TRUST_PROXY_AUTH') === 'true',

  // Weekly e-mail
  schedule: {
    enabled: env('SCHEDULE_ENABLED', 'true') !== 'false',
    weekday: Number(env('SCHEDULE_WEEKDAY', '1')), // 1 = Monday … 7 = Sunday
    hour:    Number(env('SCHEDULE_HOUR', '8')),     // local hour in TIMEZONE
  },
  recipients: list('REPORT_RECIPIENTS'),
  cc:         list('REPORT_CC'),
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

  // Data sources
  shopify: {
    domain:     env('SHOPIFY_STORE_DOMAIN'),        // e.g. betonzaun.myshopify.com
    token:      env('SHOPIFY_ADMIN_TOKEN'),         // Admin API access token (read_orders)
    apiVersion: env('SHOPIFY_API_VERSION', '2025-10'),
  },
  googleAds: {
    developerToken:  env('GOOGLE_ADS_DEVELOPER_TOKEN'),
    clientId:        env('GOOGLE_ADS_CLIENT_ID'),
    clientSecret:    env('GOOGLE_ADS_CLIENT_SECRET'),
    refreshToken:    env('GOOGLE_ADS_REFRESH_TOKEN'),
    customerId:      env('GOOGLE_ADS_CUSTOMER_ID').replace(/-/g, ''),
    loginCustomerId: env('GOOGLE_ADS_LOGIN_CUSTOMER_ID').replace(/-/g, ''),
    apiVersion:      env('GOOGLE_ADS_API_VERSION', 'v22'),
  },
  meta: {
    accessToken: env('META_ACCESS_TOKEN'),
    adAccountId: env('META_AD_ACCOUNT_ID').replace(/^act_/, ''),
    apiVersion:  env('META_API_VERSION', 'v23.0'),
  },
}

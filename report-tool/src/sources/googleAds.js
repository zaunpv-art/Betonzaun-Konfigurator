/**
 * Google Ads spend and results via the Google Ads API (REST, searchStream).
 *
 * Needs a developer token, an OAuth client and a refresh token of a Google
 * user with access to the account. GOOGLE_ADS_LOGIN_CUSTOMER_ID is the manager
 * (MCC) account id when access goes through one.
 */
import { config } from '../config.js'
import { addDays } from '../dates.js'

export function googleAdsConfigured(c) {
  return Boolean(c.developerToken && c.clientId && c.clientSecret && c.refreshToken && c.customerId)
}

async function accessToken(c) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: c.clientId,
      client_secret: c.clientSecret,
      refresh_token: c.refreshToken,
    }),
  })
  if (!res.ok) throw new Error(`Google OAuth HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return (await res.json()).access_token
}

async function search(query, c, token) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'developer-token': c.developerToken,
  }
  if (c.loginCustomerId) headers['login-customer-id'] = c.loginCustomerId
  const res = await fetch(
    `https://googleads.googleapis.com/${c.apiVersion}/customers/${c.customerId}/googleAds:searchStream`,
    { method: 'POST', headers, body: JSON.stringify({ query }) },
  )
  if (!res.ok) throw new Error(`Google Ads HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const batches = await res.json()
  return batches.flatMap((b) => b.results ?? [])
}

export async function fetchGoogleAds(start, { days = 7, c } = {}) {
  const end = addDays(start, days - 1)
  const token = await accessToken(c)
  const where = `segments.date BETWEEN '${start}' AND '${end}'`
  const [totals, campaigns] = await Promise.all([
    search(`SELECT metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions,
                   metrics.conversions_value FROM customer WHERE ${where}`, c, token),
    search(`SELECT campaign.name, metrics.cost_micros, metrics.clicks, metrics.conversions,
                   metrics.conversions_value FROM campaign WHERE ${where} AND metrics.cost_micros > 0
              ORDER BY metrics.cost_micros DESC LIMIT 15`, c, token),
  ])
  const sum = (rows, field) => rows.reduce((s, r) => s + Number(r.metrics?.[field] ?? 0), 0)
  return {
    spend: sum(totals, 'costMicros') / 1e6,
    clicks: sum(totals, 'clicks'),
    impressions: sum(totals, 'impressions'),
    conversions: sum(totals, 'conversions'),
    conversionValue: sum(totals, 'conversionsValue'),
    topCampaigns: campaigns.map((r) => ({
      name: r.campaign?.name ?? '',
      spend: Number(r.metrics?.costMicros ?? 0) / 1e6,
      clicks: Number(r.metrics?.clicks ?? 0),
      conversions: Number(r.metrics?.conversions ?? 0),
      conversionValue: Number(r.metrics?.conversionsValue ?? 0),
    })),
  }
}

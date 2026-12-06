/**
 * Meta (Facebook / Instagram) ad spend via the Marketing API insights edge.
 * Needs a system-user access token with ads_read on the ad account.
 */
import { config } from '../config.js'
import { addDays } from '../dates.js'

export function metaConfigured(c = config.meta) {
  return Boolean(c.accessToken && c.adAccountId)
}

const PURCHASE = ['purchase', 'offsite_conversion.fb_pixel_purchase', 'omni_purchase']

export async function fetchMetaAds(start, { days = 7, c = config.meta } = {}) {
  const params = new URLSearchParams({
    fields: 'spend,clicks,impressions,actions,action_values',
    level: 'account',
    time_range: JSON.stringify({ since: start, until: addDays(start, days - 1) }),
    access_token: c.accessToken,
  })
  const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/act_${c.adAccountId}/insights?${params}`)
  if (!res.ok) throw new Error(`Meta HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const row = (await res.json()).data?.[0] ?? {}
  const pick = (arr) => {
    const hit = (arr ?? []).find((a) => PURCHASE.includes(a.action_type))
    return hit ? Number(hit.value) : 0
  }
  return {
    spend: Number(row.spend ?? 0),
    clicks: Number(row.clicks ?? 0),
    impressions: Number(row.impressions ?? 0),
    conversions: pick(row.actions),
    conversionValue: pick(row.action_values),
  }
}

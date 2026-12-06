/**
 * Shop sales from the Shopify Admin GraphQL API.
 *
 * Needs a custom app in the Shopify admin (Settings → Apps → Develop apps)
 * with the read_orders scope; its Admin API access token goes into
 * SHOPIFY_ADMIN_TOKEN. Orders older than 60 days also need read_all_orders.
 *
 * Revenue = current order total (incl. VAT and shipping, after refunds and
 * edits). Test orders and cancelled orders are left out. An order counts as a
 * configurator order when one of its lines carries the hidden `_konfig_set`
 * property that the Betonzaun-Konfigurator puts on every set.
 */
import { config } from '../config.js'
import { localMidnightISO, addDays } from '../dates.js'

const QUERY = `
query Orders($q: String!, $after: String) {
  orders(first: 25, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      name
      test
      cancelledAt
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      lineItems(first: 30) { nodes { customAttributes { key } } }
    }
  }
}`

export function shopifyConfigured(c = config.shopify) {
  return Boolean(c.domain && c.token)
}

async function gql(query, variables, c) {
  const res = await fetch(`https://${c.domain}/admin/api/${c.apiVersion}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': c.token },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`Shopify HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const json = await res.json()
  if (json.errors?.length) throw new Error(`Shopify: ${json.errors.map((e) => e.message).join('; ')}`)
  return json.data
}

/** Sales of the 7 days from start (inclusive) */
export async function fetchShopifySales(start, { days = 7, c = config.shopify } = {}) {
  const from = localMidnightISO(start)
  const to = localMidnightISO(addDays(start, days))
  const q = `created_at:>='${from}' AND created_at:<'${to}'`

  const out = { revenue: 0, orders: 0, configuratorOrders: 0, configuratorRevenue: 0, currency: config.currency }
  let after = null
  for (let page = 0; page < 200; page++) {
    const data = await gql(QUERY, { q, after }, c)
    for (const o of data.orders.nodes) {
      if (o.test || o.cancelledAt) continue
      const amount = Number(o.currentTotalPriceSet?.shopMoney?.amount ?? 0)
      out.currency = o.currentTotalPriceSet?.shopMoney?.currencyCode || out.currency
      out.orders += 1
      out.revenue += amount
      const fromConfigurator = o.lineItems.nodes.some((li) =>
        li.customAttributes?.some((a) => a.key === '_konfig_set'))
      if (fromConfigurator) {
        out.configuratorOrders += 1
        out.configuratorRevenue += amount
      }
    }
    if (!data.orders.pageInfo.hasNextPage) break
    after = data.orders.pageInfo.endCursor
  }
  return out
}

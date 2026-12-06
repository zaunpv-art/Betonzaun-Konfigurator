/**
 * "Mit Claude aufteilen": Claude turns a task into ordered steps.
 *
 * Needs ANTHROPIC_API_KEY (or another credential the Anthropic SDK finds).
 * Without one, the dashboard offers the templates from catalog.js instead,
 * and Claude connected over MCP still breaks tasks down itself.
 */
import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import { config } from './config.js'
import { COMPANIES, TOPICS, TEMPLATES, normalizeCompany } from './catalog.js'

export const breakdownAvailable = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)

const Plan = z.object({
  topic: z.enum(Object.keys(TOPICS)),
  subtasks: z.array(z.object({
    title: z.string().describe('Short work step in imperative form, max. 80 characters'),
    note: z.string().describe('Optional: one sentence on what to watch out for; otherwise empty'),
  })),
})

// Stable system prompt (no dates or per-request text) so it can be cached
const SYSTEM = `You plan projects for a marketing and e-commerce specialist who works for two German companies:
- Wattstone GmbH (wattstone.de): solar PV as fence, wall and balcony – ZaunPV, WandPV, BalkonPV, flat-roof ballast systems. Shopify shop with configurator.
- Betonga GmbH (betonzaun.de, brand Betonzaun.de): concrete fences and wood-concrete fences with installation. Shopify shop with fence configurator.
Typical work: configurator and shop development, landing pages, promotions like Black Week, Meta and Google ads, renderings and technical drawings, infographics, SEO analysis and copy, Klaviyo newsletters, privacy/legal.

Break the task into the steps that are really needed to reach the goal:
- in the logical order (clarification and material first, then execution, then checking, review/sign-off by everyone involved, publishing or print/upload, evaluation if relevant),
- 5 to 14 steps, each a concrete work package that can be ticked off,
- specific to the company and topic, no generic filler,
- in English (keep German product and brand names as they are).
Also choose the matching topic.

Examples of typical sequences:
${Object.values(TEMPLATES).map((t) => `${t.label}: ${t.steps.join(' → ')}`).join('\n')}`

let client
/** For tests: use a client with a fake fetch */
export const setClient = (c) => { client = c }

export async function breakdownTask({ title, description = '', company = '' }) {
  if (!client && !breakdownAvailable()) throw new Error('Claude is not set up (ANTHROPIC_API_KEY missing)')
  client ??= new Anthropic()
  const firm = COMPANIES[normalizeCompany(company)]?.label ?? 'not specified'
  const response = await client.beta.messages.parse({
    model: config.claudeModel,
    max_tokens: 16000,
    output_config: { effort: 'medium', format: betaZodOutputFormat(Plan) },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{
      role: 'user',
      content: `Company: ${firm}\nTask: ${title}${description ? `\nDescription: ${description}` : ''}`,
    }],
  })
  if (response.stop_reason === 'refusal') throw new Error('Claude declined the request')
  if (!response.parsed_output) throw new Error('Claude returned no valid plan')
  const plan = response.parsed_output
  return {
    topic: plan.topic,
    subtasks: plan.subtasks.map((s) => ({ title: s.title.trim(), note: s.note.trim() })).filter((s) => s.title),
  }
}

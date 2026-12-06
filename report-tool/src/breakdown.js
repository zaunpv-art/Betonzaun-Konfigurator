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
    title: z.string().describe('Kurzer Arbeitsschritt im Imperativ/Nominalstil, max. 80 Zeichen'),
    note: z.string().describe('Optional: ein Satz, worauf zu achten ist; sonst leer'),
  })),
})

// Stable system prompt (no dates or per-request text) so it can be cached
const SYSTEM = `Du planst Projekte für eine Marketing- und E-Commerce-Mitarbeiterin, die für zwei Firmen arbeitet:
- Wattstone GmbH (wattstone.de): Photovoltaik als Zaun, Wand und Balkon – ZaunPV, WandPV, BalkonPV, Flachdach-Ballastsysteme. Shopify-Shop mit Konfigurator.
- Betonga GmbH (betonzaun.de, Marke Betonzaun.de): Betonzäune und Holz-Beton-Zäune mit Montage. Shopify-Shop mit Zaun-Konfigurator.
Typische Arbeit: Konfigurator- und Shop-Entwicklung, Landingpages, Aktionen wie Black Week, Meta- und Google-Anzeigen, Renderings und technische Zeichnungen, Infografiken, SEO-Analysen und Texte, Klaviyo-Newsletter, Datenschutz/Recht.

Zerlege die Aufgabe in die Schritte, die wirklich nötig sind, um das Ziel zu erreichen:
- in der logisch richtigen Reihenfolge (Klärung und Material zuerst, dann Umsetzung, dann Prüfung, Review/Freigabe durch alle Beteiligten, Veröffentlichen bzw. Druck/Upload, ggf. Auswertung),
- 5 bis 14 Schritte, jeder ein konkretes, abhakbares Arbeitspaket,
- passend zur Firma und zum Thema, ohne Allgemeinplätze,
- auf Deutsch.
Wähle außerdem das passende Thema (topic).

Beispiele für typische Abläufe:
${Object.values(TEMPLATES).map((t) => `${t.label}: ${t.steps.join(' → ')}`).join('\n')}`

let client
/** For tests: use a client with a fake fetch */
export const setClient = (c) => { client = c }

export async function breakdownTask({ title, description = '', company = '' }) {
  if (!client && !breakdownAvailable()) throw new Error('Claude ist nicht eingerichtet (ANTHROPIC_API_KEY fehlt)')
  client ??= new Anthropic()
  const firm = COMPANIES[normalizeCompany(company)]?.label ?? 'nicht angegeben'
  const response = await client.beta.messages.parse({
    model: config.claudeModel,
    max_tokens: 16000,
    output_config: { effort: 'medium', format: betaZodOutputFormat(Plan) },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{
      role: 'user',
      content: `Firma: ${firm}\nAufgabe: ${title}${description ? `\nBeschreibung: ${description}` : ''}`,
    }],
  })
  if (response.stop_reason === 'refusal') throw new Error('Claude hat die Anfrage abgelehnt')
  if (!response.parsed_output) throw new Error('Claude hat keinen gültigen Plan geliefert')
  const plan = response.parsed_output
  return {
    topic: plan.topic,
    subtasks: plan.subtasks.map((s) => ({ title: s.title.trim(), note: s.note.trim() })).filter((s) => s.title),
  }
}

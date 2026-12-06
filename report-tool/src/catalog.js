/**
 * Companies, topics and step templates for projects.
 *
 * Topics and templates follow the kind of work in the recent invoices
 * (configurator, landing pages, Black Week, Meta ads, renders, newsletters,
 * legal, SEO …). Edit freely: ids are stored with each task, labels are only
 * for display, and a task with an unknown topic id still shows (as the id).
 */

export const COMPANIES = {
  wattstone: { label: 'Wattstone GmbH', short: 'WS', site: 'wattstone.de' },
  betonga: { label: 'Betonga GmbH', short: 'BG', site: 'betonzaun.de' },
  beide: { label: 'Both companies', short: 'WS+BG' },
}
/** Companies with their own weekly report (own shop, ad accounts, recipients and e-mail look) */
export const REPORT_COMPANIES = ['wattstone', 'betonga']
/** Old ids that still arrive (stored data, older Claude prompts) */
const COMPANY_ALIASES = { betonzaun: 'betonga' }
export const normalizeCompany = (id) => {
  const v = String(id ?? '').trim().toLowerCase()
  return COMPANY_ALIASES[v] ?? v
}

/**
 * Topics, each with a colour that codes it everywhere (dashboard, e-mail).
 * Eight hues in this fixed order (a validated colourblind-safe categorical
 * palette: adjacent pairs stay apart for protan/deutan/tritan vision) plus a
 * neutral grey for "Other". Don't add a ninth hue – a new topic either
 * replaces one of these or goes under "Other". Colour is never the only
 * cue: every coloured mark sits next to the topic's name.
 */
export const TOPICS = {
  konfigurator: { label: 'Configurator, Shop & Tracking', color: '#257de0' }, // blue
  website:      { label: 'Website & Landing Pages',       color: '#f47230' }, // orange
  aktionen:     { label: 'Promotions & Campaigns',        color: '#00b894' }, // aqua
  ads:          { label: 'Ads (Meta / Google)',           color: '#f2a600' }, // yellow
  grafik:       { label: 'Renderings, Design & Print',    color: '#ee7fac' }, // magenta
  content:      { label: 'Content & SEO',                 color: '#008a17' }, // green
  newsletter:   { label: 'Newsletter & E-mail',           color: '#6a4ce2' }, // violet
  recht:        { label: 'Legal & Privacy',               color: '#ec4647' }, // red
  sonstiges:    { label: 'Other',                         color: '#8a8a85' }, // neutral
}
const OTHER_COLOR = '#8a8a85'

export const companyLabel = (id) => COMPANIES[id]?.label ?? id ?? ''
export const topicLabel = (id) => TOPICS[id]?.label ?? id ?? ''
export const topicColor = (id) => TOPICS[id]?.color ?? OTHER_COLOR

/**
 * Step templates: the usual order of work, ending with review, approval and
 * going live. Claude adapts them to the concrete task; without Claude the
 * dashboard offers them as a starting point.
 */
export const TEMPLATES = {
  print: {
    label: 'Catalogue / print product',
    topic: 'grafik',
    steps: [
      'Define goal, scope, audience and deadline',
      'Create product list and page plan (flatplan)',
      'Select images, commission missing renderings/photos',
      'Write copy (products, technical details, benefits)',
      'Have technical data and prices checked',
      'Design the layout',
      'Proofread',
      'Review and sign-off by everyone involved',
      'Apply changes',
      'Prepare print files (bleed, CMYK, PDF/X)',
      'Upload and link the online version',
      'Order printing and check the proof',
    ],
  },
  landingpage: {
    label: 'Landing page / website page',
    topic: 'website',
    steps: [
      'Define goal, audience and main keyword',
      'Analysis: shop, competitors, Search Console data',
      'Plan the block structure (wireframe)',
      'Write copy',
      'Select images and renderings',
      'Build the page (theme / EComposer)',
      'SEO: title, meta, schema, internal links',
      'Check tracking (GA4, Ads conversions, PostHog)',
      'Test on desktop and mobile',
      'Review and sign-off',
      'Publish and link from navigation/ads',
      'Evaluate data after 2 weeks',
    ],
  },
  ads: {
    label: 'Ad campaign',
    topic: 'ads',
    steps: [
      'Define goal, budget and timeframe',
      'Define audiences and messages',
      'Plan creatives (video, carousel, static)',
      'Design creatives in all formats',
      'Write ad copy',
      'Internal review and correction round',
      'Sign-off',
      'Set up campaign (UTM, check pixel/conversions)',
      'Go live',
      'Evaluate and optimise after 3–7 days',
      'Enter results in the report tool',
    ],
  },
  aktion: {
    label: 'Promotion / sale (e.g. Black Week)',
    topic: 'aktionen',
    steps: [
      'Define discount, period, conditions and products',
      'Create discount code or automatic discount in Shopify',
      'Build announcement bar (desktop and mobile)',
      'Design pop-up and hero slider',
      'Page/pop-up "Conditions & promotion products"',
      'Align newsletter and ads',
      'Test: discount in cart, mobile, checkout',
      'Sign-off',
      'Go live',
      'Check automatic switch-back',
      'Evaluate (revenue, codes, ads)',
    ],
  },
  newsletter: {
    label: 'Newsletter',
    topic: 'newsletter',
    steps: [
      'Define concept, goal and offer',
      'Subject lines and preview texts',
      'Write copy',
      'Design and images',
      'Create discount links with tracking',
      'Build HTML in Klaviyo',
      'Test send and check (mobile, links)',
      'Sign-off',
      'Schedule sending',
      'Evaluate (opens, clicks, revenue)',
    ],
  },
  renderings: {
    label: 'Renderings / technical drawings',
    topic: 'grafik',
    steps: [
      'Brief: products, variants, views, formats',
      'Check models and dimensions (incl. accessories)',
      'Define scenes and angles',
      'Render drafts',
      'Review and corrections',
      'Final renderings and drawings',
      'Export (PNG, WebP, SVG in all sizes)',
      'Sign-off',
      'Use in shop / configurator',
    ],
  },
  seo: {
    label: 'SEO / content',
    topic: 'content',
    steps: [
      'Analyse Search Console data',
      'Prioritise topics and gaps',
      'Brief and outline',
      'Write copy and check facts',
      'Create graphics',
      'Build page or blog post',
      'SEO technical: title, meta, schema, redirects',
      'Review and sign-off',
      'Publish and link internally',
      'Check rankings after 4 weeks',
    ],
  },
  feature: {
    label: 'Configurator / shop feature',
    topic: 'konfigurator',
    steps: [
      'Clarify requirement and goal',
      'Check current state on the live site',
      'Plan implementation',
      'Develop',
      'Connect tracking and conversions',
      'Test: desktop, mobile, cart, checkout',
      'Review and sign-off',
      'Go live (theme copy → live)',
      'Check the live site',
      'Write short documentation',
    ],
  },
  recht: {
    label: 'Legal / privacy',
    topic: 'recht',
    steps: [
      'Current-state analysis (GDPR, TDDDG, UWG, PAngV)',
      'Create list of measures',
      'Implement (consent, texts, policies)',
      'Test',
      'Review and sign-off (lawyer if needed)',
      'Go live',
      'Check the live site afterwards',
    ],
  },
}

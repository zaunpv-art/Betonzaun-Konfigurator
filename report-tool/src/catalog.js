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
  beide: { label: 'Beide Firmen', short: 'WS+BG' },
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
 * neutral grey for "Sonstiges". Don't add a ninth hue – a new topic either
 * replaces one of these or goes under "Sonstiges". Colour is never the only
 * cue: every coloured mark sits next to the topic's name.
 */
export const TOPICS = {
  konfigurator: { label: 'Konfigurator, Shop & Tracking', color: '#257de0' }, // blue
  website:      { label: 'Website & Landingpages',        color: '#f47230' }, // orange
  aktionen:     { label: 'Aktionen & Kampagnen',          color: '#00b894' }, // aqua
  ads:          { label: 'Werbeanzeigen (Meta / Google)', color: '#f2a600' }, // yellow
  grafik:       { label: 'Renderings, Grafik & Print',    color: '#ee7fac' }, // magenta
  content:      { label: 'Content & SEO',                 color: '#008a17' }, // green
  newsletter:   { label: 'Newsletter & E-Mail',           color: '#6a4ce2' }, // violet
  recht:        { label: 'Recht & Datenschutz',           color: '#ec4647' }, // red
  sonstiges:    { label: 'Sonstiges',                     color: '#8a8a85' }, // neutral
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
    label: 'Katalog / Print-Produkt',
    topic: 'grafik',
    steps: [
      'Ziel, Umfang, Zielgruppe und Termin festlegen',
      'Produktliste und Seitenplan (Seitenspiegel) erstellen',
      'Bilder auswählen, fehlende Renderings/Fotos beauftragen',
      'Texte schreiben (Produkte, Technik, Vorteile)',
      'Technische Daten und Preise prüfen lassen',
      'Layout gestalten',
      'Korrektur lesen',
      'Review und Freigabe durch alle Beteiligten',
      'Änderungen einarbeiten',
      'Druckdaten vorbereiten (Beschnitt, CMYK, PDF/X)',
      'Online-Version hochladen und verlinken',
      'Druck beauftragen und Probedruck prüfen',
    ],
  },
  landingpage: {
    label: 'Landingpage / Website-Seite',
    topic: 'website',
    steps: [
      'Ziel, Zielgruppe und Haupt-Keyword festlegen',
      'Analyse: Shop, Wettbewerb, Search-Console-Daten',
      'Struktur der Blöcke (Wireframe) festlegen',
      'Texte schreiben',
      'Bilder und Renderings auswählen',
      'Seite bauen (Theme / EComposer)',
      'SEO: Title, Meta, Schema, interne Links',
      'Tracking prüfen (GA4, Ads-Conversion, PostHog)',
      'Test auf Desktop und Mobil',
      'Review und Freigabe',
      'Veröffentlichen und in Navigation/Anzeigen verlinken',
      'Nach 2 Wochen Daten auswerten',
    ],
  },
  ads: {
    label: 'Anzeigen-Kampagne',
    topic: 'ads',
    steps: [
      'Ziel, Budget und Zeitraum festlegen',
      'Zielgruppen und Botschaften definieren',
      'Creatives konzipieren (Video, Karussell, statisch)',
      'Creatives in allen Formaten gestalten',
      'Anzeigentexte schreiben',
      'Interne Review und Korrekturrunde',
      'Freigabe',
      'Kampagne anlegen (UTM, Pixel/Conversions prüfen)',
      'Livegang',
      'Nach 3–7 Tagen auswerten und optimieren',
      'Ergebnis ins Report-Tool eintragen',
    ],
  },
  aktion: {
    label: 'Aktion / Sale (z. B. Black Week)',
    topic: 'aktionen',
    steps: [
      'Rabatt, Zeitraum, Bedingungen und Aktionsprodukte festlegen',
      'Rabattcode bzw. automatischen Rabatt in Shopify anlegen',
      'Ankündigungsleiste bauen (Desktop und Mobil)',
      'Pop-up und Hero-Slider gestalten',
      'Seite/Pop-up "Bedingungen & Aktionsprodukte"',
      'Newsletter und Anzeigen abstimmen',
      'Test: Rabatt im Warenkorb, Mobil, Checkout',
      'Freigabe',
      'Live schalten',
      'Automatisches Zurückschalten prüfen',
      'Auswertung (Umsatz, Codes, Anzeigen)',
    ],
  },
  newsletter: {
    label: 'Newsletter',
    topic: 'newsletter',
    steps: [
      'Konzept, Ziel und Angebot festlegen',
      'Betreffzeilen und Vorschautexte',
      'Texte schreiben',
      'Design und Bilder',
      'Rabatt-Links mit Tracking anlegen',
      'HTML in Klaviyo bauen',
      'Testversand und Check (Mobil, Links)',
      'Freigabe',
      'Versand planen',
      'Auswertung (Öffnungen, Klicks, Umsatz)',
    ],
  },
  renderings: {
    label: 'Renderings / technische Zeichnungen',
    topic: 'grafik',
    steps: [
      'Briefing: Produkte, Varianten, Ansichten, Formate',
      'Modelle und Maße prüfen (inkl. Zubehör)',
      'Szenen und Perspektiven festlegen',
      'Entwürfe rendern',
      'Review und Korrekturen',
      'Finale Renderings und Zeichnungen',
      'Export (PNG, WebP, SVG in allen Größen)',
      'Freigabe',
      'Im Shop / Konfigurator einsetzen',
    ],
  },
  seo: {
    label: 'SEO / Content',
    topic: 'content',
    steps: [
      'Search-Console-Daten auswerten',
      'Themen und Lücken priorisieren',
      'Briefing und Gliederung',
      'Texte schreiben und Fakten prüfen',
      'Grafiken erstellen',
      'Seite oder Blogpost bauen',
      'SEO-Technik: Title, Meta, Schema, Redirects',
      'Review und Freigabe',
      'Veröffentlichen und intern verlinken',
      'Rankings nach 4 Wochen prüfen',
    ],
  },
  feature: {
    label: 'Konfigurator- / Shop-Funktion',
    topic: 'konfigurator',
    steps: [
      'Anforderung und Ziel klären',
      'Ist-Zustand auf der Live-Seite prüfen',
      'Umsetzung planen',
      'Entwickeln',
      'Tracking und Conversions anbinden',
      'Testen: Desktop, Mobil, Warenkorb, Checkout',
      'Review und Freigabe',
      'Live stellen (Theme-Kopie → Live)',
      'Live-Seite kontrollieren',
      'Kurz dokumentieren',
    ],
  },
  recht: {
    label: 'Recht / Datenschutz',
    topic: 'recht',
    steps: [
      'Ist-Analyse (DSGVO, TDDDG, UWG, PAngV)',
      'Maßnahmenliste erstellen',
      'Umsetzen (Consent, Texte, Richtlinien)',
      'Testen',
      'Prüfung und Freigabe (ggf. Anwalt)',
      'Live stellen',
      'Nachkontrolle der Live-Seite',
    ],
  },
}

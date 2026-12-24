import fs from 'node:fs';
import path from 'node:path';

export type HardwareCategory = 'CPU' | 'Video Card' | 'Hard Drive' | 'RAM';

export type StoreId =
  | 'lifeinformatica'
  | 'alternate_es'
  | 'ldlc_es'
  | 'reichelt_es'
  | 'materiel_net'
  | 'pccomponentes'
  | 'mediamarkt'
  | 'appinformatica'
  | 'coolmod'
  | 'amazon_es'
  | 'idealo_es';

export type PriceConfidence = 'high' | 'medium' | 'low' | 'none';

export interface ScrapedSource {
  url: string;
  title: string;
}

export interface LiveStoreOffer {
  id: string;
  componentId: string;
  storeId: StoreId;
  variant: string;
  priceEur: number;
  shippingEur: number | null;
  condition: 'new' | 'refurbished';
  sellerType: 'store' | 'marketplace';
  sellerName: string;
  inStock: boolean;
  checkedAtIso: string;
  url: string;
  priceSource: 'direct_html' | 'search_index';
}

export interface PriceValidationStats {
  medianPriceEur: number | null;
  meanPriceEur: number | null;
  lowestTotalEur: number | null;
  sampleCount: number;
  discardedCount: number;
  confidence: PriceConfidence;
  checkedAtIso: string | null;
}

export interface ScrapedComponent {
  id: string;
  category: HardwareCategory;
  name: string;
  brand: string;
  benchmarkScore: number;
  secondaryMetricValue: string;
  specs: string[];
  releaseYear: number;
  summary: string;
  passmarkUrl: string;
  offers: LiveStoreOffer[];
  priceStats?: PriceValidationStats;
}

export interface PriceSyncStatus {
  running: boolean;
  completed: number;
  total: number;
  foundWithPrice: number;
  updatedAtIso: string | null;
}

export interface PassMarkRankingPayload {
  category: HardwareCategory;
  checkedAtIso: string;
  nextRefreshIso: string;
  cached: boolean;
  sourceUrl: string;
  components: ScrapedComponent[];
  sources: ScrapedSource[];
  priceSync: PriceSyncStatus;
}

export interface StoreCheckStatus {
  storeId: StoreId;
  storeName: string;
  status: 'ok' | 'no_match' | 'blocked' | 'error';
  offersFound: number;
  note: string;
  searchUrl: string;
}

export interface LivePricesPayload {
  componentId: string;
  name: string;
  category: HardwareCategory;
  checkedAtIso: string;
  offers: LiveStoreOffer[];
  storeStatuses: StoreCheckStatus[];
  sources: ScrapedSource[];
  priceStats: PriceValidationStats;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PASSMARK_TTL_MS = 24 * 60 * 60 * 1000;
const PASSMARK_CACHE_FILE = path.resolve(process.cwd(), '.cache', 'passmark-rankings.json');

// Minimum realistic retail price per category (prevents thermal paste, cables or fake listings)
const CATEGORY_MIN_PRICE_EUR: Record<HardwareCategory, number> = {
  CPU: 45,
  'Video Card': 120,
  'Hard Drive': 25,
  RAM: 25,
};

// Hardcoded allowlist of PassMark HTML pages (no user-supplied URLs — prevents SSRF)
const PASSMARK_SOURCES: Record<
  HardwareCategory,
  {url: string; title: string; unitLabel: string; summaryLabel: string}
> = {
  CPU: {
    url: 'https://www.cpubenchmark.net/high_end_cpus.html',
    title: 'PassMark CPU Benchmarks - High End CPUs',
    unitLabel: 'CPU Mark',
    summaryLabel: 'Procesador de alto rendimiento del ranking PassMark.',
  },
  'Video Card': {
    url: 'https://www.videocardbenchmark.net/high_end_gpus.html',
    title: 'PassMark GPU Benchmarks - High End Video Cards',
    unitLabel: 'G3D Mark',
    summaryLabel: 'Tarjeta gráfica del ranking PassMark G3D Mark.',
  },
  'Hard Drive': {
    url: 'https://www.harddrivebenchmark.net/high_end_drives.html',
    title: 'PassMark SSD / Disk Benchmarks - High End Drives',
    unitLabel: 'Disk Mark',
    summaryLabel: 'Unidad de almacenamiento del ranking PassMark Disk Mark.',
  },
  RAM: {
    url: 'https://www.memorybenchmark.net/read_uncached_ddr5.html',
    title: 'PassMark DDR5 Memory Read Performance Charts',
    unitLabel: 'MB/s (lectura DDR5)',
    summaryLabel: 'Módulo DDR5 del ranking PassMark Memory Read.',
  },
};

const STORE_META: Record<
  StoreId,
  {name: string; searchBaseUrl: string; allowedHost: string}
> = {
  lifeinformatica: {
    name: 'LIFE Informàtica',
    searchBaseUrl: 'https://lifeinformatica.com/?post_type=product&s=',
    allowedHost: 'lifeinformatica.com',
  },
  reichelt_es: {
    name: 'Reichelt España',
    searchBaseUrl: 'https://www.reichelt.com/es/es/index.html?ACTION=446&q=',
    allowedHost: 'reichelt.com',
  },
  alternate_es: {
    name: 'Alternate España',
    searchBaseUrl: 'https://www.alternate.es/listing.xhtml?q=',
    allowedHost: 'alternate.es',
  },
  ldlc_es: {
    name: 'LDLC España',
    searchBaseUrl: 'https://www.ldlc.com/es-es/buscar/',
    allowedHost: 'ldlc.com',
  },
  materiel_net: {
    name: 'Materiel.net (envío ES)',
    searchBaseUrl: 'https://www.materiel.net/recherche/',
    allowedHost: 'materiel.net',
  },
  pccomponentes: {
    name: 'PcComponentes',
    searchBaseUrl: 'https://www.pccomponentes.com/buscar/?query=',
    allowedHost: 'pccomponentes.com',
  },
  mediamarkt: {
    name: 'MediaMarkt',
    searchBaseUrl: 'https://www.mediamarkt.es/es/search.html?query=',
    allowedHost: 'mediamarkt.es',
  },
  appinformatica: {
    name: 'APP Informática',
    searchBaseUrl: 'https://www.appinformatica.com/buscar?q=',
    allowedHost: 'appinformatica.com',
  },
  coolmod: {
    name: 'Coolmod',
    searchBaseUrl: 'https://www.coolmod.com/buscar/?q=',
    allowedHost: 'coolmod.com',
  },
  amazon_es: {
    name: 'Amazon España',
    searchBaseUrl: 'https://www.amazon.es/s?k=',
    allowedHost: 'amazon.es',
  },
  idealo_es: {
    name: 'idealo.es',
    searchBaseUrl: 'https://www.idealo.es/resultados.html?q=',
    allowedHost: 'idealo.es',
  },
};

const MAX_REDIRECTS = 3;
const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024;
const PASSMARK_MAX_HTML_BYTES = 4 * 1024 * 1024;
const LIVE_PRICES_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_LIVE_PRICES_CACHE_ENTRIES = 200;
const MAX_GLOBAL_SCRAPE_CONCURRENCY = 8;
const MAX_GLOBAL_SCRAPE_QUEUE = 64;

const ALLOWED_OUTBOUND_DOMAINS: readonly string[] = [
  'cpubenchmark.net',
  'videocardbenchmark.net',
  'harddrivebenchmark.net',
  'memorybenchmark.net',
  'html.duckduckgo.com',
  'duckduckgo.com',
  ...Object.values(STORE_META).map((m) => m.allowedHost),
];

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  if (/^192\.168\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function isAllowedOutboundUrl(
  rawUrl: string,
  allowedDomains: readonly string[] = ALLOWED_OUTBOUND_DOMAINS
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || isPrivateOrLocalHost(host)) return false;
  return allowedDomains.some((domain) => {
    const normalized = domain.toLowerCase().replace(/^\./, '');
    return host === normalized || host.endsWith(`.${normalized}`);
  });
}

/**
 * Returns 0 ONLY when free shipping is explicitly confirmed in the listing text
 * without negations or minimum-spend conditions. Returns null otherwise.
 */
export function detectConfirmedFreeShipping(rawText: string): 0 | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (
    /\b(?:sin|no|nunca)\s+(?:env[ií]o|portes?)\s+(?:gratis|gratuit[oa]s?)\b/i.test(text) ||
    /\b(?:env[ií]o|portes?)\s+(?:gratis|gratuit[oa]s?)\s+(?:desde|a partir de|en pedidos|por compras|superior(?:es)? a)\b/i.test(
      text
    )
  ) {
    return null;
  }
  if (
    /\b(?:env[ií]o|portes?)\s+(?:gratis|gratuit[oa]s?)\b/i.test(text) ||
    /\b(?:env[ií]o|portes?)\s+0(?:[.,]00)?\s*€(?=\s|$|[.,;)|·\-])/i.test(text)
  ) {
    return 0;
  }
  return null;
}

let activeScrapeRequests = 0;
let peakActiveScrapeRequests = 0;
const scrapeWaitQueue: Array<() => void> = [];

async function acquireScrapeSlot(): Promise<void> {
  if (activeScrapeRequests < MAX_GLOBAL_SCRAPE_CONCURRENCY) {
    activeScrapeRequests++;
    if (activeScrapeRequests > peakActiveScrapeRequests) {
      peakActiveScrapeRequests = activeScrapeRequests;
    }
    return;
  }
  if (scrapeWaitQueue.length >= MAX_GLOBAL_SCRAPE_QUEUE) {
    throw new Error('Demasiadas consultas de precios en curso. Inténtalo en unos segundos.');
  }
  await new Promise<void>((resolve) => {
    scrapeWaitQueue.push(() => {
      activeScrapeRequests++;
      if (activeScrapeRequests > peakActiveScrapeRequests) {
        peakActiveScrapeRequests = activeScrapeRequests;
      }
      resolve();
    });
  });
}

function releaseScrapeSlot(): void {
  activeScrapeRequests = Math.max(0, activeScrapeRequests - 1);
  const next = scrapeWaitQueue.shift();
  if (next) {
    next();
  }
}

function buildSearchUrl(storeId: StoreId, query: string): string {
  const base = STORE_META[storeId].searchBaseUrl;
  if (storeId === 'ldlc_es' || storeId === 'materiel_net') {
    return `${base}${encodeURIComponent(query)}/`;
  }
  return `${base}${encodeURIComponent(query)}`;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&euro;/gi, '€')
    .replace(/&trade;|™/gi, '™')
    .replace(/&reg;|®/gi, '®')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '));
}

function sanitizeHttpUrl(raw: string, base?: string): string | null {
  try {
    const parsed = base ? new URL(raw, base) : new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function slugifyId(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function inferBrand(name: string, category: HardwareCategory): string {
  const upper = name.toUpperCase();
  if (upper.startsWith('AMD') || upper.includes('RYZEN') || upper.includes('EPYC') || upper.includes('RADEON')) {
    return 'AMD';
  }
  if (upper.startsWith('INTEL') || upper.includes('CORE ') || upper.includes('XEON') || upper.includes('ARC ')) {
    return 'Intel';
  }
  if (upper.includes('NVIDIA') || upper.includes('GEFORCE') || upper.includes('RTX') || upper.includes('GTX') || upper.includes('QUADRO')) {
    return 'NVIDIA';
  }
  if (upper.includes('SAMSUNG')) return 'Samsung';
  if (upper.includes('CRUCIAL') || upper.includes('MICRON')) return 'Crucial';
  if (upper.includes('KINGSTON') || upper.includes('FURY')) return 'Kingston';
  if (upper.includes('CORSAIR')) return 'Corsair';
  if (upper.includes('G.SKILL') || upper.includes('GSKILL')) return 'G.Skill';
  if (upper.includes('WD ') || upper.includes('WESTERN DIGITAL')) return 'WD';
  if (upper.includes('SEAGATE')) return 'Seagate';
  if (upper.includes('SABRENT')) return 'Sabrent';
  if (upper.includes('PNY')) return 'PNY';
  if (upper.includes('LEXAR')) return 'Lexar';
  if (upper.includes('KIOXIA')) return 'Kioxia';
  if (upper.includes('SK HYNIX') || upper.includes('HYNIX')) return 'SK Hynix';
  if (upper.includes('APPLE')) return 'Apple';
  if (upper.includes('TEAM') || upper.includes('T-FORCE')) return 'TeamGroup';
  if (upper.includes('ADATA') || upper.includes('XPG')) return 'ADATA';
  if (upper.includes('V-COLOR')) return 'V-Color';
  if (category === 'RAM') return name.split(' ')[0] || 'DDR5';
  return name.split(' ')[0] || 'Hardware';
}

function parseEuropeanPrice(raw: string): number | null {
  const cleaned = decodeHtmlEntities(raw).replace(/[€\s]/g, '');
  if (!cleaned) return null;
  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized =
      cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }
  const match = normalized.match(/\d+(?:\.\d{1,2})?/);
  if (!match) return null;
  const num = Number(match[0]);
  if (!Number.isFinite(num) || num <= 0 || num > 50000) return null;
  return Number(num.toFixed(2));
}

function buildMatchTokens(componentName: string): string[] {
  const noise = new Set([
    'processor',
    'procesador',
    'graphics',
    'video',
    'card',
    'ssd',
    'nvme',
    'hdd',
    'drive',
    'ram',
    'ddr4',
    'ddr5',
    'memory',
    'technology',
    'inc',
    'ltd',
    'with',
    'for',
    'the',
    'and',
    'mhz',
    'geforce',
    'radeon',
  ]);
  return componentName
    .toLowerCase()
    .replace(/[®™()]/g, ' ')
    .split(/[^a-z0-9.+-]+/)
    .filter((tok) => tok.length >= 2 && !noise.has(tok) && !/^\d+(gb|tb)$/.test(tok))
    .slice(0, 6);
}

function extractCapacityToken(text: string): string | null {
  const m = text.toLowerCase().match(/\b(\d+(?:\.\d+)?)\s*(tb|gb)\b/);
  if (!m) return null;
  return `${m[1]}${m[2]}`;
}

function isRelevantOfferTitle(
  title: string,
  componentName: string,
  category: HardwareCategory
): boolean {
  const lower = title.toLowerCase();

  // Reject complete PCs, towers, laptops, bundles, accessories & fake/box-only items
  const globalReject =
    /\b(pc\s+gaming|pc\s+office|pc\s+profesional|pc\s+workstation|pc\s+sobremesa|pc\s+de\s+sobremesa|pc\s+completo|pc\s+montado|pc\s+pro|pc\s+elite|mini\s+pc|ilife\s+professional|ilife\s+gaming|ordenador|port[aá]til|laptop|notebook|workstation|barebone|torre\s+gaming|torre\s+sobremesa|torre\s+pc|servidor\s+completo|equipo\s+completo|kit\s+de\s+actualizaci[oó]n|pack\s+gaming|bundle|caja\s+vac[ií]a|solo\s+caja|empty\s+box|pasta\s+t[eé]rmica|licencia)\b/i;
  if (globalReject.test(lower)) {
    return false;
  }
  if (
    category === 'CPU' &&
    /\b(disipador|cooler|refrigeraci[oó]n|placa\s+base|ventilador|soporte|pc\s+pro|pc\s+elite|mini\s+pc|imac|mac\s+studio)\b/i.test(lower)
  ) {
    return false;
  }
  if (
    category === 'Video Card' &&
    /\b(soporte\s+gpu|cable\s+riser|riser|bloque\s+de\s+agua|waterblock|backplate|adaptador|mini\s+pc|e-gpu|caja\s+externa|funda|ventilador\s+repuesto|refrigeraci[oó]n\s+l[ií]quida\s+gpu)\b/i.test(lower)
  ) {
    return false;
  }
  if (
    category === 'Hard Drive' &&
    /\b(carcasa|adaptador|soporte|caja\s+externa|disipador\s+solo|heatsink\s+only|dock|clonador|nas\s+\d+\s*bah[ií]as|cable\s+sata)\b/i.test(lower)
  ) {
    return false;
  }
  if (
    category === 'RAM' &&
    /\b(placa\s+base|mini\s+pc|servidor\s+completo|disipador\s+ram|so-dimm)\b/i.test(lower) &&
    !/so-dimm/i.test(componentName)
  ) {
    return false;
  }

  // Match storage/memory capacity strictly when specified in PassMark name (e.g., 2TB must not match 1TB or 4TB)
  if (category === 'Hard Drive' || category === 'RAM') {
    const expectedCap = extractCapacityToken(componentName);
    if (expectedCap) {
      const capRegex = new RegExp(`\\b${expectedCap.replace(/(\d)(tb|gb)/, '$1\\s*$2')}\\b`, 'i');
      if (!capRegex.test(lower)) {
        return false;
      }
    }
  }

  const tokens = buildMatchTokens(componentName);
  if (tokens.length === 0) return true;

  // Require key numeric model identifiers (e.g. 7800x3d, 5080, 990) to match
  const modelTokens = tokens.filter((t) => /\d/.test(t));
  if (modelTokens.length > 0) {
    const matchedModels = modelTokens.filter((t) => lower.includes(t));
    if (matchedModels.length === 0) return false;
    // Prevent "RTX 5090 D" matching plain "RTX 5090" or "5080 Ti" matching "5080" incorrectly when distinguishable
    if (category === 'Video Card') {
      const wantTi = /\bti\b/i.test(componentName);
      const hasTi = /\bti\b/i.test(lower);
      const wantSuper = /\bsuper\b/i.test(componentName);
      const hasSuper = /\bsuper\b/i.test(lower);
      if (wantTi !== hasTi || wantSuper !== hasSuper) return false;
    }
  }

  const matchedCount = tokens.filter((t) => lower.includes(t)).length;
  return matchedCount >= Math.min(2, tokens.length);
}

// ---------- Anti-Fake Statistical Price Validation (Median / Trimmed Mean) ----------

function computeMedian(sortedValues: number[]): number {
  if (sortedValues.length === 0) return 0;
  const mid = Math.floor(sortedValues.length / 2);
  if (sortedValues.length % 2 === 1) {
    return sortedValues[mid];
  }
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

function validateOffersAgainstMedian(
  rawOffers: LiveStoreOffer[],
  category: HardwareCategory,
  checkedAtIso: string
): {verifiedOffers: LiveStoreOffer[]; stats: PriceValidationStats} {
  const minFloor = CATEGORY_MIN_PRICE_EUR[category];

  // Step 1: Hard sanity floor + URL deduplication
  const seenUrls = new Set<string>();
  const saneOffers: LiveStoreOffer[] = [];
  for (const offer of rawOffers) {
    if (!Number.isFinite(offer.priceEur) || offer.priceEur < minFloor || offer.priceEur > 40000) {
      continue;
    }
    if (seenUrls.has(offer.url)) continue;
    seenUrls.add(offer.url);
    saneOffers.push(offer);
  }

  const discardedFloor = rawOffers.length - saneOffers.length;

  if (saneOffers.length === 0) {
    return {
      verifiedOffers: [],
      stats: {
        medianPriceEur: null,
        meanPriceEur: null,
        lowestTotalEur: null,
        sampleCount: 0,
        discardedCount: discardedFloor,
        confidence: 'none',
        checkedAtIso,
      },
    };
  }

  // Prefer in-stock offers to build reference median when we have enough
  const inStockOffers = saneOffers.filter((o) => o.inStock);
  const referencePool = inStockOffers.length >= 2 ? inStockOffers : saneOffers;
  const refPrices = referencePool.map((o) => o.priceEur).sort((a, b) => a - b);
  const rawMedian = computeMedian(refPrices);

  let verified: LiveStoreOffer[] = [];
  let confidence: PriceConfidence = 'none';

  if (saneOffers.length >= 3) {
    // Reject scam/wrong-product lows (< 52% of median) and full-PC/bundle highs (> 165% of median)
    const lowBound = Math.max(minFloor, rawMedian * 0.52);
    const highBound = rawMedian * 1.65;
    verified = saneOffers.filter((o) => o.priceEur >= lowBound && o.priceEur <= highBound);

    if (verified.length === 0) {
      // Fallback safely to the item closest to the median
      const closest = [...saneOffers].sort(
        (a, b) => Math.abs(a.priceEur - rawMedian) - Math.abs(b.priceEur - rawMedian)
      )[0];
      verified = closest ? [closest] : [];
    }

    const storeCount = new Set(verified.map((o) => o.storeId)).size;
    confidence = storeCount >= 3 ? 'high' : storeCount >= 2 ? 'medium' : 'low';
  } else if (saneOffers.length === 2) {
    const sorted = [...saneOffers].sort((a, b) => a.priceEur - b.priceEur);
    const ratio = sorted[1].priceEur / sorted[0].priceEur;
    if (ratio > 2.4) {
      // Big discrepancy between the only 2 offers: trust direct HTML over search index snippet, else higher realistic retail price
      const directOnly = sorted.filter((o) => o.priceSource === 'direct_html');
      if (directOnly.length === 1) {
        verified = directOnly;
      } else {
        verified = [sorted[0].priceEur < minFloor * 2 ? sorted[1] : sorted[0]];
      }
      confidence = 'low';
    } else {
      verified = sorted;
      confidence = 'medium';
    }
  } else {
    // Single offer: accept direct HTML listings or search-index listings comfortably above floor
    const only = saneOffers[0];
    if (only.priceSource === 'direct_html' || only.priceEur >= minFloor * 2) {
      verified = [only];
      confidence = 'low';
    }
  }

  verified.sort((a, b) => {
    const aKnown = a.shippingEur !== null && Number.isFinite(a.shippingEur);
    const bKnown = b.shippingEur !== null && Number.isFinite(b.shippingEur);
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    const aTotal = aKnown ? a.priceEur + (a.shippingEur as number) : a.priceEur;
    const bTotal = bKnown ? b.priceEur + (b.shippingEur as number) : b.priceEur;
    return aTotal - bTotal;
  });

  const verifiedPrices = verified.map((o) => o.priceEur).sort((a, b) => a - b);
  const medianPriceEur =
    verifiedPrices.length > 0 ? Number(computeMedian(verifiedPrices).toFixed(2)) : null;
  const meanPriceEur =
    verifiedPrices.length > 0
      ? Number(
          (verifiedPrices.reduce((sum, p) => sum + p, 0) / verifiedPrices.length).toFixed(2)
        )
      : null;
  const knownOffers = verified.filter((o) => o.shippingEur !== null && Number.isFinite(o.shippingEur));
  const bestKnown = knownOffers.find((o) => o.inStock) ?? knownOffers[0] ?? null;
  const lowestTotalEur = bestKnown
    ? Number((bestKnown.priceEur + (bestKnown.shippingEur as number)).toFixed(2))
    : null;

  return {
    verifiedOffers: verified,
    stats: {
      medianPriceEur,
      meanPriceEur,
      lowestTotalEur,
      sampleCount: verified.length,
      discardedCount: rawOffers.length - verified.length,
      confidence,
      checkedAtIso,
    },
  };
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const declaredLen = response.headers.get('content-length');
  if (declaredLen) {
    const parsedLen = Number(declaredLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new Error(`Respuesta HTTP demasiado grande (${parsedLen} bytes > ${maxBytes}).`);
    }
  }

  if (!response.body) {
    const text = await response.text();
    const byteLen = Buffer.byteLength(text, 'utf8');
    if (byteLen > maxBytes) {
      throw new Error(`Respuesta HTTP excede el límite (${byteLen} bytes > ${maxBytes}).`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`Respuesta HTTP excede el límite (${totalBytes} bytes > ${maxBytes}).`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

export async function fetchHtmlWithGuards(
  url: string,
  options?: {
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    allowedDomains?: readonly string[];
    fetchImpl?: typeof fetch;
  }
): Promise<{status: number; html: string; finalUrl: string; redirectsFollowed: number}> {
  const timeoutMs = options?.timeoutMs ?? 8000;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_HTML_BYTES;
  const maxRedirects = options?.maxRedirects ?? MAX_REDIRECTS;
  const allowedDomains = options?.allowedDomains ?? ALLOWED_OUTBOUND_DOMAINS;
  const fetchFn = options?.fetchImpl ?? fetch;

  await acquireScrapeSlot();
  try {
    let currentUrl = url;
    let redirectsFollowed = 0;

    while (true) {
      if (!isAllowedOutboundUrl(currentUrl, allowedDomains)) {
        throw new Error(`Destino HTTP no permitido por política de scraping: ${currentUrl}`);
      }

      const response = await fetchFn(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
          'Cache-Control': 'no-cache',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const isRedirect =
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308;

      if (isRedirect) {
        if (redirectsFollowed >= maxRedirects) {
          throw new Error(`Demasiadas redirecciones HTTP (máx. ${maxRedirects}).`);
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new Error('Redirección HTTP sin cabecera Location.');
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new Error('Cabecera Location inválida en redirección HTTP.');
        }
        if (!isAllowedOutboundUrl(nextUrl, allowedDomains)) {
          throw new Error(`Redirección bloqueada hacia host no permitido: ${nextUrl}`);
        }
        currentUrl = nextUrl;
        redirectsFollowed++;
        continue;
      }

      const html = await readResponseTextWithLimit(response, maxBytes);
      return {status: response.status, html, finalUrl: currentUrl, redirectsFollowed};
    }
  } finally {
    releaseScrapeSlot();
  }
}

async function fetchHtml(
  url: string,
  timeoutMs = 8000,
  maxBytes = DEFAULT_MAX_HTML_BYTES
): Promise<{status: number; html: string}> {
  const {status, html} = await fetchHtmlWithGuards(url, {timeoutMs, maxBytes});
  return {status, html};
}

// ---------- Direct Real-Time Store HTML Scrapers ----------

async function scrapeLifeInformatica(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; status: StoreCheckStatus}> {
  const searchUrl = buildSearchUrl('lifeinformatica', componentName);
  try {
    const {status, html} = await fetchHtml(searchUrl, 7500);
    if (status === 403 || status === 503 || /just a moment|cloudflare/i.test(html.slice(0, 2000))) {
      return {
        offers: [],
        status: {
          storeId: 'lifeinformatica',
          storeName: STORE_META.lifeinformatica.name,
          status: 'blocked',
          offersFound: 0,
          note: 'Protección antibots activa',
          searchUrl,
        },
      };
    }

    const cards =
      html.match(/<li[^>]*class="[^"]*\bproduct\b[^"]*\btype-product\b[^"]*"[^>]*>[\s\S]*?<\/li>/gi) ??
      [];
    const offers: LiveStoreOffer[] = [];
    const seenUrls = new Set<string>();

    for (const card of cards) {
      const linkMatch = card.match(/<a[^>]*href="(https:\/\/lifeinformatica\.com\/tienda\/[^"]+)"/i);
      const titleMatch =
        card.match(/<h2[^>]*class="[^"]*woocommerce-loop-product__title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i) ||
        card.match(/alt="([^"]{6,180})"/i);
      if (!linkMatch || !titleMatch) continue;

      const url = sanitizeHttpUrl(decodeHtmlEntities(linkMatch[1]));
      const variant = stripTags(titleMatch[1]).slice(0, 160);
      if (!url || !variant || seenUrls.has(url)) continue;
      if (!isRelevantOfferTitle(variant, componentName, category)) continue;

      // Prefer <ins> discounted WooCommerce <bdi> price (handles nested currency <span>)
      const insBdiMatch = card.match(/<ins[\s\S]*?<bdi[^>]*>([\s\S]*?)<\/bdi>/i);
      const amtBdiMatch = card.match(
        /class="[^"]*woocommerce-Price-amount[^"]*"[^>]*>\s*<bdi[^>]*>([\s\S]*?)<\/bdi>/i
      );
      const rawPriceText = insBdiMatch
        ? stripTags(insBdiMatch[1])
        : amtBdiMatch
          ? stripTags(amtBdiMatch[1])
          : '';
      const priceEur = rawPriceText ? parseEuropeanPrice(rawPriceText) : null;
      if (priceEur === null) continue;

      const inStock = !/outofstock|agotado|sin stock/i.test(card);
      const isRefurb = /reacondicionado|outlet|refurbished|km\s*0/i.test(variant);
      seenUrls.add(url);

      offers.push({
        id: `${componentId}-life-${offers.length + 1}`,
        componentId,
        storeId: 'lifeinformatica',
        variant,
        priceEur,
        shippingEur: detectConfirmedFreeShipping(stripTags(card)),
        condition: isRefurb ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META.lifeinformatica.name,
        inStock,
        checkedAtIso,
        url,
        priceSource: 'direct_html',
      });
      if (offers.length >= 3) break;
    }

    return {
      offers,
      status: {
        storeId: 'lifeinformatica',
        storeName: STORE_META.lifeinformatica.name,
        status: offers.length > 0 ? 'ok' : 'no_match',
        offersFound: offers.length,
        note: offers.length > 0 ? 'HTML en tiempo real' : 'Sin coincidencias directas',
        searchUrl,
      },
    };
  } catch {
    return {
      offers: [],
      status: {
        storeId: 'lifeinformatica',
        storeName: STORE_META.lifeinformatica.name,
        status: 'error',
        offersFound: 0,
        note: 'Tiempo de espera agotado',
        searchUrl,
      },
    };
  }
}

async function scrapeReicheltEs(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; status: StoreCheckStatus}> {
  const searchUrl = buildSearchUrl('reichelt_es', componentName);
  try {
    const {status, html} = await fetchHtml(searchUrl, 7500);
    if (status === 403 || status === 503 || /just a moment|cloudflare/i.test(html.slice(0, 2000))) {
      return {
        offers: [],
        status: {
          storeId: 'reichelt_es',
          storeName: STORE_META.reichelt_es.name,
          status: 'blocked',
          offersFound: 0,
          note: 'Protección antibots activa',
          searchUrl,
        },
      };
    }

    const blocks = html.split(/itemtype="http:\/\/schema\.org\/Product"/i).slice(1);
    const offers: LiveStoreOffer[] = [];
    const seenUrls = new Set<string>();

    for (const block of blocks) {
      const slice = block.slice(0, 5500);
      const nameMatch = slice.match(/<meta\s+itemprop="name"\s+content="([^"]+)"/i);
      const urlMatch = slice.match(/href="(https:\/\/www\.reichelt\.com\/es\/es\/shop\/producto\/[^"]+)"/i);
      const priceMatch = slice.match(/<p[^>]*class="[^"]*productPrice[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
      if (!nameMatch || !urlMatch || !priceMatch) continue;

      const url = sanitizeHttpUrl(decodeHtmlEntities(urlMatch[1]));
      const variant = decodeHtmlEntities(nameMatch[1]).slice(0, 160);
      if (!url || !variant || seenUrls.has(url)) continue;
      if (!isRelevantOfferTitle(variant, componentName, category)) continue;

      // Reichelt renders `289,<sup class="productPriceUp">69</sup> €`
      const rawPrice = priceMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, '');
      const priceEur = parseEuropeanPrice(rawPrice);
      if (priceEur === null) continue;

      const inStock = !/agotado|no disponible|nicht lieferbar|descatalogado/i.test(slice);
      const isRefurb = /reacondicionado|outlet|refurbished|b-ware/i.test(variant);
      seenUrls.add(url);

      offers.push({
        id: `${componentId}-rei-${offers.length + 1}`,
        componentId,
        storeId: 'reichelt_es',
        variant,
        priceEur,
        shippingEur: detectConfirmedFreeShipping(stripTags(slice)),
        condition: isRefurb ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META.reichelt_es.name,
        inStock,
        checkedAtIso,
        url,
        priceSource: 'direct_html',
      });
      if (offers.length >= 3) break;
    }

    return {
      offers,
      status: {
        storeId: 'reichelt_es',
        storeName: STORE_META.reichelt_es.name,
        status: offers.length > 0 ? 'ok' : 'no_match',
        offersFound: offers.length,
        note: offers.length > 0 ? 'HTML en tiempo real' : 'Sin coincidencias directas',
        searchUrl,
      },
    };
  } catch {
    return {
      offers: [],
      status: {
        storeId: 'reichelt_es',
        storeName: STORE_META.reichelt_es.name,
        status: 'error',
        offersFound: 0,
        note: 'Tiempo de espera agotado',
        searchUrl,
      },
    };
  }
}

async function scrapeAlternateEs(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; status: StoreCheckStatus}> {
  const searchUrl = buildSearchUrl('alternate_es', componentName);
  try {
    const {status, html} = await fetchHtml(searchUrl, 7500);
    if (status === 403 || status === 503 || /just a moment|cloudflare/i.test(html.slice(0, 2000))) {
      return {
        offers: [],
        status: {
          storeId: 'alternate_es',
          storeName: STORE_META.alternate_es.name,
          status: 'blocked',
          offersFound: 0,
          note: 'Protección antibots activa',
          searchUrl,
        },
      };
    }

    const cards = html.match(/<a\s+href="\/[^"]*\/html\/product\/\d+"[\s\S]*?<\/a>/gi) ?? [];
    const offers: LiveStoreOffer[] = [];
    const seenUrls = new Set<string>();

    for (const card of cards) {
      const hrefMatch = card.match(/href="([^"]+)"/i);
      const nameMatch = card.match(/<div[^>]*class="[^"]*product-name[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const subMatch = card.match(/<span[^>]*class="[^"]*product-name-sub[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      const priceMatch = card.match(/<span[^>]*class="[^"]*\bprice\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      if (!hrefMatch || !nameMatch || !priceMatch) continue;

      const url = sanitizeHttpUrl(decodeHtmlEntities(hrefMatch[1]), 'https://www.alternate.es');
      const mainTitle = stripTags(nameMatch[1]);
      const subTitle = subMatch ? stripTags(subMatch[1]) : '';
      const variant = [mainTitle, subTitle].filter(Boolean).join(' · ').slice(0, 160);
      if (!url || !variant || seenUrls.has(url)) continue;
      if (!isRelevantOfferTitle(variant, componentName, category)) continue;

      const priceEur = parseEuropeanPrice(stripTags(priceMatch[1]));
      if (priceEur === null) continue;

      const inStock =
        /en stock|disponible|entrega/i.test(card) && !/agotado|no disponible/i.test(card);
      const isRefurb = /reacondicionado|outlet|b-stock|refurbished/i.test(variant);
      seenUrls.add(url);

      offers.push({
        id: `${componentId}-alt-${offers.length + 1}`,
        componentId,
        storeId: 'alternate_es',
        variant,
        priceEur,
        shippingEur: detectConfirmedFreeShipping(stripTags(card)),
        condition: isRefurb ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META.alternate_es.name,
        inStock,
        checkedAtIso,
        url,
        priceSource: 'direct_html',
      });
      if (offers.length >= 3) break;
    }

    return {
      offers,
      status: {
        storeId: 'alternate_es',
        storeName: STORE_META.alternate_es.name,
        status: offers.length > 0 ? 'ok' : 'no_match',
        offersFound: offers.length,
        note: offers.length > 0 ? 'HTML en tiempo real' : 'Sin coincidencias directas',
        searchUrl,
      },
    };
  } catch {
    return {
      offers: [],
      status: {
        storeId: 'alternate_es',
        storeName: STORE_META.alternate_es.name,
        status: 'error',
        offersFound: 0,
        note: 'Tiempo de espera agotado',
        searchUrl,
      },
    };
  }
}

async function scrapeLdlcEs(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; status: StoreCheckStatus}> {
  const searchUrl = buildSearchUrl('ldlc_es', componentName);
  try {
    const {status, html} = await fetchHtml(searchUrl, 7500);
    if (status === 403 || status === 503 || /just a moment|cloudflare/i.test(html.slice(0, 2000))) {
      return {
        offers: [],
        status: {
          storeId: 'ldlc_es',
          storeName: STORE_META.ldlc_es.name,
          status: 'blocked',
          offersFound: 0,
          note: 'Protección antibots activa',
          searchUrl,
        },
      };
    }

    const cards = html.match(/<li\s+id="pdt-[^"]+"[\s\S]*?<\/li>/gi) ?? [];
    const offers: LiveStoreOffer[] = [];
    const seenUrls = new Set<string>();

    for (const card of cards) {
      const titleLinkMatch = card.match(
        /<h3[^>]*class="[^"]*title-3[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
      );
      const priceBlockMatch = card.match(/<div\s+class="price">([\s\S]*?)<\/div>/i);
      if (!titleLinkMatch || !priceBlockMatch) continue;

      const url = sanitizeHttpUrl(decodeHtmlEntities(titleLinkMatch[1]), 'https://www.ldlc.com');
      const variant = stripTags(titleLinkMatch[2]).slice(0, 160);
      if (!url || !variant || seenUrls.has(url)) continue;
      if (!isRelevantOfferTitle(variant, componentName, category)) continue;

      const rawPrice = stripTags(priceBlockMatch[1]).replace(/€\s*(\d{2})\b/, ',$1€');
      const priceEur = parseEuropeanPrice(rawPrice);
      if (priceEur === null) continue;

      const inStock = /en stock|disponible/i.test(card) && !/agotado|ruptura/i.test(card);
      const isRefurb = /reacondicionado|outlet|segunda vida/i.test(variant);
      seenUrls.add(url);

      offers.push({
        id: `${componentId}-ldlc-${offers.length + 1}`,
        componentId,
        storeId: 'ldlc_es',
        variant,
        priceEur,
        shippingEur: detectConfirmedFreeShipping(stripTags(card)),
        condition: isRefurb ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META.ldlc_es.name,
        inStock,
        checkedAtIso,
        url,
        priceSource: 'direct_html',
      });
      if (offers.length >= 3) break;
    }

    return {
      offers,
      status: {
        storeId: 'ldlc_es',
        storeName: STORE_META.ldlc_es.name,
        status: offers.length > 0 ? 'ok' : 'no_match',
        offersFound: offers.length,
        note: offers.length > 0 ? 'HTML en tiempo real' : 'Sin coincidencias directas',
        searchUrl,
      },
    };
  } catch {
    return {
      offers: [],
      status: {
        storeId: 'ldlc_es',
        storeName: STORE_META.ldlc_es.name,
        status: 'error',
        offersFound: 0,
        note: 'Tiempo de espera agotado',
        searchUrl,
      },
    };
  }
}

async function scrapeMaterielNet(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; status: StoreCheckStatus}> {
  const searchUrl = buildSearchUrl('materiel_net', componentName);
  try {
    const {status, html} = await fetchHtml(searchUrl, 7500);
    if (status === 403 || status === 503 || /just a moment|cloudflare/i.test(html.slice(0, 2000))) {
      return {
        offers: [],
        status: {
          storeId: 'materiel_net',
          storeName: STORE_META.materiel_net.name,
          status: 'blocked',
          offersFound: 0,
          note: 'Protección antibots activa',
          searchUrl,
        },
      };
    }

    const cards = html.split(/class="c-product__title"/i).slice(1);
    const offers: LiveStoreOffer[] = [];
    const seenUrls = new Set<string>();

    for (const chunk of cards) {
      const card = chunk.slice(0, 3500);
      const titleMatch = card.match(/<a[^>]*href="([^"]*\/produit\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i) ||
        chunk.slice(-300, 500).match(/href="([^"]*\/produit\/[^"]+)"/i);
      const h2Match = card.match(/^\s*>\s*([^<]{6,160})</);
      const priceMatch = card.match(/o-product__prices[^>]*>([\s\S]{0,120}?)<\/div>/i);
      if (!priceMatch) continue;

      const href = card.match(/href="(\/produit\/[^"]+)"/i)?.[1] ?? titleLinkFallback(card);
      const rawTitle = (titleMatch && titleMatch[2] ? stripTags(titleMatch[2]) : h2Match ? decodeHtmlEntities(h2Match[1]) : '').slice(0, 160);
      const url = href ? sanitizeHttpUrl(decodeHtmlEntities(href), 'https://www.materiel.net') : null;
      if (!url || !rawTitle || seenUrls.has(url)) continue;
      if (!isRelevantOfferTitle(rawTitle, componentName, category)) continue;

      const rawPrice = stripTags(priceMatch[1]).replace(/€\s*(\d{2})\b/, ',$1€');
      const priceEur = parseEuropeanPrice(rawPrice);
      if (priceEur === null) continue;

      const inStock = !/rupture|épuisé|indisponible/i.test(card);
      const isRefurb = /occasion|reconditionn[eé]/i.test(rawTitle);
      seenUrls.add(url);

      offers.push({
        id: `${componentId}-mat-${offers.length + 1}`,
        componentId,
        storeId: 'materiel_net',
        variant: rawTitle,
        priceEur,
        shippingEur: detectConfirmedFreeShipping(stripTags(card)),
        condition: isRefurb ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META.materiel_net.name,
        inStock,
        checkedAtIso,
        url,
        priceSource: 'direct_html',
      });
      if (offers.length >= 2) break;
    }

    return {
      offers,
      status: {
        storeId: 'materiel_net',
        storeName: STORE_META.materiel_net.name,
        status: offers.length > 0 ? 'ok' : 'no_match',
        offersFound: offers.length,
        note: offers.length > 0 ? 'HTML en tiempo real (envío ES)' : 'Sin coincidencias directas',
        searchUrl,
      },
    };
  } catch {
    return {
      offers: [],
      status: {
        storeId: 'materiel_net',
        storeName: STORE_META.materiel_net.name,
        status: 'error',
        offersFound: 0,
        note: 'Tiempo de espera agotado',
        searchUrl,
      },
    };
  }
}

function titleLinkFallback(card: string): string | null {
  const m = card.match(/href="(https:\/\/www\.materiel\.net\/produit\/[^"]+)"/i);
  return m ? m[1] : null;
}

function matchesHostDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function mapHostToStoreId(urlString: string): StoreId | null {
  try {
    const host = new URL(urlString).hostname.toLowerCase().replace(/\.$/, '');
    if (matchesHostDomain(host, 'pccomponentes.com')) return 'pccomponentes';
    if (matchesHostDomain(host, 'mediamarkt.es')) return 'mediamarkt';
    if (matchesHostDomain(host, 'appinformatica.com')) return 'appinformatica';
    if (matchesHostDomain(host, 'coolmod.com')) return 'coolmod';
    if (matchesHostDomain(host, 'amazon.es')) return 'amazon_es';
    if (matchesHostDomain(host, 'idealo.es')) return 'idealo_es';
    return null;
  } catch {
    return null;
  }
}

async function scrapeDuckDuckGoPriceSnippets(
  componentName: string,
  componentId: string,
  category: HardwareCategory,
  checkedAtIso: string
): Promise<{offers: LiveStoreOffer[]; sources: ScrapedSource[]}> {
  const query = `${componentName} precio España euros`;
  const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const offers: LiveStoreOffer[] = [];
  const sources: ScrapedSource[] = [];
  const seenStoreIds = new Set<StoreId>();

  try {
    const {status, html} = await fetchHtml(ddgUrl, 6000);
    if (status !== 200) {
      return {offers, sources};
    }

    const blocks = html.split(/class="links_main\s+links_deep\s+result__body"/i).slice(1);
    for (const block of blocks) {
      const aMatch = block.match(/class="result__a"\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!aMatch) continue;

      let targetUrl = decodeHtmlEntities(aMatch[1]);
      if (targetUrl.includes('uddg=')) {
        const uddgMatch = targetUrl.match(/[?&]uddg=([^&]+)/);
        if (uddgMatch) {
          targetUrl = decodeURIComponent(uddgMatch[1]);
        }
      }
      const cleanUrl = sanitizeHttpUrl(targetUrl);
      if (!cleanUrl) continue;

      const storeId = mapHostToStoreId(cleanUrl);
      if (!storeId) continue;

      const title = stripTags(aMatch[2]).replace(/€\s*€/g, '€');
      const snipMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i);
      const snippet = snipMatch ? stripTags(snipMatch[1]) : '';
      sources.push({url: cleanUrl, title});

      if (seenStoreIds.has(storeId)) continue;
      if (!isRelevantOfferTitle(`${title} ${snippet}`, componentName, category)) continue;

      const combined = `${title} ${snippet}`;
      const priceMatch = combined.match(/(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)\s*€/);
      const priceEur = priceMatch ? parseEuropeanPrice(priceMatch[1]) : null;
      if (priceEur === null || priceEur < CATEGORY_MIN_PRICE_EUR[category]) continue;

      seenStoreIds.add(storeId);
      offers.push({
        id: `${componentId}-idx-${storeId}`,
        componentId,
        storeId,
        variant: title.slice(0, 140),
        priceEur,
        shippingEur: detectConfirmedFreeShipping(combined),
        condition: /reacondicionado|segunda mano|refurbished/i.test(combined) ? 'refurbished' : 'new',
        sellerType: 'store',
        sellerName: STORE_META[storeId].name,
        inStock: true,
        checkedAtIso,
        url: cleanUrl,
        priceSource: 'search_index',
      });
    }
  } catch {
    // Non-fatal fallback
  }

  return {offers, sources: sources.slice(0, 8)};
}

// Short-lived bounded TTL cache + per-component concurrency deduplication
const inFlightPrices = new Map<string, Promise<LivePricesPayload>>();
const livePricesTtlCache = new Map<string, {expiresAt: number; payload: LivePricesPayload}>();

function getCachedLivePrices(key: string): LivePricesPayload | null {
  const entry = livePricesTtlCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    livePricesTtlCache.delete(key);
    return null;
  }
  return entry.payload;
}

function setCachedLivePrices(key: string, payload: LivePricesPayload): void {
  const now = Date.now();
  for (const [k, v] of livePricesTtlCache.entries()) {
    if (v.expiresAt <= now) {
      livePricesTtlCache.delete(k);
    }
  }
  if (livePricesTtlCache.size >= MAX_LIVE_PRICES_CACHE_ENTRIES) {
    const oldestKey = livePricesTtlCache.keys().next().value;
    if (oldestKey !== undefined) {
      livePricesTtlCache.delete(oldestKey);
    }
  }
  livePricesTtlCache.set(key, {
    expiresAt: now + LIVE_PRICES_CACHE_TTL_MS,
    payload,
  });
}

function normalizeComponentIdentityName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, ' ').trim();
}

export async function scrapeLivePricesInSpain(params: {
  category: HardwareCategory;
  name: string;
  componentId: string;
  skipSearchIndex?: boolean;
  /** Disabled by default so public HTTP requests can never mutate the shared catalog cache. */
  allowCacheUpdate?: boolean;
}): Promise<LivePricesPayload> {
  const cleanName = params.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  const key = `${params.category}::${normalizeComponentIdentityName(cleanName)}::${params.skipSearchIndex ? 'direct' : 'all'}`;

  const cached = getCachedLivePrices(key);
  if (cached) {
    return {
      ...cached,
      componentId: params.componentId,
    };
  }

  const existing = inFlightPrices.get(key);
  if (existing) {
    const shared = await existing;
    return {
      ...shared,
      componentId: params.componentId,
    };
  }

  const task = (async () => {
    const checkedAtIso = new Date().toISOString();

    const [lifeRes, reiRes, altRes, ldlcRes, matRes, ddgRes] = await Promise.all([
      scrapeLifeInformatica(cleanName, params.componentId, params.category, checkedAtIso),
      scrapeReicheltEs(cleanName, params.componentId, params.category, checkedAtIso),
      scrapeAlternateEs(cleanName, params.componentId, params.category, checkedAtIso),
      scrapeLdlcEs(cleanName, params.componentId, params.category, checkedAtIso),
      scrapeMaterielNet(cleanName, params.componentId, params.category, checkedAtIso),
      params.skipSearchIndex
        ? Promise.resolve({offers: [] as LiveStoreOffer[], sources: [] as ScrapedSource[]})
        : scrapeDuckDuckGoPriceSnippets(cleanName, params.componentId, params.category, checkedAtIso),
    ]);

    const rawOffers = [
      ...lifeRes.offers,
      ...reiRes.offers,
      ...altRes.offers,
      ...ldlcRes.offers,
      ...matRes.offers,
      ...ddgRes.offers,
    ];

    const {verifiedOffers, stats} = validateOffersAgainstMedian(
      rawOffers,
      params.category,
      checkedAtIso
    );

    const indexedByStore = new Map<StoreId, number>();
    for (const offer of verifiedOffers) {
      if (offer.priceSource === 'search_index') {
        indexedByStore.set(offer.storeId, (indexedByStore.get(offer.storeId) ?? 0) + 1);
      }
    }

    const protectedStores: StoreId[] = [
      'pccomponentes',
      'mediamarkt',
      'appinformatica',
      'coolmod',
      'amazon_es',
    ];

    const protectedStatuses: StoreCheckStatus[] = protectedStores.map((storeId) => {
      const found = indexedByStore.get(storeId) ?? 0;
      return {
        storeId,
        storeName: STORE_META[storeId].name,
        status: found > 0 ? 'ok' : 'blocked',
        offersFound: found,
        note:
          found > 0
            ? 'Precio encontrado vía índice web (verifica en tienda)'
            : 'HTML protegido por Cloudflare/antibots (abrir enlace)',
        searchUrl: buildSearchUrl(storeId, cleanName),
      };
    });

    const idealoFound = indexedByStore.get('idealo_es') ?? 0;
    const storeStatuses: StoreCheckStatus[] = [
      lifeRes.status,
      reiRes.status,
      altRes.status,
      ldlcRes.status,
      matRes.status,
      ...(idealoFound > 0
        ? [
            {
              storeId: 'idealo_es' as StoreId,
              storeName: STORE_META.idealo_es.name,
              status: 'ok' as const,
              offersFound: idealoFound,
              note: 'Referencia verificada en comparador',
              searchUrl: buildSearchUrl('idealo_es', cleanName),
            },
          ]
        : []),
      ...protectedStatuses,
    ];

    const sources: ScrapedSource[] = [
      {url: lifeRes.status.searchUrl, title: STORE_META.lifeinformatica.name},
      {url: reiRes.status.searchUrl, title: STORE_META.reichelt_es.name},
      {url: altRes.status.searchUrl, title: STORE_META.alternate_es.name},
      {url: ldlcRes.status.searchUrl, title: STORE_META.ldlc_es.name},
      {url: matRes.status.searchUrl, title: STORE_META.materiel_net.name},
      ...ddgRes.sources,
    ].slice(0, 10);

    // Only explicitly trusted internal callers may update the shared catalog cache,
    // and only when componentId AND normalized name match the cached entry exactly.
    if (verifiedOffers.length > 0 && params.allowCacheUpdate === true && !params.skipSearchIndex) {
      updateCachedComponentPrice(
        params.category,
        params.componentId,
        cleanName,
        verifiedOffers,
        stats
      );
    }

    const resultPayload: LivePricesPayload = {
      componentId: params.componentId,
      name: cleanName,
      category: params.category,
      checkedAtIso,
      offers: verifiedOffers,
      storeStatuses,
      sources,
      priceStats: stats,
    };

    const hasReachableStore = storeStatuses.some(
      (s) => s.status === 'ok' || s.status === 'no_match' || s.status === 'blocked'
    );
    if (hasReachableStore) {
      setCachedLivePrices(key, resultPayload);
    }

    return resultPayload;
  })().finally(() => {
    inFlightPrices.delete(key);
  });

  inFlightPrices.set(key, task);
  return task;
}

// ---------- PassMark 24h HTML Cache + Daily Price Enrichment ----------

const passmarkMemoryCache = new Map<HardwareCategory, PassMarkRankingPayload>();
const activePriceSyncJobs = new Map<HardwareCategory, Promise<void>>();
let diskCacheLoaded = false;

export function normalizeLoadedPriceSync(
  value: Partial<PassMarkRankingPayload>,
  hasActiveJob: boolean
): PriceSyncStatus {
  const components = Array.isArray(value.components) ? value.components : [];
  if (!value.priceSync) {
    return {
      running: hasActiveJob,
      completed: 0,
      total: components.length,
      foundWithPrice: components.filter((c) => (c.offers?.length ?? 0) > 0).length,
      updatedAtIso: null,
    };
  }
  return {
    ...value.priceSync,
    running: hasActiveJob ? Boolean(value.priceSync.running) : false,
  };
}

function loadPassMarkDiskCache(): void {
  if (diskCacheLoaded) return;
  diskCacheLoaded = true;
  try {
    if (!fs.existsSync(PASSMARK_CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(PASSMARK_CACHE_FILE, 'utf8')) as Record<
      string,
      PassMarkRankingPayload
    >;
    for (const [key, value] of Object.entries(raw)) {
      if (value && Array.isArray(value.components) && value.components.length > 0) {
        const category = key as HardwareCategory;
        passmarkMemoryCache.set(category, {
          ...value,
          priceSync: normalizeLoadedPriceSync(value, activePriceSyncJobs.has(category)),
        });
      }
    }
  } catch {
    // Ignore corrupt disk cache
  }
}

function persistPassMarkDiskCache(): void {
  try {
    const dir = path.dirname(PASSMARK_CACHE_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, {recursive: true});
    }
    const obj: Record<string, PassMarkRankingPayload> = {};
    for (const [k, v] of passmarkMemoryCache.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(PASSMARK_CACHE_FILE, JSON.stringify(obj), 'utf8');
  } catch {
    // Ignore filesystem errors in read-only runtimes
  }
}

export function updateCachedComponentPrice(
  category: HardwareCategory,
  componentId: string,
  expectedName: string,
  verifiedOffers: LiveStoreOffer[],
  stats: PriceValidationStats
): boolean {
  const entry = passmarkMemoryCache.get(category);
  if (!entry) return false;
  const target = entry.components.find((c) => c.id === componentId);
  if (!target) return false;
  if (normalizeComponentIdentityName(target.name) !== normalizeComponentIdentityName(expectedName)) {
    return false;
  }
  const bestKnown =
    verifiedOffers.find((o) => o.inStock && o.shippingEur !== null) ??
    verifiedOffers.find((o) => o.shippingEur !== null) ??
    verifiedOffers.find((o) => o.inStock) ??
    verifiedOffers[0] ??
    null;
  if (!bestKnown) return false;
  target.offers = [bestKnown];
  target.priceStats = stats;
  persistPassMarkDiskCache();
  return true;
}

export function __scraperTestHelpers() {
  return {
    seedCacheForTest(category: HardwareCategory, payload: PassMarkRankingPayload) {
      diskCacheLoaded = true;
      passmarkMemoryCache.set(category, payload);
    },
    getCacheEntryForTest(category: HardwareCategory) {
      return passmarkMemoryCache.get(category) ?? null;
    },
    setLivePriceCacheForTest(
      category: HardwareCategory,
      name: string,
      payload: LivePricesPayload,
      ttlMs = LIVE_PRICES_CACHE_TTL_MS
    ) {
      const key = `${category}::${normalizeComponentIdentityName(name)}::all`;
      livePricesTtlCache.set(key, {expiresAt: Date.now() + ttlMs, payload});
    },
    getLivePriceCacheSize() {
      return livePricesTtlCache.size;
    },
    getConcurrencyStats() {
      return {
        active: activeScrapeRequests,
        peak: peakActiveScrapeRequests,
        queued: scrapeWaitQueue.length,
        maxConcurrency: MAX_GLOBAL_SCRAPE_CONCURRENCY,
      };
    },
    resetPeakConcurrency() {
      peakActiveScrapeRequests = activeScrapeRequests;
    },
    resetAllForTest() {
      passmarkMemoryCache.clear();
      livePricesTtlCache.clear();
      inFlightPrices.clear();
      diskCacheLoaded = false;
      peakActiveScrapeRequests = activeScrapeRequests;
    },
    validateOffersAgainstMedian,
    mapHostToStoreId,
    allowedDomains: ALLOWED_OUTBOUND_DOMAINS,
  };
}

function parsePassMarkChartHtml(
  html: string,
  category: HardwareCategory,
  baseUrl: string
): ScrapedComponent[] {
  const meta = PASSMARK_SOURCES[category];
  const seenIds = new Set<string>();
  const items: ScrapedComponent[] = [];
  const rowRegex = /<li\s+id="rk(\d+)"[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(html)) !== null) {
    const rkId = match[1];
    const rowHtml = match[2];

    const nameMatch = rowHtml.match(/<span\s+class="prdname"[^>]*>([\s\S]*?)<\/span>/i);
    const countMatch = rowHtml.match(/<span\s+class="count"[^>]*>([\s\S]*?)<\/span>/i);
    const hrefMatch = rowHtml.match(/<a\s+href="([^"]+)"/i);
    if (!nameMatch || !countMatch) continue;

    const name = stripTags(nameMatch[1]);
    const scoreText = stripTags(countMatch[1]);
    const scoreDigits = scoreText.replace(/[^\d.]/g, '');
    const score = Math.round(Number(scoreDigits));
    if (!name || !Number.isFinite(score) || score <= 0) continue;

    const catSlug = category.toLowerCase().replace(/\s+/g, '-');
    const id = `${catSlug}-${slugifyId(name)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const passmarkUrl =
      (hrefMatch ? sanitizeHttpUrl(decodeHtmlEntities(hrefMatch[1]), baseUrl) : null) ?? baseUrl;

    const secondaryMetricValue =
      category === 'RAM' ? `${score.toLocaleString('es-ES')} MB/s` : `#rk${rkId} PassMark`;

    const capacityMatch = name.match(/\b(\d+\s*(?:GB|TB))\b/i);
    const speedMatch = name.match(/\b(D[DR]*[45]-\d{4}|\d{4}\s*MHz|NVMe|PCIe)\b/i);
    const specs: string[] = [];
    if (capacityMatch) specs.push(capacityMatch[1].toUpperCase());
    if (speedMatch) specs.push(speedMatch[1].toUpperCase());
    if (specs.length === 0) specs.push(meta.unitLabel);

    items.push({
      id,
      category,
      name: name.slice(0, 140),
      brand: inferBrand(name, category),
      benchmarkScore: score,
      secondaryMetricValue,
      specs,
      releaseYear: new Date().getFullYear(),
      summary: meta.summaryLabel,
      passmarkUrl,
      offers: [],
    });
  }

  return items.sort((a, b) => b.benchmarkScore - a.benchmarkScore).slice(0, 50);
}

/**
 * Gently enriches all TOP 50 components in a category with their verified lowest Spanish price
 * (validated against cross-store median/mean to eliminate fake/PC-bundle prices).
 */
export function startDailyPriceEnrichment(
  category: HardwareCategory,
  options?: {force?: boolean}
): Promise<void> {
  const existing = activePriceSyncJobs.get(category);
  if (existing) {
    return existing;
  }

  const entry = passmarkMemoryCache.get(category);
  if (!entry || entry.components.length === 0) {
    return Promise.resolve();
  }

  const lastPriceIso = entry.priceSync?.updatedAtIso;
  const priceFresh =
    !options?.force &&
    lastPriceIso &&
    Date.now() - new Date(lastPriceIso).getTime() < PASSMARK_TTL_MS &&
    entry.priceSync.completed >= entry.components.length;
  if (priceFresh) {
    return Promise.resolve();
  }

  const job = (async () => {
    const total = entry.components.length;
    let completed = 0;
    let foundWithPrice = 0;
    entry.priceSync = {
      running: true,
      completed: 0,
      total,
      foundWithPrice: 0,
      updatedAtIso: entry.priceSync?.updatedAtIso ?? null,
    };

    const CONCURRENCY = 4;
    let cursor = 0;

    async function worker() {
      while (cursor < total) {
        const idx = cursor++;
        const comp = entry!.components[idx];
        if (!comp) continue;

        try {
          const result = await scrapeLivePricesInSpain({
            category,
            name: comp.name,
            componentId: comp.id,
            // Use the 5 direct stores in batch mode so we don't hit DuckDuckGo rate limits
            skipSearchIndex: true,
          });
          const best =
            result.offers.find((o) => o.inStock && o.shippingEur !== null) ??
            result.offers.find((o) => o.shippingEur !== null) ??
            result.offers.find((o) => o.inStock) ??
            result.offers[0] ??
            null;
          comp.offers = best ? [best] : [];
          comp.priceStats = result.priceStats;
          if (best) foundWithPrice++;
        } catch {
          // Keep existing cached price if any on transient failure
          if (comp.offers && comp.offers.length > 0) foundWithPrice++;
        } finally {
          completed++;
          entry!.priceSync = {
            running: completed < total,
            completed,
            total,
            foundWithPrice,
            updatedAtIso: completed === total ? new Date().toISOString() : entry!.priceSync.updatedAtIso,
          };
          if (completed % 10 === 0 || completed === total) {
            persistPassMarkDiskCache();
          }
        }
      }
    }

    await Promise.all(Array.from({length: CONCURRENCY}, () => worker()));
    entry.priceSync = {
      running: false,
      completed: total,
      total,
      foundWithPrice,
      updatedAtIso: new Date().toISOString(),
    };
    persistPassMarkDiskCache();
  })().finally(() => {
    activePriceSyncJobs.delete(category);
  });

  activePriceSyncJobs.set(category, job);
  return job;
}

const inFlightPassMark = new Map<HardwareCategory, Promise<PassMarkRankingPayload>>();

export async function getPassMarkRankingsHtml(
  category: HardwareCategory,
  options?: {forceRefresh?: boolean; search?: string; waitForPrices?: boolean; skipPrices?: boolean}
): Promise<PassMarkRankingPayload> {
  loadPassMarkDiskCache();
  const cachedEntry = passmarkMemoryCache.get(category);
  const now = Date.now();
  const isFresh =
    cachedEntry && now - new Date(cachedEntry.checkedAtIso).getTime() < PASSMARK_TTL_MS;

  let basePayload: PassMarkRankingPayload;
  if (isFresh && !options?.forceRefresh && cachedEntry) {
    basePayload = {...cachedEntry, cached: true};
  } else {
    const existing = inFlightPassMark.get(category);
    if (existing) {
      basePayload = await existing;
    } else {
      const source = PASSMARK_SOURCES[category];
      const task = (async () => {
        const {status, html} = await fetchHtml(source.url, 12000, PASSMARK_MAX_HTML_BYTES);
        if (status !== 200) {
          throw new Error(`PassMark respondió con estado HTTP ${status}.`);
        }
        const components = parsePassMarkChartHtml(html, category, source.url);
        if (components.length === 0) {
          throw new Error(`No se pudieron extraer filas válidas del HTML de PassMark (${category}).`);
        }

        // Preserve any previously verified prices while refreshing scores
        const prevById = new Map(
          (cachedEntry?.components ?? []).map((c) => [c.id, {offers: c.offers, priceStats: c.priceStats}])
        );
        for (const comp of components) {
          const prev = prevById.get(comp.id);
          if (prev && prev.offers.length > 0) {
            comp.offers = prev.offers;
            comp.priceStats = prev.priceStats;
          }
        }

        const checkedAt = new Date();
        const payload: PassMarkRankingPayload = {
          category,
          checkedAtIso: checkedAt.toISOString(),
          nextRefreshIso: new Date(checkedAt.getTime() + PASSMARK_TTL_MS).toISOString(),
          cached: false,
          sourceUrl: source.url,
          components,
          sources: [{url: source.url, title: source.title}],
          priceSync: {
            running: false,
            completed: 0,
            total: components.length,
            foundWithPrice: components.filter((c) => c.offers.length > 0).length,
            updatedAtIso: cachedEntry?.priceSync?.updatedAtIso ?? null,
          },
        };
        passmarkMemoryCache.set(category, payload);
        persistPassMarkDiskCache();
        return payload;
      })().finally(() => {
        inFlightPassMark.delete(category);
      });

      inFlightPassMark.set(category, task);
      try {
        basePayload = await task;
      } catch (err) {
        if (cachedEntry) {
          basePayload = {...cachedEntry, cached: true};
        } else {
          throw err;
        }
      }
    }
  }

  // PR-H03: When skipPrices is true, omit startDailyPriceEnrichment completely (no background scraping)
  // and return shallow component copies without offers/priceStats so catalog sync never writes offers.
  if (options?.skipPrices) {
    const search = options?.search?.trim().toLowerCase() ?? '';
    const filtered = search
      ? basePayload.components.filter(
          (c) => c.name.toLowerCase().includes(search) || c.brand.toLowerCase().includes(search)
        )
      : basePayload.components;
    return {
      ...basePayload,
      components: filtered.map((c) => {
        const copy = {...c, offers: []};
        delete copy.priceStats;
        return copy;
      }),
      priceSync: {
        running: false,
        completed: 0,
        total: filtered.length,
        foundWithPrice: 0,
        updatedAtIso: null,
      },
    };
  }

  // Trigger daily verified price enrichment across the 5 direct Spanish stores
  const priceJob = startDailyPriceEnrichment(category, {force: options?.forceRefresh});
  if (options?.waitForPrices) {
    await priceJob;
    const latest = passmarkMemoryCache.get(category);
    if (latest) basePayload = latest;
  }

  const search = options?.search?.trim().toLowerCase() ?? '';
  if (!search) {
    return basePayload;
  }

  return {
    ...basePayload,
    components: basePayload.components.filter(
      (c) => c.name.toLowerCase().includes(search) || c.brand.toLowerCase().includes(search)
    ),
  };
}

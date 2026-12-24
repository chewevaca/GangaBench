import {auth} from '../firebase/config';
import {
  ComponentWithStats,
  GroundedSource,
  HardwareCategory,
  HardwareComponent,
  LiveOffersResult,
  LiveRankingsResult,
  OfferWithTotal,
  PriceSyncStatus,
  PriceValidationStats,
  StoreCheckStatus,
  StoreOffer,
} from '../types/hardware';

import {
  compareOffersByKnownTotal,
  computeTotalPriceEur,
  normalizeNullableShipping,
} from './catalogModel';

function toOffersWithTotal(offers: StoreOffer[]): OfferWithTotal[] {
  return offers
    .map((offer) => {
      const shippingEur = normalizeNullableShipping(offer.shippingEur);
      const totalPriceEur = computeTotalPriceEur(offer.priceEur, shippingEur);
      return {
        ...offer,
        shippingEur,
        totalPriceEur,
      };
    })
    .sort(compareOffersByKnownTotal);
}

export function enrichComponents(components: HardwareComponent[]): ComponentWithStats[] {
  const enriched: ComponentWithStats[] = components.map((component) => {
    const sortedOffers = toOffersWithTotal(component.offers);
    const knownTotalOffers = sortedOffers.filter((offer) => offer.totalPriceEur !== null);
    const availableKnown = knownTotalOffers.filter((offer) => offer.inStock);
    const bestOffer = availableKnown[0] ?? knownTotalOffers[0] ?? null;
    const lowestTotalEur = bestOffer ? bestOffer.totalPriceEur : null;
    const highestTotalEur =
      knownTotalOffers.length > 0
        ? knownTotalOffers[knownTotalOffers.length - 1].totalPriceEur
        : null;
    const performancePerEuro =
      lowestTotalEur !== null && lowestTotalEur > 0
        ? component.benchmarkScore / lowestTotalEur
        : null;
    const storeCount = new Set(sortedOffers.map((offer) => offer.storeId)).size;
    const latestCheckIso = sortedOffers.reduce<string | null>((latest, offer) => {
      if (!latest || offer.checkedAtIso > latest) {
        return offer.checkedAtIso;
      }
      return latest;
    }, null);

    return {
      ...component,
      sortedOffers,
      bestOffer,
      lowestTotalEur,
      highestTotalEur,
      bestStoreId: bestOffer ? bestOffer.storeId : null,
      performancePerEuro,
      offerCount: sortedOffers.length,
      storeCount,
      categoryRankByScore: 0,
      categoryRankByValue: null,
      latestCheckIso,
    };
  });

  const byScore = [...enriched].sort((a, b) => b.benchmarkScore - a.benchmarkScore);
  byScore.forEach((item, index) => {
    item.categoryRankByScore = index + 1;
  });

  const byValue = [...enriched]
    .filter((item) => item.performancePerEuro !== null)
    .sort((a, b) => (b.performancePerEuro ?? 0) - (a.performancePerEuro ?? 0));
  byValue.forEach((item, index) => {
    item.categoryRankByValue = index + 1;
  });

  return enriched;
}

export class LiveApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAtIso?: string;

  constructor(message: string, status: number, code?: string, retryAtIso?: string) {
    super(message);
    this.name = 'LiveApiError';
    this.status = status;
    this.code = code;
    this.retryAtIso = retryAtIso;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new LiveApiError(
      'Debes iniciar sesión como administrador para ejecutar esta acción.',
      401,
      'AUTH_REQUIRED'
    );
  }
  const idToken = await user.getIdToken();
  return {
    Authorization: `Bearer ${idToken}`,
  };
}

export async function verifyAdminSession(): Promise<{
  isAdmin: boolean;
  reason?: string;
}> {
  const user = auth.currentUser;
  if (!user) {
    return {isAdmin: false};
  }
  try {
    const headers = await getAuthHeaders();
    const response = await fetch('/api/admin/status', {
      method: 'GET',
      cache: 'no-store',
      headers,
    });
    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {isAdmin?: boolean} | null;
      return {isAdmin: Boolean(data?.isAdmin)};
    }
    const errData = (await response.json().catch(() => null)) as {error?: string} | null;
    return {isAdmin: false, reason: errData?.error};
  } catch {
    return {isAdmin: false};
  }
}

/**
 * Public 24h-cached PassMark TOP 50 HTML rankings (no Gemini API, no auth required).
 */
export async function fetchPassMarkHtmlRankings(
  category: HardwareCategory,
  options?: {search?: string; signal?: AbortSignal}
): Promise<LiveRankingsResult> {
  const params = new URLSearchParams({category});
  if (options?.search?.trim()) {
    params.set('search', options.search.trim());
  }

  const response = await fetch(`/api/passmark/rankings?${params.toString()}`, {
    method: 'GET',
    signal: options?.signal,
  });

  const data = (await response.json().catch(() => null)) as
    | {
        category: HardwareCategory;
        checkedAtIso: string;
        nextRefreshIso?: string;
        cached?: boolean;
        components: HardwareComponent[];
        sources: GroundedSource[];
        priceSync?: PriceSyncStatus;
        error?: string;
      }
    | null;

  if (!response.ok || !data || !Array.isArray(data.components)) {
    throw new LiveApiError(
      data?.error || `No se pudo leer el ranking HTML de PassMark (${response.status}).`,
      response.status
    );
  }

  return {
    category: data.category,
    search: options?.search ?? '',
    checkedAtIso: data.checkedAtIso,
    nextRefreshIso: data.nextRefreshIso,
    cached: data.cached,
    components: enrichComponents(data.components),
    sources: Array.isArray(data.sources) ? data.sources : [],
    priceSync: data.priceSync,
  };
}

/**
 * Public real-time HTML price lookup across Spanish hardware stores (never persisted in Firestore).
 */
export async function fetchLiveHtmlPrices(
  component: Pick<ComponentWithStats, 'id' | 'category' | 'name'>,
  signal?: AbortSignal
): Promise<LiveOffersResult> {
  const params = new URLSearchParams({
    category: component.category,
    name: component.name,
    componentId: component.id,
  });

  const response = await fetch(`/api/prices/live?${params.toString()}`, {
    method: 'GET',
    cache: 'no-store',
    signal,
  });

  const data = (await response.json().catch(() => null)) as
    | {
        componentId: string;
        name: string;
        checkedAtIso: string;
        offers: StoreOffer[];
        storeStatuses?: StoreCheckStatus[];
        sources: GroundedSource[];
        priceStats?: PriceValidationStats;
        error?: string;
      }
    | null;

  if (!response.ok || !data || !Array.isArray(data.offers)) {
    throw new LiveApiError(
      data?.error || `No se pudieron consultar los precios en tiempo real (${response.status}).`,
      response.status
    );
  }

  return {
    componentId: data.componentId,
    name: data.name,
    checkedAtIso: data.checkedAtIso,
    benchmarkScore: null,
    secondaryMetricValue: null,
    offers: toOffersWithTotal(data.offers),
    storeStatuses: Array.isArray(data.storeStatuses) ? data.storeStatuses : [],
    sources: Array.isArray(data.sources) ? data.sources : [],
    priceStats: data.priceStats,
  };
}

/**
 * Protected admin route to pull PassMark HTML rankings before persisting to Firestore.
 */
export async function fetchLiveRankings(
  category: HardwareCategory,
  search = '',
  options?: {limit?: number; offset?: number; skipPrices?: boolean; signal?: AbortSignal}
): Promise<LiveRankingsResult> {
  const params = new URLSearchParams({category});
  if (search.trim()) {
    params.set('search', search.trim());
  }
  if (options?.limit) {
    params.set('limit', String(options.limit));
  }
  if (options?.offset) {
    params.set('offset', String(options.offset));
  }
  if (options?.skipPrices) {
    params.set('skipPrices', '1');
  }

  const headers = await getAuthHeaders();
  const response = await fetch(`/api/live/rankings?${params.toString()}`, {
    method: 'GET',
    cache: 'no-store',
    headers,
    signal: options?.signal,
  });

  const data = (await response.json().catch(() => null)) as
    | {
        category: HardwareCategory;
        search: string;
        checkedAtIso: string;
        components: HardwareComponent[];
        sources: GroundedSource[];
        error?: string;
        code?: string;
        retryAtIso?: string;
      }
    | null;

  if (!response.ok || !data || !Array.isArray(data.components)) {
    throw new LiveApiError(
      data?.error || `No se pudieron obtener los rankings (${response.status}).`,
      response.status,
      data?.code,
      data?.retryAtIso
    );
  }

  return {
    category: data.category,
    search: data.search ?? '',
    checkedAtIso: data.checkedAtIso,
    components: enrichComponents(data.components),
    sources: Array.isArray(data.sources) ? data.sources : [],
  };
}

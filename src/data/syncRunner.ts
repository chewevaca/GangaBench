import {HardwareCategory, HardwareComponent, SyncTrigger} from '../types/hardware';
import {fetchLiveRankings, LiveApiError} from './liveApi';
import {saveCategorySyncToFirestore} from './firestoreCatalog';
import {
  clearStoredQuotaCooldown,
  getNextPacificMidnightIso,
  QuotaCooldownState,
  saveQuotaCooldown,
} from '../utils/quota';

export interface CategorySyncOutcome {
  ok: boolean;
  partial: boolean;
  itemsSaved: number;
  offersSaved: number;
  errorMessage?: string;
  quotaHit?: QuotaCooldownState;
}

export async function runCategoryTop50Sync(params: {
  category: HardwareCategory;
  uid: string;
  trigger: SyncTrigger;
  onProgress?: (statusText: string) => void;
}): Promise<CategorySyncOutcome> {
  const {category, uid, trigger, onProgress} = params;
  const collected = new Map<string, HardwareComponent>();
  const sourceByUrl = new Map<string, string>();
  let quotaHit: QuotaCooldownState | undefined;

  const detectQuota = (err: unknown): QuotaCooldownState | undefined => {
    if (err instanceof LiveApiError && (err.status === 429 || err.code === 'QUOTA_EXHAUSTED')) {
      const state: QuotaCooldownState = {
        resetAtIso: err.retryAtIso || getNextPacificMidnightIso(),
        scope: 'api',
        reason: err.message,
      };
      saveQuotaCooldown(state);
      return state;
    }
    if (err instanceof Error && err.message.includes('Quota exceeded')) {
      const state: QuotaCooldownState = {
        resetAtIso: getNextPacificMidnightIso(),
        scope: 'firestore',
        reason: 'Se ha alcanzado el límite diario gratuito de escrituras/lecturas en Firestore.',
      };
      saveQuotaCooldown(state);
      return state;
    }
    return undefined;
  };

  try {
    onProgress?.(`Descargando ranking TOP 50 de PassMark para ${category} (sin scraping de precios)...`);
    const batch = await fetchLiveRankings(category, '', {
      limit: 50,
      offset: 0,
      skipPrices: true,
    });
    for (const comp of batch.components) {
      collected.set(comp.id, {...comp, offers: []});
    }
    for (const s of batch.sources) {
      sourceByUrl.set(s.url, s.title);
    }

    const items = Array.from(collected.values()).slice(0, 50);
    if (items.length === 0) {
      return {
        ok: false,
        partial: false,
        itemsSaved: 0,
        offersSaved: 0,
        errorMessage: 'No se recibieron modelos válidos desde el HTML de PassMark.',
        quotaHit,
      };
    }

    onProgress?.(`Guardando ${items.length} modelos de catálogo de ${category} en Firestore...`);
    const sources = Array.from(sourceByUrl.entries())
      .map(([url, title]) => ({url, title}))
      .slice(0, 10);

    const saved = await saveCategorySyncToFirestore({
      category,
      components: items,
      sources,
      trigger,
      uid,
      message: `TOP ${items.length} de PassMark HTML guardado (solo catálogo, sin ofertas ni price_history).`,
    });

    if (!quotaHit) {
      clearStoredQuotaCooldown();
    }

    return {
      ok: true,
      partial: false,
      itemsSaved: saved.itemsSaved,
      offersSaved: saved.offersSaved,
      quotaHit,
    };
  } catch (err) {
    quotaHit = detectQuota(err);
    return {
      ok: false,
      partial: false,
      itemsSaved: 0,
      offersSaved: 0,
      errorMessage:
        err instanceof Error ? err.message : 'No se pudo completar la sincronización.',
      quotaHit,
    };
  }
}

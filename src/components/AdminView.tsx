import {useCallback, useEffect, useState} from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {auth, isAppCheckConfigured} from '../firebase/config';
import {
  HardwareCategory,
  HardwareComponent,
  SyncLogRecord,
  SyncMetaRecord,
} from '../types/hardware';
import {CATEGORY_LIST, CATEGORY_MAP} from '../data/stores';
import {
  checkFirestoreAdminMarker,
  fetchAllSyncMeta,
  fetchSyncLogs,
  getNextDueIso,
  isSyncDue,
  saveCategorySyncToFirestore,
  SYNC_SCHEDULE_LABEL,
} from '../data/firestoreCatalog';
import {verifyAdminSession} from '../data/liveApi';
import {runCategoryTop50Sync} from '../data/syncRunner';
import {
  formatRemainingDuration,
  QuotaCooldownState,
  readStoredQuotaCooldown,
} from '../utils/quota';
import {formatCheckedDate} from '../utils/format';

const IMPORT_EXAMPLE_JSON = `{
  "category": "CPU",
  "components": [
    {
      "name": "AMD Ryzen 9 9950X",
      "brand": "AMD",
      "benchmarkScore": 66180,
      "secondaryMetricValue": "4.780 pts",
      "specs": ["16 núcleos / 32 hilos", "Socket AM5", "5,7 GHz"],
      "releaseYear": 2024,
      "summary": "Procesador Zen 5 de alto rendimiento multinúcleo.",
      "offers": [
        {
          "storeId": "pccomponentes",
          "variant": "AMD Ryzen 9 9950X Box",
          "priceEur": 659.90,
          "shippingEur": null,
          "condition": "new",
          "sellerType": "store",
          "sellerName": "PcComponentes",
          "inStock": true,
          "url": "https://www.pccomponentes.com/buscar/?query=Ryzen+9+9950X"
        }
      ]
    }
  ]
}`;

const CRON_WORKFLOW_YAML = `name: Sincronizacion diaria GangaBench
on:
  schedule:
    - cron: "0 6 * * *"
  workflow_dispatch:

jobs:
  daily-sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: Ejecutar sincronización diaria sin abrir el móvil
        env:
          APP_URL: \${{ secrets.APP_URL }}
          CRON_SECRET: \${{ secrets.CRON_SECRET }}
          FIREBASE_SERVICE_ACCOUNT_JSON: \${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON }}
        run: node scripts/sync-daily.mjs`;

type AdminTab = 'status' | 'import' | 'automation';

interface AdminViewProps {
  onBackToCatalog: () => void;
}

export function AdminView({onBackToCatalog}: AdminViewProps) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [checkingRole, setCheckingRole] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('status');
  const [metaList, setMetaList] = useState<SyncMetaRecord[]>([]);
  const [logs, setLogs] = useState<SyncLogRecord[]>([]);
  const [syncingCategory, setSyncingCategory] = useState<HardwareCategory | null>(null);
  const [syncProgress, setSyncProgress] = useState('');
  const [feedback, setFeedback] = useState<{type: 'ok' | 'error'; text: string} | null>(null);
  const [quotaCooldown, setQuotaCooldown] = useState<QuotaCooldownState | null>(() =>
    readStoredQuotaCooldown()
  );
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'yaml' | 'sample' | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!quotaCooldown) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [quotaCooldown]);

  const loadMeta = useCallback(async (forceRefresh = false) => {
    try {
      const list = await fetchAllSyncMeta({forceRefresh});
      setMetaList(list);
    } catch {
      // Ignore read errors inside panel
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    void loadMeta(false);

    if (!user) {
      setIsAdmin(false);
      setLogs([]);
      return;
    }

    let cancelled = false;
    setCheckingRole(true);
    setAuthError(null);

    void (async () => {
      const [serverCheck, markerCheck] = await Promise.all([
        verifyAdminSession(),
        checkFirestoreAdminMarker(user.uid),
      ]);
      if (cancelled) return;
      const verified = serverCheck.isAdmin || markerCheck;
      setIsAdmin(verified);
      if (!verified && serverCheck.reason) {
        setAuthError(serverCheck.reason);
      }
      if (verified) {
        const nextLogs = await fetchSyncLogs(user.uid).catch(() => []);
        if (!cancelled) {
          setLogs(nextLogs);
        }
      } else {
        setLogs([]);
      }
      setCheckingRole(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, loadMeta]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch {
      setAuthError('No se pudo completar el inicio de sesión con Google.');
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    await signOut(auth).catch(() => undefined);
    setIsAdmin(false);
    setLogs([]);
  };

  const handleSyncCategory = async (category: HardwareCategory) => {
    if (!user || !isAdmin) return;
    setSyncingCategory(category);
    setFeedback(null);

    const outcome = await runCategoryTop50Sync({
      category,
      uid: user.uid,
      trigger: 'manual',
      onProgress: (text) => setSyncProgress(text),
    });

    if (outcome.quotaHit) {
      setQuotaCooldown(outcome.quotaHit);
      setNowTick(Date.now());
    } else if (outcome.ok) {
      setQuotaCooldown(null);
    }

    if (outcome.itemsSaved > 0) {
      await loadMeta(true);
      const nextLogs = await fetchSyncLogs(user.uid).catch(() => logs);
      setLogs(nextLogs);
    }

    if (outcome.ok) {
      setFeedback({
        type: 'ok',
        text: `Actualizado ${category}: ${outcome.itemsSaved} modelos de catálogo guardados en Firestore (sin scraping de precios, sin ofertas ni histórico diario; los precios se consultan bajo demanda al abrir cada ficha).`,
      });
    } else if (outcome.partial) {
      setFeedback({
        type: 'error',
        text: `Lote parcial en ${category}: ${outcome.itemsSaved} modelos guardados (${outcome.errorMessage ?? 'límite alcanzado'}).`,
      });
    } else {
      setFeedback({
        type: 'error',
        text: outcome.errorMessage ?? 'No se pudo completar la sincronización.',
      });
    }

    setSyncingCategory(null);
    setSyncProgress('');
  };

  const handleImportJson = async () => {
    if (!user || !isAdmin) return;
    setImporting(true);
    setFeedback(null);
    try {
      const parsed = JSON.parse(importText) as {
        category?: string;
        components?: HardwareComponent[];
      };
      const category = parsed.category as HardwareCategory;
      if (!CATEGORY_MAP[category]) {
        throw new Error('El campo "category" debe ser CPU, Video Card, Hard Drive o RAM.');
      }
      if (!Array.isArray(parsed.components) || parsed.components.length === 0) {
        throw new Error('El array "components" debe incluir al menos un componente.');
      }

      const saved = await saveCategorySyncToFirestore({
        category,
        components: parsed.components.slice(0, 50),
        sources: [{url: CATEGORY_MAP[category].passmarkUrl, title: `PassMark ${category}`}],
        trigger: 'import',
        uid: user.uid,
        message: `Importación JSON manual (${parsed.components.slice(0, 50).length} modelos).`,
      });

      await loadMeta(true);
      const nextLogs = await fetchSyncLogs(user.uid).catch(() => logs);
      setLogs(nextLogs);
      setImportText('');
      setFeedback({
        type: 'ok',
        text: `Importados ${saved.itemsSaved} modelos y ${saved.offersSaved} ofertas en ${category}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'El JSON no tiene un formato válido.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleCopy = async (key: 'yaml' | 'sample', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard may be restricted
    }
  };

  const metaByCat = new Map(metaList.map((m) => [m.category, m]));
  const quotaActive =
    quotaCooldown !== null && new Date(quotaCooldown.resetAtIso).getTime() > nowTick;

  return (
    <div className="min-h-screen bg-[#F4F5F7] text-[#0F172A]">
      <header className="sticky top-0 z-30 border-b border-[#E2E6EC] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-4 px-4 md:px-6">
          <button
            type="button"
            onClick={onBackToCatalog}
            className="inline-flex min-h-[40px] items-center gap-2 text-sm font-medium text-[#334155] hover:text-[#0E5A8A]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Volver a GangaBench</span>
          </button>
          <span className="font-display text-sm font-bold text-[#0F172A]">
            Administración privada
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-6 pb-16 md:px-6 md:py-8">
        <div className="overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white">
          <div className="border-b border-[#E2E6EC] px-5 py-5">
            <div className="flex items-start gap-3">
              <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#0E5A8A]" aria-hidden="true" />
              <div>
                <h1 className="font-display text-xl font-bold text-[#0F172A]">
                  Gestión de catálogo y cuota
                </h1>
                <p className="mt-1 text-xs text-[#64748B]">
                  Sincroniza únicamente los rankings TOP 50 del HTML de PassMark ({SYNC_SCHEDULE_LABEL}) en el catálogo, sin scraping de precios, sin crear ofertas y sin generar histórico diario. Los precios se consultan bajo demanda al abrir cada ficha.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E6EC] bg-[#FAFBFD] px-5 py-3.5">
            {user ? (
              <>
                <div className="min-w-0 text-xs">
                  <p className="truncate font-semibold text-[#0F172A]">{user.email}</p>
                  <p className="text-[#64748B]">
                    {checkingRole
                      ? 'Verificando permisos en el servidor...'
                      : isAdmin
                        ? 'Administrador verificado por servidor y reglas de Firestore'
                        : 'Sin permisos de administrador'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#E2E6EC] bg-white px-3 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cerrar sesión</span>
                </button>
              </>
            ) : (
              <>
                <p className="text-xs text-[#475569]">
                  Inicia sesión con tu cuenta verificada de Google para gestionar las sincronizaciones.
                </p>
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg bg-[#0E5A8A] px-4 text-xs font-semibold text-white hover:bg-[#0A466C]"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Entrar con Google</span>
                </button>
              </>
            )}
          </div>

          {authError && (
            <div className="mx-5 mt-4 flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{authError}</span>
            </div>
          )}

          <div className="mx-5 mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-3.5 py-2.5 text-xs text-[#475569]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-[#15803D]" aria-hidden="true" />
              <span>
                Caché de lectura activa (10 min en memoria y almacenamiento local) para proteger la cuota de Firestore.
              </span>
            </span>
            <span className="text-[#64748B]">
              · App Check:{' '}
              <strong className={isAppCheckConfigured ? 'text-[#15803D]' : 'text-[#B45309]'}>
                {isAppCheckConfigured ? 'Activo' : 'Listo (falta VITE_FIREBASE_APPCHECK_SITE_KEY)'}
              </strong>
            </span>
          </div>

          {/* Inner tabs */}
          <div className="mt-2 flex border-b border-[#E2E6EC] px-5">
            {(
              [
                {id: 'status', label: 'Estado y TOP 50'},
                ...(isAdmin ? [{id: 'import', label: 'Importar JSON'}] : []),
                {id: 'automation', label: 'Automatización 24h'},
              ] as Array<{id: AdminTab; label: string}>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative mr-5 py-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                    active ? 'text-[#0E5A8A]' : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {tab.label}
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[#0E5A8A]" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-4 p-5">
            {quotaActive && quotaCooldown && (
              <div className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 text-xs text-[#92400E]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Límite diario de sincronizaciones alcanzado</p>
                  <p className="mt-0.5">
                    Disponible de nuevo el{' '}
                    <strong className="font-mono tabular-nums">
                      {formatCheckedDate(quotaCooldown.resetAtIso)}
                    </strong>{' '}
                    ({formatRemainingDuration(quotaCooldown.resetAtIso, nowTick)}).
                  </p>
                </div>
              </div>
            )}

            {feedback && (
              <div
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  feedback.type === 'ok'
                    ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
                    : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                }`}
              >
                {feedback.type === 'ok' ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            {syncProgress && (
              <div className="flex items-center gap-2 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E40AF]">
                <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                <span>{syncProgress}</span>
              </div>
            )}

            {activeTab === 'status' && (
              <>
                <div className="divide-y divide-[#E2E6EC] rounded-xl border border-[#E2E6EC]">
                  {CATEGORY_LIST.map((cat) => {
                    const meta = metaByCat.get(cat.id);
                    const due = isSyncDue(meta?.lastSyncedIso ?? null);
                    const nextDueIso = getNextDueIso(meta?.lastSyncedIso ?? null);
                    const isBusy = syncingCategory === cat.id;

                    return (
                      <div
                        key={cat.id}
                        className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-[#0F172A]">{cat.label}</span>
                            <span className="text-xs text-[#64748B]">· {cat.spanishTitle}</span>
                          </div>
                          <p className="mt-0.5 text-xs text-[#64748B] tabular-nums">
                            {meta && meta.itemCount > 0 ? (
                              <>
                                {meta.itemCount} / 50 modelos · {meta.offerCount} precios verif.
                                {meta.lastSyncedIso &&
                                  ` · Última: ${formatCheckedDate(meta.lastSyncedIso)}`}
                              </>
                            ) : (
                              'Sin datos sincronizados todavía'
                            )}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                            {due ? (
                              <span className="font-medium text-[#B45309]">
                                Pendiente de actualización (&gt; 24 h)
                              </span>
                            ) : nextDueIso ? (
                              <>
                                Al día · Próxima diaria: {formatCheckedDate(nextDueIso)} (
                                {formatRemainingDuration(nextDueIso, nowTick)})
                              </>
                            ) : null}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <a
                            href={cat.passmarkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E2E6EC] px-2.5 text-xs font-medium text-[#475569] hover:text-[#0E5A8A]"
                          >
                            <span>PassMark</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                          {isAdmin && (
                            <button
                              type="button"
                              disabled={syncingCategory !== null || quotaActive}
                              onClick={() => void handleSyncCategory(cat.id)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#0E5A8A] px-3 text-xs font-semibold text-white hover:bg-[#0A466C] disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              <span>{isBusy ? 'Sincronizando...' : 'Sincronizar ahora'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {isAdmin && logs.length > 0 && (
                  <div>
                    <h2 className="text-xs font-semibold text-[#0F172A]">
                      Historial reciente de sincronizaciones
                    </h2>
                    <ul className="mt-2 divide-y divide-[#E2E6EC] rounded-xl border border-[#E2E6EC] text-xs">
                      {logs.slice(0, 10).map((log) => {
                        const isService =
                          log.actorType === 'service_account' ||
                          log.createdByUid === 'cron-service' ||
                          log.trigger === 'scheduled';
                        const categoryLabel =
                          log.categories && log.categories.length > 1
                            ? log.categories.join(', ')
                            : log.category;
                        return (
                          <li
                            key={log.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-[#0F172A]">{categoryLabel}</span>
                              <span className="text-[#64748B]">
                                {' '}· {log.itemsSynced} modelos · {log.offersSynced} ofertas ·{' '}
                                {isService
                                  ? `Automática (${log.actorLabel || 'cron-service'})`
                                  : log.trigger === 'import'
                                    ? 'Admin (importación)'
                                    : 'Admin (manual)'}
                                {log.status !== 'ok' && (
                                  <span
                                    className={
                                      log.status === 'error'
                                        ? ' font-medium text-[#B91C1C]'
                                        : ' font-medium text-[#B45309]'
                                    }
                                  >
                                    {' '}· {log.status === 'error' ? 'error' : 'parcial'}
                                  </span>
                                )}
                              </span>
                              {log.message && (
                                <p className="truncate text-[11px] text-[#64748B]">{log.message}</p>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-[#64748B] tabular-nums">
                              {formatCheckedDate(log.createdAtIso)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </>
            )}

            {activeTab === 'import' && isAdmin && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-[#475569]">
                    Importa un lote JSON de hasta 50 componentes en Firestore (usa <code>shippingEur: null</code> cuando el envío no esté confirmado y <code>0</code> solo para envío gratuito confirmado).
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setImportText(IMPORT_EXAMPLE_JSON);
                      void handleCopy('sample', IMPORT_EXAMPLE_JSON);
                    }}
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-[#E2E6EC] px-2.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
                  >
                    {copiedKey === 'sample' ? (
                      <Check className="h-3.5 w-3.5 text-[#15803D]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>Insertar plantilla</span>
                  </button>
                </div>

                <textarea
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  rows={10}
                  placeholder='{ "category": "CPU", "components": [ ... ] }'
                  className="w-full rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] p-3 font-mono text-xs text-[#0F172A] focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                />

                <button
                  type="button"
                  disabled={importing || !importText.trim()}
                  onClick={() => void handleImportJson()}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0E5A8A] px-4 text-xs font-semibold text-white hover:bg-[#0A466C] disabled:opacity-50"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {importing ? 'Guardando en Firestore...' : 'Validar y guardar en base de datos'}
                  </span>
                </button>
              </div>
            )}

            {activeTab === 'automation' && (
              <div className="space-y-3">
                <p className="text-xs leading-relaxed text-[#475569]">
                  El proyecto incluye <code>scripts/sync-daily.mjs</code> y el workflow{' '}
                  <code>.github/workflows/daily-sync.yml</code> para sincronizar una vez al día{' '}
                  <strong>sin necesidad de abrir la app ni tu móvil</strong>. Las rutas del servidor
                  están protegidas con <code>CRON_SECRET</code>, verificación de administrador y
                  límite diario de cuota.
                </p>

                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#0F172A]">
                    Workflow de GitHub Actions (.github/workflows/daily-sync.yml)
                  </h2>
                  <button
                    type="button"
                    onClick={() => void handleCopy('yaml', CRON_WORKFLOW_YAML)}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#E2E6EC] px-2.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
                  >
                    {copiedKey === 'yaml' ? (
                      <Check className="h-3.5 w-3.5 text-[#15803D]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedKey === 'yaml' ? 'Copiado' : 'Copiar YAML'}</span>
                  </button>
                </div>

                <pre className="overflow-x-auto rounded-xl border border-[#E2E6EC] bg-[#F8FAFC] p-3 font-mono text-[11px] leading-relaxed text-[#334155]">
                  {CRON_WORKFLOW_YAML}
                </pre>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

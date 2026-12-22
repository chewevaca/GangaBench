import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as createViteServer} from 'vite';
import {
  getPassMarkRankingsHtml,
  HardwareCategory as ScraperCategory,
  scrapeLivePricesInSpain,
} from './server/htmlScrapers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8');
    return JSON.parse(raw) as FirebaseAppletConfig;
  } catch {
    return {};
  }
}

const FIREBASE_APPLET_CONFIG = loadFirebaseAppletConfig();

function resolveFirestoreConfig(cfg: FirebaseAppletConfig): {projectId: string; databaseId: string} {
  const projectId = typeof cfg.projectId === 'string' ? cfg.projectId.trim() : '';
  const databaseId = typeof cfg.firestoreDatabaseId === 'string' ? cfg.firestoreDatabaseId.trim() : '';
  if (!projectId || !databaseId) {
    throw new Error(
      'Configuración de Firestore incompleta: firebase-applet-config.json debe incluir projectId y firestoreDatabaseId.'
    );
  }
  if (databaseId === '(default)') {
    throw new Error(
      'Configuración de Firestore no permitida: este proyecto utiliza una base personalizada y no (default).'
    );
  }
  return {projectId, databaseId};
}

function constantTimeSecretEquals(provided: string, expected: string): boolean {
  const digestA = crypto.createHash('sha256').update(provided).digest();
  const digestB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const history = (buckets.get(ip) ?? []).filter((ts) => now - ts < windowMs);
    if (history.length >= maxRequests) {
      res.status(429).json({
        error: 'Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.',
        code: 'RATE_LIMITED',
      });
      return;
    }
    history.push(now);
    buckets.set(ip, history);
    if (buckets.size > 2000) {
      for (const [k, vals] of buckets.entries()) {
        if (vals.every((ts) => now - ts >= windowMs)) {
          buckets.delete(k);
        }
      }
    }
    next();
  };
}

async function verifyBearerAdminOrCron(
  req: express.Request,
  allowCronSecret = true
): Promise<{ok: true; role: 'admin' | 'cron'; uid?: string} | {ok: false; status: number; error: string}> {
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (!authHeader.startsWith('Bearer ')) {
    return {ok: false, status: 401, error: 'Autenticación requerida.'};
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return {ok: false, status: 401, error: 'Token vacío.'};
  }

  const cronSecret = process.env.CRON_SECRET?.trim() || '';
  if (allowCronSecret && cronSecret && constantTimeSecretEquals(token, cronSecret)) {
    return {ok: true, role: 'cron'};
  }

  const webApiKey = FIREBASE_APPLET_CONFIG.apiKey?.trim() || '';
  if (!webApiKey) {
    return {ok: false, status: 503, error: 'Configuración de autenticación no disponible en el servidor.'};
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(webApiKey)}`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({idToken: token}),
      }
    );
    if (!lookupRes.ok) {
      return {ok: false, status: 401, error: 'Sesión no válida o caducada.'};
    }
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{localId?: string; email?: string; emailVerified?: boolean}>;
    };
    const user = lookupData.users?.[0];
    if (!user?.localId || user.emailVerified !== true) {
      return {ok: false, status: 403, error: 'Tu cuenta debe tener el correo verificado.'};
    }

    const envAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase() || '';
    if (envAdminEmail && user.email?.trim().toLowerCase() === envAdminEmail) {
      return {ok: true, role: 'admin', uid: user.localId};
    }

    let firestoreTarget: {projectId: string; databaseId: string};
    try {
      firestoreTarget = resolveFirestoreConfig(FIREBASE_APPLET_CONFIG);
    } catch (cfgErr) {
      return {
        ok: false,
        status: 503,
        error: cfgErr instanceof Error ? cfgErr.message : 'Configuración de Firestore incompleta.',
      };
    }

    const markerUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firestoreTarget.projectId)}/databases/${encodeURIComponent(firestoreTarget.databaseId)}/documents/admins/${encodeURIComponent(user.localId)}`;
    const markerRes = await fetch(markerUrl, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (markerRes.ok) {
      return {ok: true, role: 'admin', uid: user.localId};
    }

    return {
      ok: false,
      status: 403,
      error: 'Esta cuenta no tiene permisos de administrador. Configura ADMIN_EMAIL en el servidor o añade tu UID a la colección admins.',
    };
  } catch {
    return {ok: false, status: 502, error: 'No se pudo verificar la sesión en este momento.'};
  }
}

async function requireProtectedSyncAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const result = await verifyBearerAdminOrCron(req, true);
  if (!result.ok) {
    res.status(result.status).json({error: result.error});
    return;
  }
  next();
}

const ALLOWED_CATEGORIES = new Set(['CPU', 'Video Card', 'Hard Drive', 'RAM']);

interface GroundedSource {
  url: string;
  title: string;
}

function slugifyId(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({limit: '1mb'}));

  const liveRateLimiter = createRateLimiter(20, 60_000);
  const passmarkRateLimiter = createRateLimiter(30, 60_000);
  const pricesRateLimiter = createRateLimiter(15, 60_000);
  const cronRateLimiter = createRateLimiter(6, 60_000);
  const adminCheckLimiter = createRateLimiter(30, 60_000);

  // Public 24h-cached PassMark HTML ranking route (zero API key / zero Gemini quota)
  app.get('/api/passmark/rankings', passmarkRateLimiter, async (req, res) => {
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const rawSearch =
      typeof req.query.search === 'string'
        ? req.query.search.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
        : '';

    if (!ALLOWED_CATEGORIES.has(rawCategory)) {
      res.status(400).json({error: 'Categoría no válida. Usa CPU, Video Card, Hard Drive o RAM.'});
      return;
    }

    try {
      const payload = await getPassMarkRankingsHtml(rawCategory as ScraperCategory, {
        search: rawSearch,
      });
      res.setHeader(
        'Cache-Control',
        payload.priceSync?.running ? 'no-store' : 'public, max-age=1800'
      );
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo obtener el ranking HTML de PassMark en este momento.',
      });
    }
  });

  // Public real-time HTML price comparison route (on-demand when selecting a component, never persisted)
  app.get('/api/prices/live', pricesRateLimiter, async (req, res) => {
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const rawName =
      typeof req.query.name === 'string'
        ? req.query.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
        : '';
    const rawComponentId =
      typeof req.query.componentId === 'string'
        ? req.query.componentId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)
        : '';

    if (!ALLOWED_CATEGORIES.has(rawCategory) || !rawName) {
      res.status(400).json({error: 'Faltan parámetros válidos (category y name).'});
      return;
    }

    try {
      const payload = await scrapeLivePricesInSpain({
        category: rawCategory as ScraperCategory,
        name: rawName,
        componentId: rawComponentId || slugifyId(rawName),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudieron consultar los precios en tiempo real.',
      });
    }
  });

  // Server-side admin verification (keeps personal email out of client JS bundle)
  app.get('/api/admin/status', adminCheckLimiter, async (req, res) => {
    const result = await verifyBearerAdminOrCron(req, false);
    if (!result.ok) {
      res.status(result.status).json({isAdmin: false, error: result.error});
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({isAdmin: true, role: result.role});
  });

  // Unattended daily cron trigger via PassMark HTML scraping (zero Gemini API calls)
  app.post('/api/cron/sync-daily', cronRateLimiter, requireProtectedSyncAuth, async (req, res) => {
    const categories: ScraperCategory[] = ['CPU', 'Video Card', 'Hard Drive', 'RAM'];
    const rawRequested = req.body?.category;
    const hasCategory =
      rawRequested !== undefined && rawRequested !== null && String(rawRequested).trim() !== '';

    if (hasCategory && (typeof rawRequested !== 'string' || !ALLOWED_CATEGORIES.has(rawRequested.trim()))) {
      res.status(400).json({
        error: 'Categoría no válida. Valores admitidos: CPU, Video Card, Hard Drive o RAM.',
        code: 'INVALID_CATEGORY',
      });
      return;
    }

    const requested = hasCategory ? String(rawRequested).trim() : '';
    const targetCategories = requested ? [requested as ScraperCategory] : categories;

    const results: Array<{
      category: string;
      status: 'ok' | 'error';
      itemCount: number;
      checkedAtIso: string;
      components?: unknown[];
      sources?: GroundedSource[];
      error?: string;
    }> = [];

    for (const category of targetCategories) {
      try {
        const data = await getPassMarkRankingsHtml(category, {
          forceRefresh: true,
          waitForPrices: req.body?.waitForPrices !== false,
        });
        results.push({
          category,
          status: 'ok',
          itemCount: data.components.length,
          checkedAtIso: data.checkedAtIso,
          components: data.components,
          sources: data.sources,
        });
      } catch (err) {
        results.push({
          category,
          status: 'error',
          itemCount: 0,
          checkedAtIso: new Date().toISOString(),
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo extraer el HTML diario de PassMark.',
        });
      }
    }

    const failedCategories = results.filter((r) => r.status === 'error').map((r) => r.category);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      syncedAtIso: new Date().toISOString(),
      requestedCategory: requested || null,
      partial: failedCategories.length > 0 && failedCategories.length < results.length,
      failedCategories,
      results,
    });
  });

  // Protected admin ranking sync endpoint now backed by direct PassMark HTML scraping
  app.get('/api/live/rankings', liveRateLimiter, requireProtectedSyncAuth, async (req, res) => {
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const rawSearch =
      typeof req.query.search === 'string'
        ? req.query.search.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
        : '';
    const parsedLimit = Number(req.query.limit);
    const batchLimit =
      Number.isFinite(parsedLimit) && parsedLimit >= 1
        ? Math.min(50, Math.round(parsedLimit))
        : 50;
    const parsedOffset = Number(req.query.offset);
    const batchOffset =
      Number.isFinite(parsedOffset) && parsedOffset >= 0
        ? Math.min(49, Math.round(parsedOffset))
        : 0;

    if (!ALLOWED_CATEGORIES.has(rawCategory)) {
      res.status(400).json({error: 'Categoría no válida. Usa CPU, Video Card, Hard Drive o RAM.'});
      return;
    }

    try {
      const payload = await getPassMarkRankingsHtml(rawCategory as ScraperCategory, {
        search: rawSearch,
        forceRefresh: req.query.refresh === '1',
        waitForPrices: req.query.skipPrices !== '1',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        category: payload.category,
        search: rawSearch,
        checkedAtIso: payload.checkedAtIso,
        components: payload.components.slice(batchOffset, batchOffset + batchLimit),
        sources: payload.sources,
        priceSync: payload.priceSync,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo obtener el ranking HTML de PassMark.',
      });
    }
  });
  // Compatibility alias backed by live HTML price scraping (unstored)
  app.get('/api/live/offers', pricesRateLimiter, async (req, res) => {
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const rawName =
      typeof req.query.name === 'string'
        ? req.query.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
        : '';
    const rawComponentId =
      typeof req.query.componentId === 'string'
        ? req.query.componentId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)
        : '';

    if (!ALLOWED_CATEGORIES.has(rawCategory) || !rawName) {
      res.status(400).json({error: 'Faltan parámetros válidos (category y name).'});
      return;
    }

    try {
      const payload = await scrapeLivePricesInSpain({
        category: rawCategory as ScraperCategory,
        name: rawName,
        componentId: rawComponentId || slugifyId(rawName),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudieron consultar los precios en tiempo real.',
      });
    }
  });

  if (!IS_PROD) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !hmrDisabled,
        ...(hmrDisabled ? {ws: false as const} : {}),
      },
      appType: 'spa',
    });

    if (hmrDisabled) {
      // Prevent Vite's dev client from opening a failing WebSocket against the proxied preview URL
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(`
const sheetsMap = new Map();
export class ErrorOverlay extends HTMLElement {}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const {search, hash} = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
`);
      });
    }

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GangaBench server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

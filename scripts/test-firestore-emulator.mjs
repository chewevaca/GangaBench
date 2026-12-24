#!/usr/bin/env node
/**
 * GangaBench — Fase 3B.3.2: Pruebas reales de autorización en Firestore Emulator
 *
 * Seguridad y aislamiento:
 *  - Solo permite conexiones a 127.0.0.1:8080 (FIRESTORE_EMULATOR_HOST).
 *  - Proyecto ficticio: demo-gangabench-offline (nunca sodium-orb-3m2sj).
 *  - Base de datos personalizada: ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa.
 *  - Cero datos reales, cero peticiones externas, cero dependencias adicionales.
 */
import assert from 'node:assert/strict';

const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8088';
if (!HOST.startsWith('127.0.0.1:') && !HOST.startsWith('localhost:')) {
  throw new Error(`EMULATOR_HOST_FORBIDDEN: solo se permite loopback local, recibido "${HOST}"`);
}

const PROJECT_ID = 'demo-gangabench-offline';
const DB_ID = 'ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa';
const BASE = `http://${HOST}/v1/projects/${PROJECT_ID}/databases/${DB_ID}/documents`;
const DOC_PREFIX = `projects/${PROJECT_ID}/databases/${DB_ID}/documents`;
const COMMIT_URL = `${BASE}:commit`;
const RUN_QUERY_URL = `${BASE}:runQuery`;

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function makeFakeJwt({uid, email, emailVerified = true}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({alg: 'none', typ: 'JWT'});
  const payload = b64url({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    auth_time: now - 60,
    user_id: uid,
    sub: uid,
    iat: now - 60,
    exp: now + 3600,
    email,
    email_verified: emailVerified,
    firebase: {identities: {email: [email]}, sign_in_provider: 'google.com'},
  });
  return `${header}.${payload}.`;
}

// Tokens sintéticos locales (NO son credenciales reales)
const TOKENS = {
  anon: null,
  owner: 'owner', // bypass de emulador exclusivamente para sembrar fixtures sintéticos
  user: makeFakeJwt({uid: 'uid-regular-user', email: 'visitor@example.com', emailVerified: true}),
  otherUser: makeFakeJwt({uid: 'uid-other-user', email: 'other@example.com', emailVerified: true}),
  unverifiedAdminEmail: makeFakeJwt({
    uid: 'uid-spoof-unverified',
    email: 'sergio.cantero.saiz@gmail.com',
    emailVerified: false,
  }),
  adminOwner: makeFakeJwt({
    uid: 'uid-admin-owner',
    email: 'sergio.cantero.saiz@gmail.com',
    emailVerified: true,
  }),
  adminMarker: makeFakeJwt({
    uid: 'uid-admin-marker',
    email: 'delegated-admin@example.com',
    emailVerified: true,
  }),
};

function authHeaders(token) {
  const h = {'Content-Type': 'application/json'};
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function toFsVal(v) {
  if (v === null) return {nullValue: null};
  if (typeof v === 'boolean') return {booleanValue: v};
  if (typeof v === 'number') {
    return Number.isInteger(v) ? {integerValue: String(v)} : {doubleValue: v};
  }
  if (Array.isArray(v)) return {arrayValue: {values: v.map(toFsVal)}};
  if (typeof v === 'object') {
    if ('__timestamp' in v) return {timestampValue: v.__timestamp};
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = toFsVal(val);
    }
    return {mapValue: {fields}};
  }
  return {stringValue: String(v)};
}

function toFsFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsVal(v);
  }
  return fields;
}

async function fsGet(docPath, token) {
  const res = await fetch(`${BASE}/${docPath}`, {method: 'GET', headers: authHeaders(token)});
  return {status: res.status, body: await res.json().catch(() => null)};
}

async function fsList(colPath, token) {
  const res = await fetch(`${BASE}/${colPath}`, {method: 'GET', headers: authHeaders(token)});
  return {status: res.status, body: await res.json().catch(() => null)};
}

async function fsRunQuery(parentRel, structuredQuery, token) {
  const url = parentRel ? `${BASE}/${parentRel}:runQuery` : RUN_QUERY_URL;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({structuredQuery}),
  });
  return {status: res.status, body: await res.json().catch(() => null)};
}

async function fsCommit(writes, token) {
  const res = await fetch(COMMIT_URL, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({writes}),
  });
  return {status: res.status, body: await res.json().catch(() => null)};
}

function writeUpdate(docPath, data, {serverTimeFields = [], exists = null, updateMask = null} = {}) {
  const w = {
    update: {
      name: `${DOC_PREFIX}/${docPath}`,
      fields: toFsFields(data),
    },
  };
  if (serverTimeFields.length > 0) {
    w.updateTransforms = serverTimeFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));
  }
  if (updateMask) {
    w.updateMask = {fieldPaths: updateMask};
  }
  if (exists !== null) {
    w.currentDocument = {exists};
  }
  return w;
}

function writeDelete(docPath) {
  return {delete: `${DOC_PREFIX}/${docPath}`};
}

// Fixtures válidos conforme a firestore.rules
function makeValidComponent(uid, overrides = {}) {
  return {
    componentId: 'cpu-amd-ryzen-7-7800x3d',
    category: 'CPU',
    name: 'AMD Ryzen 7 7800X3D',
    brand: 'AMD',
    benchmarkScore: 34250,
    secondaryMetricValue: '8 cores / 16 threads',
    specs: ['AM5', '3D V-Cache', '120W TDP'],
    releaseYear: 2023,
    summary: 'Procesador de alto rendimiento.',
    bestPriceEur: 349.0,
    bestShippingEur: 5.99,
    bestTotalEur: 354.99,
    bestStoreId: 'alternate_es',
    offerCount: 1,
    storeCount: 1,
    updatedByUid: uid,
    ...overrides,
  };
}

function makeValidOffer(uid, overrides = {}) {
  return {
    componentId: 'cpu-amd-ryzen-7-7800x3d',
    offerId: 'alternate-es-7800x3d-box',
    storeId: 'alternate_es',
    variant: 'AMD Ryzen 7 7800X3D Box',
    priceEur: 349.0,
    shippingEur: 5.99,
    totalPriceEur: 354.99,
    currency: 'EUR',
    condition: 'new',
    sellerType: 'store',
    sellerName: 'Alternate España',
    inStock: true,
    availabilityStatus: 'confirmed_in_stock',
    lastSeenAt: '2026-12-23T10:00:00.000Z',
    priceSource: 'direct_html',
    url: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D',
    originalUrl: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D?utm_source=test',
    checkedAtIso: '2026-12-23T10:00:00.000Z',
    updatedByUid: uid,
    ...overrides,
  };
}

function makeValidPriceHistory(dateKey = '2026-12-23', overrides = {}) {
  return {
    date: dateKey,
    currency: 'EUR',
    minPriceEur: 349.0,
    medianPriceEur: 349.0,
    meanPriceEur: 349.0,
    bestTotalEur: 354.99,
    bestStoreId: 'alternate_es',
    sampleCount: 1,
    offerCount: 1,
    storeCount: 1,
    shippingKnownCount: 1,
    sourceCoverage: 1,
    ...overrides,
  };
}

function makeValidSyncMeta(uid, overrides = {}) {
  return {
    category: 'CPU',
    status: 'success',
    lastAttemptAt: {__timestamp: '2026-12-23T10:00:00.000Z'},
    lastSuccessAt: {__timestamp: '2026-12-23T10:00:00.000Z'},
    scheduleLabel: '1 vez al día',
    nextSyncLabel: '06:00 UTC',
    itemCount: 1,
    offerCount: 1,
    storeCount: 1,
    sourceUrls: ['https://www.cpubenchmark.net/high_end_cpus.html'],
    sourceTitles: ['PassMark High End CPU'],
    failedSources: [],
    errorSummary: '',
    updatedByUid: uid,
    ...overrides,
  };
}

function makeValidRunSyncLog(uid, overrides = {}) {
  return {
    runId: 'run-emu-001',
    startedAt: '2026-12-23T10:00:00.000Z',
    finishedAt: '2026-12-23T10:00:05.000Z',
    status: 'success',
    categories: ['CPU'],
    componentsProcessed: 1,
    offersProcessed: 1,
    offersCreated: 1,
    offersUpdated: 0,
    offersUnchanged: 0,
    offersMarkedStale: 0,
    failedSources: [],
    errorSummary: '',
    durationMs: 5000,
    createdByUid: uid,
    actorType: 'admin_user',
    actorLabel: 'admin-ui',
    message: 'OK',
    ...overrides,
  };
}

function isAllowed(res) {
  return res.status >= 200 && res.status < 300;
}

function isDenied(res) {
  return res.status === 403;
}

const results = [];
const observations = [];

async function test(id, group, expected, name, fn) {
  try {
    const detail = await fn();
    results.push({id, group, expected, name, status: 'PASS', detail: detail || undefined});
  } catch (err) {
    results.push({
      id,
      group,
      expected,
      name,
      status: 'FAIL',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function main() {
  // 0. Sembrar fixtures sintéticos en el emulador (con bypass 'owner' solo en local)
  const seedWrites = [
    writeUpdate('test/connection', {ok: true}),
    writeUpdate('admins/uid-admin-marker', {role: 'admin'}),
    writeUpdate('sync_meta/cpu', makeValidSyncMeta('uid-admin-owner'), {
      serverTimeFields: ['lastSyncedAt'],
    }),
    writeUpdate('components/cpu-amd-ryzen-7-7800x3d', makeValidComponent('uid-admin-owner'), {
      serverTimeFields: ['updatedAt'],
    }),
    writeUpdate(
      'components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box',
      makeValidOffer('uid-admin-owner'),
      {serverTimeFields: ['createdAt', 'updatedAt']}
    ),
    writeUpdate(
      'components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23',
      makeValidPriceHistory('2026-12-23'),
      {serverTimeFields: ['capturedAt']}
    ),
    writeUpdate('sync_logs/log-seed-001', makeValidRunSyncLog('uid-admin-owner'), {
      serverTimeFields: ['createdAt'],
    }),
    writeUpdate('unknown_collection/secret-doc', {secret: 'should-be-denied'}),
  ];
  const seeded = await fsCommit(seedWrites, TOKENS.owner);
  assert.ok(isAllowed(seeded), `Seed falló: ${seeded.status} ${JSON.stringify(seeded.body)}`);

  // ===== 1. DENEGACIÓN POR DEFECTO Y TEST DOC =====
  await test('EMU-01', 'DefaultDeny', 'DENY', 'Colección desconocida denegada a anónimo', async () => {
    const r = await fsGet('unknown_collection/secret-doc', TOKENS.anon);
    assert.ok(isDenied(r), `Esperado 403, obtenido ${r.status}`);
  });
  await test('EMU-02', 'DefaultDeny', 'DENY', 'Colección desconocida denegada incluso a admin', async () => {
    const r = await fsGet('unknown_collection/secret-doc', TOKENS.adminOwner);
    assert.ok(isDenied(r), `Esperado 403, obtenido ${r.status}`);
  });
  await test('EMU-03', 'TestDoc', 'ALLOW', 'GET /test/connection permitido a anónimo', async () => {
    const r = await fsGet('test/connection', TOKENS.anon);
    assert.ok(isAllowed(r), `Esperado 200, obtenido ${r.status}`);
  });
  await test('EMU-04', 'TestDoc', 'DENY', 'LIST /test y escritura en /test/connection denegados', async () => {
    const rl = await fsList('test', TOKENS.adminOwner);
    const rw = await fsCommit([writeUpdate('test/connection', {ok: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rl), `LIST /test esperado 403, obtenido ${rl.status}`);
    assert.ok(isDenied(rw), `WRITE /test/connection esperado 403, obtenido ${rw.status}`);
  });

  // ===== 2. USUARIOS NO AUTENTICADOS (ANÓNIMOS) =====
  await test('EMU-05', 'Anon', 'ALLOW', 'GET público /components/{id}', async () => {
    const r = await fsGet('components/cpu-amd-ryzen-7-7800x3d', TOKENS.anon);
    assert.ok(isAllowed(r), `status=${r.status}`);
  });
  await test('EMU-06', 'Anon', 'ALLOW', 'LIST público /components con filtro category == CPU', async () => {
    const r = await fsRunQuery('', {
      from: [{collectionId: 'components'}],
      where: {fieldFilter: {field: {fieldPath: 'category'}, op: 'EQUAL', value: {stringValue: 'CPU'}}},
    }, TOKENS.anon);
    assert.ok(isAllowed(r), `status=${r.status}`);
  });
  await test('EMU-07', 'Anon', 'ALLOW', 'GET público /components/{id}/offers/{offerId}', async () => {
    const r = await fsGet('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', TOKENS.anon);
    assert.ok(isAllowed(r), `status=${r.status}`);
  });
  await test('EMU-08', 'Anon', 'ALLOW', 'LIST público /offers con filtro storeId in [...]', async () => {
    const r = await fsRunQuery('components/cpu-amd-ryzen-7-7800x3d', {
      from: [{collectionId: 'offers'}],
      where: {fieldFilter: {field: {fieldPath: 'storeId'}, op: 'IN', value: {arrayValue: {values: [{stringValue: 'alternate_es'}]}}}},
    }, TOKENS.anon);
    assert.ok(isAllowed(r), `status=${r.status}`);
  });
  await test('EMU-09', 'Anon', 'ALLOW', 'GET público /price_history/{dateKey} y /sync_meta/{slug}', async () => {
    const rh = await fsGet('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23', TOKENS.anon);
    const rm = await fsGet('sync_meta/cpu', TOKENS.anon);
    assert.ok(isAllowed(rh), `history status=${rh.status}`);
    assert.ok(isAllowed(rm), `sync_meta status=${rm.status}`);
  });
  await test('EMU-10', 'Anon', 'ALLOW', 'LIST público /price_history con filtro currency == EUR', async () => {
    const r = await fsRunQuery('components/cpu-amd-ryzen-7-7800x3d', {
      from: [{collectionId: 'price_history'}],
      where: {fieldFilter: {field: {fieldPath: 'currency'}, op: 'EQUAL', value: {stringValue: 'EUR'}}},
    }, TOKENS.anon);
    assert.ok(isAllowed(r), `status=${r.status}`);
  });
  await test('EMU-11', 'Anon', 'DENY', 'GET y LIST /sync_logs denegados a anónimo', async () => {
    const rg = await fsGet('sync_logs/log-seed-001', TOKENS.anon);
    const rl = await fsRunQuery('', {from: [{collectionId: 'sync_logs'}]}, TOKENS.anon);
    assert.ok(isDenied(rg), `GET status=${rg.status}`);
    assert.ok(isDenied(rl), `LIST status=${rl.status}`);
  });
  await test('EMU-12', 'Anon', 'DENY', 'Escrituras de anónimo en components, offers, price_history, sync_meta, sync_logs y admins denegadas', async () => {
    const targets = [
      writeUpdate('components/cpu-anon', makeValidComponent('anon', {componentId: 'cpu-anon'}), {serverTimeFields: ['updatedAt']}),
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-anon', makeValidOffer('anon', {offerId: 'o-anon'}), {serverTimeFields: ['updatedAt']}),
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', makeValidPriceHistory('2026-12-24'), {serverTimeFields: ['capturedAt']}),
      writeUpdate('sync_meta/ram', makeValidSyncMeta('anon', {category: 'RAM'}), {serverTimeFields: ['lastSyncedAt']}),
      writeUpdate('sync_logs/log-anon', makeValidRunSyncLog('anon'), {serverTimeFields: ['createdAt']}),
      writeUpdate('admins/anon-uid', {role: 'admin'}),
    ];
    for (const w of targets) {
      const r = await fsCommit([w], TOKENS.anon);
      assert.ok(isDenied(r), `Esperado 403 en ${w.update.name}, obtenido ${r.status}`);
    }
  });
  await test('EMU-13', 'Anon', 'DENY', 'GET /admins/{uid} denegado a anónimo', async () => {
    const r = await fsGet('admins/uid-admin-marker', TOKENS.anon);
    assert.ok(isDenied(r), `status=${r.status}`);
  });

  // ===== 3. USUARIOS AUTENTICADOS NO ADMINISTRADORES =====
  await test('EMU-14', 'User', 'ALLOW', 'Usuario no-admin puede leer catálogo público y su propio /admins/{uid}', async () => {
    const rc = await fsGet('components/cpu-amd-ryzen-7-7800x3d', TOKENS.user);
    const ro = await fsGet('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', TOKENS.user);
    const ra = await fsGet('admins/uid-regular-user', TOKENS.user);
    assert.ok(isAllowed(rc), `components=${rc.status}`);
    assert.ok(isAllowed(ro), `offers=${ro.status}`);
    assert.ok(ra.status === 200 || ra.status === 404, `own admins get=${ra.status}`);
  });
  await test('EMU-15', 'User', 'DENY', 'Usuario no-admin NO puede leer /admins/{otroUid} ni listar /admins', async () => {
    const rg = await fsGet('admins/uid-admin-marker', TOKENS.user);
    const rl = await fsList('admins', TOKENS.user);
    assert.ok(isDenied(rg), `other admin GET=${rg.status}`);
    assert.ok(isDenied(rl), `admins LIST=${rl.status}`);
  });
  await test('EMU-16', 'User', 'DENY', 'Usuario no-admin NO puede autoasignarse rol en /admins/{uid}', async () => {
    const r = await fsCommit([writeUpdate('admins/uid-regular-user', {role: 'admin'})], TOKENS.user);
    assert.ok(isDenied(r), `status=${r.status}`);
  });
  await test('EMU-17', 'User', 'DENY', 'Usuario no-admin NO puede escribir componentes, ofertas, históricos ni sync_meta', async () => {
    const targets = [
      writeUpdate('components/cpu-user', makeValidComponent('uid-regular-user', {componentId: 'cpu-user'}), {serverTimeFields: ['updatedAt']}),
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', makeValidOffer('uid-regular-user', {priceEur: 1, totalPriceEur: 6.99}), {serverTimeFields: ['updatedAt']}),
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23', makeValidPriceHistory('2026-12-23', {minPriceEur: 1}), {serverTimeFields: ['capturedAt']}),
      writeUpdate('sync_meta/cpu', makeValidSyncMeta('uid-regular-user'), {serverTimeFields: ['lastSyncedAt']}),
    ];
    for (const w of targets) {
      const r = await fsCommit([w], TOKENS.user);
      assert.ok(isDenied(r), `Esperado 403 en ${w.update.name}, obtenido ${r.status}`);
    }
  });
  await test('EMU-18', 'User', 'DENY', 'Usuario no-admin NO puede leer ni crear /sync_logs', async () => {
    const rg = await fsGet('sync_logs/log-seed-001', TOKENS.user);
    const rc = await fsCommit([writeUpdate('sync_logs/log-user', makeValidRunSyncLog('uid-regular-user'), {serverTimeFields: ['createdAt']})], TOKENS.user);
    assert.ok(isDenied(rg), `GET=${rg.status}`);
    assert.ok(isDenied(rc), `CREATE=${rc.status}`);
  });
  await test('EMU-19', 'Escalation', 'DENY', 'Email de admin NO verificado (email_verified: false) es rechazado', async () => {
    const rc = await fsCommit([writeUpdate('components/cpu-spoof', makeValidComponent('uid-spoof-unverified', {componentId: 'cpu-spoof'}), {serverTimeFields: ['updatedAt']})], TOKENS.unverifiedAdminEmail);
    const rl = await fsGet('sync_logs/log-seed-001', TOKENS.unverifiedAdminEmail);
    assert.ok(isDenied(rc), `CREATE=${rc.status}`);
    assert.ok(isDenied(rl), `GET log=${rl.status}`);
  });

  // ===== 4. ADMINISTRADORES AUTORIZADOS: OPERACIONES PERMITIDAS =====
  await test('EMU-20', 'AdminAllow', 'ALLOW', 'Admin propietario puede crear componente + oferta + histórico atómicamente (existsAfter)', async () => {
    const cid = 'cpu-intel-core-i9-14900k';
    const r = await fsCommit([
      writeUpdate(`components/${cid}`, makeValidComponent('uid-admin-owner', {componentId: cid, name: 'Intel Core i9-14900K', brand: 'Intel'}), {serverTimeFields: ['updatedAt'], exists: false}),
      writeUpdate(`components/${cid}/offers/pcc-14900k`, makeValidOffer('uid-admin-owner', {componentId: cid, offerId: 'pcc-14900k', storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/14900k'}), {serverTimeFields: ['createdAt', 'updatedAt'], exists: false}),
      writeUpdate(`components/${cid}/price_history/2026-12-23`, makeValidPriceHistory('2026-12-23', {bestStoreId: 'pccomponentes'}), {serverTimeFields: ['capturedAt'], exists: false}),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });
  await test('EMU-21', 'AdminAllow', 'ALLOW', 'Admin delegado vía marcador /admins/{uid} puede crear componente', async () => {
    const r = await fsCommit([
      writeUpdate('components/ram-ddr5-32gb', makeValidComponent('uid-admin-marker', {componentId: 'ram-ddr5-32gb', category: 'RAM', name: 'DDR5 32GB', brand: 'Corsair'}), {serverTimeFields: ['updatedAt'], exists: false}),
    ], TOKENS.adminMarker);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });
  await test('EMU-22', 'AdminAllow', 'ALLOW', 'Admin puede crear /sync_logs válido (run schema y legacy) y leerlo', async () => {
    const r1 = await fsCommit([
      writeUpdate('sync_logs/log-admin-ok', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-admin-ok'}), {serverTimeFields: ['createdAt'], exists: false}),
    ], TOKENS.adminOwner);
    const rg = await fsGet('sync_logs/log-admin-ok', TOKENS.adminOwner);
    const rl = await fsRunQuery('', {
      from: [{collectionId: 'sync_logs'}],
      where: {fieldFilter: {field: {fieldPath: 'createdByUid'}, op: 'EQUAL', value: {stringValue: 'uid-admin-owner'}}},
    }, TOKENS.adminOwner);
    assert.ok(isAllowed(r1), `CREATE=${r1.status}`);
    assert.ok(isAllowed(rg), `GET=${rg.status}`);
    assert.ok(isAllowed(rl), `LIST=${rl.status}`);
  });
  await test('EMU-23', 'AdminDeny', 'DENY', 'Admin NO puede crear ni borrar en /admins/{uid} (sin auto-escalada incluso para admin)', async () => {
    const rc = await fsCommit([writeUpdate('admins/uid-new-admin', {role: 'admin'})], TOKENS.adminOwner);
    const rd = await fsCommit([writeDelete('admins/uid-admin-marker')], TOKENS.adminOwner);
    assert.ok(isDenied(rc), `CREATE admin=${rc.status}`);
    assert.ok(isDenied(rd), `DELETE admin=${rd.status}`);
  });

  // ===== 5. ADMINISTRADORES AUTORIZADOS: VALIDACIONES Y RECHAZOS =====
  await test('EMU-24', 'AdminDeny', 'DENY', 'Campo fuera de allowlist (hasOnly) rechazado en component y offer', async () => {
    const rc = await fsCommit([writeUpdate('components/cpu-ghost', makeValidComponent('uid-admin-owner', {componentId: 'cpu-ghost', extraGhost: true}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const ro = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ghost', makeValidOffer('uid-admin-owner', {offerId: 'o-ghost', isVerified: true}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rc), `component ghost=${rc.status}`);
    assert.ok(isDenied(ro), `offer ghost=${ro.status}`);
  });
  await test('EMU-25', 'AdminDeny', 'DENY', 'Campos inmutables protegidos en update (category, componentId, storeId, createdAt, date)', async () => {
    const rCat = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d', makeValidComponent('uid-admin-owner', {category: 'RAM'}), {serverTimeFields: ['updatedAt'], exists: true})], TOKENS.adminOwner);
    const rStore = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', makeValidOffer('uid-admin-owner', {storeId: 'coolmod'}), {serverTimeFields: ['updatedAt'], exists: true})], TOKENS.adminOwner);
    const rCreated = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', {createdAt: {__timestamp: '2020-01-01T00:00:00.000Z'}, updatedByUid: 'uid-admin-owner'}, {serverTimeFields: ['updatedAt'], updateMask: ['createdAt', 'updatedAt', 'updatedByUid'], exists: true})], TOKENS.adminOwner);
    assert.ok(isDenied(rCat), `category update=${rCat.status}`);
    assert.ok(isDenied(rStore), `storeId update=${rStore.status}`);
    assert.ok(isDenied(rCreated), `createdAt update=${rCreated.status}`);
  });
  await test('EMU-26', 'AdminDeny', 'DENY', 'Precios negativos o cero rechazados en offers y components', async () => {
    const rNeg = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-neg', makeValidOffer('uid-admin-owner', {offerId: 'o-neg', priceEur: -5, totalPriceEur: 0.99}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rZero = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-zero', makeValidOffer('uid-admin-owner', {offerId: 'o-zero', priceEur: 0, shippingEur: 0, totalPriceEur: 0}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rCompZero = await fsCommit([writeUpdate('components/cpu-zero', makeValidComponent('uid-admin-owner', {componentId: 'cpu-zero', bestPriceEur: 0, bestTotalEur: 0}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rNeg), `neg=${rNeg.status}`);
    assert.ok(isDenied(rZero), `zero=${rZero.status}`);
    assert.ok(isDenied(rCompZero), `compZero=${rCompZero.status}`);
  });
  await test('EMU-27', 'AdminDeny', 'DENY', 'Moneda distinta de EUR rechazada en offers y price_history', async () => {
    const ro = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-usd', makeValidOffer('uid-admin-owner', {offerId: 'o-usd', currency: 'USD'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rh = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-25', makeValidPriceHistory('2026-12-25', {currency: 'USD'}), {serverTimeFields: ['capturedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(ro), `offer USD=${ro.status}`);
    assert.ok(isDenied(rh), `history USD=${rh.status}`);
  });
  await test('EMU-28', 'AdminDeny', 'DENY', 'Fechas inválidas y updatedAt falsificado (distinto de request.time) rechazados', async () => {
    const rBadDate = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-13-45', makeValidPriceHistory('2026-13-45'), {serverTimeFields: ['capturedAt'], exists: false})], TOKENS.adminOwner);
    const rBadIso = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-badiso', makeValidOffer('uid-admin-owner', {offerId: 'o-badiso', checkedAtIso: 'ayer'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rForgedTs = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-forgedts', makeValidOffer('uid-admin-owner', {offerId: 'o-forgedts', updatedAt: {__timestamp: '2020-01-01T00:00:00.000Z'}}), {exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rBadDate), `badDate=${rBadDate.status}`);
    assert.ok(isDenied(rBadIso), `badIso=${rBadIso.status}`);
    assert.ok(isDenied(rForgedTs), `forgedTs=${rForgedTs.status}`);
  });
  await test('EMU-29', 'AdminDeny', 'DENY', 'Suplantación updatedByUid/createdByUid y actorType service_account rechazados', async () => {
    const rUid = await fsCommit([writeUpdate('components/cpu-spoof-uid', makeValidComponent('otro-uid', {componentId: 'cpu-spoof-uid'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rActor = await fsCommit([writeUpdate('sync_logs/log-spoof-sa', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-spoof-sa', actorType: 'service_account'}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rUid), `spoof uid=${rUid.status}`);
    assert.ok(isDenied(rActor), `spoof actorType=${rActor.status}`);
  });
  await test('EMU-30', 'AdminDeny', 'DENY', 'Inmutabilidad de /sync_logs: update y delete denegados incluso a admin', async () => {
    const ru = await fsCommit([writeUpdate('sync_logs/log-seed-001', makeValidRunSyncLog('uid-admin-owner', {errorSummary: 'tampered'}), {serverTimeFields: ['createdAt'], exists: true})], TOKENS.adminOwner);
    const rd = await fsCommit([writeDelete('sync_logs/log-seed-001')], TOKENS.adminOwner);
    assert.ok(isDenied(ru), `update=${ru.status}`);
    assert.ok(isDenied(rd), `delete=${rd.status}`);
  });
  await test('EMU-31', 'AdminDeny', 'DENY', 'URL XSS (javascript:), storeId inválido y oferta huérfana rechazados', async () => {
    const rXss = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-xss', makeValidOffer('uid-admin-owner', {offerId: 'o-xss', url: 'javascript:alert(1)'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rStore = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ebay', makeValidOffer('uid-admin-owner', {offerId: 'o-ebay', storeId: 'ebay'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rOrphan = await fsCommit([writeUpdate('components/cpu-missing-parent/offers/o-orphan', makeValidOffer('uid-admin-owner', {componentId: 'cpu-missing-parent', offerId: 'o-orphan'}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rXss), `xss=${rXss.status}`);
    assert.ok(isDenied(rStore), `ebay=${rStore.status}`);
    assert.ok(isDenied(rOrphan), `orphan=${rOrphan.status}`);
  });

  // ===== 6. INTEGRIDAD: ENVÍO NULL VS 0 Y COHERENCIA DE TOTALES =====
  await test('EMU-32', 'Integrity', 'ALLOW', 'shippingEur: null con totalPriceEur: null (envío desconocido) permitido', async () => {
    const r = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ship-null', makeValidOffer('uid-admin-owner', {offerId: 'o-ship-null', priceEur: 349, shippingEur: null, totalPriceEur: null}), {serverTimeFields: ['createdAt', 'updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });
  await test('EMU-33', 'Integrity', 'ALLOW', 'shippingEur: 0 con totalPriceEur == priceEur (envío gratis confirmado) permitido', async () => {
    const r = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ship-free', makeValidOffer('uid-admin-owner', {offerId: 'o-ship-free', priceEur: 349, shippingEur: 0, totalPriceEur: 349}), {serverTimeFields: ['createdAt', 'updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });
  await test('EMU-34', 'Integrity', 'DENY', 'shippingEur: null con totalPriceEur numérico rechazado y total incoherente rechazado', async () => {
    const r1 = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ship-bad1', makeValidOffer('uid-admin-owner', {offerId: 'o-ship-bad1', priceEur: 349, shippingEur: null, totalPriceEur: 349}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const r2 = await fsCommit([writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ship-bad2', makeValidOffer('uid-admin-owner', {offerId: 'o-ship-bad2', priceEur: 349, shippingEur: 5.99, totalPriceEur: 349}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(r1), `null+total=${r1.status}`);
    assert.ok(isDenied(r2), `wrong total=${r2.status}`);
  });

  // ===== 7. VERIFICACIÓN ESTRICTA DE LAS 3 BRECHAS CERRADAS EN FASE 3B.3.3 =====
  await test('EMU-35', 'LastSeenAt', 'DENY', 'Retroceso de offers.lastSeenAt en update como admin AHORA es denegado', async () => {
    const r = await fsCommit([
      writeUpdate(
        'components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box',
        {lastSeenAt: '2025-01-01T00:00:00.000Z', updatedByUid: 'uid-admin-owner'},
        {serverTimeFields: ['updatedAt'], updateMask: ['lastSeenAt', 'updatedAt', 'updatedByUid'], exists: true}
      ),
    ], TOKENS.adminOwner);
    assert.ok(isDenied(r), `Esperado 403 ante retroceso lastSeenAt, obtenido ${r.status}`);
  });

  await test('EMU-36', 'PriceHistoryImmutable', 'DENY', 'update y delete de price_history denegados incluso a admin', async () => {
    const ru = await fsCommit([
      writeUpdate(
        'components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23',
        makeValidPriceHistory('2026-12-23', {minPriceEur: 199, bestTotalEur: 205}),
        {serverTimeFields: ['capturedAt'], exists: true}
      ),
    ], TOKENS.adminOwner);
    const rd = await fsCommit([
      writeDelete('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23'),
    ], TOKENS.adminOwner);
    assert.ok(isDenied(ru), `price_history update esperado 403, obtenido ${ru.status}`);
    assert.ok(isDenied(rd), `price_history delete esperado 403, obtenido ${rd.status}`);
  });

  await test('EMU-37', 'Arrays', 'DENY', 'components.specs[1] numérico (no string) AHORA es rechazado', async () => {
    const r = await fsCommit([
      writeUpdate(
        'components/cpu-arr-test',
        makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-test', specs: ['AM5', 12345]}),
        {serverTimeFields: ['updatedAt'], exists: false}
      ),
    ], TOKENS.adminOwner);
    assert.ok(isDenied(r), `Esperado 403 con specs[1] numérico, obtenido ${r.status}`);
  });

  // ===== 8A. PRUEBAS COMPLETAS DE MONOTONÍA lastSeenAt =====
  await test('EMU-38', 'LastSeenAt', 'ALLOW', 'Creación de oferta con lastSeenAt UTC ISO-8601 válido permitida', async () => {
    const r = await fsCommit([
      writeUpdate(
        'components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new',
        makeValidOffer('uid-admin-owner', {offerId: 'o-lastseen-new', lastSeenAt: '2026-12-23T10:00:00.000Z'}),
        {serverTimeFields: ['createdAt', 'updatedAt'], exists: false}
      ),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });

  await test('EMU-39', 'LastSeenAt', 'ALLOW', 'Actualización con lastSeenAt idéntico permitida', async () => {
    const r = await fsCommit([
      writeUpdate(
        'components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new',
        {lastSeenAt: '2026-12-23T10:00:00.000Z', priceEur: 345, totalPriceEur: 350.99, updatedByUid: 'uid-admin-owner'},
        {serverTimeFields: ['updatedAt'], updateMask: ['lastSeenAt', 'priceEur', 'totalPriceEur', 'updatedAt', 'updatedByUid'], exists: true}
      ),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });

  await test('EMU-40', 'LastSeenAt', 'ALLOW', 'Actualización con lastSeenAt posterior permitida', async () => {
    const r = await fsCommit([
      writeUpdate(
        'components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new',
        {lastSeenAt: '2026-12-24T12:00:00.000Z', updatedByUid: 'uid-admin-owner'},
        {serverTimeFields: ['updatedAt'], updateMask: ['lastSeenAt', 'updatedAt', 'updatedByUid'], exists: true}
      ),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });

  await test('EMU-41', 'LastSeenAt', 'DENY', 'lastSeenAt inválido, tipo incorrecto, null, offset no-UTC y omisión en update rechazados', async () => {
    const bads = [
      ['invalid_str', writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ls-bad1', makeValidOffer('uid-admin-owner', {offerId: 'o-ls-bad1', lastSeenAt: 'no-es-fecha'}), {serverTimeFields: ['updatedAt'], exists: false})],
      ['offset_bypass', writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new', {lastSeenAt: '2026-12-25T10:00:00+05:00', updatedByUid: 'uid-admin-owner'}, {serverTimeFields: ['updatedAt'], updateMask: ['lastSeenAt', 'updatedAt', 'updatedByUid'], exists: true})],
      ['wrong_type_num', writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ls-bad2', makeValidOffer('uid-admin-owner', {offerId: 'o-ls-bad2', lastSeenAt: 1700000000}), {serverTimeFields: ['updatedAt'], exists: false})],
      ['null_value', writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-ls-bad3', makeValidOffer('uid-admin-owner', {offerId: 'o-ls-bad3', lastSeenAt: null}), {serverTimeFields: ['updatedAt'], exists: false})],
      ['delete_field', {update: {name: `${DOC_PREFIX}/components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new`, fields: toFsFields({updatedByUid: 'uid-admin-owner'})}, updateMask: {fieldPaths: ['lastSeenAt', 'updatedAt', 'updatedByUid']}, updateTransforms: [{fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME'}], currentDocument: {exists: true}}],
    ];
    for (const [label, w] of bads) {
      const r = await fsCommit([w], TOKENS.adminOwner);
      assert.ok(isDenied(r), `${label}: esperado 403, obtenido ${r.status}`);
    }
    const rUser = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/o-lastseen-new', {lastSeenAt: '2026-12-30T00:00:00.000Z', updatedByUid: 'uid-regular-user'}, {serverTimeFields: ['updatedAt'], updateMask: ['lastSeenAt', 'updatedAt', 'updatedByUid'], exists: true}),
    ], TOKENS.user);
    assert.ok(isDenied(rUser), `non-admin lastSeenAt: esperado 403, obtenido ${rUser.status}`);
  });

  // ===== 8B. PRUEBAS COMPLETAS DE INMUTABILIDAD DE price_history =====
  await test('EMU-42', 'PriceHistoryImmutable', 'ALLOW', 'Creación válida de price_history en nuevo día (2026-12-24) permitida', async () => {
    const r = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', makeValidPriceHistory('2026-12-24', {minPriceEur: 342, bestTotalEur: 347.99}), {serverTimeFields: ['capturedAt'], exists: false}),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });

  await test('EMU-43', 'PriceHistoryImmutable', 'DENY', 'Creación duplicada / sobrescritura con merge sobre price_history existente denegada', async () => {
    const rDup = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', makeValidPriceHistory('2026-12-24', {minPriceEur: 100, bestTotalEur: 105}), {serverTimeFields: ['capturedAt']}),
    ], TOKENS.adminOwner);
    const rMerge = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', {minPriceEur: 100}, {serverTimeFields: ['capturedAt'], updateMask: ['minPriceEur', 'capturedAt']}),
    ], TOKENS.adminOwner);
    assert.ok(isDenied(rDup), `duplicate create esperado 403, obtenido ${rDup.status}`);
    assert.ok(isDenied(rMerge), `merge overwrite esperado 403, obtenido ${rMerge.status}`);
  });

  await test('EMU-44', 'PriceHistoryImmutable', 'DENY', 'Update y delete de price_history denegados a usuario normal', async () => {
    const ru = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', makeValidPriceHistory('2026-12-24', {minPriceEur: 1}), {serverTimeFields: ['capturedAt'], exists: true}),
    ], TOKENS.user);
    const rd = await fsCommit([writeDelete('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24')], TOKENS.user);
    assert.ok(isDenied(ru), `user update esperado 403, obtenido ${ru.status}`);
    assert.ok(isDenied(rd), `user delete esperado 403, obtenido ${rd.status}`);
  });

  await test('EMU-45', 'PriceHistoryImmutable', 'ALLOW', 'Dato histórico inmutable permanece intacto tras intentos de sobrescritura', async () => {
    const rg = await fsGet('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-24', TOKENS.anon);
    assert.ok(isAllowed(rg));
    assert.equal(Number(rg.body.fields.minPriceEur.integerValue ?? rg.body.fields.minPriceEur.doubleValue), 342);
  });

  // ===== 8C. PRUEBAS COMPLETAS DE VALIDACIÓN DE ARRAYS =====
  await test('EMU-46', 'Arrays', 'ALLOW', 'Arrays válidos a longitud máxima (specs=6, sourceUrls=10, sourceTitles=10, failedSources=20/50)', async () => {
    const rComp = await fsCommit([
      writeUpdate('components/cpu-arr-max', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-max', specs: ['s1', 's2', 's3', 's4', 's5', 's6']}), {serverTimeFields: ['updatedAt'], exists: false}),
    ], TOKENS.adminOwner);
    const urls10 = Array.from({length: 10}, (_, i) => `https://example.com/source/${i}`);
    const titles10 = Array.from({length: 10}, (_, i) => `Fuente ${i}`);
    const failed20 = Array.from({length: 20}, (_, i) => `store_${i}`);
    const rMeta = await fsCommit([
      writeUpdate('sync_meta/hard-drive', makeValidSyncMeta('uid-admin-owner', {category: 'Hard Drive', sourceUrls: urls10, sourceTitles: titles10, failedSources: failed20}), {serverTimeFields: ['lastSyncedAt'], exists: false}),
    ], TOKENS.adminOwner);
    const failed50 = Array.from({length: 50}, (_, i) => `cpu:store_${i}`);
    const rLog = await fsCommit([
      writeUpdate('sync_logs/log-arr-max', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-arr-max', categories: ['CPU', 'Video Card', 'Hard Drive', 'RAM'], failedSources: failed50}), {serverTimeFields: ['createdAt'], exists: false}),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(rComp), `comp max=${rComp.status} ${JSON.stringify(rComp.body)}`);
    assert.ok(isAllowed(rMeta), `meta max=${rMeta.status} ${JSON.stringify(rMeta.body)}`);
    assert.ok(isAllowed(rLog), `log max=${rLog.status} ${JSON.stringify(rLog.body)}`);
  });

  await test('EMU-47', 'Arrays', 'ALLOW', 'Arrays vacíos permitidos donde el modelo lo admite (specs=[], sourceUrls=[], sourceTitles=[], failedSources=[])', async () => {
    const rComp = await fsCommit([
      writeUpdate('components/cpu-arr-empty', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-empty', specs: []}), {serverTimeFields: ['updatedAt'], exists: false}),
    ], TOKENS.adminOwner);
    const rMeta = await fsCommit([
      writeUpdate('sync_meta/video-card', makeValidSyncMeta('uid-admin-owner', {category: 'Video Card', sourceUrls: [], sourceTitles: [], failedSources: []}), {serverTimeFields: ['lastSyncedAt'], exists: false}),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(rComp), `comp empty=${rComp.status}`);
    assert.ok(isAllowed(rMeta), `meta empty=${rMeta.status}`);
  });

  await test('EMU-48', 'Arrays', 'DENY', 'sync_logs.categories vacío, fuera de allowlist o con duplicados rechazado', async () => {
    const rEmpty = await fsCommit([writeUpdate('sync_logs/log-cat-empty', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-cat-empty', categories: []}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    const rBad = await fsCommit([writeUpdate('sync_logs/log-cat-bad', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-cat-bad', categories: ['CPU', 'Motherboard']}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    const rDup = await fsCommit([writeUpdate('sync_logs/log-cat-dup', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-cat-dup', categories: ['CPU', 'CPU']}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rEmpty), `cat empty=${rEmpty.status}`);
    assert.ok(isDenied(rBad), `cat bad=${rBad.status}`);
    assert.ok(isDenied(rDup), `cat dup=${rDup.status}`);
  });

  await test('EMU-49', 'Arrays', 'DENY', 'Elemento inválido al FINAL de cada array (índice 5, 9, 19, 49) rechazado', async () => {
    const rSpecs = await fsCommit([writeUpdate('components/cpu-arr-tail', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-tail', specs: ['s1', 's2', 's3', 's4', 's5', 999]}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const urlsBadTail = [...Array.from({length: 9}, (_, i) => `https://example.com/${i}`), 'javascript:alert(1)'];
    const rUrls = await fsCommit([writeUpdate('sync_meta/ram', makeValidSyncMeta('uid-admin-owner', {category: 'RAM', sourceUrls: urlsBadTail}), {serverTimeFields: ['lastSyncedAt'], exists: false})], TOKENS.adminOwner);
    const titlesBadTail = [...Array.from({length: 9}, (_, i) => `T${i}`), {nested: 'object'}];
    const rTitles = await fsCommit([writeUpdate('sync_meta/ram', makeValidSyncMeta('uid-admin-owner', {category: 'RAM', sourceTitles: titlesBadTail}), {serverTimeFields: ['lastSyncedAt'], exists: false})], TOKENS.adminOwner);
    const fail20BadTail = [...Array.from({length: 19}, (_, i) => `s${i}`), ''];
    const rFail20 = await fsCommit([writeUpdate('sync_meta/ram', makeValidSyncMeta('uid-admin-owner', {category: 'RAM', failedSources: fail20BadTail}), {serverTimeFields: ['lastSyncedAt'], exists: false})], TOKENS.adminOwner);
    const fail50BadTail = [...Array.from({length: 49}, (_, i) => `f${i}`), {evil: true}];
    const rFail50 = await fsCommit([writeUpdate('sync_logs/log-tail-bad', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-tail-bad', failedSources: fail50BadTail}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rSpecs), `specs[5]=${rSpecs.status}`);
    assert.ok(isDenied(rUrls), `sourceUrls[9]=${rUrls.status}`);
    assert.ok(isDenied(rTitles), `sourceTitles[9]=${rTitles.status}`);
    assert.ok(isDenied(rFail20), `meta.failedSources[19]=${rFail20.status}`);
    assert.ok(isDenied(rFail50), `log.failedSources[49]=${rFail50.status}`);
  });

  await test('EMU-50', 'Arrays', 'DENY', 'Longitud superior al máximo (specs=7, sourceUrls=11, failedSources=21/51) y duplicados rechazados', async () => {
    const rSpecs = await fsCommit([writeUpdate('components/cpu-arr-over', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-over', specs: ['1', '2', '3', '4', '5', '6', '7']}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rUrls = await fsCommit([writeUpdate('sync_meta/ram', makeValidSyncMeta('uid-admin-owner', {category: 'RAM', sourceUrls: Array.from({length: 11}, (_, i) => `https://example.com/${i}`)}), {serverTimeFields: ['lastSyncedAt'], exists: false})], TOKENS.adminOwner);
    const rFail21 = await fsCommit([writeUpdate('sync_meta/ram', makeValidSyncMeta('uid-admin-owner', {category: 'RAM', failedSources: Array.from({length: 21}, (_, i) => `s${i}`)}), {serverTimeFields: ['lastSyncedAt'], exists: false})], TOKENS.adminOwner);
    const rFail51 = await fsCommit([writeUpdate('sync_logs/log-over51', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-over51', failedSources: Array.from({length: 51}, (_, i) => `f${i}`)}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    const rDupFail = await fsCommit([writeUpdate('sync_logs/log-dup-fail', makeValidRunSyncLog('uid-admin-owner', {runId: 'log-dup-fail', failedSources: ['a', 'a']}), {serverTimeFields: ['createdAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rSpecs), `specs=7 -> ${rSpecs.status}`);
    assert.ok(isDenied(rUrls), `urls=11 -> ${rUrls.status}`);
    assert.ok(isDenied(rFail21), `fail21 -> ${rFail21.status}`);
    assert.ok(isDenied(rFail51), `fail51 -> ${rFail51.status}`);
    assert.ok(isDenied(rDupFail), `dupFail -> ${rDupFail.status}`);
  });

  await test('EMU-51', 'Arrays', 'DENY', 'Campo array null, objeto no permitido o ausente cuando es obligatorio rechazados', async () => {
    const rNull = await fsCommit([writeUpdate('components/cpu-arr-null', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-null', specs: null}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const rObj = await fsCommit([writeUpdate('components/cpu-arr-obj', makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-obj', specs: [{bad: 'obj'}]}), {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    const noSpecs = makeValidComponent('uid-admin-owner', {componentId: 'cpu-arr-missing'});
    delete noSpecs.specs;
    const rMissing = await fsCommit([writeUpdate('components/cpu-arr-missing', noSpecs, {serverTimeFields: ['updatedAt'], exists: false})], TOKENS.adminOwner);
    assert.ok(isDenied(rNull), `specs null -> ${rNull.status}`);
    assert.ok(isDenied(rObj), `specs obj -> ${rObj.status}`);
    assert.ok(isDenied(rMissing), `specs missing -> ${rMissing.status}`);
  });

  // ===== 8D. REGRESIÓN FUNCIONAL DE FLUJO COMPLETO =====
  await test('EMU-52', 'FunctionalReg', 'ALLOW', 'Actualización de componente, oferta con lastSeenAt creciente y sync_meta permitidas sin afectar históricos', async () => {
    const r = await fsCommit([
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d', makeValidComponent('uid-admin-owner', {bestPriceEur: 339, bestTotalEur: 344.99}), {serverTimeFields: ['updatedAt'], exists: true}),
      writeUpdate('components/cpu-amd-ryzen-7-7800x3d/offers/alternate-es-7800x3d-box', {priceEur: 339, totalPriceEur: 344.99, lastSeenAt: '2026-12-24T10:00:00.000Z', updatedByUid: 'uid-admin-owner'}, {serverTimeFields: ['updatedAt'], updateMask: ['priceEur', 'totalPriceEur', 'lastSeenAt', 'updatedAt', 'updatedByUid'], exists: true}),
      writeUpdate('sync_meta/cpu', makeValidSyncMeta('uid-admin-owner', {status: 'partial', failedSources: ['reichelt_es'], errorSummary: 'Fallo parcial en reichelt_es'}), {serverTimeFields: ['lastSyncedAt'], exists: true}),
    ], TOKENS.adminOwner);
    assert.ok(isAllowed(r), `status=${r.status} body=${JSON.stringify(r.body)}`);
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(JSON.stringify({
    emulatorHost: HOST,
    projectId: PROJECT_ID,
    databaseId: DB_ID,
    total: results.length,
    passed,
    failed,
    observations,
    results,
  }, null, 2));

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

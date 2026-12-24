# Matriz de Reconciliación — Fase 3B.3.5 (10 Base + 6 Dependencias)

Base de comparación: `chewevaca/GangaBench` `main` @ `774040a0a7781d64e6a8155e5d41e73284235c3b`.

| # | Archivo | Grupo | Estado en `main` | Dependencias verificadas | Decisión | Justificación |
|---|---|---|---|---|---|---|
| 1 | `firestore.rules` | Base (10) | `d6927b1b655d` (383L) | `firebase-blueprint.json` | Integrar local (570L) | Cierra monotonía `lastSeenAt`, inmutabilidad `price_history` y validación completa de arrays |
| 2 | `src/data/firestoreCatalog.ts` | Base (10) | `41f7b4b194df` (1164L) | `catalogModel.ts`, `hardware.ts` | Integrar local (1396L) | Alineado a `price_history` inmutable y normalización temporal 3B.2.1 |
| 3 | `scripts/sync-daily.mjs` | Base (10) | `60c5790194b2` (1135L) | `catalogModel.ts` | Integrar local (1467L) | Pipeline unificado, deduplicación intralote e inmutabilidad `price_history` |
| 4 | `scripts/test-phase3b3-offline.mjs` | Base (10) | Ausente (`404`) | `sync-daily.mjs`, `phase2-sample.json` | Añadir local (2150L) | Suite offline 128/128 pruebas |
| 5 | `scripts/test-firestore-emulator.mjs` | Base (10) | Ausente (`404`) | `firebase.emulator.json`, `firestore.rules` | Añadir local (797L) | Suite Emulator 52/52 pruebas (`demo-gangabench-offline`) |
| 6 | `src/data/catalogModel.ts` | Base (10) | `e7bbb4e63409` (941L) | `hardware.ts` | Integrar local (1414L) | Exporta `compareIsoTimestampsDesc`, `compareOffersByKnownTotal`, `normalizeIsoTimestamp`, `SYNC_ACTOR_TYPES`, `buildStableOfferId`, `deduplicateIncomingOffers` |
| 7 | `src/types/hardware.ts` | Base (10) | `8f75e7e4b8bb` (369L) | Ninguna interna | Integrar local (387L) | Exporta `SyncActorType` y tipos nullable de envío/total |
| 8 | `firebase-blueprint.json` | Base (10) | `60a7d9e3cab4` (500L) | `firestore.rules` | Integrar local (515L) | Paridad de esquema `hasOnly` con `firestore.rules` |
| 9 | `firebase.emulator.json` | Base (10) | Ausente (`404`) | `firestore.rules` | Añadir local (19L) | Configura Emulator en `127.0.0.1:8088` |
| 10 | `tsconfig.json` | Base (10) | `01a54f95b49f` (29L) | Ninguna | Integrar actualizado | Excluye `dist`, `backups`, `reports`, `integration`, `.cache` |
| 11 | `src/utils/format.ts` | Dep. obligatoria (+6) | Anterior (sin `null`) | Ninguna | Integrar local | Acepta `null`/`undefined` en fechas y `shippingEur` (`'Envío por confirmar'`) |
| 12 | `src/data/liveApi.ts` | Dep. obligatoria (+6) | Anterior | `catalogModel.ts`, `hardware.ts` | Integrar local | Corrige error `TS18047` en `offer.shippingEur` |
| 13 | `src/components/ComponentDetail.tsx` | Dep. obligatoria (+6) | Anterior | `format.ts`, `hardware.ts` | Integrar local | Corrige 9 errores `tsc` sobre `totalPriceEur`/`shippingEur` nullable |
| 14 | `src/components/AdminView.tsx` | Dep. obligatoria (+6) | Anterior | `format.ts`, `hardware.ts` | Integrar local | Corrige `TS2345` en `formatCheckedDate(string \| null)` y muestra `actorType`/`actorLabel` |
| 15 | `src/App.tsx` | Dep. obligatoria (+6) | Anterior | `hardware.ts` | Integrar local | Evita elegir ofertas con `totalPriceEur === null` como `bestOffer` |
| 16 | `src/components/RankingRow.tsx` | Dep. obligatoria (+6) | Anterior | `format.ts`, `hardware.ts` | Integrar local | Muestra `'Total por confirmar'` cuando `lowestTotalEur === null && offerCount > 0` |

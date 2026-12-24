# GangaBench — Paquete de Integración PR (`Fase 3B.3.5`)

- **Repositorio objetivo**: `https://github.com/chewevaca/GangaBench` (`main`)
- **Commit base verificado**: `774040a0a7781d64e6a8155e5d41e73284235c3b` (`2026-12-22T19:20:39Z`)
- **Rama local preparada (NO publicada)**: `integration/phase3b3.5-github-pr`
- **Publicación remota**: **NO realizada** (0 commits, 0 pushes, 0 PRs, 0 despliegues).

## Alcance exacto: 10 archivos base + 6 dependencias verificadas por compilador (16 total)

Durante la prueba real de compilación en el clon de `main`, integrar únicamente los 10 archivos base produjo **11 errores TypeScript** en archivos de UI/utilidades que aún esperaban `shippingEur`/`totalPriceEur` no nulos y `formatCheckedDate(string)`. Por ello se incluyeron explícitamente (y se documentan en `RECONCILIATION_MATRIX.md`) los 6 archivos de compatibilidad de la Fase 3B.2.1:

### 10 archivos base
1. `firestore.rules`
2. `src/data/firestoreCatalog.ts`
3. `scripts/sync-daily.mjs`
4. `scripts/test-phase3b3-offline.mjs`
5. `scripts/test-firestore-emulator.mjs`
6. `src/data/catalogModel.ts`
7. `src/types/hardware.ts`
8. `firebase-blueprint.json`
9. `firebase.emulator.json`
10. `tsconfig.json` (excluye `dist`, `backups`, `reports`, `integration`, `.cache`)

### 6 dependencias adicionales obligatorias (compatibilidad `shippingEur: null` / `totalPriceEur: null` y `sync_logs`)
11. `src/utils/format.ts`
12. `src/data/liveApi.ts`
13. `src/components/ComponentDetail.tsx`
14. `src/components/AdminView.tsx`
15. `src/App.tsx`
16. `src/components/RankingRow.tsx`

## Contenido de este paquete
- `files/` — los 16 archivos finales listos para revisión.
- `README.md` — este archivo.
- `RECONCILIATION_MATRIX.md` — matriz completa frente a `main` (`774040a0`).
- `changes-vs-main.diff` — diff unificado completo (7.435 líneas) de los 16 archivos.
- `TEST_RESULTS.md` — resultados verificados de Emulator (52/52), offline (128/128), ESLint, TS, build y `--simulate`.

## Instrucciones de revisión manual (NO automatizar sin autorización)
1. Revisar `changes-vs-main.diff` (especialmente `firestore.rules`, `scripts/sync-daily.mjs` y `src/data/firestoreCatalog.ts`).
2. En un clon local limpio de `chewevaca/GangaBench` (`main`), crear rama de revisión y aplicar `files/` (o `git apply changes-vs-main.diff`).
3. Ejecutar `npx tsc --noEmit`, `npm run build`, `npx eslint firestore.rules`, `node scripts/test-phase3b3-offline.mjs` y las pruebas del Emulator.
4. Confirmar que **no** se incluyen `backups/`, `reports/`, `.cache/` ni secretos.
5. Abrir PR manual para revisión humana. **No desplegar `firestore.rules` ni activar el workflow hasta resolver las auditorías externas pendientes (`DEPLOYED_RULES_UNAVAILABLE`, `IAM_IDENTITY_UNVERIFIED`, `LEGACY_AUDIT_UNAVAILABLE`).**

# Resultados de Pruebas — Rama Local `integration/phase3b3.5-github-pr`

Todas las pruebas se ejecutaron en el clon aislado `integration/phase3b3.5/repo` sobre `main` (`774040a0a7781d64e6a8155e5d41e73284235c3b`) sin escrituras ni conexiones a producción.

| Prueba | Resultado | Detalle |
|---|---|---|
| `tsc --noEmit` (solo 10 archivos) | **FAIL (11 errores)** | Confirmó que los 6 archivos adicionales de Fase 3B.2.1 son obligatorios |
| `tsc --noEmit` (16 archivos finales) | **PASS** | `TSC_EXIT=0` |
| `npx eslint firestore.rules` | **PASS** | `ESLINT_REPO_EXIT=0` |
| `npm run build` (`vite build`) | **PASS** | `built in 1.58s`, PWA SW `22 entries` |
| `node scripts/test-phase3b3-offline.mjs` | **PASS** | `128/128`, `remoteRequests: 0`, `remoteWrites: 0`, `blockedAttempts: []`, `findings: []` |
| Cloud Firestore Emulator v1.22.0 (`EMU-01..EMU-52`) | **PASS** | `52/52`, `observations: []`, `demo-gangabench-offline`, base `ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa` (`127.0.0.1:8088`) |
| `node scripts/sync-daily.mjs --simulate` | **PASS** | `mode: local_simulation`, `remoteWrites: 0`, `status: partial`, `components: 3`, `offerPatches: 5`, `priceHistoryWritten: 2`, `priceHistorySkipped: 1`, `syncMetaPatches: 4`, `syncLogs: 1` |
| `git diff --check` | **PASS** | `DIFF_CHECK_CLEAN` |

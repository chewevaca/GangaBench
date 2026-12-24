# Publicar GangaBench en Android (APK / AAB para Google Play)

GangaBench ya está preparada como **PWA instalable** (con manifiesto, iconos `192x192`, `512x512`, `maskable`, `apple-touch-icon.png` y caché offline).

## 1. Generar el APK / AAB con PWABuilder o Bubblewrap

### Opción A: PWABuilder (sin línea de comandos)
1. Publica la app bajo HTTPS (por ejemplo, tu URL pública de Cloud Run).
2. Entra en **https://www.pwabuilder.com** y pega la URL de la app.
3. Confirma que detecta el manifiesto y el Service Worker en verde.
4. Pulsa **Package for stores → Android** y descarga el `.aab` (Play Store) y `.apk` (pruebas).

### Opción B: Bubblewrap CLI
```bash
npm install -g @bubblewrap/cli
bubblewrap init --manifest="https://TU-DOMINIO/manifest.webmanifest"
bubblewrap build
```

## 2. Verificar Digital Asset Links (quita la barra del navegador en Android)
Sube este archivo en `public/.well-known/assetlinks.json` sustituyendo `TU_PACKAGE_NAME` y `TU_SHA256_DE_PLAY_CONSOLE`:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.tuapp.preciobench",
      "sha256_cert_fingerprints": ["AA:BB:CC:..."]
    }
  }
]
```

## 3. Variables del servidor (nunca dentro del APK)
Configura en **Settings → Secrets** (o Cloud Run env vars):
- `GEMINI_API_KEY`: clave para las consultas en tiempo real.
- `ADMIN_EMAIL`: tu correo Google verificado (el único autorizado para `/#/admin` y las rutas de sincronización).
- `CRON_SECRET`: cadena aleatoria larga para autenticar `POST /api/cron/sync-daily`.
- `VITE_FIREBASE_APPCHECK_SITE_KEY` *(opcional)*: clave de sitio reCAPTCHA v3 para activar **Firebase App Check** y proteger tu cuota de lecturas.

## 4. Sincronización 100 % sin abrir el móvil
El repositorio incluye `.github/workflows/daily-sync.yml` y `scripts/sync-daily.mjs` (1 vez al día a las 06:00 UTC).
Añade en **GitHub → Settings → Secrets → Actions**:
- `APP_URL`: URL pública de tu app.
- `CRON_SECRET`: el mismo secreto que en el servidor.
- `FIREBASE_SERVICE_ACCOUNT_JSON` *(opcional)*: si tu proyecto Firebase está en plan Blaze con cuenta de servicio, el script escribirá directamente en Firestore cada día.

## 5. Acceso privado de administración
La app pública (`/`) **no contiene tu correo personal ni botones de administrador**. Para abrir tu panel privado de sincronización manual e importación JSON, navega a:

`https://TU-DOMINIO/#/admin`

# Configuración única para Links Compartidos (Cloudflare Pages + Google Drive)

Todo el código del viewer solo lectura, gestión de links, PIN opcional y rondas de aprobación ya está listo. Para activarlo en producción (`moodinfinite.pages.dev`) necesitás completar estos **3 pasos rápidos (una sola vez, ~3 minutos)**:

---

## 1. Crear una API Key restringida en Google Cloud Console

1. Entrá a [Google Cloud Console](https://console.cloud.google.com/) en el mismo proyecto donde ya configuraste tu `GOOGLE_CLIENT_ID` (el que termina en `...apps.googleusercontent.com` en `cloud.js`).
2. Andá a **APIs & Services → Library**, buscá **Google Drive API** y verificá que esté **habilitada**.
3. Andá a **APIs & Services → Credentials → + Create Credentials → API key**.
4. Hacé clic en **Edit API key** (recomendado por seguridad):
   - **API restrictions**: elegí **Restrict key** y marcá únicamente **Google Drive API**.
   - **Application restrictions**: dejala en *None* (esta key solo la usa la Cloudflare Pages Function del lado del servidor y **nunca** se envía al navegador).
5. Copiá el valor de la API Key generada.

---

## 2. Crear la base de datos D1 y aplicar la migración

### Opción A — Desde Cloudflare Dashboard (sin CLI)
1. Entrá a **Cloudflare Dashboard → Storage & Databases → D1 SQL Database → Create**.
2. Nombrala `moodinfinite-shares` y creala.
3. Entrá a la pestaña **Console** de esa base y ejecutá todo el contenido del archivo [`migrations/0001_share_links.sql`](migrations/0001_share_links.sql).

### Opción B — Con Wrangler CLI
```bash
npx wrangler d1 create moodinfinite-shares
npx wrangler d1 execute moodinfinite-shares --remote --file=migrations/0001_share_links.sql
```

---

## 3. Vincular D1 y cargar los 2 secrets en Cloudflare Pages

1. Entrá a **Cloudflare Dashboard → Workers & Pages → `moodinfinite` → Settings**.
2. En **Bindings** (para **Production** y opcionalmente **Preview**):
   - Tocá **Add → D1 database**.
   - **Variable name**: `DB` (exactamente `DB`).
   - **D1 database**: seleccioná `moodinfinite-shares`.
3. En **Variables and Secrets** (para **Production** y opcionalmente **Preview**), agregá estas **2 variables tipo Secret**:
   - `GOOGLE_DRIVE_API_KEY`: la API Key creada en el paso 1.
   - `SHARE_TOKEN_SECRET`: un secreto aleatorio largo (mínimo 32 caracteres). Podés generarlo con:
     ```bash
     openssl rand -hex 32
     ```
4. Hacé un **Retry deployment** (o un push a Git) para que Cloudflare Pages tome el nuevo binding y las variables.

---

## 4. Mantener la sesión de Google Drive iniciada (opcional, recomendado)

Si querés evitar que Google pida volver a loguearte al reiniciar el navegador/PC o luego de 1 hora de inactividad:

1. **Aplicar la migración de sesiones OAuth en D1 (`migrations/0002_oauth_sessions.sql`)**:
   - Desde Cloudflare Dashboard (**D1 → `moodinfinite-shares` → Console**) ejecutá el contenido de [`migrations/0002_oauth_sessions.sql`](migrations/0002_oauth_sessions.sql), o con Wrangler:
     ```bash
     npx wrangler d1 execute moodinfinite-shares --remote --file=migrations/0002_oauth_sessions.sql
     ```
2. **Obtener `GOOGLE_CLIENT_SECRET` en Google Cloud Console**:
   - Entrá a **APIs & Services → Credentials** en tu proyecto **Moodinfinite**.
   - Abrí tu **OAuth 2.0 Client ID** (el mismo `GOOGLE_CLIENT_ID` de `cloud.js`) y copiá el **Client secret** (`Secreto del cliente`).
3. **Cargar el secret en Cloudflare Pages**:
   - En **Cloudflare Dashboard → Workers & Pages → `moodinfinite` → Settings → Variables and Secrets (Production)** agregá un secret llamado `GOOGLE_CLIENT_SECRET` con ese valor y hacé un **Retry deployment** (o un push).
4. **Verificar que la app OAuth esté publicada ("In production")**:
   - En GCP → **Google Auth Platform / OAuth consent screen → Audience**, verificá que **Publishing status** figure en **In production**. (Si queda en *Testing*, Google expira los refresh tokens cada 7 días.)

---

## 5. Caché de 10 minutos y limpieza automática en D1

Para reducir descargas repetidas a Google Drive en enlaces muy visitados (con botón **Resetear caché** en el modal de compartir) y mantener limpias las tablas auxiliares en D1:

- Aplicá [`migrations/0003_share_cache_and_cleanup.sql`](migrations/0003_share_cache_and_cleanup.sql) desde **D1 → `moodinfinite-shares` → Console** o con:
  ```bash
  npx wrangler d1 execute moodinfinite-shares --remote --file=migrations/0003_share_cache_and_cleanup.sql
  ```

---

## 6. Analytics interno y Cloudflare Web Analytics (opcional)

Moodinfinite permanece bajo licencia **GNU GPLv3** (`LICENSE`) con telemetría anónima opcional y desactivada por defecto en forks:

1. **Aplicar la migración en D1 (`migrations/0004_metrics_analytics.sql`)**:
   - Desde **D1 → `moodinfinite-shares` → Console** ejecutá [`migrations/0004_metrics_analytics.sql`](migrations/0004_metrics_analytics.sql), o con Wrangler:
     ```bash
     npx wrangler d1 execute moodinfinite-shares --remote --file=migrations/0004_metrics_analytics.sql
     ```
2. **Variables en Cloudflare Pages → `moodinfinite` → Settings → Variables and Secrets (Production)**:
   - `METRICS_ENABLED`: `1`
   - `METRICS_ADMIN_SUBS`: tu Google `sub` numérico de cuenta administradora (o separado por comas).
   - `METRICS_ADMIN_EMAILS`: correo(s) administradores separados por comas (opcional como respaldo del `sub`).
   - `CF_WEB_ANALYTICS_TOKEN`: token del sitio dedicado en **Cloudflare Dashboard → Web Analytics** (para `moodinfinite.pages.dev` con inyección dinámica sin cookies).
3. **Acceso al tablero privado**:
   - Abrí [`/analytics.html`](analytics.html) (o elegí **Analytics Interno** desde el menú de cuenta en la barra superior cuando estés logueado como administrador).

---

## Notas sobre desarrollo local

Al ejecutar `npm run dev` (`node server.js`), el servidor crea automáticamente una base SQLite local (`.mood-share-local.sqlite`, ignorada por git) y sirve `/api/share/*`, `/api/auth/*` y `/api/metrics/*` localmente. Si querés probar descargas reales desde Google Drive en local, exportá `GOOGLE_DRIVE_API_KEY` (y opcionalmente `GOOGLE_CLIENT_SECRET` + `SHARE_TOKEN_SECRET`) antes de correr `npm run dev`:

```bash
export GOOGLE_DRIVE_API_KEY="tu-api-key"
export GOOGLE_CLIENT_SECRET="tu-client-secret"
export SHARE_TOKEN_SECRET="un-secreto-aleatorio-de-32-chars"
npm run dev
```


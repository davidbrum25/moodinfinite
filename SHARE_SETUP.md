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

## Notas sobre desarrollo local

Al ejecutar `npm run dev` (`node server.js`), el servidor crea automáticamente una base SQLite local (`.mood-share-local.sqlite`, ignorada por git) y sirve `/api/share/*` localmente. Si querés probar descargas reales desde Google Drive en local, exportá `GOOGLE_DRIVE_API_KEY` antes de correr `npm run dev`:

```bash
export GOOGLE_DRIVE_API_KEY="tu-api-key"
npm run dev
```

# Plan de Progreso — Optimización y Evolución de MoodInfinite

Documento de seguimiento por fases para controlar avance, porcentaje de completación y peso estimado de consumo antes de iniciar cada bloque.

**Progreso global del plan:** `83%` (5 de 6 fases completadas: **Fase 0**, **Fase 1**, **Fase 2**, **Fase 3** y **Fase 4** al 100%; **Fase 5** al 0% pendiente de inicio según disponibilidad de cuota).

## Resumen por Fases

| Fase | Título | Estado | % Completado | Peso estimado de cuota |
| :--- | :--- | :--- | :---: | :--- |
| **Fase 0** | Instrumentación y Benchmark de Estrés Real | Completado | 100% | Bajo |
| **Fase 1** | Motor de Alto Rendimiento (Core Engine) | Completado | 100% | Alto |
| **Fase 2** | Interacción Táctil estilo tldraw (Snap, Crop, Draw, Flechas) | Completado | 100% | Medio-Alto |
| **Fase 3** | Presentación, Láser, Navegación y Sharing Robusto | Completado | 100% | Medio |
| **Fase 4** | Productividad de Equipo y Oficina (Inspiración Nolënor) | Completado | 100% | Alto |
| **Fase 5** | Página de Venta y Showcase Comercial (`nolenor.com` ref) | Pendiente | 0% | Medio |

---

## Detalle y Checklist por Fase

### Fase 0 — Instrumentación y Benchmark de Estrés Real (100%)
- [x] Crear `tests/perf-stress.mjs` sin alterar `tests/hotpath.mjs` ni `tests/fixtures/hotpath-baseline.json`
- [x] Escena de estrés: 40 imágenes grandes (2048×1536 px) + 3 videos activos + 40 notas Markdown + 200 shapes/conectores + 2 nodos `moodtone` + 2 `genNode`
- [x] Medir pan/zoom (avg y p95), hover move, drag de ítem, Undo/Redo, JS Heap (MB) y `hotpathBboxCalls`
- [x] Capturar línea base **ANTES** en `tests/fixtures/perf-stress-baseline.json`

### Fase 1 — Motor de Alto Rendimiento (Core Engine) (100%)
- [x] **Índice espacial (`modules/spatial-index.js`)**: `SpatialHashGrid` para culling y hit-testing `O(k)`, y lookup `O(1)` por ID para conectores
- [x] **Pirámide de mipmaps LOD (`modules/media-lod.js`)**: caché LRU de `ImageBitmap` (`256`, `512`, `1024`, `2048`) elegida según `screenSize * dpr` (exportación siempre a resolución nativa)
- [x] **Pipeline Blob-first + ObjectURL (`storage.js`, `canvas-interact.js`, `comfy-gen-node.js`, `bundle.js`, `cloud.js`)**: eliminar el ida y vuelta `Blob ↔ DataURL ↔ atob`, usar `ObjectURL` al importar y cargar de IndexedDB, reutilizar serialización/hashes incrementales y evitar re-clonar `moodpromptsStore` si no está dirty
- [x] **Arquitectura de 3 capas + `requestAnimationFrame` + HiDPI DPR**: `#moodboard-canvas` (escena base) + `#canvas-world-dom` / `#canvas-world-camera` (GPU) + `#moodboard-overlay-canvas` (selección/drag/draw activo), eliminando `setTimeout(14ms)` durante `pointerHeld` y acotando `shadowBlur`
- [x] **Capa GPU para videos y nodos DOM**: videos reproduciéndose en `#canvas-video-layer`, más dirty flags por versión de nodo, viewport culling DOM y contenedor único transformado por GPU para `ComfyGenNodeManager` y `MoodtoneNodeManager`
- [x] **Cero Layout Thrashing y cachés de render**: cacheo de `canvasRect`, saltar hit-test de hover durante pan/drag/draw, caché de layout Markdown (`_getTextNoteRenderDims`), caché de truncado en `drawLinkItem`, eliminación de clonado en `drawGroupItem`, minimapa en 2 etapas con `transform` GPU, y pause de `syncLayersPanelIfOpen()` al navegar
- [x] **Fix bug de capas (`isHidden` vs `layerHidden`) + Undo/Redo no destructivo**: separar visibilidad persistente de capas (`layerHidden`) del estado transitorio de edición de texto (`isHidden`) con soporte total en Undo/Redo e IndexedDB; reutilizar `img`/`video` vivos por ID en `loadStateFromHistory` y eliminar el doble `JSON.stringify`
- [x] **Service Worker & Verificación**: registrar nuevos módulos en `sw.js`, pasar `npm run build`, las 8 suites de `npm test` y comparar benchmark **DESPUÉS** vs **ANTES**

### Fase 2 — Interacción Táctil estilo tldraw (100%)
- [x] Cámara con inercia ligera en pan/wheel y animaciones `easeOutCubic` en *Fit to view* / *Reset zoom* / saltos de minimapa (con fallback instantáneo para eventos sintéticos y `prefers-reduced-motion: reduce`)
- [x] **Snap inteligente (`Ctrl`) + Bloqueo de eje (`Shift`)**: `modules/snap-engine.js` para snap a bordes, centros y *gaps* de objetos visibles al mover y al escalar (con guías visuales e histéresis magnética); `Shift` bloquea dirección estrictamente horizontal o vertical al mover
- [x] **Recorte de imágenes (*Clip Mask 2.0*)**: barras laterales directas (`n/s/e/w`) sin estirar píxeles + vista atenuada del original fuera de la máscara con grilla de tercios; doble click abre encuadre con `#image-crop-toolbar` flotante y `#crop-zoom-slider` (`100%–400%`), *Reset*, *Done* y *Cancel*
- [x] **Draw caligráfico sensible a velocidad**: `getCoalescedEvents()` + `modules/freehand.js` (velocidad/presión, tapers, curvas cuadráticas SVG cacheadas en `WeakMap` + `Path2D`, línea recta con `Shift`, selector de grosor `S/M/L` y exportación SVG con `<path>`)
- [x] **Flechas estilizadas e invariantes en zoom**: trazo fino, punta estilizada/definida, escala controlada frente al zoom (`effZoom`), manija `'bend'` para curvatura cuadrática con snap al centro y exportación SVG con `<path>` + `<polygon>`
- [x] **Estética plana (`chrome-overrides.css`)**: geometría recta (`border-radius: 0`, sin `box-shadow`, paleta mineral oscura `#24201B` + `#7A6E60` + `#D4A359`) en `#image-crop-toolbar` y botones nuevos, además de actualización SW a `v1.8.0-fase2-tactile`

### Pre-Fase 3 — Pulido UI y Atajos Estilo Blender (100%)
- [x] **Storyflow icon-only `#storyflow-send-gantt-btn`**: botón compacto solo con icono y texto en `title` / `aria-label` tooltip sin desbordar en `#storyflow-stats-bar`
- [x] **Mapa centralizado de hotkeys sin conflictos (`modules/hotkeys.js`)**: cobertura completa de herramientas nuevas y existentes sin colisión con atajos de navegador (`Z` láser, `Shift+H` mano, `Shift+O` minimapa, `W` portal, `Shift+T` tabla, `U` PDF, `Shift+R` nota de voz, `Shift+B` marcadores, `Y` snapshots, `Shift+K` comentarios anclados, `Shift+P` presentación, `Shift+M` Moodtone, etc.) + modal de ayuda actualizado
- [x] **Paleta de comandos estilo Blender (`modules/search-palette.js`)**: badges `<kbd class="cmd-result-shortcut">` junto a cada herramienta/comando y ejecución rápida por nombre o tecla
- [x] **Clamping responsive de `#left-bar` y píldoras superiores (`styles/canvas.css`, `styles/mobile.css`)**: fijar `#left-bar` debajo de `#tabs-bar` sin desborde en pantallas de altura media/baja (`1280×800`, `1280×720`) y posicionar `#canvas-return-to-content-btn` / `.portal-breadcrumb-bar` debajo de `--tabs-bar-height`

### Fase 3 — Presentación, Láser, Navegación y Sharing Robusto (100%)
- [x] **Herramienta Láser (`modules/laser.js`, `Z`)**: trazo rojo caligráfico efímero con halo limpio sobre overlay canvas y desvanecimiento grupal tras pausa; disponible en Editor, Modo Presentación y Links Compartidos (`isShareReadOnly()`) sin ensuciar historial ni persistencia
- [x] **Modo Presentación y Láser en Links Compartidos (`modules/share.js`)**: controles directos de Presentación, Láser (`Z`), Marcadores (`1–9`) y Pin de comentarios en `#share-viewer-bar`
- [x] **Navigation Panel derecho estilo tldraw**: barra plana unificada `#canvas-nav-panel` abajo a la derecha (`[ − ] [ 100% ▾ ] [ + ] [ ⊡ ] [ Minimapa ]`), menú de presets zoom (`#canvas-zoom-menu`), minimapa colapsable persistido con `Shift+O`, píldora *Volver al contenido* (`#canvas-return-to-content-btn`) y herramienta **Hand/Pan (`Shift+H`)** en `#left-bar`
- [x] **Límite de memoria en Cloudflare Workers (`lib/zip-patcher.js`, `lib/share-api.js`, `modules/share.js`)**:
  - [x] Reemplazo de `JSZip.loadAsync` en `sanitizeShareArchiveBytes()` por parser/patcher streaming del Central Directory ZIP (`patchZipJsonEntries()`) que solo parcha entradas JSON (`data.json` / `bundle.json`) y copia media binaria verbatim (con pruebas unitarias multi-MB en `tests/backend-unit.test.mjs`)
  - [x] Opción opt-in `optimizeForShare` al compartir para comprimir imágenes a WebP máx. 2048 px sin `genMeta`

### Fase 4 — Productividad de Equipo y Oficina (Inspiración Nolënor) (100% núcleo; 1 ítem opcional diferido)
- [x] **Nodos Portal / Sub-canvases (`W`)**: creación/apertura de portales entre boards de un proyecto con barra breadcrumb (`#portal-breadcrumb-bar`), preservación al clonar `.moodbundle` y apertura diferida al soltar clic para evitar *light-dismiss* fuera de centro
- [x] **Marcadores de cámara (`Shift+B`, salto `1–9`)**: creación, listado, salto suave y persistencia en Editor y Share Viewer (`#bookmarks-panel`)
- [x] **Comentarios anclados por coordenada `(x, y)` (`Shift+K`)**: tabla D1 `migrations/0005_share_comments.sql`, endpoints CRUD + rate-limit `/api/share/:id/comments` (con soporte local SQLite en `lib/local-d1.js`), pines escalados por `--cam-zoom` y popover de hilo en vivo
- [x] **Tarjeta Tabla ligera (`Shift+T`)**: `modules/canvas-widgets.js` + `modules/board-productivity.js` con columnas tipadas (`text`, `status`, `owner`, `date`, `number`), ciclo inline de estado al hacer clic, pie con auto-suma y modal editor `#table-editor-dialog`
- [x] **PDFs, Notas de voz locales y Snapshots nombrados**: tarjetas PDF (`U`) con visor `blob:` iframe (`#pdf-viewer-dialog`), modal moderno de notas de voz (`Shift+R`) con visualizador reactivo al micrófono en nube de partículas formando el logo `∞` de Moodinfinite (`AudioContext` + `AnalyserNode`, respeto a `prefers-reduced-motion`, descarte al cancelar), persistencia en IndexedDB `globalFileCache` + `.mood`/`.moodbundle`, y snapshots locales nombrados (`Y`, `#snapshots-panel`) con restauración deshacible via Undo (`Ctrl+Z`); SW actualizado a `v1.9.1-fase4-voice` e i18n completo EN/ES sin voseo
- [ ] *(Opcional, diferido para seguimiento)* **Láser y presencia en vivo en Share Links** vía Cloudflare Durable Objects

> [!IMPORTANT]
> Para habilitar la persistencia de comentarios anclados `(x, y)` en links compartidos remotos, falta aplicar la migración [0005_share_comments.sql](file:///home/antigravity/davidbrum25/moodinfinite/migrations/0005_share_comments.sql) sobre la base de datos Cloudflare D1 remota (no alterada automáticamente desde este entorno).

### Fase 5 — Página de Venta y Showcase Comercial (`nolenor.com` ref) (0%)
- [ ] Hero interactivo comparativo (*Apps fragmentadas vs. Todo en MoodInfinite*) con CTA directo sin registro + link a board demo real
- [ ] Micro-demos animadas mostrando zoom fluido con fotos/videos 4K, snap magnético, caligrafía, clip mask y láser
- [ ] Toggle interactivo *"100% Local sin IA vs. IA Local con ComfyUI"*
- [ ] Selector por perfiles (Audiovisual, Agencias, Equipos de Oficina, Creadores IA) + Manifiesto *Local-First*

---

## Métricas Benchmark (Antes vs. Fin Fase 1 vs. Fin Fase 2 vs. Fin Fase 3 & 4)

Escena de estrés medida con `node tests/perf-stress.mjs` (327 ítems totales, 40 imágenes de 2048×1536 px, 3 videos activos, viewport 1440×900):

| Métrica | Antes (Baseline Fase 0) | Después (Fin Fase 1) | Después (Fin Fase 2) | Después (Fin Fase 3 & 4) |
| :--- | :---: | :---: | :---: | :---: |
| **Setup inicial de escena** | 5659 ms | 2267 ms | 2364 ms | 2156 ms |
| **Pan / Zoom — Promedio** | 94.64 ms (10.57 FPS) | 31.22 ms (32.03 FPS) | 33.49 ms (29.86 FPS) | 30.13 ms (33.2 FPS) |
| **Pan / Zoom — p50 / p95 / max** | 79.7 / 183.1 / 202.3 ms | 30 / 49.1 / 55.6 ms | 30.9 / 51.8 / 58.6 ms | 27.9 / 51.2 / 58.6 ms |
| **Hover Move — Promedio** | 54.56 ms (18.33 FPS) | 16.3 ms (61.35 FPS) | 16.39 ms (61.02 FPS) | 16.43 ms (60.87 FPS) |
| **Hover Move — p50 / p95 / max** | 52.1 / 95.8 / 127.1 ms | 16.7 / 19 / 20.3 ms | 16.6 / 17.3 / 19.7 ms | 16.6 / 19.3 / 19.9 ms |
| **Drag de ítem — Promedio** | 54.46 ms (18.36 FPS) | 16.63 ms (60.14 FPS) | 16.55 ms (60.44 FPS) | 16.63 ms (60.12 FPS) |
| **Drag de ítem — p50 / p95 / max** | 49.7 / 82.3 / 135.3 ms | 16.8 / 20.3 / 23.1 ms | 16.4 / 20.2 / 21.8 ms | 16.9 / 20.2 / 20.9 ms |
| **Undo / Redo** | 34.2 ms / 35.1 ms | 28.6 ms / 30.9 ms | 18 ms / 35.2 ms | 17.6 ms / 37.9 ms |
| **Re-creación de `<img>` en Undo** | `true` | `false` | `false` | `false` |
| **Strings base64 en caché (`imgCacheStringMB`)** | 2.72 MB | 0 MB | 0 MB | 0 MB |
| **JS Heap usado (`jsHeapMB`)** | 12.71 MB | 15.63 MB | 14.54 MB | 15.08 MB |
| **Hotpath `bboxCalls` (200 ítems, 100 visibles)** | 0 | 0 | 0 | 0 |
| **Errores de página (`pageErrorsCount`)** | 0 | 0 | 0 | 0 |

### Verificación Final de Calidad (Fin Fase 3 & 4 — Release `main`)
- **`node --check modules/*.js lib/*.js sw.js cloud.js tests/*.mjs`**: `exit 0`.
- **`npm run build`**: `exit 0` (`Built dist/ cleanly (206 Lucide icons + 15 aliases bundled).`).
- **`npm test`**: **8/8 suites PASS** (`146.72s`: `comfy` 200 ms, `backend-unit` 2.42 s, `auth` 3.23 s, `share` 18.64 s, `metrics` 8.93 s, `cloud` 3.78 s, `pwa` 6.93 s, `app` 102.58 s incluyendo regresión de portal fuera del centro y visualizador de partículas de voz; pruebas de Firefox en `app` omitidas al no estar `/usr/bin/firefox` instalado en el entorno).

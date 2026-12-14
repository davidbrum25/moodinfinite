# Moodinfinite

![Moodinfinite Logo](https://github.com/davidbrum25/moodinfinite/blob/main/_branding/_png/moodinfinite__Logotipo_alpha.png?raw=true)

**Local-first creative workspace in the browser: infinite-canvas moodboards, interactive on-canvas color palettes and checklists, animatic storyboards, AI prompt libraries, Gantt timelines, local ComfyUI generation nodes, and optional Google Drive sync & shareable client links.**

---

## Live App & Overview

* **Live App (Official Homepage):** <https://brusan.ar/moodinfinite>
* **Product Showcase & Overview:** <https://brusan.ar/apps/moodinfinite>
* **Cloudflare Pages Mirror:** <https://moodinfinite.pages.dev/>

### At a Glance

| | |
| :--- | :--- |
| **Format** | Local-first browser web app & installable PWA (free, no sign-up required) |
| **Workspace Modes** | Infinite Canvas (+ on-canvas Moodtone palettes, Text Lists, Image Grids & ComfyUI nodes), Moodflow (Storyboard & Animatic), Moodprompt (AI Prompts), Moodgantt (Planning) |
| **Persistence & Export** | Browser IndexedDB (`LocalForage`) auto-save, compressed `.mood` (ZIP + WebP) archives, PNG, Sheet, PDF, print, and optional Google Drive sync |
| **Cloud & Sharing** | Read-only share links with PIN, copy mode, client approvals, edge caching, and persistent encrypted OAuth sessions via Cloudflare Pages Functions + D1 |
| **License** | GNU General Public License v3.0 ([`LICENSE`](LICENSE)) |

---

## Workspace Modes & Screenshots

### 01 · Moodinfinite Canvas
Free-form infinite canvas with images, video (with playback controls & frame extraction), Markdown text notes, comments, links, interactive Text Lists, on-canvas Moodtone palettes, interactive Image Grids, local ComfyUI AI generation nodes, freehand drawing, flowchart shapes with quick-add handles, connectors, eyedropper, measurements, minimap, and 7 starter templates (`Moodboard`, `Flowchart`, `Image grid`, `Mind map`, `Creative brief`, `Kanban`, `Color palette`).

![Moodinfinite Canvas](https://github.com/davidbrum25/moodinfinite/blob/main/_screenshots/01-canvas-moodboard.webp?raw=true)

### 02 · Moodflow (Storyboard & Animatic)
Horizontal story frames with artwork, action/dialogue, duration, camera, status lights, on-frame sketching, Script view, batch worker assignment, full-field Sheet/PDF/print export, and timed animatic playback.

![Moodflow](https://github.com/davidbrum25/moodinfinite/blob/main/_screenshots/03-moodflow.webp?raw=true)

### 03 · Moodtone (On-Canvas Palette)
Interactive color palette object directly inside Moodinfinite boards (via the left toolbar button or the `Color palette` template) with harmonies, shades, tones, swatch locks, reordering, one-click HEX/CSS copy, canvas image color extraction, swatch export to boxes, and PNG export (with automatic migration of legacy standalone Moodtone tabs).

![Moodtone](https://github.com/davidbrum25/moodinfinite/blob/main/_screenshots/02-moodtone.webp?raw=true)

### 04 · Moodprompt (AI Prompts)
Private prompt library organized by platform (Midjourney, Flux, Sora, Kling, etc.), media type, two reference slots, tags, variables, copy confirmation, and version history.

![Moodprompt](https://github.com/davidbrum25/moodinfinite/blob/main/_screenshots/05-moodprompt.webp?raw=true)

### 05 · Moodgantt (Planning)
Timeline with groups, dated task bars, progress tracking, assignees, task dependencies that shift downstream dates, and a today marker.

![Moodgantt](https://github.com/davidbrum25/moodinfinite/blob/main/_screenshots/04-moodgantt.webp?raw=true)

---

## Core Features

### Canvas & Tools

* **Infinite Canvas:** Pan and zoom freely on a boundless digital canvas.
* **Core Tools & Hotkeys:**
  * **Select (A):** The default tool for selecting and moving items.
  * **Add Image (I):** Add images from your computer, by pasting, or by drag-and-drop.
  * **Add Video:** Place video references directly on the canvas with inline playback controls and frame extraction.
  * **Add Text (T):** Create rich Post-it notes with Markdown, custom fonts, and colors.
  * **Add Comment (N):** Sticky-note style annotations with optional icons.
  * **Add Link (K):** Place interactive hyperlinks with favicon previews on the canvas.
  * **Add Text List (L):** Interactive on-canvas checklists with togglable checkboxes, hover `+ Add title` and `+ Add item` quick forms, quick-delete `X` beside each checkbox, inline title and row double-click editing (`Tab` indent), progress header bar, full-width vertical drag-to-reorder, and toolbar bulk actions (`Toggle all`, `Sort pending`, `Clear completed`).
  * **Draw (D):** Freehand drawing and sketching.
  * **Add Arrow (Shift+A):** Draw directional arrows. Hold Shift to snap to 45° angles.
  * **Add Box (B) & Circle (C):** Geometric shapes with Fill or Stroke toggle, flowchart shape presets (`rectangle`, `rounded`, `diamond`, `pill`), and 4-side hover `+` handles to spawn connected nodes.
  * **Measure (M) & Counter (#):** Draw measurement lines in px, cm, or inches, or drop sequence counters.
  * **Add Grid (Alt+G):** Create structured grids with adjustable rows and columns, plus per-cell hover controls to upload an image, pick from the Asset Library, toggle `Cover`/`Contain` fit, or clear the cell.
  * **Add Moodtone Palette:** Place an interactive Moodtone color palette widget directly on the canvas with harmonies, base swatches, lock/reorder controls, canvas image extraction, one-click HEX/CSS copy, swatch export to boxes, and PNG export.
  * **Eyedropper (E):** Pick any color directly from the canvas.

* **Clipboard:** `Ctrl+C` (Copy), `Ctrl+X` (Cut), `Ctrl+V` (Paste), `Ctrl+D` (Duplicate).
* **History:** `Ctrl+Z` (Undo), `Ctrl+Shift+Z` (Redo).
* **Selection:** `Ctrl+A` (Select All), `Ctrl+I` (Invert Selection).
* **Export:** `Shift+S` (PNG export) or `Shift+C` (Copy to Clipboard).

### Video Elements & Frame Extraction

* **Inline Video Controls:** Clickable play overlay with play/pause (`Space`), next/previous frame stepping, timeline scrubber with time readout, and mute/unmute controls directly in the selection bar.
* **Frame Extraction:** Capture any video frame directly onto the canvas as an image element for moodboarding or storyboard reference.
* **Off-Screen Optimization:** Deferred off-screen video resource release and streamlined tick rendering keep large boards with video smooth during pan and zoom.

### View Navigation

* **Center View (Home):** Instantly reset the camera to the canvas origin at 1:1 zoom.
* **Focus on Selection (.):** Automatically zoom and pan to perfectly frame all selected items. If nothing is selected, fits the entire board into view.
* **Zoom:** Mouse wheel or pinch gesture. The corner shows the zoom percent. Click it to return to 100% and keep the same point in the center of the view.
* **Minimap:** When the board is larger than the window, the corner map shows the items and a frame for the current view. Panning moves that frame.
* **Pan:** Middle-click drag, Space + left-click drag, or two-finger drag on touch.

### Item Manipulation

* **Layering:** `Home` / `End` (front/back), `Page Up` / `Page Down` (step up/down).
* **Grouping:** `Ctrl+G` to group, `Ctrl+Shift+G` to ungroup.
* **Group Ordered (`Ctrl+Shift+O`):** Automatically groups and numbers selected images from top-left to bottom-right.
* **Transform:** `S` for Scale, `R` for Rotate. Hold `Shift` to maintain aspect ratio or snap rotation.
* **Flip:** `H` (Horizontal), `V` (Vertical).
* **Pin (P):** Lock an item to prevent accidental movement.
* **Snap:** While a selection moves, the board says whether snap is on. Hold `Shift` to flip the saved snap setting for that drag.
* **Image caption:** Select an image and type in Caption. The words sit on the image, stay after a reload, and undo returns the previous caption.
* **Empty board & New Board menu:** With nothing on the canvas, the board names Text (`T`), Image (`I`), Box (`B`), and middle-click pan, and offers 7 starter templates (`Moodboard`, `Flowchart`, `Image grid`, `Mind map`, `Creative brief`, `Kanban`, `Color palette`). Clicking **New Moodinfinite Board** in the top bar opens a template menu with `Empty Board` and all 7 templates.
* **Auto Align (`Ctrl+Shift+A`):** Neatly arrange multiple selected items into a grid.
* **Delete:** `Del` or `Backspace`.

### Node Connectors & Flowcharting

* Hover over any element to reveal **4 edge connection ports**. Drag from a port to another element to draw a connector. The route leaves the port you chose, stays beside the two shapes, and does not shoot off the board when those shapes move.
* **Flowchart Quick-Add Handles:** Hovering interactive flowchart shapes (rectangle, rounded, diamond, pill) also surfaces `+` handles on all 4 sides so you can spawn a connected shape in one click and type immediately.
* **Reroute Nodes:** Double-click a connector line to add a reroute node and reshape the path.
* **Smart Deletion:** Hold `Ctrl` / `Cmd` while hovering over a wire or reroute node, and your cursor changes to a red scissor icon. Click to cut the connection.

### 🎨 ComfyUI AI Generation & Editing Nodes

Moodinfinite connects to a local **ComfyUI** instance (with CORS enabled) to generate and edit images directly on the canvas without leaving your board.

* **On-Canvas Generation Nodes (`G`):** Place full interactive AI generation nodes on your canvas to run text-to-image, image editing, and background removal workflows.
* **Visual Multi-Port System:**
  * **Reference Image Port (`ref-in`):** Connect an image node to the left side of the generator for image-to-image or editing models.
  * **Interactive Prompt Port (`prompt-in`):** Connect any external text note, or click the **`+`** button inside the square port to instantly create and connect a dedicated `PROMPT` note.
  * **Interactive Seed Port (`seed-in`):** Connect seed notes or counters, or click the **`+`** button to spawn and connect a `Seed` note with randomized or locked values.
  * **Image Output Port (`out`):** Spawns generated images as independent canvas elements to the right of the node, automatically wired with a router connection.
* **Batch Controls:** Easily configure batch size (1, 2, 4...) with a numeric stepper; each generation automatically cycles seeds.
* **Fast Execution (`Ctrl + Enter`):** Press `Ctrl + Enter` inside the prompt textarea to queue generation instantly.
* **One-Click Re-generation:** Select any generated image on the board and click **Re-generate with AI** in the floating selection toolbar to generate a new variation with a new seed while preserving original workflow parameters.
* **Tailored Selection Toolbar:** Selecting an Image Generator node displays only relevant actions: **Pin (`P`)**, **Duplicate (`Ctrl+D`)**, and **Delete (`Del`)**, with smooth grid snapping.
* **Workflow Configuration:** Pre-configured with built-in pipelines (MOSS-Image, Qwen Image 2.1 Edit, Qwen Remove Background) and customizable via the settings gear icon or custom ComfyUI API JSON import.

### Moodprompt Tabs

**Moodprompt** is a dedicated tab type for AI artists. Instead of a canvas, it gives you a structured environment to build, test, and organize generation prompts.

Each Moodprompt file consists of **Prompt Cards**, which feature:

* **Numbered and Reorderable:** Drag and drop cards to organize your workflow.
* **Platform Selector:** Choose the target AI platform (e.g., Midjourney, OpenAI Sora, Kling).
* **Media Type Toggle:** Switch between `Image` and `Video` prompt types.
* **Reference Image Slots:** Upload one or two reference images.
* **Dedicated Text Area:** Monospace text area for writing and refining complex prompts.
* **Copy confirmation:** The copy control on the card says Copied.
* **Previous text:** Leaving a changed prompt keeps the wording it had before. Previous puts that text back in one step.

### Moodflow Tabs

**Moodflow** is a sequential storytelling tool. It organizes your project into a linear timeline of frames, perfect for storyboarding, video planning, or mapping user journeys.

* **Horizontal Sequencing:** Frames are laid out in a side-by-side gallery for narrative flow.
* **Visual Beats:** Each frame features a large image slot (upload or paste support).
* **Production Notes:** Dedicated fields for Title, Action/Dialogue, Duration, and Camera notes.
* **Drag & Drop:** Easily reorder your story beats to refine the narrative.
* **Play:** Walks the frames in order and holds each one for its duration.
* **Draw:** Draw a stroke directly on a frame.
* **Script:** Lists every frame's action and dialogue in one column. Edits show on the frames after you return to the board.

### Moodtone Palette Object (On Canvas)

**Moodtone** lives directly inside Moodinfinite boards as an interactive canvas palette object (added from the left toolbar or the `Color palette` template). Legacy standalone Moodtone (`colorseeker`) tabs migrate automatically into canvas Moodtone objects on load.

* **Generate and lock:** Pick harmonies (`monochromatic`, `analogous`, `complementary`, `triadic`, `tetradic`, `split`, `tints`, `shades`), edit the base swatch, press Spacebar (when selected) to rebuild, lock swatches to preserve them, or click any swatch to copy its HEX/CSS value.
* **Length and order:** Add or remove swatches, reorder colors inside the card, or expand shades and tones.
* **From a canvas image & Send to canvas:** Extract a palette from any image in the workspace, drop the current swatches onto the board as filled boxes, or export the palette card as PNG.

### Moodgantt Tabs

**Moodgantt** is a timeline for groups and tasks.

* **Plan:** Groups, tasks, dates, progress, status, workers, and zoom. An empty plan asks for the first group.
* **Dependencies:** A task can depend on another. Dragging that task, or dragging its start edge, pushes the dependent bar by the same number of days, and a line joins them.

### Persistence & Storage

* **LocalForage Auto-Saving:** Your entire workspace (projects, tabs, images, history) is silently saved in the browser's database and restored automatically on reload.
* **Compressed `.mood` Exports:** Save projects as `.mood` files — ZIP archives containing the raw state and images compressed as `.webp` binaries for minimal file sizes.

### Shareable Board Links & Client Approvals

* **Read-Only Share Links (`modules/share.js`, `lib/share-api.js`):** Publish snapshot links backed by Google Drive + Cloudflare D1 without requiring collaborators to sign in.
* **Access Controls & Copy Mode:** Protect links with an optional PIN, toggle between read-only `view` mode and `copy` mode (cloning a shared board into a visitor's workspace), and export PNG or print/PDF directly from the viewer.
* **Client Approval Rounds:** Reviewers can submit `approved` or `changes_requested` decisions with notes directly from the shared link.
* **Edge Caching & Reverse Proxy Support:** 10-minute edge cache with manual cache reset in the share modal, automated D1 cleanup migrations, and configurable CORS/base URL support for subpath reverse proxies (powering `brusan.ar/moodinfinite`).

### Google Drive Cloud Sync & Persistent OAuth Sessions

* **Personal Drive Storage (`cloud.js`):** Save and open `.mood` project files in a dedicated `Moodinfinite` folder in Google Drive, complete with storage meters, smart sync suspension, and file management.
* **Persistent Sessions (`lib/auth-api.js`):** Authorization code exchange stores encrypted OAuth refresh tokens in Cloudflare D1 and mints fresh short-lived access tokens so users stay signed in across browser restarts without hourly re-authentication prompts.

### Progressive Web App (PWA) & Mobile Support

* **Installable App (`manifest.webmanifest`, `sw.js`, `modules/pwa.js`):** Install Moodinfinite on desktop or Android with offline asset caching, `.mood` OS file-handler integration, URL launch shortcuts (`?new=moodinfinite`, `?new=storyflow`, `?new=moodprompt`, `?new=moodgantt`), and touch-friendly grid image upload.

### Privacy-First Analytics (Optional)

* **Cookie-Free Telemetry (`lib/metrics-api.js`, `modules/metrics.js`, [`analytics.html`](analytics.html)):** Disabled by default in forks (`METRICS_ENABLED`). Stores only aggregated daily event rollups and rotating-hash daily unique visitor counts in D1—never raw IP addresses or user-agent strings—alongside optional Cloudflare Web Analytics script injection and an admin-restricted internal dashboard.

---

## Architecture & Tech Stack

* **Frontend (Zero-Bundler):** Vanilla JavaScript and native ES modules with no build step required — core canvas/board engine (`script.js`), modular features (`modules/`), Google Drive client (`cloud.js`), extracted core state/storage/DOM utilities (`core/`), dark mineral UI (`style.css`), Service Worker (`sw.js`), `LocalForage`, `JSZip`, and `jsPDF`.
* **Dual-Runtime Backend:** Web-standard Fetch API handlers in `lib/` (`share-api.js`, `auth-api.js`, `metrics-api.js`) execute identically on **Cloudflare Pages Functions + D1** (`functions/api/`, `migrations/0001`–`0004`) in production and on **Node.js + SQLite (`node:sqlite`)** via [`server.js`](server.js) + [`lib/local-d1.js`](lib/local-d1.js) in local development.
* **Local AI Integration:** Direct local ComfyUI HTTP/WebSocket bridge (`modules/comfy-client.js`, `modules/comfy-gen-node.js`, `workflows/`).

### Project Structure

```text
moodinfinite/
├── index.html              # App shell, toolbars, modals, and module entrypoints
├── style.css               # Dark mineral theme, responsive boards, and share viewer UI
├── script.js               # Infinite canvas engine, tools, Moodflow, Moodprompt & Moodgantt
├── cloud.js                # Google Drive CloudSync, conflict handling & file picker
├── sw.js                   # Service worker for offline PWA caching
├── manifest.webmanifest    # PWA manifest, shortcuts, and .mood file handler
├── server.js               # Local Node.js dev server + API router & COOP headers
├── core/                   # Extracted DOM, state, storage, and utility helpers
├── modules/                # ES modules (ComfyUI nodes, Moodtone, share, auth/metrics, PWA)
├── lib/                    # Shared Web-standard API handlers & local SQLite D1 adapter
├── functions/api/          # Cloudflare Pages Functions catch-all routes (/api/auth, /metrics, /share)
├── migrations/             # Cloudflare D1 SQL schema migrations (0001–0004)
├── workflows/              # Built-in ComfyUI API & Moodinfinite node workflow definitions
├── tests/                  # End-to-end Puppeteer, API, auth, share, metrics & hot-path tests
├── SHARE_SETUP.md          # Production setup guide for Cloudflare Pages + D1 + OAuth
└── wrangler.example.jsonc  # Template Wrangler config for Pages Functions + D1 bindings
```

---

## Getting Started & Local Development

### Prerequisites

* **Node.js 22+** (required for the built-in `node:sqlite` driver used by [`lib/local-d1.js`](lib/local-d1.js) and backend test suites).
* A modern web browser (Chrome, Firefox, Safari, or Edge).

### Run Locally (Full Stack)

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/davidbrum25/moodinfinite.git
   cd moodinfinite
   npm install
   ```

2. Start the local development server:

   ```bash
   npm run dev
   ```

   [`server.js`](server.js) starts on `http://127.0.0.1:3000` (configurable via `PORT` and `HOST`), sets `Cross-Origin-Opener-Policy: same-origin-allow-popups` for Google OAuth popups, automatically initializes a local SQLite database (`.mood-share-local.sqlite`) with all `migrations/*.sql` files via [`lib/local-d1.js`](lib/local-d1.js), and mounts `/api/share/*`, `/api/auth/*`, and `/api/metrics/*` locally with parity to Cloudflare Pages Functions.

   > **Note:** If you only want to run the client-side canvas without cloud sharing, persistent OAuth, or analytics endpoints, `index.html` also works when served from any static web server.

### Cloudflare Pages + D1 Deployment

See [`SHARE_SETUP.md`](SHARE_SETUP.md) and [`wrangler.example.jsonc`](wrangler.example.jsonc) for instructions on configuring the `DB` D1 binding, applying migrations (`0001`–`0004`), setting secrets (`GOOGLE_DRIVE_API_KEY`, `SHARE_TOKEN_SECRET`, `GOOGLE_CLIENT_SECRET`), and enabling optional analytics environment variables (`METRICS_ENABLED`, `METRICS_ADMIN_SUBS`, `CF_WEB_ANALYTICS_TOKEN`).

### Testing

Run the main end-to-end Puppeteer and canvas hot-path regression suite (compared against [`tests/fixtures/hotpath-baseline.json`](tests/fixtures/hotpath-baseline.json)):

```bash
npm test
```

Additional targeted test suites:

* `node tests/share.test.mjs` — Share links, PIN protection, copy mode, client approvals, edge cache & D1 cleanup
* `node tests/auth.test.mjs` — Persistent OAuth code exchange, token encryption & session refresh
* `node tests/cloud.test.mjs` — Google Drive CloudSync optimization & smart suspension
* `node tests/metrics.test.mjs` — Privacy-first analytics ingestion, rollups & admin authentication
* `node tests/pwa.test.mjs` — Web app manifest, service worker & PWA shortcuts
* `node --test tests/comfy.test.mjs` — ComfyUI workflow & node port logic

---

## Ownership, Credits & License

**Created and maintained by H. David Brum** ([BRUSAN](https://brusan.ar/) — visual development)

* **Website / Live App:** [brusan.ar/moodinfinite](https://brusan.ar/moodinfinite) ([Showcase](https://brusan.ar/apps/moodinfinite))
* **Email:** [davidbrum@gmail.com](mailto:davidbrum@gmail.com)
* **Links:** [linktr.ee/davidbrum](https://linktr.ee/davidbrum)
* **Support on Patreon:** [patreon.com/cw/bdvd](https://www.patreon.com/cw/bdvd)

> **Authorship Note:** Moodinfinite is independently created, owned, and maintained by H. David Brum. Automated or bot-authored commits appearing in the Git history reflect personal AI-assisted development and testing workflows operated directly by the author.

### License

Licensed under the **GNU General Public License v3.0** — see [`LICENSE`](LICENSE) for details.

---

## Update Log

### ✨ Latest on `main` (Post-v1.4.0)

* **🎬 Video Controls & Frame Extraction (`ea82b73`):** Added clickable play overlay, inline timeline scrubber/step/mute controls, on-canvas video frame extraction, and deferred off-screen video cleanup + hot-path canvas optimizations.
* **📊 Privacy-First Analytics (`456e369`):** Added cookie-free aggregated D1 metrics, optional Cloudflare Web Analytics integration, and an admin-only internal analytics dashboard (`analytics.html`).
* **🔗 Shareable Board Links & Edge Caching (`0a73512`, `1c7a130`, `ef90164`):** Added read-only share links backed by Google Drive + Cloudflare D1 with optional PIN, copy mode, client review approvals, 10-minute edge cache with manual reset, D1 auto-cleanup, and subpath reverse-proxy support.
* **🔐 Persistent Google Drive OAuth Sessions (`7a44b34`, `ea70bcc`):** Encrypted OAuth refresh tokens stored in D1 with hardened code-exchange retry/fallback diagnostics.
* **📱 PWA & Mobile Support (`2506558`):** Added installable Android/Desktop PWA manifest, service worker, `.mood` file handler, board URL shortcuts, and touch grid image upload.

---

### ✨ v1.4.0 (Templates, On-Canvas Moodtone, List QoL & Flyout Polish)

* **🖼️ Interactive Image Grid Cells:** Hover any cell inside an `Image grid` (`Alt+G` or starter template) to upload an image directly, pick from the board's Asset Library, toggle `Cover`/`Contain` fit, or clear the cell.
* **🔀 Interactive Flowchart & Shape Quick-Add:** Upgraded the Flowchart starter template and shape nodes with 4-side hover `+` handles that spawn connected boxes (`rectangle`, `rounded`, `diamond`, `pill`) and open inline text editing right away.
* **🧩 7 Templates & New Board Dropdown Menu:** Added `Mind map`, `Creative brief`, `Kanban`, and `Color palette` alongside `Moodboard`, `Flowchart`, and `Image grid`. Clicking **New Moodinfinite Board** now opens a dropdown menu with `Empty Board` and all 7 templates.
* **🎨 On-Canvas Moodtone & Board Cleanup:** Reintegrated Moodtone as a native interactive widget inside Moodinfinite boards (with automatic migration of legacy standalone Moodtone tabs) and removed the redundant standalone Moodlist tab in favor of upgraded canvas checklists.
* **✅ Text List (`L`) Canvas QoL:** Added hover `+ Add title` (on untitled cards) and `+ Add item` buttons with IME-safe inline forms, quick-delete `X` beside each checkbox, double-click inline title/row editing with `Tab` indent, completion progress bar/badge, full-width drag-to-reorder, and toolbar bulk actions (`Toggle all`, `Sort pending`, `Clear completed`).
* **🧰 Left Toolbar Flyout Hover Bridge:** Added dynamic pointer-safe hover bridges between `.tool-group` triggers and `.tool-group-flyout` menus (desktop horizontal gap and mobile bottom bar), reserved explicit `#left-bar` icon box dimensions to eliminate layout shifts, and enabled immediate `Escape` dismissal even while hovered.

---

### ✨ v1.3.0 — ComfyUI Canvas Generation Nodes (On-Canvas AI Generation & Editing)

* **🖼️ Interactive Image Generator Nodes (`G`):** Generate and edit images directly on the canvas with interactive generation cards instead of modal popups.
* **🔌 Dynamic Multi-Port Routing:**
  * **Reference Image Input (`ref-in`):** Connect an image to the left side of the generator for image-to-image or editing models.
  * **Interactive Prompt Port (`prompt-in`):** Connect external text notes or click the **`+`** button directly inside the port to spawn a linked prompt note on the canvas.
  * **Interactive Seed Port (`seed-in`):** Connect seed notes or counters, or click the **`+`** button to spawn and connect a linked seed note.
  * **Image Output Port (`out`):** Generated images appear as separate canvas elements to the right of the node, connected via dynamic router lines.
* **📦 Batch Generation Stepper:** Configure batch quantities with an arrow stepper control; each batch image cycles seeds automatically.
* **⌨️ Fast Shortcut (`Ctrl + Enter`):** Press `Ctrl + Enter` while inside the prompt textarea to start generating immediately.
* **✨ Canvas Image Re-generation:** Select any generated image on canvas and click **Re-generate with AI** to re-run generation with a new seed while preserving original workflow parameters.
* **🧹 Contextual Submenu:** Selecting an Image Generator node displays only relevant actions: **Pin**, **Duplicate**, and **Delete**, with full grid snapping.
* **⚙️ Built-in & Custom Workflows:** Includes MOSS-Image Text-to-Image, Qwen Image 2.1 Edit, and Qwen Remove Background, plus custom API workflow JSON import.

---

### ✨ v1.2.1 (Multi-Resolution Layout, Flat Base Style & QoL Fixes)

* **🎨 Unified Sharp Dark UI:** Crisp square dark mineral surfaces (`#121110` canvas, `#24201B` surface, `#D4A359` accent) across the palette selector and every board, with improved contrast across light and dark presets.
* **🖥️ Full Top Bar Access on All Resolutions:** Fixed the tab container flex sizing and added a compact layout for narrow PC windows (`769px` to `1100px`), keeping all right-side export, print, palette, and cloud buttons reachable even with many open tabs. Enabled the **Open Boards** quick switcher up to `1100px`, clickable scroll indicators, and horizontal mouse-wheel scrolling.
* **🧰 Unclipped Tool Flyouts & Touch Toggle:** Repositioned left-toolbar group flyouts (`Text`, `Shape`, `Measurement & Counter`, `Arrange`, `View`, `Video`) with viewport-clamped fixed positioning and click/tap toggle support so submenus never clip on `720p`/`768p` screens or mobile devices.
* **✅ Text List Tool Fix:** Fixed the **Add Text List (`L`)** toolbar button ID binding so clicking the button activates the tool and shows its active state.
* **👥 Moodflow Batch Worker Assignment:** Assign a worker to all cards on the active board with one click via the new action button beside the artist dropdown.
* **🎬 Moodflow Full-Field Exports & Navigation:** Sheet, PDF, and print exports now include every frame field. Fixed the **Go to Beginning** button to scroll the frame track, raised fullscreen preview above the top bar, and stacked Script View vertically on mobile.
* **📱 Responsive Moodtone, Moodgantt & Moodprompt:** Compacted Moodtone sidebar actions into a 2-column grid on short and mobile screens, wrapped Moodgantt bottom controls and narrowed its task sidebar on phones, and clamped floating selection, palette, and icon panels inside the viewport.

---

### ✨ v1.2.0 — Faster boards and a tighter toolset

* **⚡ Faster canvas drawing:** A steady board skips repeated layout work, so large canvases stay responsive.
* **💾 Safer autosave:** Saves no longer store live link icons or video frames, so a reload keeps the project.
* **🖱️ Middle-click pan, live drags, and color pickers:** Pan with the middle button, see a selection or a connector while you drag (including in Firefox), and open the color picker again.
* **🔌 Connectors stay beside the shapes:** A route leaves the port you chose and stays near the two shapes when they move.
* **🗺️ Minimap and zoom chip:** The corner map shows where the view sits. The zoom percent is in the corner, and clicking it returns to 100%.
* **🧲 Snap while you drag:** The board says whether snap is on. Hold Shift to flip it for that move.
* **🏷️ Image captions:** Select an image and type a caption. It is saved with the board, and undo puts the previous caption back.
* **🧩 Empty-board templates:** An empty canvas can start as a Moodboard, a Flowchart, or an Image grid.
* **📋 Prompt copy and previous text:** The copy control on a Moodprompt card says Copied. Previous puts the last wording back in one step.
* **🎬 Moodflow play, draw, and script:** Play holds each frame for its duration. Draw stores a stroke on the frame. Script edits every frame from one column.
* **🎨 Moodtone palettes:** Add, remove, and reorder swatches. Build a palette from a canvas image, or send those swatches onto the canvas as boxes.
* **📅 Moodgantt dependencies:** Dragging a task, or its start edge, pushes the task that depends on it by the same number of days.
* **✅ Moodlist due dates and subtasks:** Search can find a row by its date. Indent tucks a row under the one above it.

---

### ✨ v1.1.0 — Moodlist & Rapid Organization

* **📋 Moodlist Tab Type:** A brand new project type inspired by Google Keep. Organize your thoughts into checklists with images and color coding.
* **📍 Smart Pinning:** Pin cards to the top of your Moodlist for easy prioritization.
* **🖼️ Image Attachments:** Upload images to individual cards to keep your visual references alongside your tasks.
* **🎨 Color-Coded Boards:** Choose from 11 curated dark-mode color themes for each list card.
* **⚡ Rapid Item Entry:** Optimized "Add Item" flow that keeps focus in the field for high-speed list creation.
* **⠿ Drag-to-Reorder:** Integrated HTML5 drag-and-drop system for reordering list items with dedicated grip handles.
* **🔍 Live Card Filtering:** Real-time search across all list cards in your project.

---

### ✨ v1.0.0 — Google Drive Cloud Sync & Persistence

* **☁️ Google Drive Integration:** Sign in with your Google account to save and load projects directly from your personal Drive. All files are stored in a dedicated `Moodinfinite` folder.
* **🔄 Seamless Cross-Device Sync:** Keep your projects in sync across all your devices. The app now handles conflict resolution and ensures your data is always safe.
* **💾 Persistent Sessions:** Stay logged in across page reloads. The app uses a secure silent refresh flow to keep your cloud connection active.
* **📊 Drive Storage Management:** Monitor your storage usage with a real-time meter in the account menu.
* **📂 Enhanced Cloud Picker:** Open projects from Drive with a premium file picker featuring live sorting (Date, Size, Name) and built-in file deletion.
* **🗑️ Remote File Management:** Delete unwanted projects from your Google Drive directly within the app interface.

---

### ✨ v0.9.9 — UI Polish & Moodflow Minimap

* **🎨 Unified Topbar UI:** The topbar menu has been redesigned into a clean floating panel for quick access to boards and actions.
* **🖱️ Moodflow Minimap:** Added a dedicated horizontal scroll minimap timeline for Moodflow tabs. It includes live visual previews of your frames, a draggable camera viewport, and a skip-to-start button for rapid navigation.
* **↔️ Horizontal Mousewheel Panning:** Scrolling your mouse wheel vertically inside a Moodflow tab now intuitively translates to smooth horizontal panning across your frames.
* **🎯 Drag-and-Drop Indicators:** When reordering Moodflow cards, the drop zone now dynamically illuminates with your accent color and a subtle scale animation to clearly indicate where the card will be inserted.
* **🏷️ Creation Tab Refinements:** Reorganized and renamed the creation buttons (Moodinfinite, Moodprompt, Moodtone, Moodflow). They now display their signature brand colors seamlessly upon hover.
* **🎛️ Moodflow Controls:** The frame duration input is now an interactive slider (0s to 60s). The camera property is now a structured dropdown menu with predefined framing options.

---

### ✨ v0.9.8 — StoryFlow & Sequential Storytelling

* **🎬 StoryFlow Tabs:** A brand new project type for sequential planning.
* **🎞️ Horizontal Storyboarding:** Layout your ideas in a linear flow with dedicated fields for timing, camera, and dialogue.
* **📋 Paste-to-Frame:** Directly paste images from your clipboard into story frames for rapid ideation.
* **🔄 Reorderable Beats:** Drag and drop frames to instantly restructure your narrative.

---

### ✨ v0.9.7 — Camera Navigation & Bug Fixes

* **📍 Center View (Home):** A new toolbar button and hotkey to instantly reset the camera to the canvas origin at 1:1 zoom.
* **🔍 Focus on Selection (.):** Press `.` to automatically zoom and pan the camera to perfectly frame all selected items. If nothing is selected, the entire board is framed.
* **🎨 List Element Color Fix:** The color picker now correctly applies color changes to Text List elements (the change was silently ignored before).

---

### ✨ v0.9.6 — Storage Overhaul & Scaling Fixes

This update brings a massive overhaul to the storage architecture, focusing on reliability, performance, and seamless offline data persistence.

* **🧠 LocalForage Auto-Saving:** The app now silently and automatically saves your entire workspace (projects, tabs, images, and history) natively in your browser's database. Your boards will instantly load exactly where you left them across page reloads.
* **🗜️ Compressed .mood Exports:** Replaced legacy JSON exports with a robust `.mood` export pipeline. Hitting save securely generates a ZIP archive containing your raw project state and your images dynamically compressed as `.webp` binaries, vastly reducing file payload sizes.
* **🖼️ Refined Text Elements Scaling:** Text elements now actively word-wrap instead of scaling the source font, and automatically lock their minimum dimensions to effectively contain the exact dimensions of the typed text constraints during resize actions.
* **🎨 Layering & Grouping Fixes:** Corrected the rendering loop order so that connections and arrows correctly adhere to natural layer ordering. Fixed an invisible element bug where 'Comment', 'Link', and 'Text List' elements would vanish when grouped together.

---

### ✨ v0.9.5 — Next-Gen Post-it Notes & Premium UI

* **📝 Next-Gen Post-it Note:**
  * **Full Markdown Engine:** The Text element now supports headings (`#`, `##`, `###`), bullets (`-`, `*`), **bold**, *italic*, and monospaced `` `inline code` ``.
  * **Auto-Responsive Containers:** Notes now intelligently resize their boundaries to perfectly wrap your text.
  * **Smart Color Adaptive UI:** Background colors can be changed instantly via the selection toolbar. Text color flips automatically for readability.
* **⌨️ Power-User Hotkeys:** `Ctrl+B` (bold), `Ctrl+I` (italic), `Ctrl+Enter` (save note), `Escape` (discard).
* **💎 Redesigned Confirmation Modals:** Clean confirmation dialogs with a safety confirmation step when closing board tabs.
* **🎨 Default Font (Nunito):** Set as the default for all text-capable elements.

---

### ✨ v0.9.4 — Mobile UX & Bug Fixes

* **📱 Reliable Connectors:** Rebuilt tap-to-connect using native `pointerdown` events, eliminating duplicate triggers on mobile/tablet.
* **🎨 Live Color Previews:** Hovering over Color Palette options now instantly previews the style.
* **🐛 Group Transformation Preservation:** Fixed an issue where items scaled inside a parent group would snap back to unscaled dimensions when ungrouped.
* **🛡️ Event Crash Prevention:** Fixed an `Undefined preventDefault` crash on iOS/Android during connector wire tracing.

---

### ✨ v0.9.3 — Node Connectors & Checklists

* **🔌 Node Connectors:** Drag from any element's edge port to another to draw dynamic bezier curve connectors.
* **↩️ Reroute Nodes:** Double-click a connector to split it and add a reroute node.
* **✂️ Smart Deletion:** Hold `Ctrl`/`Cmd` over a wire to reveal the scissor cursor and cut connections with a click.
* **✅ Checklist Element:** Add interactive checklist elements with togglable checkboxes, color, and font editing.

---

### ✨ v0.9.2 — Link Element & Icon Modernization

* **🔗 New "Link" Element:** Interactive hyperlinks with automatic favicon fetching.
* **🎭 Icon Modernization:** Replaced individual icon assets with the unified **Iconify** system.
* **💬 Notes Tool Refinements:** Better layout, icon support, and a cleaner selection toolbar.
* **🛡️ Bug Fixes:** Fixed a critical crash during element duplication.

---

### ✨ v0.9.1 — Linux Middle-Click Fix

* **🐧 Linux Middle-Click Fix:** Prevented the middle mouse button from triggering paste on Linux.

---

### ✨ v0.9.0 — Performance & Group Ordered

* **🚀 Performance Optimization:** Global image cache to reduce memory usage and prevent crashes with many images.
* **🛡️ Stability Improvements:** Fixed undo/redo history crashes with large images.
* **🔢 Group Ordered (`Ctrl+Shift+O`):** Automatically group and number selected images from top-left to bottom-right.

---

### ✨ v0.8.9 — Tab System Polish & Scaling

* **Visual Tab Connection:** Eliminated the visual gap between the tab bar and the canvas.
* **Mobile Tab Deletion:** Added a delete button in the mobile tabs popup.
* **Intuitive Scaling:** Inverted scaling behavior — aspect ratio locked by default, `Shift` for free-form.
* **Enhanced Reset Button:** Fully resets position, rotation, and flip state of selected elements.
* **Codebase Refactoring:** Separated into modular `index.html`, `style.css`, and `script.js` files.

---

### ✨ v0.8.7 — Measure Tool & Help

* **📏 New "Measure" Tool:** Measure distances in pixels, cm, or inches.
* **👆 Enhanced Touch Controls:** Improved pinch-to-zoom and two-finger pan.
* **❓ In-App Help:** Comprehensive help modal with all features and hotkeys.
* **📋 Copy to Clipboard:** Copy the entire board as a PNG image.
* **🎨 Color Palettes:** Curated palettes panel for quick theming.

---

### ✨ v0.8.6 — Theming & New Tools

* **🎨 Enhanced Theming:** Per-project color palettes.
* **✒️ Google Fonts Integration:** Multiple new fonts added.
* **🖱️ Scrollable Tabs:** Work with many projects seamlessly.
* **⚪ New "Circle" Tool:** Draw circles on the canvas.

---

### ✨ v0.8.0 — Multi-Project Workspace

* **🚀 All-New Tab System:** Work on multiple boards simultaneously.
* **✍️ Moodprompt Tabs:** Structured AI prompt management for Midjourney, Sora, and more.
* **💾 Persistent User Settings:** Colors, grid, and preferences saved in local storage.
* **📱 Mobile Long-Press Menu:** Context menu accessible on touch via long press.

---

*Built with ❤️ for creators. Questions? Open an issue!*

# MoodFlow Connect v1 — Open Storyboard Handoff Specification

**MoodFlow Connect v1** (`moodflow-connect/v1`) is an open, zero-backend, opt-in protocol that lets any storyboard editor, presentation builder, production tool, or automation pull or receive **Moodflow** boards directly from **Moodinfinite** (`https://brusan.ar/moodinfinite/`) — including local-only boards stored exclusively in the browser's IndexedDB.

Regular Moodinfinite users see **zero extra buttons** on their Moodflow toolbar unless they explicitly add a connector.

---

## Integration Modes

| Mode | Best for | Requires Drive Share? | COOP change needed? |
| :--- | :--- | :---: | :--- |
| **1. Pull Picker** (`picker.html`) | Web apps importing on demand with 1 click | No (local IndexedDB) | **No** (only `/picker.html` sets `unsafe-none`) |
| **2. Push Connectors** (`Enviar a…`) | 1-click push from inside Moodflow | No (local IndexedDB) | Yes, receiver route sets `COOP: unsafe-none` |
| **3. Webhook** (`POST multipart/form-data`) | n8n, Make, custom backends, pipelines | No | No |
| **4. Archives** (`.mood` / `.moodbundle`) | Offline / drag-and-drop fallback | No | No |

---

## 1. Pull Mode (MoodFlow Picker) — Recommended

Open Moodinfinite's standalone picker popup from your web app:

```text
https://brusan.ar/moodinfinite/picker.html?protocol=moodflow-connect/v1&types=storyflow&origin=<encodeURIComponent(location.origin)>
```

*(Self-hosted Moodinfinite instances work identically under `<your-origin>/picker.html`.)*

### Minimal receiver snippet (~25 lines, zero dependencies)

```js
const MOOD_ORIGIN = 'https://brusan.ar'; // or your self-hosted Moodinfinite origin
const PROTOCOL = 'moodflow-connect/v1';

export function pickMoodflowBoard(onImport) {
  const url = `${MOOD_ORIGIN}/moodinfinite/picker.html?protocol=${encodeURIComponent(PROTOCOL)}&types=storyflow&origin=${encodeURIComponent(location.origin)}`;
  const popup = window.open(url, 'moodflow_picker', 'width=960,height=720');
  if (!popup) throw new Error('Popup blocked');

  const onMessage = (event) => {
    if (event.origin !== MOOD_ORIGIN || event.source !== popup) return;
    const msg = event.data;
    if (!msg || msg.protocol !== PROTOCOL || msg.type !== 'moodflow:export') return;

    window.removeEventListener('message', onMessage);
    popup.postMessage({ type: 'moodflow:ack', protocol: PROTOCOL, count: msg.payload.frames.length }, event.origin);
    onImport(msg.payload);
  };

  window.addEventListener('message', onMessage);
}
```

### Message sequence

1. Picker opens and sends `{ type: 'moodflow:picker-ready', protocol: 'moodflow-connect/v1' }` to `window.opener`.
2. User clicks **Import storyboard** on a local Moodflow board (or opens a `.mood` / `.moodbundle` file inside the picker).
3. Picker sends `{ type: 'moodflow:export', protocol: 'moodflow-connect/v1', payload }` using structured cloning (`Blob` objects directly — no Base64 bloat).
4. Receiver validates `event.origin` and `event.source`, processes `payload`, and replies `{ type: 'moodflow:ack', protocol: 'moodflow-connect/v1', count }`. Picker auto-closes.

---

## 2. Push Mode (Opt-in Connectors inside Moodinfinite)

Users can register destination tools under **Account Menu → External Connectors** (`localStorage` key `moodinfinite_connectors_v1`).

- With **0 connectors**: nothing renders in the Moodflow toolbar.
- With **1 connector**: a 1-click Send icon sends the active Moodflow board straight to that destination.
- With **2+ connectors**: clicking the Send icon opens a compact dropdown listing every saved destination.

### One-click connector install link (`?add_connector=`)

Your app can offer a **"Connect in Moodinfinite"** button linking to:

```text
https://brusan.ar/moodinfinite/?add_connector=<base64url-json>
```

Decoded JSON (auth headers are stripped and never accepted via URL):

```json
{
  "name": "My Storyboard Studio",
  "url": "https://example.com/admin/storyboards/",
  "type": "window",
  "includeSketches": true
}
```

Moodinfinite **always asks explicit user confirmation** before saving any connector, and strictly allows only `https://` URLs (plus `http://localhost:*` / `http://127.0.0.1:*` for development).

### Push handshake

1. Moodinfinite opens `<connector.url>?import=moodflow&protocol=moodflow-connect/v1&source_origin=<encodeURIComponent(location.origin)>` in a new tab/window.
2. Your receiver page (served with `Cross-Origin-Opener-Policy: unsafe-none` so `window.opener` survives cross-origin) sends `{ type: 'moodflow:ready', protocol: 'moodflow-connect/v1' }` to `window.opener`.
3. Moodinfinite responds with `{ type: 'moodflow:export', protocol: 'moodflow-connect/v1', payload }`.
4. Your receiver confirms with `{ type: 'moodflow:ack', protocol: 'moodflow-connect/v1', count }`.

---

## 3. Webhook Mode (`type: "webhook"`)

When a user configures a webhook connector, Moodinfinite sends `POST <url>` as `multipart/form-data`:

- `manifest`: JSON string matching the payload schema below (without binary `blob` fields).
- `frame_0`, `frame_1`, …: image files (`WebP` / `JPEG` binary parts, ordered to match `manifest.frames[i]`).
- Optional `Authorization` header (configured manually by the user; never accepted via `?add_connector=`).

---

## 4. Payload Schema (`moodflow-connect/v1`)

```json
{
  "protocol": "moodflow-connect/v1",
  "source": "moodinfinite",
  "sourceUrl": "https://brusan.ar/moodinfinite/",
  "exportedAt": "2026-12-29T01:30:00.000Z",
  "board": {
    "id": "1735430000000",
    "name": "Summer Campaign",
    "groupName": "Client Brand",
    "totalDurationSec": 30,
    "durationLabel": "30s",
    "includeSketches": true,
    "frameCount": 8
  },
  "frames": [
    {
      "index": 0,
      "id": "frame_1",
      "title": "Opening Wide",
      "scene": "Act 1",
      "description": "Drone establishing shot at dawn",
      "duration": "4s",
      "durationSec": 4,
      "camera": "Drone Push-In",
      "audio": "Ambient wind",
      "artist": "",
      "status": "approved",
      "caption": "Act 1 · Opening Wide\nDrone establishing shot at dawn\nCám: Drone Push-In · Audio: Ambient wind",
      "filename": "01_opening-wide.webp",
      "mime": "image/webp",
      "width": 1600,
      "height": 900,
      "blob": "<Blob>"
    }
  ]
}
```

---

## 5. Offline Archive Fallback (`.mood` / `.moodbundle`)

Both formats are standard ZIP archives:

- **`.moodbundle`**: `bundle.json` lists `{ boards: [{ id, name, type, path }], media: { images: { [key]: "media/images/..." } } }`. Filter `type === "storyflow"` and read each board's `data.json`.
- **`.mood`**: single-board archive with `data.json` containing `frames[]`. Frame images resolve from inline `data:image/...` URIs or `globalImageCache[key]` paths inside the archive (`images/*`).

---

## Security Notes

- Always validate `event.origin` **and** `event.source` before trusting any `postMessage`.
- Only `https://` URLs (and `http://localhost` / `http://127.0.0.1` for local dev) are permitted for connectors and picker callbacks.
- Single-route COOP relaxation: `/picker.html` (and `/picker`) send `Cross-Origin-Opener-Policy: unsafe-none` and `X-Robots-Tag: noindex, nofollow`. The main Moodinfinite workspace keeps `same-origin-allow-popups`.

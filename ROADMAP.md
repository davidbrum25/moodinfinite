# Moodinfinite roadmap

This is a quality roadmap for the boards and tools the app already has. It does not add a board type. The order is what to do first, what to do next, and what to leave for later.

Compared products, from their public pages in October 2026:

- **Milanote** (infinite moodboard): [milanote.com/product/moodboarding](https://milanote.com/product/moodboarding) and the [moodboard guide](https://milanote.com/guide/create-better-moodboards). Drag in images, notes, video, and files. A built-in photo library, starter templates, and a web clipper. Boards are free-form rather than a fixed grid.
- **PromptHero** (AI prompts): [prompthero.com](https://prompthero.com/). A public gallery you search by model (Midjourney, Flux, Stable Diffusion, Sora, and others). Each hit is the prompt text beside the image or video it produced.
- **Boords** (storyboards): [storyboard views](https://boords.com/docs/storyboard-views), [concepts](https://boords.com/docs/concepts), and [animatics](https://boords.com/docs/animatics). Frames carry an image plus dialogue, action, and timing. Edit, grid, and script views. Draw on a frame. Play the frames as a timed animatic.
- **Coolors** (palettes): [generate a palette](https://coolors-help.zendesk.com/hc/en-us/articles/360010581980-Generate-a-palette). Spacebar generates, a lock keeps a column, columns can be reordered or added, and a click copies the hex with a visible copied confirmation. Colors can also be pulled from a photo.
- **Todoist** (lists and tasks): [task view](https://www.todoist.com/help/articles/use-the-task-view-to-manage-tasks-in-todoist-eDeRDO0C). A task has a description, date, priority, subtasks, comments, and a file. Search covers project, label, and date. Google Keep is the closer card-and-checklist cousin, which Moodlist already follows.

Moodgantt is the timeline cousin of that task list. Asana-style dependency lines were not opened as a separate page for this pass. The gaps below come from the running board.

## Boards this roadmap covers

| Board in the tab bar | What it is today |
| --- | --- |
| Moodinfinite | Infinite canvas. Tools: select, image, video, text, comment, link, text list, draw, arrow, box, circle, measure, counter, grid, eyedropper, connectors. |
| Moodprompt | Prompt cards with a platform, image or video, two reference slots, tags, and variables. |
| Moodtone | Color Seeker palettes: shades, tones, and harmonies, lock, and copy. |
| Moodflow | Horizontal story frames with a picture, title, action, duration, camera, status, and a minimap. |
| Moodgantt | Groups, dated task bars, progress, status, assignees, and a today line. |
| Moodlist | Color checklist cards, pin, search, images, and drag-to-reorder. |

## What is missing

**Moodinfinite canvas.** Milanote starts you from a template or a photo library. This canvas holds images, text, comments, links, drawings, shapes, and connectors, and it saves locally. An empty board names the first tools. The corner shows zoom and a minimap of where the view sits. A selected image takes a caption. While you drag, the board says whether snap is on, including the Shift override. Connectors stay beside the shapes they join. Still missing: a frame tool and a built-in photo library. An empty board can start from a moodboard, a flowchart, or an image grid.

**Moodprompt.** PromptHero is a public search across models, with the picture next to the words. Moodprompt is a private working set: platform, media type, references, tags, variables, and a copy control that says Copied. An empty tab explains how to add the first card. Previous puts the last text of a card back in one step. There is no side-by-side of the text and a generated result beyond the two reference slots.

**Moodtone.** Coolors and Moodtone both generate with the spacebar and lock a color. A swatch says Copied when you click it. Add swatch grows the row, Remove drops one, and dragging a swatch reorders the row. From canvas image builds the row from a picture on a Moodinfinite board. Send to canvas drops those swatches onto the board as boxes. Space still rebuilds a harmony from the base color.

**Moodflow.** Moodflow has the frame, the notes, the duration slider, camera choices, status, reorder, paste, a minimap, an empty-story prompt, Play, drawing on the frame, and a script column. Script edits every frame's action and dialogue, then Board returns to the horizontal frames.

**Moodgantt.** The timeline can hold groups, tasks, dates, progress, status, workers, and zoom. An empty plan asks for the first group. A task can depend on another. Dragging the first task, or dragging its start edge, pushes the dependent bar by the same number of days, and a line joins them.

**Moodlist.** Todoist adds priorities, subtasks, and reminders. Moodlist has the Keep-style card, color, pin, search, images, an empty state ("No cards yet"), and a due date on each row. Search matches that date. Indent tucks a row one level under the row above it. The first row stays flush.

## Now

These six are the finish line for this pass. Each one is in the running app.

1. **Canvas zoom readout** (Moodinfinite canvas, view). A control in the corner shows the zoom percent. Clicking it returns to 100% and keeps the same point in the center of the view.
2. **Canvas empty guidance** (Moodinfinite canvas). With no items, the board says it is empty and names Text (`T`), Image (`I`), Box (`B`), and middle-click pan. The note leaves when the first item exists, and it does not block the canvas.
3. **Prompt empty state** (Moodprompt). An empty prompt board says "No prompts yet" and **Add a prompt** creates the first card. A provider or tag filter that hits nothing says "No prompts match".
4. **Story empty state** (Moodflow). A story with no frames says "No frames yet" and **Add a frame** creates the first frame.
5. **Plan empty state** (Moodgantt). A plan with no groups says "No groups yet" and **Add a group** creates the first group.
6. **Swatch copy confirmation** (Moodtone). Clicking a palette swatch marks that swatch with the word Copied.
7. **Canvas minimap** (Moodinfinite canvas, view). When the board is larger than the window, the corner map shows the items and a frame for the current view. Panning moves that frame.
8. **Snap state while dragging** (Moodinfinite canvas, select). While a selection moves, the board says Snap on or Snap off. Holding Shift flips the saved snap setting and the label says so.
9. **Image caption** (Moodinfinite canvas, image). Select an image and type in Caption. The words sit on the image, stay after reload, and undo returns the previous text.
10. **Prompt copy stays on the card** (Moodprompt). The copy control on the card shows Copied.
11. **Animatic playback** (Moodflow). Play walks the frames in order and holds each one for its duration. Stop ends it.
12. **Palette length and order** (Moodtone). Add swatch appends a color, Remove takes one away while at least two remain, and dropping a swatch on another reorders the row. Space still rebuilds the harmony.
13. **Due date on a card item** (Moodlist). Each checklist row has a date. The existing search matches that date.
14. **Task dependency** (Moodgantt). A task can depend on another. Dragging the predecessor, or dragging its start edge, pushes the dependent task by the same number of days, and a line joins the two bars.
15. **Starter templates** (Moodinfinite canvas). An empty board offers Moodboard, Flowchart, and Image grid. Each one places that layout on the canvas.
16. **Draw on a story frame** (Moodflow). Draw on the frame stores a stroke and paints it on the frame.
17. **Script view** (Moodflow). Script lists every frame's action and dialogue in one column. Edits show on the frames after returning to the board.
18. **Colors from an image** (Moodtone). From canvas image builds the palette from a picture on a Moodinfinite board, not only from the base hex.
19. **Send a palette to the canvas** (Moodtone and Moodinfinite canvas). Send to canvas drops the current swatches onto the board as filled boxes. Photo search and the web clipper still need services this app does not have.
20. **Subtasks** (Moodlist). Indent on a row tucks that row under the one above it. The first row stays flush. Outdent brings it back. Search still matches the row.
21. **Prompt versions** (Moodprompt). Leaving a changed prompt keeps the text it had before. Previous puts that text back in one step.

## Next

The next list is clear. What shipped from Later (starter templates, drawing on a frame, the script column, colors from an image, send to canvas, Moodlist subtasks, and prompt versions) is listed above. Shared boards stay below.

## Later

Larger work. Still no new board type.

1. **Photo search on the image tool** (Moodinfinite canvas, image). Needs a stock-library service this app does not have.
2. **Web clipper for the link tool** (Moodinfinite canvas, link). Needs a browser extension this app does not have.
3. **Shared boards.** Realtime editing is out of scope until the single-player finish above is in place. Local save, Drive sync, and plain-text project folders stay the way work moves between machines.

## Shipped — Canvas Studio Suite

The following studio-grade capabilities are now implemented inside the existing Moodinfinite canvas and presentation workflow (without changing the core local-first architecture):

- **Core Canvas ergonomics:** repeat `(dx, dy)` offset on duplicate (`Ctrl+D`), edge auto-pan during drag/select/connect/draw/transform/crop, smart balanced multi-image drop grid (with empty-board auto-fit), and local in-browser background removal (`./data/u2netp-q8.bin` WebGPU runner with deterministic OKLab CPU flood-fill fallback).
- **Font Studio:** vibe-searchable catalog of 72 curated families with lazy loading, local `.woff2`/`.ttf`/`.otf` import persisted in IndexedDB, and automatic contrast ink picking for newly created text and comments.
- **Image Compositing & Procedural Surface Engine:** 16 per-item blend modes (`globalCompositeOperation` + SVG `mix-blend-mode`), non-destructive Image FX (exposure, contrast, highlights, shadows, temperature, tint, saturation, B&W, vignette, grain, blur), 12 built-in 3D LUTs + `.cube` import, 10 duotone presets, OKLab Match Color, 8 shape clipping masks with SVG `<clipPath>` export, and 11 cached procedural shader fills for frames, boxes, and circles.
- **Plain-Text Diffable Project Folder Sync:** File System Access API read/write export of `moodinfinite.project.json`, `tokens.json`, `moodprompts.json`, `boards/*.json`, `boards/*.items.jsonl`, and `assets/*` for Git-friendly versioning and external tooling.
- **Auto-Layout Frames, Reactive Tokens & Interactive Decks:** Auto-Layout (`horizontal`, `vertical`, `wrap`, gap, padding, alignment, hug, arrow-key child reorder), Moodtone reactive Design Tokens synced automatically to bound items (`color`, `bgColor`, shader stops), Presentation Mode Morph transitions (respecting `prefers-reduced-motion`), Back/Forward history navigation, and clickable Frame Links.

## MCP & Agent Integration (Exploration Roadmap)

Following an architectural review of `anomalyco/bleed` (specifically its MCP bridge, server gateway, WebSocket relay, CLI `stdio` adapter, desktop loopback MCP, and agent lint/session model), Moodinfinite can evolve its current lightweight `modules/webmcp.js` integration into a full, local-first agent architecture.

### Architectural takeaway

Unlike server-backed CRDT design suites, Moodinfinite keeps user boards local-first in IndexedDB and plain-text folders (with optional Google Drive sync). Reusing a single typed RPC core in the browser lets multiple transports share the exact same verbs, schemas, undo grouping, and safety guardrails without duplicating board logic.

### Shared foundation: `modules/agent-rpc.js`

Before adding new transports, extract a transport-agnostic command layer:

- **Protocol:** JSON-RPC 2.0 handlers with explicit JSON Schema input/output descriptors.
- **Read tools:** list boards/groups, inspect frame tree, query items/bounds/styles, read Moodtone palettes/tokens, read Moodprompts/Moodflow/Moodgantt summaries, and render a PNG snapshot of the canvas or a specific frame for visual verification.
- **Write tools:** create/update/move/group/delete items, apply FX/masks/shaders/Auto-Layout, bind Moodtone tokens, set Frame Links, and batch multiple mutations inside a single atomic Undo transaction (`saveStateForUndo()`).
- **Guardrails & lint:** capability policy (read-only vs. write vs. destructive), explicit opt-in confirmation for bulk deletes/exports, and post-mutation lint warnings (overlapping frames, clipped text, low-contrast ink, missing frame links, or orphan connectors).

### Possible integration paths

| Path | Transport | Best fit | Trade-offs |
| --- | --- | --- | --- |
| **Path A — Remote HTTP/WS Gateway** | Cloudflare Worker + Durable Objects exposing Streamable HTTP MCP endpoint bridged via WebSocket to the live tab on `moodinfinite.pages.dev` | Zero-install connection for external MCP clients (Claude, Cursor, Codex, Gemini CLI) | Requires Worker/DO deployment, short-lived pairing tokens, and rate limiting; tab stays source of truth |
| **Path B — Local CLI / `stdio` Bridge + Folder Mode** | Lightweight Node/`npx` `stdio` MCP server pairing with the browser tab (loopback WS or optional E2EE relay) **or** operating directly on the Plain-Text Project Folder (`moodinfinite.project.json`, `boards/*.items.jsonl`, `tokens.json`) | Power users, Git-native workflows, offline headless automation | Requires local CLI invocation; folder mode can run even when no browser tab is open |
| **Path C — WebMCP Upgrade + Agent Docs** | Expand `modules/webmcp.js` (`navigator.modelContext`) to expose the complete `agent-rpc.js` surface, optionally paired with `/llms.txt` and `SKILL.md` | Browser-native AI agents running directly inside the user's open session | Zero backend cost and simplest security model, though limited to WebMCP-capable hosts |

### Recommended sequence for future exploration

1. Extract `modules/agent-rpc.js` with read-only inspection + PNG snapshot + atomic undo-batched write verbs + layout lint checks.
2. Upgrade `modules/webmcp.js` (Path C) to wrap `agent-rpc.js` with zero infrastructure cost.
3. Prototype a local `stdio` MCP CLI reading/writing the new Plain-Text Project Folder format (Path B headless mode).
4. Evaluate Path A (Cloudflare Worker + Durable Objects Streamable HTTP/WS gateway) if remote multi-client live-tab MCP control becomes a priority.


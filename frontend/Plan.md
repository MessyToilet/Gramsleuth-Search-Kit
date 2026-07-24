# Gramsleuth Social Network Analyzer Frontend Plan

## 1. Goal

Build a local-first TypeScript web application that uses Graphology as the in-memory graph model and Sigma.js as the WebGL renderer. The application starts with an operator-chosen root user, progressively builds relationship neighborhoods, optionally displays the complete current Instagram network through Show all, provides an Obsidian-like force-directed layout, applies server-side set queries as alternate views, and supports graph import and export workflows.

This plan is based on `HANDOFF.md`, `GRAMSLEUTH_PROJECT_BRIEF.md`, and the current HTTP implementation. The backend, database service, and version 1 snapshot importer are available.

### Implementation status — July 22, 2026

The first usable Version 1 slice is implemented. It includes the Vite/React shell, a Build-first root chooser that clears the current display, complete graph caching through `GET /api/v1/graph/all`, Show all with progressive completion percentage, one-at-a-time connection-first rendering on an unbounded coordinate plane, incremental Graphology reconciliation that preserves existing coordinates, a hybrid motion-monitored layout with exact unconnected-pair repulsion for small views and a Barnes-Hut ForceAtlas2 worker for large views, view-specific reflow with per-mode position caching, antialiased thickness-aware WebGL edge level of detail, left-drag stage panning, middle-button node movement, disabled double-click zoom, click selection with Shift+click reciprocal-group union and Ctrl+click intersection, scroll and keyboard `+`/`-` zoom, Escape deselection, Ctrl+A Subject selection, Backspace Fit, adjustable line thickness, a Tab-toggleable user inspector with a single identity box and bottom-anchored observation data, a header relationship-layer toolbar with direction-safe Followers/Following expansion, reciprocal-only Mutual filtering, all-node fallback scope without generated-node Subject promotion, orphan pruning, and yellow explicit active-layer subjects, distinctly colored maximal reciprocal Connected Selections with configurable minimum strength and overlapping membership, Regular/Only/None renderer modes, a horizontally centered Space-activated username/ID/name and set search with left-aligned input, arrow-key result navigation and refresh-cleared immediately executable recent-user shortcuts, grouped primary data actions beside the Gramsleuth title, a grid-free graph background, 0–300 dispersion and 0–200 attraction, a centered color-keyed footer relationship legend and shortcut tips, complete and pruned set-result views, graph-view undo with `Ctrl+Z`/`Cmd+Z`, confirmed snapshot import, displayed-graph SQLite export, PNG export, and visual controls.

The current refinement places the wider centered search between Show all and
the Pause/Re-run/Reset actions, applies one adjustable zoom-aware username
threshold without label-density omissions, supports undoable selection and
reciprocal-color changes, adds default-1 recursive Build depth, makes Mutual
exclusive with the one-way relationship layers, and turns Clean into a nested
analysis scope that survives empty-canvas clicks. Selected users expose their
reciprocal-group color toggles and complete-list text exports.

The remaining plan items include nested/mixed AST queries, relationship counts, non-mutating snapshot preflight, canonical server-side SQL export, live large-graph profiling, browser QA, and end-to-end tests.

## 2. Non-negotiable project rules

The frontend must preserve these backend invariants:

- An Instagram ID is always a digit-only **string**. It must never be converted to a JavaScript `number`.
- A directed edge `A -> B` means that A follows B.
- Incoming and outgoing relationships are two views of the same edge, not duplicate edges.
- Current and historical queries have different meanings. Historical membership uses the backend's half-open interval rules.
- Large graph set operations belong in SQL. The browser must not fetch the whole database and calculate large unions, intersections, or differences locally.
- The client caches every stored user and active edge for totals and Show all,
  but the default rendered graph is empty until the operator chooses a Build
  root. A set operation may replace the current view, and Show all renders the
  complete current graph.
- SQLite or PostgreSQL is the deployment's single source of truth. Frontend state is disposable display state.
- Snapshot imports must continue to use the backend validator and transactional importer. Client-side checks improve feedback but are never authoritative.

## 3. Product decisions for version 1

### 3.1 Frontend stack

- Vite and strict TypeScript.
- React for the application shell, panels, command palette, and controls.
- Sigma.js directly, rather than hiding it behind a large React wrapper, so camera, pointer, reducer, and image-export behavior remain explicit.
- A directed, non-multi Graphology graph with self-loops disabled.
- A small custom animation-frame force controller for progressive interactive views, using connected-edge attraction, repulsion only between unconnected pairs, damping, and no center gravity.
- `graphology-layout-forceatlas2` in a worker, with Barnes-Hut optimization, as the large-view fallback.
- `@sigma/export-image` when its installed release is compatible with the selected Sigma release. Pin compatible versions in the lockfile and prove image export in the initial compatibility spike.
- TanStack Query for API requests, pagination, cancellation, and cache invalidation.
- A small application store, preferably Zustand or an equivalent narrowly scoped store, for selection, graph-view settings, and command-palette state. The Graphology instance itself remains outside React state.
- Vitest, React Testing Library, Mock Service Worker, and Playwright for unit, component, API-contract, and browser tests.

Do not install the entire aggregated Graphology standard library. Import only the graph, layout, and utility packages actually used so the bundle remains small.

### 3.2 Deployment shape

Use a same-origin deployment:

```text
Browser
  |-- /                 frontend static files
  |-- /api/v1/*         reverse-proxied backend API
  `-- /health/*         reverse-proxied backend health routes
```

During development, configure the Vite proxy to forward `/api` and `/health` to `http://127.0.0.1:3000`. This avoids adding permissive CORS behavior to the backend. In production, serve both behind one authenticated HTTPS reverse proxy.

Never compile a bearer API key into the frontend bundle. If direct browser authentication is temporarily needed for local development, keep the key in memory or session storage only. Prefer authentication at the same-origin proxy boundary for a deployed application.

## 4. Primary user experience

### 4.1 Screen layout

```text
+--------------------------------------------------------------------------------+
| Gramsleuth | Show all | Build | Import | Export | Save | Search | Layers |
+---------------------------------------------------------------+----------------+
|                                                               | Selected user  |
|                                                               | Username       |
|                    Sigma graph canvas                         | Name           |
|                                                               | Instagram ID   |
|                                                               |                |
|                                                               | v Followers    |
|                                                               | v Following    |
|                                                               |                |
|                                                               | panel actions  |
|                                                               |                |
|                                                               |                |
|                                      nodes / edges             |                |
+---------------------------------------------------------------+----------------+
| • Subject · • Result · • Connected Selection · → Follows · keyboard shortcuts |
+--------------------------------------------------------------------------------+
```

Desktop uses a persistent right-side inspector. On a narrow screen the inspector becomes a dismissible bottom sheet. The canvas must always retain enough width to be useful.

### 4.2 First-run and empty state

When the graph is empty:

- While the initial request is running, explain that the network is being prepared.
- After readiness, present **Build** as the primary action and **Show all** as
  the complete-network alternative.
- If the database is genuinely empty, offer `Import snapshot`.
- Check `/health/ready` and show a plain-language backend connection problem if it is unavailable.
- Cache the whole current graph after readiness succeeds without drawing it.

### 4.3 Standard navigation flow

1. Readiness succeeds, the complete graph is cached, and an empty Build state appears.
2. The user chooses **Build** and selects a root by username, permanent ID, or name in the centered palette.
3. The client retrieves every Followers and Following page, then builds the root and its direct connections progressively.
4. Clicking a node selects and centers it, updates the inspector, and makes its persistent direction-expansion toggles available.
5. Space opens general search; plain search selects or starts from a user, while a set equation is validated and resolved before execution.
6. A complete set result replaces the view; **Show all** progressively renders the complete cached graph and reports its completion percentage.
7. The user can select nodes, expand or collapse directions, pan and zoom, adjust the layout, undo view changes, or export the visible graph.

## 5. Graph data model

Create a directed Graphology instance:

```ts
type InstagramId = string;

interface GraphNodeAttributes {
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  username: string | null;
  name: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
  role: 'subject' | 'result' | 'neighbor';
  fixed: boolean;
  highlighted: boolean;
}

interface GraphEdgeAttributes {
  followerId: InstagramId;
  followedId: InstagramId;
  firstSeenAt?: number;
  lastSeenAt?: number;
  historicalAt?: number;
  color: string;
  size: number;
}
```

Rules:

- Use the permanent Instagram ID as the Graphology node key.
- Use a deterministic edge key such as `follow:<followerId>:<followedId>`.
- Merge nodes and edges idempotently so overlapping query results cannot create duplicates.
- Set `label` to `@username`, then `name`, then the permanent ID as fallbacks.
- Keep API profile data on node attributes for fast inspector updates, but re-fetch on selection if the cached record may be stale.
- Use a directed-arrow Sigma edge program. Arrowheads, color, and the inspector legend must make direction understandable without relying on edge order.
- Selected-node highlighting should distinguish outgoing edges from incoming edges and dim unrelated nodes and edges through Sigma reducers rather than mutating the canonical data.
- Seed new node coordinates near their connected visible subject. Use a deterministic hash of the ID to add jitter, which prevents all new nodes from starting at the same coordinates and makes repeated loads visually stable.

## 6. Existing backend API usage and required additions

### 6.1 Reuse the current routes

| Existing route | Frontend use |
|---|---|
| `GET /health/ready` | Initial connection/readiness indicator |
| `GET /api/v1/graph/all` | Cached complete graph for totals and the optional Show all view |
| `GET /api/v1/users/:id` | Permanent-ID lookup and inspector refresh |
| `GET /api/v1/users/by-username/:username` | Exact username resolution |
| `GET /api/v1/users?namePrefix=...` | Initial name autocomplete |
| `GET /api/v1/users/:id/following` | Paginated outgoing source consumed to completion by the client |
| `GET /api/v1/users/:id/followers` | Paginated incoming source consumed to completion by the client |
| `GET /api/v1/relationships/history` | Optional directed-edge history in the inspector |
| `POST /api/v1/graph/combine` | Simple server-side union, intersection, and difference |
| `POST /api/v1/snapshots` | Confirmed snapshot import |

Each relationship, search, and set-result request must respect the backend maximum of 200 records. When a user opens or toggles Followers/Following, or executes a set equation, the frontend must continue through all pages until `hasMore` is false and must not impose a total-result cap.

### 6.2 Add a graph-view response contract

The current relationship and combine routes return pages of users, not a complete renderable subgraph. Add a provider-neutral graph query method and HTTP route that return canonical users plus the directed evidence edges needed to explain the result:

```http
POST /api/v1/graph/query
Content-Type: application/json
```

```ts
interface GraphQueryRequest {
  expression: GraphExpressionAst;
  at?: number;
  limit?: number;
  offset?: number;
}

interface GraphViewResponse {
  nodes: User[];
  edges: Array<{
    followerId: string;
    followedId: string;
    firstSeenAt?: number;
    lastSeenAt?: number;
  }>;
  subjectIds: string[];
  resultNodeIds: string[];
  page: {
    limit: number;
    offset: number;
    hasMore: boolean;
  };
  evaluatedAt: number | null;
}
```

The backend must compile the validated AST into parameterized provider-specific SQL. It must not accept raw SQL or interpolate usernames, IDs, or operators into SQL strings. The current maximum of 20 unique subjects remains in force.

Evidence-edge rule: include only relationships that connect an atomic operand's subject to a user that survived the final set expression, plus any subject-to-subject edge present in the result. This keeps the result explainable without returning every edge touched by intermediate calculations.

### 6.3 Add unified autocomplete

Add:

```http
GET /api/v1/users/search?q=<text>&limit=<1..20>
```

Resolution order should be digit-only exact ID, exact username, username prefix, then name prefix. Return a small ranked list and never a full scan. Add provider-specific indexes or FTS only after query-plan profiling shows it is necessary.

The first frontend slice can combine the existing exact username, ID, and name-prefix routes. Replace that adapter with the unified endpoint before declaring the command palette complete.

### 6.4 Add relationship counts

Add an index-backed, page-bounded route for the inspector; the client consumes
all pages after an explicit Followers or Following action:

```http
GET /api/v1/users/:id/relationship-counts?at=<optional timestamp>
```

Return `{followers, following}`. Until this exists, label lists without claiming a total, for example `Followers (50 loaded)`.

### 6.5 Add non-mutating snapshot validation

Add:

```http
POST /api/v1/snapshots/validate
```

It should run the same schema normalization, hash calculation, duplicate handling, and watermark/import-ID conflict checks as the real import, but perform no writes. Return normalized subject details, list counts, `snapshotAt`, `importId`, payload hash, and whether the import would be new, a replay, or a conflict. Keep `POST /api/v1/snapshots` as the only mutation.

Avoid implementing validation rules twice. Extract the existing importer preflight so validation and import call the same code.

### 6.6 Add canonical SQL export

Add:

```http
POST /api/v1/graph/export/sql
```

The request contains the currently displayed node IDs, directed edge pairs, the active expression or expansion description, and optional historical timestamp. The backend must validate size limits and IDs, re-query canonical user and edge data, and return a downloadable `text/sql` response.

Version 1 SQL export should be explicitly SQLite-compatible and standalone. It should create namespaced tables such as:

- `gramsleuth_export_metadata`
- `gramsleuth_export_users`
- `gramsleuth_export_edges`

This is safer and more truthful than pretending that a displayed current subgraph contains complete `follow_periods` history. Include schema version, export timestamp, source provider, active query, historical timestamp if used, node count, and edge count. Use a transaction, correctly escape text and nulls, and preserve Instagram IDs as `TEXT`. Add PostgreSQL export as a later format option if users need it.

## 7. Set-equation command palette

### 7.1 Keyboard behavior

- Space opens the palette only when focus is on the graph/stage or ordinary application chrome.
- Space must retain normal typing and button activation behavior inside inputs, text areas, selects, editable content, dialogs, and the palette itself.
- `Escape` closes the palette and returns focus to the graph.
- Up/Down moves through suggestions.
- Tab toggles the inspector outside editable controls and dialogs.
- Enter executes a valid expression.
- A clickable search button provides the same feature for discoverability and touch users.
- Opening the palette must prevent the page from scrolling.

### 7.2 Version 1 grammar

```text
expression   := union_difference
union_difference := intersection (("|" | "union" | "-" | "except") intersection)*
intersection := primary (("&" | "intersect") primary)*
primary      := relationship | "(" expression ")"
relationship := direction "(" user_reference ")"
direction    := "following" | "outgoing" | "followers" | "incoming"
user_reference := "@" username | digit_only_instagram_id
```

Aliases:

- `following` and `outgoing` mean users the subject follows.
- `followers` and `incoming` mean users who follow the subject.
- `|` means union.
- `&` means intersection.
- `-` means ordered set difference.

Examples:

```text
following(@alice)
following(@alice) & following(@bob)
followers(@alice) | followers(@bob)
(following(@alice) & following(@bob)) - followers(@carol)
outgoing(12345678901234567890) except incoming(@carol)
```

The parser runs in the browser for immediate syntax feedback and produces an AST. The backend independently validates the AST before executing it. Do not send the original text as something the backend tries to interpret as SQL.

### 7.3 Validation limits

- Maximum input length: 2,048 characters.
- Maximum 20 unique subjects, matching the existing backend rule.
- Maximum AST depth: 8.
- Maximum 256 tokens.
- Intersection and difference must have at least two operands after normalization.
- User references must resolve unambiguously before execution.
- Surface parser errors inline with the offending token and an example correction.
- Keep result pagination at a maximum of 200 per request and automatically retrieve all pages for the submitted equation.

### 7.4 Simple-search mode

Plain text without operators should act as user search rather than a syntax error. Selecting a result locates that user in the current complete graph; if a set result excluded the user, selection restores the complete graph first.

## 8. Graph interaction specification

### 8.1 Node selection and progressive construction

- Primary click on a node selects it and opens or updates the inspector.
- Primary-button drag pans the camera. Middle-button drag moves a node and
  resumes an interrupted active layout from its new coordinates on release.
- Build each view one node at a time at a short visible interval.
- Start from the selected user when present; otherwise choose the alphabetically
  first username, name, or ID.
- Traverse connected neighbors breadth-first before beginning the next
  unrelated component.
- Add a directed edge as soon as both of its endpoint nodes are visible.

### 8.2 Auto-dispersion and Obsidian-like motion

Use two layout tiers behind one `LayoutController` interface:

1. **Interactive force tier** for graphs below a profiled complexity threshold. Use the custom animation-frame controller with inverse-square repulsion only between pairs without a displayed edge, one-way spring attraction on connected pairs, damping, bounded per-frame movement, and no center gravity so connected nodes cluster while unrelated components spread. Cache indexed topology between mutations and reuse packed typed arrays for positions, velocity, force, edge indexes, and connected-pair flags.
2. **Large graph tier** above 180 visible nodes. Use ForceAtlas2 in a controlled worker with Barnes-Hut optimization. Its recursive spatial grouping approximates distant forces without comparing every node pair on the rendering thread. Relax Barnes-Hut theta from 0.5 toward 1 as graph size grows and disable collision-size adjustment above 2,500 nodes. Map the attraction control to edge weight so connected pairs retain a net pull while the worker approximates scalable repulsion. Preserve both directed reciprocal records for filtering and export, but display one mutual line and use one weighted physics spring whenever both directions are visible. Keep one layout controller after the tier transition, refreshing compact topology matrices every 120 progressive nodes and once for the final partial batch. Run 1–8 iterations per published worker result with an 8–66 ms size-aware yield, reuse packed sync buffers, and adapt worker-to-renderer position copies from 80–400 ms according to graph size and movement, with an immediate final sync.

Regular, No Interconnections, Only Interconnections, and Clean resolve their own
visible layout topology. Switching modes cancels the obsolete controller,
restores a bounded per-mode position cache when available, and otherwise runs a
fresh layout without rebuilding the loaded Graphology records.

Layout lifecycle:

- Initialize positions before starting either algorithm; never start every node at `(0, 0)`.
- Start while nodes and edges are progressively added; reheat after graph replacement, dispersion changes, or attraction changes.
- Stop automatically after convergence or a maximum settle window so the application does not continuously consume CPU.
- Provide a visible `Layout running/settled` indicator, current-view render percentage, and a pause/resume control.
- Honor `prefers-reduced-motion` by using a short non-animated settle or a deterministic static layout.
- Dispose supervisors/workers and event listeners on graph replacement and component unmount.

Dispersion maps to unconnected-pair repulsion in the interactive tier and to
ForceAtlas2's `scalingRatio` in the large tier. Attraction maps to edge spring
strength in the interactive tier and edge weight in the worker tier. Give
Dispersion a 0–300 range and Attraction a 0–200 range; Attraction defaults to
100. Keep gravity in a tested preset.

### 8.3 Camera controls

- Mouse wheel or trackpad scroll zooms around the pointer with bounded minimum and maximum ratios.
- `+` and `-` keys call animated camera zoom and unzoom outside editable fields.
- Double-click and double-tap do not zoom.
- Backspace animates to a camera state that contains the displayed graph.
- Escape, while the command palette is closed, clears the current selection.
- Ctrl+A selects every displayed Subject outside editable controls.
- Disable automatic extent fitting during ordinary layout updates. The initial
  footprint and repulsion maintain roughly stable density as the node count
  grows, leaving the surrounding plane available for panning.
- Primary-button drag on empty canvas pans.
- Primary-button drag beginning over a node also pans; only a click selects it.
- Middle-button drag beginning over a node moves that node rather than the camera.
- Leave right-click behavior to the browser. Ctrl+left-click on a node performs
  reciprocal-group intersection.
- Support one-finger stage pan and pinch zoom on touch screens where Sigma's touch captor permits it.

### 8.4 Visual language

- Subject nodes: strongest accent and slightly larger.
- Set-result nodes: secondary accent.
- Ordinary neighbors: neutral.
- Selected node: high-contrast outline or halo.
- Outgoing selected edges: one color; incoming selected edges: a second color.
- Arrowheads always show follower-to-followed direction.
- Labels render for selected, hovered, subject, and sufficiently large nodes; do not label every dense node.
- Show a centered footer key with matching colored dots for Subject, Result, and
  Connected Selection, plus `→ Follows` and concise keyboard tips including
  middle-drag node movement, Shift+click reciprocal-group union, and Ctrl+click reciprocal-group intersection.
- Node base size may derive gently from visible degree, for example `base + sqrt(degree)`, but the user's node-size slider applies a global multiplier. Clamp final sizes to readable minimum and maximum values.

## 9. User inspector

Clicking any node opens or updates the inspector with:

- Username, displayed as `@username`, or `Unknown` if null.
- Name, or `Unknown` if null.
- Permanent Instagram ID with a copy button.
- First seen, last seen, and last profile update timestamps anchored at the panel bottom.
- Follower and following counts when the count endpoint is available.

Followers and Following are independent accessible accordion sections, not native select elements. Each accordion:

- Loads every page when opened.
- Shows username/name and ID fallback.
- Reports the total after `hasMore` becomes false; no manual load-more cap remains.
- Allows clicking a related user to select it; if it is not in the graph, merge it and its connecting edge first.
- Offers `Add all users to graph` after the complete list is available.
- Preserves scroll and page state when switching between selected nodes where practical.
- Shows a clear current/historical timestamp label.

Optional edge selection can later add relationship-period history using the existing history route. It is not required for the first usable graph slice.

When no user is selected, the inspector shows an inline Layout control, adjacent
Regular/No/Only interconnection buttons, and a numeric Interconnection Strength
input with a default of 3.

## 10. Top bar and graph settings

### 10.1 Import snapshot

Version 1 accepts one local `.json` snapshot file:

1. Select or drag a file into the import dialog.
2. Reject an obviously wrong extension or file larger than the configured API limit before parsing.
3. Parse locally to show subject, `schemaVersion`, `importId`, `snapshotAt`, follower count, and following count.
4. Send it to the non-mutating validation endpoint.
5. Display whether it is a new import, exact replay, stale/conflicting snapshot, or invalid input.
6. Require explicit confirmation before calling `POST /api/v1/snapshots`.
7. On success, invalidate relevant user/relationship queries and offer to load or refresh the imported subject's graph.

Show backend `requestId` values on errors so server logs can be correlated. Never log or persist snapshot contents in browser analytics or local storage.

Structure the dialog around a `SnapshotSource` interface. The only source in version 1 is `LocalFileSnapshotSource`; a later scraper inbox or snapshot manifest can implement the same interface without rewriting preview and confirmation UI.

### 10.2 Export current graph as SQL

- Export exactly the displayed Graphology node and edge set, not hidden database relationships.
- Disable export when the graph is empty.
- Show node and edge counts in the confirmation dialog.
- Request canonical SQL from the backend export route.
- Download as `gramsleuth-graph-<UTC timestamp>.sql`.
- Include active expression, historical timestamp, and truncation state in export metadata.
- Export only after the active complete-graph or set-result request has finished; never silently export an incomplete page sequence.

### 10.3 Save current graph as an image

- Export the current Sigma camera view as PNG with the current node/edge styling and a solid background.
- Default to the current viewport dimensions and offer 1x and 2x resolution.
- Exclude application chrome and the inspector; include the graph legend only if the user selects `Include legend`.
- Use the current camera state by default and offer `Fit entire graph` as an option.
- Download as `gramsleuth-graph-<UTC timestamp>.png`.
- Ensure temporary renderers/canvases are destroyed after export.

### 10.4 Layout controls

Place compact controls under Layout in the no-selection inspector. The header
contains primary data actions, the centered search action, and the relationship-layer toolbar:

- Dispersion strength: 0–300, default 52.
- Attraction strength: 0–200, default 100; affects connected pairs only.
- Node size: 50%-300%, default 100%.
- Line thickness: 25%-400%, default 100%.
- Username Tolerance: 0-30, default 8; lower values retain zoomed-out labels.
- Pause/resume layout.
- Re-run layout.
- Reset layout and camera.
- Reset all visual settings.

Persist only non-sensitive visual preferences in local storage. Do not persist graph data, snapshots, or credentials by default.

## 11. Frontend architecture

### 11.1 Proposed directory structure

```text
frontend/
  package.json
  tsconfig.json
  vite.config.ts
  index.html
  src/
    app/
      App.tsx
      router.tsx
      store.ts
    api/
      client.ts
      errors.ts
      users.ts
      relationships.ts
      graph.ts
      snapshots.ts
      exports.ts
      types.ts
    graph/
      createGraph.ts
      GraphController.ts
      LayoutController.ts
      InteractiveForceLayout.ts
      ForceAtlasLayout.ts
      mergeGraphView.ts
      reducers.ts
      graphPointer.ts
      cameraControls.ts
      graphLimits.ts
    search/
      grammar.ts
      tokenizer.ts
      parser.ts
      resolveUsers.ts
      formatExpression.ts
    components/
      AppShell/
      GraphCanvas/
      CommandPalette/
      UserInspector/
      RelationshipList/
      TopBar/
      LayoutControls/
      SnapshotImportDialog/
      SqlExportDialog/
      ImageExportDialog/
      GraphLegend/
      StatusBar/
    hooks/
    styles/
    test/
      fixtures/
      handlers/
      setup.ts
  e2e/
```

### 11.2 Controller boundaries

- `api/*` owns HTTP serialization, bearer handling if enabled, response validation, abort signals, and conversion of error envelopes into user-facing errors.
- `GraphController` owns the Graphology graph and Sigma renderer lifecycle.
- `LayoutController` owns the active layout implementation and guarantees only one supervisor/worker is active.
- React components issue user intents but do not directly mutate Graphology.
- `mergeGraphView` is the one place that translates API nodes and edges into graph attributes, deduplicates them, seeds coordinates, and triggers a layout reheat without dropping records.
- Sigma node and edge reducers read selection/hover/filter state without replacing canonical graph attributes.
- The command parser is a pure module shared by palette tests and request building.

### 11.3 State groups

Keep these distinct:

- **Server state:** user profiles, relationship pages, graph-query pages, validation results.
- **Graph state:** nodes, edges, positions, semantic roles, fixed flags.
- **View state:** camera, selection, hover, layout status, node-size multiplier, dispersion.
- **UI state:** open dialog, command text, recent searches, resolved references,
  inspector accordion state, and interconnection display mode.

Avoid copying full Graphology data into React state. Store IDs and small descriptors in React, then query the controller for graph details.

## 12. Performance and safety limits

Initial targets, to be adjusted after profiling with real data:

- 60 frames per second while panning/zooming a 1,000-node, 5,000-edge settled graph on a typical development machine.
- No main-thread task longer than 100 ms during a normal graph load.
- Interactive force layout through 180 visible nodes; ForceAtlas2 worker beyond it, pending production-data tuning.
- Soft warning at 1,500 visible nodes or 7,500 edges.
- API pages capped at the backend maximum of 200.

Soft thresholds may trigger warnings or a more scalable layout, but they must
not silently omit users or active edges from Build expansions, set results, or
the complete Show all graph.

Additional protections:

- Abort stale search and graph requests.
- Debounce autocomplete, but execute exact ID lookups immediately.
- Batch Graphology attribute updates.
- Use `scheduleRefresh` rather than synchronous refreshes on every interaction.
- Hide most labels while the camera or layout is moving.
- Consider hiding edges on camera movement only after usability testing; directional context may be more important than a small frame-rate gain.
- Validate all API responses at the boundary so malformed numeric IDs cannot enter graph state.
- Display truncation and `hasMore` clearly in the status bar and exports.

## 13. Accessibility and usability

- Every top-bar icon also has a text label or accessible name and tooltip.
- Zoom, fit, import, export, and layout actions are keyboard reachable.
- The command palette traps focus while open and returns focus on close.
- The inspector and relationship accordions provide a DOM-based alternative to discovering node details on a canvas.
- Maintain visible focus indicators and WCAG AA contrast for text and meaningful graph colors.
- Do not rely on color alone for edge direction; use arrowheads and legend text.
- Respect reduced-motion settings.
- Announce import, query, layout, and export results through a polite live region.
- Show shortcuts in a Help dialog, including the exact conditions under which Space opens search.

## 14. Implementation phases

### Phase 0: Compatibility and project skeleton

Deliverables:

- Initialize the Vite React TypeScript application with strict checks, linting, formatting, unit tests, and Playwright.
- Select and pin mutually compatible Sigma, Graphology, layout, and export-image package versions.
- Configure the development proxy and typed environment variables.
- Add a small generated directed graph proving Sigma rendering, arrowheads, camera zoom, image export, Graphology mutation, and layout-worker cleanup.
- Record baseline bundle size and a simple frame-rate measurement.

Exit criteria:

- Development server starts alongside the existing backend.
- Type checking and test commands pass.
- A smoke page renders, moves, and exports a graph without console errors or leaked workers.

### Phase 1: Backend contracts needed by the UI

Deliverables:

- Add unified user autocomplete.
- Add relationship counts.
- Add non-mutating snapshot validation by reusing importer preflight logic.
- Define `GraphExpressionAst` and add the page-bounded graph-query endpoint.
- Add canonical standalone SQLite SQL export.
- Add service, SQLite, PostgreSQL, HTTP, validation, authorization, pagination, and error-envelope tests.
- Update root API documentation.

Exit criteria:

- Existing 14 backend tests still pass.
- New routes behave the same under SQLite and the provider-neutral contract.
- PostgreSQL SQL is covered structurally and remains pending live-service validation if no test database is available.
- IDs survive every new response and export as exact strings.

### Phase 2: Application shell and API client

Deliverables:

- Build responsive shell, top bar, canvas region, inspector, status bar, dialogs, and empty/error/loading states.
- Implement the typed API client and consistent request-ID error display.
- Add readiness polling with bounded retry behavior.
- Add query cancellation and cache invalidation rules.

Exit criteria:

- The UI presents useful offline/backend-unavailable feedback.
- No graph request fires automatically beyond readiness and the required
  complete-current-graph load.
- Same-origin development and production URL assumptions are documented.

### Phase 3: Graph rendering and interaction

Deliverables:

- Implement `GraphController`, Graphology schema, Sigma renderer, directed arrow program, reducers, legend, and merge logic.
- Add selected/hovered states and node-click inspector updates.
- Implement node selection, progressive graph construction, wheel zoom,
  keyboard `+`/`-`, Backspace Fit, and primary-stage pan.
- Add Show all restoration and automatic all-page relationship expansion.

Exit criteria:

- Directed relationships are visually correct.
- Click selects a node, left-drag pans the camera, and middle-drag moves a node.
- All renderer, captor, window, and graph listeners are disposed on teardown.

### Phase 4: Force layout and visual controls

Deliverables:

- Implement the interactive attraction/repulsion force controller. **Implemented.**
- Add the ForceAtlas2 worker fallback and threshold switch. **Implemented at 180 visible nodes.**
- Cache indexed exact-layout topology, reuse packed force buffers, and adapt
  packed worker position sync to graph size and motion. **Implemented.**
- Batch 1–8 ForceAtlas2 iterations per worker publication, add size-aware CPU
  yields and Barnes-Hut accuracy, and collapse reciprocal physics edges. **Implemented.**
- Refresh progressive large-graph topology matrices every 120 nodes while
  reusing the controller through final settlement. **Implemented.**
- Add convergence/settle lifecycle, reheat triggers, layout status, and pause/resume. **Implemented; reduced-motion handling remains.**
- Add dispersion, attraction, and node-size controls with reset behavior and preference persistence. **Implemented.**
- Profile real sample graphs and tune thresholds/presets.

Exit criteria:

- Nodes disperse continuously while a view is being built, avoiding pie-shaped
  crowding as newly revealed connections arrive.
- Neighboring nodes visibly respond when the topology changes in the interactive tier.
- Layout work stops after settling and does not consume CPU indefinitely.
- Settings update the current graph without destroying semantic node data or camera state.

### Phase 5: User inspector and relationship expansion

Deliverables:

- Render username, name, permanent ID, copy action, timestamps, and counts.
- Add lazy paginated Followers and Following accordions.
- Add related-user selection and `Add all users to graph` actions.
- Preserve edge direction and avoid duplicates when lists overlap.
- Add optional current/historical timestamp context.

Exit criteria:

- Clicking any visible node updates one consistent inspector.
- Opening one relationship list does not fetch the other.
- Pagination, null usernames/names, failures, empty lists, and `hasMore` all render correctly.

### Phase 6: Rofi-like search and set equations

Deliverables:

- Build the tokenizer, parser, formatter, autocomplete, user-reference resolver, syntax diagnostics, and AST serializer.
- Add Space/Escape/Enter/arrow/Tab behavior and the clickable search fallback.
- Add simple user-search mode and advanced equation mode in the same palette.
- Connect valid AST requests to the graph-query endpoint and merge results atomically.
- Show query description and the complete result count in the status bar.

Exit criteria:

- Grammar precedence and ordered difference are deterministic and fully unit-tested.
- Space never steals typing or button activation.
- Invalid and ambiguous expressions cannot reach graph execution.
- Nested set operations run in the backend rather than materializing full operand sets in the browser.

### Phase 7: Snapshot import and exports

Deliverables:

- Build local-file snapshot preview, server validation, confirmation, import, cache invalidation, and error flows.
- Build SQL export confirmation and download.
- Build current-camera PNG export with resolution and fit options.
- Add empty, incomplete-page, replay, stale, conflict, authorization, and network-error handling.

Exit criteria:

- No snapshot changes the database before explicit confirmation.
- A successful import can immediately refresh the imported subject.
- SQL contains exactly the canonical currently displayed node/edge subset and retains IDs as text.
- PNG matches the current camera view and does not include unintended UI chrome.

### Phase 8: Hardening, accessibility, and release documentation

Deliverables:

- Run keyboard, screen-reader smoke, contrast, reduced-motion, touch, and high-DPI checks.
- Run performance tests against representative small, medium, soft-cap, and hard-cap graphs.
- Add end-to-end flows for all acceptance criteria.
- Document installation, concurrent backend/frontend startup, proxying, importing, searching, exporting, shortcuts, limits, and troubleshooting.
- Update `handoff.md` when the frontend is accepted.

Exit criteria:

- All frontend and backend tests pass.
- There are no uncaught console errors, dangling workers, or sensitive data in logs/storage.
- The documented acceptance checklist passes in Chromium and one additional browser engine.

## 15. Test plan

### 15.1 Unit tests

- Digit-only IDs remain strings through API parsing, graph merge, selection, and export requests.
- Node and edge merges are idempotent.
- Directed edge keys and source/target mapping are correct.
- Coordinate seeding is deterministic and never places every node at zero.
- Node-size and dispersion transforms respect clamps.
- Equation tokenizer, precedence, parentheses, aliases, malformed tokens, depth, token, and subject limits.
- SQL export escaping for apostrophes, Unicode, null username/name, and very large IDs.
- Space shortcut guards for every editable element.

### 15.2 Component tests

- Empty, loading, unavailable, unauthorized, error, and populated application states.
- Node click updates the inspector.
- Followers and Following load independently and paginate.
- Command autocomplete resolves exact ID, username, and name prefix.
- Import preview requires confirmation and shows replay/conflict states.
- Export actions disable on an empty graph and while complete data is still loading.
- Layout controls update labels/values and reset correctly.

### 15.3 Backend integration tests

- Graph AST validation and parameterized execution for every operator/direction combination.
- Nested expressions and ordered difference.
- Current and historical evidence-edge correctness.
- Duplicate subject normalization and 20-subject maximum.
- Pagination ordering and `hasMore`.
- Snapshot validation has zero database side effects.
- SQL export re-queries canonical data, rejects nonexistent/mismatched edges, and preserves string IDs.
- API-key protection and request IDs on every new route.

### 15.4 Browser end-to-end tests

1. Open an empty graph, press Space, search for a user, and load following.
2. Verify the selected or alphabetically first node appears first, followed by connected users one at a time.
3. Pan with left drag; move a node with middle drag; confirm double-click does
   not zoom; zoom with wheel, `+`, and `-`; then Fit.
4. Click multiple nodes and verify the one inspector updates correctly.
5. Open followers/following, verify every page loads, then add all users to the graph.
6. Execute a nested intersection/difference expression and verify directed evidence edges.
7. Change dispersion, node size, and line thickness, then reset them.
8. Validate and import a snapshot, then refresh the subject.
9. Download SQL and verify its metadata, rows, and string IDs.
10. Download PNG and compare dimensions/current-camera framing.
11. Repeat core navigation with keyboard only and reduced motion enabled.

### 15.5 Performance tests

- Measure renderer frame time and memory at 100/500, 1,000/5,000, 1,500/7,500, and 3,000/15,000 node/edge scales.
- Measure time to first render, layout convergence, graph merge, inspector selection, and export.
- Confirm search input and UI controls remain responsive while the layout worker runs.
- Compare exact-layout allocation and frame time before/after packed-buffer reuse,
  and verify adaptive worker sync reaches its final coordinates on stop.
- Confirm old workers, renderer canvases, request caches, and object URLs are released after graph reset and export.

## 16. Acceptance checklist

The frontend is complete for version 1 when all of the following are true:

- Users render as Sigma nodes backed by a directed Graphology graph.
- One-way follow relationships render as directed follower-to-followed arrows.
  A visible reciprocal pair renders as one mutual line; filtering out either
  direction restores the remaining directed arrow.
- Nodes appear progressively, attract connected neighbors, repel other nodes,
  are selected by click, and can be moved with middle-button drag.
- Mouse-wheel/trackpad and keyboard `+`/`-` zoom work within sensible limits;
  Backspace fits the displayed graph.
- Left-drag pans the view regardless of whether the gesture starts over a node
  or empty canvas.
- Double-click zoom is disabled; middle-button drag moves an individual node.
- Clicking a node opens or updates a side panel with Username, Name, and Instagram
  ID together in one identity box, with observation data always visible at the
  bottom. Tab toggles the panel and returns its space to the graph; selecting a
  user reopens it. No close button is shown.
- Shift+click toggles multiple selected nodes and unions their reciprocal
  groups. Ctrl+click toggles a node and intersects reciprocal groups so
  only groups containing every selected node remain highlighted. Followers,
  Following, and Mutual controls operate on the complete selection or all displayed nodes
  when the selection is empty.
- Followers and Following lists are independently expandable and load every page.
- Each complete Followers/Following list can be exported as a `.txt` file beside
  Add all users.
- An explicitly selected user with Followers, Following, or Mutual active
  renders yellow as a Subject; all-node fallback expansion does not promote generated nodes.
- Following lists users the selected account follows; Followers lists users who
  follow it. One-way relationships render one directed edge, and collapsing a
  direction removes nodes no longer owned by another visible layer. Activating
  Mutual disables Followers and Following for the same scope and includes
  reciprocal edges among visible mutual neighbors so their triangles form.
- Connected Selections are maximal fully reciprocal groups, with every pair
  following one another. Interconnection Strength defaults to 3 and filters for
  groups of at least 4, 5, or more when raised. Regular/Only/None modes work
  without rebuilding the graph; Only renders just qualifying participants and
  edges. Selections use distinct colors and may overlap. Clicking a user
  highlights every qualifying selection containing that user while neutralizing
  other group colors; Shift+click performs union and Ctrl+click
  performs intersection across the selected nodes. Intersection colors every
  edge in the shared matching groups, including edges between unselected members,
  while leaving incident reciprocal edges outside those groups neutral.
- Regular View can color reciprocal groups, and a selected user's Reciprocal
  Groups disclosure can change each containing group between colored and plain.
  Each canonical reciprocal member set can be given a session name that remains
  visible when the panel is opened from any member of that group.
  A dropdown beside the quick color-toggle row also provides custom color,
  rename, searchable member selection, and a Hamiltonian-cycle Outline mode
  that replaces rendered clique chords without removing them from analysis or
  layout physics.
- Direct-neighbor and reciprocal-group usernames share one zoom-aware label
  threshold controlled by Username Tolerance under Layout.
- The selected-user Changes disclosure lists followers gained and lost between
  the latest two follower-capable snapshots for that subject.
- Following, Followers, and Changes filter their complete loaded panel lists by
  username, name, or Instagram ID without changing graph/export scope.
- Space opens a Rofi-like palette without interfering with normal text entry.
- Palette input text is left-aligned.
- Successful searches remain reusable during the current page session and clear
  on refresh.
- Choosing a recent-user shortcut immediately focuses that user without filling
  the command input first.
- The palette accepts documented set equations and executes them server-side.
  Equation examples are clickable presets in both general Search and the
  landing-page root chooser, which can use an equation as the initial view.
- The current displayed graph can be downloaded as a standalone SQLite SQL file.
- The current graph camera view can be saved as PNG.
- A local snapshot can be previewed, validated, confirmed, and imported through the existing transactional backend.
- Dispersion strength through 300 and node-size controls update the live graph.
- The default state offers a Build root chooser; the root and its network to the
  default-1 configurable recursion depth render after the previous graph is cleared, selected users
  can be expanded in either direction,
  and Show all renders every current user and active edge with a completion percentage.
- Build and Import snapshot are grouped after the Gramsleuth title; Show all is
  immediately left of the wider centered search and Pause/Re-run/Reset are immediately right;
  the relationship-layer toolbar sits left of Clear, Clear/Clean/Save image
  align to the right side of the header, and the graph
  background contains no grid pattern.
- Clear creates an undoable empty displayed view without mutating stored data.
  Clean is a renderer-only scope that retains selected nodes and their
  reciprocal Connected Selections while hiding everything else. It can be
  applied repeatedly to the cleaned subset, remains active across empty-canvas
  clicks, and narrows when another reciprocal group is selected; Fit and center
  derive their bounds from that temporary visible subset. SQL export
  remains implemented without a header control.
- Ctrl+Z restores the complete pre-drag node-position snapshot for the most
  recent middle-button movement and stops physics from overwriting the restore.
- Every eligible username is considered for rendering, uses a persistent white backing capsule, and the
  empty-panel direction hints are enlarged for stronger use of the available space.
- Permanent Instagram IDs remain exact strings from database through UI and export.
- All relevant automated tests and the documented manual browser checks pass.

## 17. Known risks and mitigations

| Risk | Mitigation |
|---|---|
| Organic force layout becomes expensive on dense complete graphs | The exact tier caches indexed topology, reuses packed buffers, and stops at 180 visible nodes; larger views preserve one controller, refresh topology matrices every 120 nodes, collapse reciprocal physics springs, batch worker publications with size-aware yields and Barnes-Hut accuracy, use adaptive 80–400 ms packed position sync, and settle automatically. Profile the threshold and cadence on real snapshots. |
| Set-query result users do not explain why they matched | Return directed evidence edges with every graph-query page and merge them before display |
| Frontend SQL generation produces incorrect escaping or stale data | Generate SQL on the backend after re-querying canonical records |
| Exported subgraph is mistaken for full relationship history | Use standalone export tables and explicit subset/query/truncation metadata |
| Snapshot preview diverges from import validation | Extract and reuse the backend import preflight logic |
| Space shortcut harms text input or accessibility | Guard editable/focused elements, provide a clickable alternative, and test keyboard behavior |
| API and frontend are served on different origins | Use the Vite development proxy and same-origin production reverse proxy |
| Browser bundle exposes an API key | Never bake credentials into the bundle; terminate auth at the deployment proxy |
| Dense labels and edges make the graph unreadable | Render labels selectively, dim unrelated elements, provide a legend, and expose filtering through set operations |

## 18. Later enhancements, outside version 1

- Scraper inbox/manifest that lists newly produced snapshots without using a file picker.
- Saved named graph views and camera/layout state.
- Historical timeline playback.
- Edge-click relationship history.
- Community detection, coloring, and centrality-based sizing.
- Cursor pagination if offset drift becomes a practical issue.
- PostgreSQL-targeted SQL export.
- GEXF, GraphML, CSV, and JSON exports.
- Permanent node pinning and graph annotations.
- Shareable read-only query links with a deployment-specific authorization policy.

## 19. Technical references

- Sigma interaction events: <https://www.sigmajs.org/docs/advanced/events/>
- Sigma camera API: <https://www.sigmajs.org/docs/typedoc/sigma/src/classes/Camera/>
- Sigma lifecycle and scheduled refreshes: <https://www.sigmajs.org/docs/advanced/lifecycle/>
- Sigma image export: <https://v4.sigmajs.org/how-to/technical/export-image/>
- Graphology overview and directed graph model: <https://graphology.github.io/>
- Graphology interactive force layout: <https://graphology.github.io/standard-library/layout-force.html>
- Graphology ForceAtlas2 worker and settings: <https://graphology.github.io/standard-library/layout-forceatlas2.html>

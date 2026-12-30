# DiffWorkbench UI Architecture & Implementation Plan

## 1. Tech Stack & Design System
- **Framework**: Angular 21 (Standalone Components, Signals, Electron-ready SPA with SSR disabled)
- **Design System**: PrimeNG (`@primeuix/themes` Aura preset + `primeicons`) with custom semantic tokens for document editing and diff highlights
- **DOCX Document Surface**: `docx` + `docx-preview` (`<app-docx-surface>`) rendering genuine Word `.docx` page layouts in Corrected, Source, and Final panes
- **Target Desktop Shell**: Electron (deferred to backend/desktop integration phase; UI structured with clean service boundaries for future SQLite/filesystem persistence and `.docx` import/export IPC)

## 2. Component Layout
1. **Topbar (`AppTopbar`)**
   - Sidebar collapse toggle, app branding, active `Workspace > Project > Page` breadcrumb
   - Diff summary badges (`-removed`, `+added`, `pending`)
   - Bulk controls (`Accept All`, `Reject All`), `Import .docx`, `Export .docx`, Light/Dark theme toggle
2. **Left Sidebar (`WorkspaceSidebar`)**
   - Hierarchical tree (`Workspaces → Projects → Pages`) using PrimeNG `p-tree`
   - Inline/modal creation controls: `+ Space`, `+ Project`, `+ Page`
   - Click any page to load its mock state into the workbench
   - Placeholder persistence indicator ready for bundled local DB (e.g. SQLite)
3. **Three-Column Proofreading Workbench (`p-splitter`)**
   - **Column 1 — Corrected (Top) + Source (Bottom)**:
     - Vertically stacked `docx-preview` surfaces with bidirectional scroll sync (`Sync` toggle)
     - `Paste` / `Edit` modal for updating Corrected or Source text
   - **Column 2 — Diff Review (Middle)**:
     - Structured diff hunks with **red letters + strikethrough** for removed text and **green highlight** for added text
     - Clicking any diff card highlights matching phrases in place inside both Corrected and Source `.docx` surfaces and scrolls them into view
     - Per-hunk **Accept**, **Reject**, and **Reset** PrimeNG buttons
   - **Column 3 — Final Page**:
     - `docx-preview` surface rendering the exact `.docx` layout with accepted changes applied live

## 3. Scope Boundary (Current Phase)
- **UI Only**: Real Angular + PrimeNG components wired to deterministic mock data so every layout, interaction, modal, and visual diff state can be reviewed and refined before building the real diff engine, `.docx` parser/exporter, persistence layer, and Electron shell.

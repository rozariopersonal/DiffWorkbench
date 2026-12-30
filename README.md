# DiffWorkbench

IDE-styled desktop and web proofreading workbench for side-by-side Markdown & Word (`.docx`) diff review, LLM-assisted copyediting prompts, per-page workflow status (`Pending`, `In Progress`, `Complete`), and clean `.docx` / `.md` export.

Repository: https://github.com/rozariopersonal/DiffWorkbench

## Key Features
- **3-Column IDE Workbench Layout:** Stacked **Corrected Text** (editable) & **Source Text** (read-only) with scroll sync, **Diff Review** with hunk stepping & in-place highlights, and editable **Final Page** with Track Changes toggle.
- **Page Workflow Status:** Track every page as **Pending**, **In Progress**, or **Complete** from the topbar, sidebar, or status bar (`Ctrl+K` Palette supported).
- **LLM Prompt Copy & Clean Paste:** Copying from Source includes an LLM proofreading prompt (corrected Markdown code block + corrections table), and pasting unwraps fenced Markdown automatically.
- **Explorer Filtering & Navigation:** Search pages by title, filter by workflow status, step between pages/hunks, rename/delete pages, and export `.docx` or `.md`.
- **Local Persistence:** Stores workspaces in SQLite (`diffworkbench.sqlite`) under Electron or IndexedDB (`diffworkbench-browser-db`) in the browser.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.

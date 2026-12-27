# Gemini Home Base

A standalone, local-first Gemini launcher and writing notebook. Serve this repository through GitHub Pages. No Google or Claude artifact hosting and no API credentials are needed.

- Save Gemini conversations, project/workspace links, resources and notes. Search across spaces, favorite, reorder, and manage entries.
- Notebook supports Markdown italics, bold, headings, bullets, preview, copying and .md export. Save notes explicitly. Scriptorium has a direct shortcut.
- Local data lives in `gemini_home_base_v2`. When this is absent, the app reads the existing `gemini_home_base_v1` Gemini data without overwriting it. Backups from the earlier dashboard can be imported (merge or replace). Data from the Claude artifact is on another origin and must be exported there, if supported, and imported manually.
- Backups are unencrypted. Clearing browser data can erase entries. The app is installable and offline-capable after its first successful online load; external links still require connectivity.
- `old.html` and `legacy-launcher.html` preserve the earlier versions. The former relies on its original external dependencies.

To apply this patch, copy the included files into the repository root without deleting the existing `old.html` and `icon-192.png` / `icon-512.png`. The manifest uses the existing icons.

Test: `node --test tests/home-base.test.cjs`.


The notebook-space update adds Writing notes, House projects, Work notes, RX and diet, and Game Art to existing collections once, without renaming or deleting any older spaces or entries. Add notebook addresses as Project / workspace links. The spaces sync through the existing authorized Dixie sync flow; no vault or OAuth settings are changed.

The cleanup update removes only unused, unrenamed original default spaces once, including at the next authorized vault reconciliation. Notebook spaces and all custom or occupied rooms remain. New installations start with the five notebook spaces.

### Deep Signal skin

The radio artwork, slow decorative radar sweep, and cartridge LEDs are local UI assets. A green cartridge LED indicates at least one saved entry; red indicates an empty space. The footer LED indicates whether Dixie is unlocked without a sync warning. The radar does not represent live network traffic. The underlying collection, migration, and sync protocol are unchanged.

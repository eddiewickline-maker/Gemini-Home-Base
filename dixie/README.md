# Dixie Flatline backend

Cloudflare Worker for Gemini Home Base. The initial Worker is a health-check-only, fail-closed scaffold. It does not expose cards, notes, authentication, or MCP tools yet. No personal data or credentials belong in this repository. The frontend remains on GitHub Pages.

Deploy as a Worker named `dixie-flatline`, using `npx wrangler deploy` from the repository root. Leave preview builds disabled. Private storage and authentication must be provisioned and tested before enabling the connection or sending any real data.

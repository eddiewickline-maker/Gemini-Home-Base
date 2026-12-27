# Dixie Flatline
Cloudflare Worker for the Gemini Home Base dashboard. D1 stores a revisioned single-owner vault; OAuth Provider uses KV. Public /health returns configuration status only. The existing GitHub Pages app remains local-first.

## Deploy
Use the existing Cloudflare GitHub build with `npx wrangler deploy`. D1 is bound by its database ID and the OAuth KV namespace is auto-provisioned. In the Worker dashboard create two **Secret** variables, each with a distinct randomly generated value of at least 32 characters:
- `DIXIE_OWNER_KEY`: enter only on the Dixie authorization page during Gemini OAuth consent.
- `DIXIE_DASHBOARD_KEY`: enter only into Home Base's Dixie sync dialog.

Never commit, share, or paste either key into chat. The worker returns 503 for private routes until D1, KV, and the owner key are configured. The dashboard API additionally requires its own key and exact dashboard origin. Rotate the owner key to invalidate old MCP grant access; rotate the dashboard key to invalidate browser access.

MCP endpoint: https://dixie-flatline.eddiewickline.workers.dev/mcp. Streamable HTTP, OAuth authorization code + PKCE, registration, no public card data. Five tools: list spaces, list metadata, get card, add card, update card; no deletion tool. Consent allows the authorized client to read the vault including note text. Authorization callbacks are restricted to the official Google Connected Apps redirect hosts and S256 PKCE. Each consent form contains an authenticated encrypted ten-minute proof carrying the verified authorization request. D1 atomically records each proof ID on use so only one grant can be issued. A short retry window returns only the same encrypted-receipt authorization code for duplicate authenticated submissions. Android completes the OAuth callback by explicitly clicking the verified Google continuation link; a browser cookie is used when available, and mobile browsers that suppress it must still present the one-time form proof and fresh owner key.

Home Base is opt-in: the key remains in memory, sync pauses on network failure, and overlapping phone/server edits prompt a loss-avoiding merge. First upload shares the collection with the authorized Gemini connection. Export a local backup before enabling sync. The D1 vault is limited to 1 MB of JSON in this version.

## Tests
`npm test` validates data mutation; `npm run test:bridge` builds the Worker and runs an OAuth and MCP integration test in Miniflare against isolated local bindings, not production. No real secrets are used.

## Private connection diagnostics

Open the Worker at /connection-status and enter the dashboard key. The report shows aggregate grant state, recent authorization-code exchange status and authenticated MCP method activity, without exposing credentials or vault contents. Detailed traces start with build 7; earlier grants may appear in aggregate counts. KV counts are eventually consistent and do not prove Gemini saved the app.

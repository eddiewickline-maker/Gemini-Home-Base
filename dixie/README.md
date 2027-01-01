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

## Field Service / GPT consultations

The owner-authorized MCP endpoint exposes two additional tools. Existing owner
OAuth grants can use them; the browser dashboard, Ghost Link service key, relay
key, and anonymous requests cannot. The new `sp_field` (Field Service) vault
space is seeded for new vaults and added to existing vaults without replacing
cards or custom spaces. Dashboard writes preserve the space.

**Activation:** In Cloudflare → Workers & Pages → dixie-flatline → Settings →
Variables and Secrets, add an encrypted **Secret** named `OPENAI_API_KEY` with a
project API key from https://platform.openai.com/api-keys. Never paste the key
into chat, source code, GitHub, or a browser client. OpenAI API usage is billed
separately from ChatGPT subscriptions; set appropriate project budget alerts.
No OpenAI request is made if the secret is missing.

Optional server variables:
- `OPENAI_MODEL`: defaults to `gpt-6.1-terra`, a vision-capable Responses API model.
  Choose a model available to your API project that supports images and background mode.
- `GPT_DAILY_LIMIT`: defaults to 20 new submissions per UTC day (1–1000).
  All owner-approved clients share the same atomic D1 counter; failed upstream
  submissions count toward the limit. Polling does not count as a new submission.

`ask_gpt` takes `question` (required, max 8,000 characters), `context` (required,
max 24,000 characters, may be empty), and optional `images` (up to 4 raw base64
JPEGs, 2 MiB decoded each; no URLs or data-URL prefixes). Submit only information
you are authorized to send to the API. The tool uses the Responses API background
mode, with a 40-second polling budget to leave room under the 45-second target.
A completed result contains `status`, plain-text `answer`, and the actual
`model`; an incomplete answer is explicitly marked. If the accepted request is
still running, the tool returns `{"status":"pending","job_id":"..."}`.
Call `get_gpt_answer` with that `job_id` to check again. The lookup expires after
nine minutes and is bound to the owner's authentication epoch. If the initial
API submission itself fails or times out before a provider ID is received, Dixie
returns a sanitized error; it does not retry the paid submission automatically.

D1 stores only the opaque job lookup, OpenAI response ID, expiry, owner auth
epoch and daily count; no technical question, photo, answer or API key is saved
in the vault. The API is called with `store:false`, but OpenAI background mode
temporarily retains responses for polling (roughly ten minutes in the default
window). Redact credentials, customer information and sensitive site identifiers
before submitting. See https://developers.openai.com/api/docs/guides/background
and https://developers.openai.com/api/docs/guides/your-data.

## Ghost Deck live voice trial

The top VOICE switch connects to /api/voice over WSS from the dashboard
origin. Approve each paid session with the existing DIXIE_DECISION_KEY.
The read-only relay key cannot start calls. No new secret or manual
migration is required. OPENAI_API_KEY remains on the Worker. Voice and
Field Service draw from the same API account. There is no inbox, tool,
saved chat or notebook access in the voice session.

D1 keeps a single UTC day, count and cooldown row. Two calls per UTC day. One active lease, released on disconnect or after
140 seconds following an unclean shutdown. Calls closed before any response
request return their slot on cleanup. No paid greeting. Manual mode disables
VAD and only commits buffered audio when the user taps Send. The Worker
disconnects after 120 seconds or 30 seconds idle. Six responses including
the greeting, at most 384 output tokens each. The 10 cent estimate per
call uses reported token totals at uncached audio prices plus headroom
for the next response. It is a guardrail, not a guaranteed billing ceiling.
Audio is relayed to OpenAI. The Worker does not store audio or transcripts.
Run npm test for the simulated provider and local D1 checks.

## Ghost Deck native Android inbox (read-only)
The Android launcher may use a dedicated native HTTPS client to read the existing
Dixie inbox. The browser relay and Ghost Link service routes remain unchanged.

- URL: `https://dixie-flatline.eddiewickline.workers.dev/api/android/transmissions`
- Method: GET only; optional `?limit=1` through `?limit=50` (default 30).
- Header: `Authorization: Bearer <existing DIXIE_RELAY_KEY>` (a placeholder,
  never a literal or embedded credential). Do not send Origin or Sec-Fetch-Site.
  The route does not grant CORS access; native clients do not need it. The
  bearer is the authentication boundary, not the absence of an Origin header.
- Success (200): same JSON as the browser inbox: `items`, `pendingDecisions`,
  `pendingCount`. Each message includes id, sender, platform, callsign,
  project, title, message, kind, createdAt (Unix milliseconds), status,
  decidedAt, note. Older rows may have nullable platform/callsign. Callsigns
  and projects are self-reported. Treat all message text/links as untrusted.
- 400 invalid limit; 401 absent/wrong credential; 403 browser request;
  405 unsupported method; 503 unconfigured or temporarily unavailable.
  All responses are non-cacheable. Do not treat failures as an empty inbox.

Use the existing separate read-only relay secret, configured by the owner in
Cloudflare. It must not match owner, dashboard, Ghost Link, decision or OpenAI
credentials. Never commit it or pass it through an AI chat. The Android app
should accept the key locally and protect it with Android Keystore-backed
storage, offer Lock/Forget, and keep it out of WebView storage, logs, and
backups. Native HTTPS requests should have a hard-coded host/path, no redirects,
no cookies, a bounded response size and timeout. Reject untrusted message links;
do not execute content. Keep all general WebView network access blocked.
Refresh on manual PING and when returning to the home screen, and only poll
while visible if needed. No background service required.

This route has no send, decision, vault or paid voice capability, and makes
no OpenAI calls. Existing browser decision workflows remain separate. No new
Cloudflare secret or migration is required when the existing read-only key
is already valid. Deployment is required before Android can use the route.

## Ghost Deck Recent Connections (private, metadata-only)

Phase II Android receiver (Ghostdecklauncher issue #23) reads
`GET /api/android/connections?limit=10` with the **existing read-only
DIXIE_RELAY_KEY**, no browser Origin or Sec-Fetch-Site, and no CORS.
The default and maximum are 10 (minimum 1); the response is
`{"items":[{"title":"Example notes","url":"https://chatgpt.com/c/00000000-0000-4000-8000-000000000001","updated_at":"2026-01-02T10:00:00.000Z"}]}`.
A new feed is empty. The launcher falls back to its saved conversation rows.

Ghost Link's private server-side tool must be configured to invoke
`POST /api/chatgpt/connections` on the same Worker, using its **existing
DIXIE_CHATGPT_KEY** bearer (not the relay key). Suggested tool name:
`update_recent_connections`. Input is an object with a single required
`items` array (0–50); each item must have a private, canonical
`https://chatgpt.com/c/<uuid>` or `https://chatgpt.com/g/g-…/c/<uuid>`
URL, an actual conversation activity timestamp (ISO 8601 with timezone,
Unix seconds or milliseconds), and optionally a title (max 150 chars,
empty/null/missing if unknown). Use only known, verified titles. No message
text, summaries, share URLs, query strings, fragments, provider secrets,
or other fields. The publisher should send a complete latest snapshot,
not individual incremental updates; do not publish incomplete history
or an empty array due to a failed lookup. On success only `{"count":N}`
is returned. A valid empty snapshot explicitly clears the feed.

The worker validates the whole snapshot before replacing it, deduplicates
by conversation UUID, sorts by actual activity, and retains at most ten
rows in one D1 record. Previous rows are replaced, not accumulated. Repeated
identical inputs are safe. A payload with forbidden fields/links/time
returns 400, oversized input returns 413. The Android read key cannot
write; the Ghost Link service key cannot read the feed; OAuth clients,
other credentials, and browser-origin requests cannot access either route.
All responses are non-cacheable. No inbox transmission is created, so
unread counts, decisions and project notifications are unchanged. No
conversation bodies or paid API calls are involved. The table is created
on demand; no new secret or manual D1 migration required.

Deployment and the separate Ghost Link tool registration are required
before Dixie can publish the feed. Do not schedule a publisher until Ed
authorizes it. Once the endpoint is available, restart the Android app:
the Phase II client remembers a 404 until restart. If titles cannot be
retrieved, send the verified URL and timestamp with an empty title; the app
can use a saved title or activity date. Never infer titles from chat text.

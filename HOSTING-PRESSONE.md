# Hosting the NetSapiens MCP for PressONE (plan, not deployed)

Hosted mode (`MCP_TRANSPORT=http`) lets each person add the server as a
connector in Claude and sign in with their own NetSapiens login on a
PressONE-branded page. Their NetSapiens permissions decide what the AI can do.

Written against upstream 3.3. The full settings reference is
`docs/reference.md`.

## Options

| | A. Single instance + SQLite store | B. Cloud Run + Firestore |
|---|---|---|
| Where | Mac mini (public via Tailscale Funnel or Cloudflare Tunnel) **or** Render web service with a persistent disk | Google Cloud Run, sign-ins stored in Firestore |
| Setup effort | Low | Medium (GCP project, Firestore, service account, extra npm package) |
| Cost | Mac mini: free. Render: paid instance + disk (a persistent disk needs a paid plan) | Pay per use; small for a handful of users |
| Survives restarts | Yes, everything is in one SQLite file on disk | Yes |
| Scaling | One instance only (SQLite locks the file) | Many instances |
| Uptime | Mac mini depends on your power and internet. Render is managed | Managed |

**Must be public HTTPS.** Claude's custom connectors (claude.ai, Desktop,
mobile) are reached from Anthropic's cloud, not from your computer, so a
private Tailscale address alone won't work. On the Mac mini, use **Tailscale
Funnel** or **Cloudflare Tunnel** to publish one HTTPS hostname, for example
`mcp.pressone.net`.

**Recommendation:** start with **A on Render** (or the Mac mini with a tunnel
if you'd rather not pay) for a small pilot. Move to **B** only if many people
rely on it or you need more than one instance.

### Option A settings
```
MCP_TRANSPORT=http
MCP_PERSISTENCE=sqlite
MCP_STORE_PATH=/var/data/mcp.sqlite      # absolute path on the persistent disk
MCP_MFA_REPLAY_AUDIENCE=pressone-mcp-1   # any stable name; needed for MFA sign-ins
```
Run exactly **one** instance. Needs Node 22.13 or later.

### Option B settings
```
MCP_TRANSPORT=http
MCP_PERSISTENCE=firestore
GOOGLE_CLOUD_PROJECT=<your-gcp-project>
MCP_MFA_REPLAY_AUDIENCE=pressone-mcp-firestore
```
Also run `npm install @google-cloud/firestore` in the build. The Cloud Run
service account needs the Firestore "Cloud Datastore User" role.

## Settings for both options

Required:

| Variable | Value |
|---|---|
| `NETSAPIENS_API_URL` | `https://api.pressone.net` |
| `MCP_BASE_URL` | The public URL, e.g. `https://mcp.pressone.net` |
| `MCP_SESSION_SECRET` | 64 random hex characters (`openssl rand -hex 32`). Keep it stable: changing it signs everyone out |
| `NETSAPIENS_AUTH_MODE` | `oauth` (default): people sign in with their NetSapiens username and password. Needs `NETSAPIENS_OAUTH_CLIENT_ID` and `NETSAPIENS_OAUTH_CLIENT_SECRET` from a NetSapiens OAuth client. `token`: people paste their own NetSapiens API key instead, and no OAuth client is needed |

PressONE branding:

| Variable | Suggested value |
|---|---|
| `NETSAPIENS_PLATFORMS` | `{"pressone":{"apiUrl":"https://api.pressone.net","label":"PressONE"}}` (shows "PressONE" instead of the hostname) |
| `MCP_LOGIN_HEADER` | `PressONE AI: Sign In` |
| `MCP_SERVER_TITLE` | `PressONE NetSapiens` (name shown in Claude) |
| `MCP_ICON_URL` | Public URL of a square PressONE logo (PNG). Used as the favicon and login logo |
| `MCP_LOGIN_LOGO_URL` | Optional: a different logo for the login page only |
| `MCP_WEBSITE_URL` | `https://pressone.net` |

Safe defaults:

| Variable | Value | Why |
|---|---|---|
| `MCP_CONFIRM_DESTRUCTIVE` | `true` | Claude must ask the person "Yes/No" before anything destructive |
| `MCP_STATELESS` | `false` | The confirmation prompt needs this |
| `MCP_DISABLED_TOOLS` | `delete_*,remove_*,deprovision_*` | Hides delete, remove and deprovision tools entirely |
| `MCP_CORS_ORIGIN` | `https://claude.ai` | Default is `*` |
| `MCP_TOKEN_LIFETIME_HOURS` | `168` (default) | How long before a person must sign in again |
| `MCP_READ_ONLY` | `true` (optional) | Run a second, look-only instance for support staff |

## Not covered here
DNS, TLS certificates, and choosing between Render, the Mac mini, and Cloud
Run. Decide those when you're ready to deploy.

## Chosen setup (December 2026)
Option A on pressone-apps-1 at `netsapiens-mcp.pressone.net`: NetSapiens
username and password sign-in, read-only, allowlist of users. Files and steps
are in `deploy/pressone/`.

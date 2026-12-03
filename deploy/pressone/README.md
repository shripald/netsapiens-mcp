# PressONE deployment: netsapiens-mcp.pressone.net

Runs on pressone-apps-1 (140.82.4.195) in `/opt/apps/netsapiens-mcp`, behind
Caddy. People add it in Claude as a custom connector
(`https://netsapiens-mcp.pressone.net/mcp`) and sign in with their NetSapiens
username and password. Read-only, and only allowlisted users can sign in.

## Pieces
- `docker-compose.yml`: the MCP (`127.0.0.1:8120`) plus a tiny allowlist
  service it asks "may this person sign in?".
- `.env` (from `.env.example`, chmod 600, never committed): OAuth client,
  session secret, PressONE settings.
- `registry/allowlist.json` (from `allowlist.example.json`, never committed):
  who may sign in. Entries are `user@domain` or `*@domain`, as NetSapiens
  knows them. Edits take effect within about a minute, no restart needed.
  If the file is broken, nobody new can sign in (fails closed).
- Caddy: `/etc/caddy/sites/netsapiens-mcp.caddy`
  ```
  netsapiens-mcp.pressone.net {
  	reverse_proxy 127.0.0.1:8120
  }
  ```

## Update
```
cd /opt/apps/netsapiens-mcp && git pull
cd deploy/pressone && docker compose up -d --build
```
`.env` changes need `docker compose up -d --force-recreate`.

## Check
- `curl -s http://127.0.0.1:8120/health` shows `"accessRegistry":"enforced"`.
- `docker logs netsapiens-mcp-allowlist` shows each allow or deny.

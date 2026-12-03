// PressONE allowlist for netsapiens-mcp (access registry contract v1,
// docs/access-registry.md). Allows only the NetSapiens users listed in
// allowlist.json, read-only, from the approved AI app redirect URIs.
// The file is re-read on every request, so edits take effect within a minute
// (the MCP caches each answer for ttlSeconds). No restart needed.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const FILE = process.env.ALLOWLIST_FILE || '/app/allowlist.json';
const PORT = Number(process.env.ALLOWLIST_PORT || 8787);
const TTL = 60;

function load() {
  const text = readFileSync(FILE, 'utf8');
  const data = JSON.parse(text);
  if (!Array.isArray(data.users) || !Array.isArray(data.redirectUris)) {
    throw new Error('allowlist.json needs "users" and "redirectUris" arrays');
  }
  return {
    users: data.users.map((u) => String(u).trim().toLowerCase()),
    redirectUris: data.redirectUris.map(String),
    revision: createHash('sha256').update(text).digest('hex').slice(0, 16),
  };
}

function isAllowed(users, subject) {
  const domain = subject.slice(subject.indexOf('@') + 1);
  return users.includes(subject) || users.includes(`*@${domain}`);
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/v1/blocked-redirects') {
    let body = '';
    req.on('data', (c) => { if (body.length < 4096) body += c; });
    req.on('end', () => { console.log(`blocked redirect: ${body}`); send(res, 202); });
    return;
  }
  if (req.method !== 'GET' || url.pathname !== '/v1/decision') return send(res, 404, { error: 'not_found' });

  let list;
  try {
    list = load();
  } catch (err) {
    // Fail closed: the MCP treats a 500 as "registry unavailable", never as allow.
    console.error(`allowlist unreadable: ${err.message}`);
    return send(res, 500, { error: 'allowlist_unreadable' });
  }
  const subject = (url.searchParams.get('subject') || '').toLowerCase();
  const tenant = url.searchParams.get('tenant') || '';
  const tier = url.searchParams.get('tier') || '';

  if (!subject.includes('@') || !isAllowed(list.users, subject)) {
    console.log(`deny ${subject} tenant=${tenant} tier=${tier}`);
    return send(res, 200, {
      version: 1, decision: 'deny', reason: 'subject_not_enabled', revision: list.revision, ttlSeconds: TTL,
    });
  }
  console.log(`allow ${subject} tenant=${tenant} tier=${tier}`);
  return send(res, 200, {
    version: 1,
    decision: 'allow',
    revision: list.revision,
    ttlSeconds: TTL,
    policy: {
      tools: { allow: ['*'], deny: ['@destructive'] },
      access: 'read',
      content: {
        call_recording: 'allow', transcript: 'allow', voicemail: 'allow',
        sms_text: 'allow', ai_summary: 'allow', fax_page: 'allow',
      },
      unclassifiedOutput: 'allow',
      platforms: list.redirectUris,
    },
  });
}).listen(PORT, '127.0.0.1', () => console.log(`allowlist registry on 127.0.0.1:${PORT}`));

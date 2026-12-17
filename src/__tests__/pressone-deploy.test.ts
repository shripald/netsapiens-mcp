/**
 * PressONE deployment checks (fork-only; upstream does not have this file).
 *
 * Runs the real deploy/pressone/registry/allowlist-registry.mjs as a child process and checks:
 *  1. The registry itself: who is allowed, who is denied, fail-closed behaviour, live reload.
 *  2. Contract: every answer it gives is accepted by this version of the MCP's decision parser.
 *     This is the check that catches an upstream change to the access contract.
 *  3. Enforcement: the policy it hands out, compiled and put in front of the operation gate, is
 *     read-only, refuses writes and destructive tools, and refuses wildcard or list tenant selectors
 *     (upstream 3.4.0 behaviour) before anything is judged or sent.
 *
 * No network and no real NetSapiens. Runs under `npm test` with the rest of the suite.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRegistryDecision, type AccessDecisionV1 } from '../access/contract.js';
import { getToolCatalogView } from '../access/groups.js';
import { compilePolicy, type CompiledPolicy } from '../access/policy.js';
import type { ContentKind } from '../governance/types.js';
import { createOperationGate, type ForeignTargets, type GuardedOperation } from '../netsapiens/guarded-client.js';

const SCRIPT = join(process.cwd(), 'deploy/pressone/registry/allowlist-registry.mjs');
const HOME = 'pressone.net';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

let dir: string;
let file: string;
let port: number;
let child: ChildProcess;

const base = () => `http://127.0.0.1:${port}`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function writeList(users: string[], redirectUris: string[] = [CALLBACK]): void {
  writeFileSync(file, JSON.stringify({ users, redirectUris }));
}

async function decide(subject: string, tenant = HOME): Promise<{ status: number; text: string }> {
  const url = `${base()}/v1/decision?subject=${encodeURIComponent(subject)}&tenant=${encodeURIComponent(tenant)}&tier=standard`;
  const res = await fetch(url);
  return { status: res.status, text: await res.text() };
}

async function parsed(subject: string): Promise<AccessDecisionV1> {
  const { status, text } = await decide(subject);
  expect(status).toBe(200);
  const result = parseRegistryDecision(JSON.parse(text));
  if (!result.ok) throw new Error(`MCP rejected the registry answer (${result.errorClass}): ${result.message}`);
  return result.decision;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pressone-registry-'));
  file = join(dir, 'allowlist.json');
  writeList(['1000@pressone.net', 'Shri@PressONE.net']);
  port = await freePort();
  child = spawn(process.execPath, [SCRIPT], {
    env: { ...process.env, ALLOWLIST_FILE: file, ALLOWLIST_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('registry did not start')), 5000);
    child.stdout!.on('data', (d: Buffer) => { if (String(d).includes('allowlist registry on')) { clearTimeout(timer); resolve(); } });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`registry exited early (${code})`)); });
  });
});

afterAll(() => {
  child?.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe('allowlist registry: who gets in', () => {
  it('allows a listed user, case-insensitively on both sides', async () => {
    expect((await parsed('1000@pressone.net')).decision).toBe('allow');
    expect((await parsed('SHRI@pressone.NET')).decision).toBe('allow');
  });

  it('denies an unlisted user with subject_not_enabled', async () => {
    const d = await parsed('2000@pressone.net');
    expect(d.decision).toBe('deny');
    if (d.decision === 'deny') expect(d.reason).toBe('subject_not_enabled');
  });

  it('denies subjects that are empty, have no domain, or only look like a listed one', async () => {
    for (const subject of ['', 'shri', '1000', '1000@pressone.net.evil.example', 'x@evil.example@pressone.net', '1000@evil.example']) {
      const { status, text } = await decide(subject);
      expect(status, subject).toBe(200);
      expect(JSON.parse(text).decision, subject).toBe('deny');
    }
  });

  it('honours a *@domain entry for that domain only', async () => {
    writeList(['*@pressone.net']);
    expect((await parsed('anyone@pressone.net')).decision).toBe('allow');
    expect((await parsed('anyone@other.example')).decision).toBe('deny');
    expect((await parsed('anyone@sub.pressone.net')).decision).toBe('deny');
    writeList(['1000@pressone.net', 'Shri@PressONE.net']);
  });
});

describe('allowlist registry: operation', () => {
  it('re-reads the file on every request (no restart) and changes the revision', async () => {
    const before = await parsed('3000@pressone.net');
    expect(before.decision).toBe('deny');
    writeList(['1000@pressone.net', '3000@pressone.net']);
    const after = await parsed('3000@pressone.net');
    expect(after.decision).toBe('allow');
    expect(after.revision).not.toBe(before.revision);
    writeList(['1000@pressone.net', 'Shri@PressONE.net']);
  });

  it('fails closed: a broken allowlist is a 500, never an allow, and recovers when fixed', async () => {
    writeFileSync(file, '{ not json');
    expect((await decide('1000@pressone.net')).status).toBe(500);
    writeFileSync(file, JSON.stringify({ users: ['1000@pressone.net'] })); // missing redirectUris
    expect((await decide('1000@pressone.net')).status).toBe(500);
    writeList(['1000@pressone.net']);
    expect((await decide('1000@pressone.net')).status).toBe(200);
  });

  it('answers 404 for unknown paths and 202 for the blocked-redirect report', async () => {
    expect((await fetch(`${base()}/nope`)).status).toBe(404);
    expect((await fetch(`${base()}/v1/decision`, { method: 'POST' })).status).toBe(404);
    const res = await fetch(`${base()}/v1/blocked-redirects`, { method: 'POST', body: '{"uri":"https://evil.example"}' });
    expect(res.status).toBe(202);
  });
});

describe('policy handed to the MCP', () => {
  let policy: CompiledPolicy;
  beforeAll(async () => {
    writeList(['1000@pressone.net']);
    const d = await parsed('1000@pressone.net');
    if (d.decision !== 'allow') throw new Error('expected allow');
    expect(d.policy.access).toBe('read');
    expect(d.policy.platforms).toEqual([CALLBACK]);
    policy = compilePolicy(d.policy, getToolCatalogView(), d.revision);
  });

  it('only the approved AI app redirect is accepted', () => {
    expect(policy.allowsRedirect(CALLBACK)).toBe(true);
    expect(policy.allowsRedirect('https://evil.example/cb')).toBe(false);
    expect(policy.allowsRedirect('http://localhost:1234/callback')).toBe(false);
  });

  it('refuses destructive and write tools, allows read tools', () => {
    expect(policy.toolDecision('recent_calls').allowed).toBe(true);
    expect(policy.toolDecision('find_user').allowed).toBe(true);
    expect(policy.toolDecision('end_call').allowed).toBe(false);
  });

  it('refuses non-GET operations and v1 write actions as read_only', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const decision = policy.operationDecision({ kind: 'v2', method, key: `${method} /domains/{}/users` });
      expect(decision.allowed, method).toBe(false);
    }
    expect(policy.operationDecision({ kind: 'v2', method: 'GET', key: 'GET /domains/{}/users' }).allowed).toBe(true);
    expect(policy.operationDecision({ kind: 'v1', action: 'delete', key: 'v1:user:delete' }).allowed).toBe(false);
    expect(policy.operationDecision({ kind: 'v1', action: 'read', key: 'v1:user:read' }).allowed).toBe(true);
  });

  describe('gate: tenant selectors (upstream 3.4.0)', () => {
    function gate(judged: string[]) {
      // Same shape the MCP uses with this registry: the registry ignores the tenant and allows the same subject.
      const targets: ForeignTargets = {
        home: HOME,
        judge: async (domain) => { judged.push(domain); return { kind: 'allow', policy }; },
      };
      return createOperationGate({ policy, targets, foreignStrip: new Set<ContentKind>() });
    }
    const cdrs = (domain: unknown): GuardedOperation => ({
      kind: 'v2', method: 'GET', pathTemplate: '/domains/{domain}/cdrs',
      pathParams: { domain }, queryParams: undefined,
    });
    const accesslog = (q: Record<string, unknown>): GuardedOperation => ({
      kind: 'v2', method: 'GET', pathTemplate: '/accesslog', pathParams: undefined, queryParams: q,
    });

    it('home domain, "~" and a normal foreign domain are admitted; only the foreign one is judged', async () => {
      const judged: string[] = [];
      const g = gate(judged);
      await g.admit(cdrs(HOME));
      await g.admit(cdrs('~'));
      await g.admit(cdrs('Customer.Example'));
      expect(judged).toEqual(['customer.example']);
    });

    it.each([
      ['wildcard', '*'],
      ['wildcard suffix', '*.example'],
      ['comma list', 'a.example,b.example'],
      ['array', ['a.example', 'b.example']],
      ['query injection', 'a.example&domain=b.example'],
      ['path traversal', '../other.example'],
      ['number', 5],
    ])('refuses a %s in the domain path parameter, judging and sending nothing', async (_name, value) => {
      const judged: string[] = [];
      await expect(gate(judged).admit(cdrs(value))).rejects.toBeInstanceOf(McpError);
      expect(judged).toEqual([]);
    });

    it('refuses target-domain "*" on /accesslog and /auditlog (reseller-wide wildcard no longer works)', async () => {
      const judged: string[] = [];
      for (const path of ['/accesslog', '/auditlog']) {
        await expect(gate(judged).admit({ ...accesslog({ 'target-domain': '*' }), pathTemplate: path }), path).rejects.toBeInstanceOf(McpError);
      }
      expect(judged).toEqual([]);
    });

    it('still allows naming one explicit domain on /accesslog, and judges both filters', async () => {
      const judged: string[] = [];
      await gate(judged).admit(accesslog({ 'target-domain': 'a.example', 'by-domain': 'b.example' }));
      expect(judged).toEqual(['a.example', 'b.example']);
    });

    it('write attempts are refused by the read-only policy before any tenant is judged', async () => {
      const judged: string[] = [];
      await expect(gate(judged).admit({
        kind: 'v2', method: 'DELETE', pathTemplate: '/domains/{domain}/users/{user}',
        pathParams: { domain: 'victim.example', user: '1001' }, queryParams: undefined,
      })).rejects.toBeInstanceOf(McpError);
      expect(judged).toEqual([]);
    });
  });
});

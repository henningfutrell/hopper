// Settings → Security controls in the UI (issue #3176 part 20), pure: the scopes of the controls and of the MCP registry's
// lists as text lines and back, the refusal of a line it cannot read, the servers as JSON, the summary of what applies to
// all the user's work, and the answers it takes.
import { describe, expect, it } from 'vitest';
import { effectiveSecurityControls, NO_SECURITY_CONTROLS } from '../../src/domain/security-controls.ts';
import { NO_MCP_REGISTRY } from '../../src/domain/mcp-registry.ts';
import {
  controlsSummary, formatControlScopes, formatServerLists, isMcpRegistryView, isSecurityControlsView, parseControlScopes, parseServerLists,
  parseServers, secretLine, serversText,
} from '../../ui/src/model/security-controls.ts';

describe('the Security controls panel', () => {
  it('writes each scope of its own as a line, and reads the lines back', () => {
    const s = { all: { fencing: true }, orgs: { octo: { toolPinning: true } }, repos: { 'octo/tools': { fencing: false, a2aGateway: true } }, machines: { 'm-1': { policyHook: true } } };
    const text = formatControlScopes(s);
    expect(text).toBe('org octo on:toolPinning\nrepo octo/tools off:fencing on:a2aGateway\nmachine m-1 on:policyHook');
    expect(parseControlScopes(text)).toEqual({ orgs: s.orgs, repos: s.repos, machines: s.machines });
    expect(parseControlScopes('\n# a note\n')).toEqual({ orgs: {}, repos: {}, machines: {} });
  });

  it('names the first line it cannot read, and why', () => {
    expect(parseControlScopes('team octo on:fencing')).toEqual({ error: 'Line 1: start with org, repo or machine, then its name' });
    expect(parseControlScopes('org octo on:fencing\nrepo tools on:fencing')).toEqual({ error: 'Line 2: a repository is owner/name' });
    expect(parseControlScopes('org octo on:shields')).toMatchObject({ error: expect.stringContaining('"on:shields" is not') });
    expect(parseControlScopes('org octo')).toMatchObject({ error: expect.stringContaining('name at least one control') });
  });

  it('says in one line what applies to all the work', () => {
    expect(controlsSummary(effectiveSecurityControls(NO_SECURITY_CONTROLS, {}))).toBe('Every control is off for all the work. A scope below can turn one on.');
    expect(controlsSummary(effectiveSecurityControls({ ...NO_SECURITY_CONTROLS, all: { fencing: true, mcpRegistry: true } }, {})))
      .toBe('On for all the work: tool-less fencing, MCP registry verification.');
  });

  it('takes only the answers of its routes', () => {
    expect(isSecurityControlsView({})).toBe(false);
    expect(isSecurityControlsView({ controls: NO_SECURITY_CONTROLS, effective: effectiveSecurityControls(NO_SECURITY_CONTROLS, {}) })).toBe(true);
    expect(isMcpRegistryView({})).toBe(false);
    expect(isMcpRegistryView({ registry: NO_MCP_REGISTRY, allowed: { servers: [], from: 'unset' }, secrets: {} })).toBe(true);
  });
});

describe('the MCP registry panel', () => {
  it('writes the lists as lines, all first, and reads them back; `all` alone is the empty list', () => {
    const r = { servers: {}, all: ['docs'], orgs: { octo: ['docs', 'search'] }, repos: { 'octo/tools': [] }, machines: { 'm-1': ['search'] } };
    const text = formatServerLists(r);
    expect(text).toBe('all docs\norg octo docs search\nrepo octo/tools\nmachine m-1 search');
    expect(parseServerLists(text)).toEqual({ all: ['docs'], orgs: r.orgs, repos: r.repos, machines: r.machines });
    expect(parseServerLists('')).toEqual({ orgs: {}, repos: {}, machines: {} });
    expect(parseServerLists('all')).toEqual({ all: [], orgs: {}, repos: {}, machines: {} });
  });

  it('names the first list line it cannot read', () => {
    expect(parseServerLists('team octo docs')).toEqual({ error: 'Line 1: start with all, org, repo or machine' });
    expect(parseServerLists('all docs\nall search')).toEqual({ error: 'Line 2: all is named twice' });
    expect(parseServerLists('repo tools docs')).toEqual({ error: 'Line 1: a repository is owner/name' });
    expect(parseServerLists('org octo do.cs')).toMatchObject({ error: expect.stringContaining('"do.cs" is no server name') });
  });

  it('reads the servers as a JSON object, and says why not', () => {
    const servers = { docs: { type: 'http' as const, url: 'https://mcp.example.com/', headers: ['authorization'] } };
    expect(parseServers(serversText(servers))).toEqual({ servers });
    expect(parseServers('')).toEqual({ servers: {} });
    expect(parseServers('[1]')).toEqual({ error: 'The servers are one JSON object: a name → its definition' });
    expect(parseServers('{')).toMatchObject({ error: expect.stringMatching(/^The servers are not JSON/) });
  });

  it('says a secret is set without its value', () => {
    expect(secretLine({ set: false })).toBe('Not set: the relay sends no value.');
    expect(secretLine({ set: true, last4: 'wxyz', setBy: 'an admin', setAt: '2026-12-04T10:00:00.000Z' })).toBe('Set (…wxyz), by an admin on 2026-12-04.');
  });
});

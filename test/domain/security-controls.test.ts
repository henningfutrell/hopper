// Issue #3176 part 1: the security controls — tool-less fencing, MCP tool pinning, MCP registry verification, the A2A
// gateway, prompt and context filters and the policy hook —, each off when never set, set for all the user's work, an
// org, a repository or a machine, the most specific scope winning.
import { describe, expect, it } from 'vitest';
import { NO_SECURITY_CONTROLS, SECURITY_CONTROLS, effectiveSecurityControls, normalSecurityControls, securityControlsCounts } from '../../src/domain/security-controls.ts';

describe('the security controls (issue #3176)', () => {
  it('are all off when never set, from nothing', () => {
    const e = effectiveSecurityControls(NO_SECURITY_CONTROLS, { repo: 'octo/tools', machine: 'box-1' });
    for (const c of SECURITY_CONTROLS) expect(e[c]).toEqual({ on: false, from: 'unset' });
  });

  it('take the most specific scope that sets a control: machine, then repository, then org, then all', () => {
    const s = normalSecurityControls({
      all: { fencing: true },
      orgs: { Octo: { toolPinning: true, fencing: false } },
      repos: { 'Octo/Tools': { fencing: true, mcpRegistry: true } },
      machines: { 'box-1': { mcpRegistry: false, a2aGateway: true } },
    });
    const e = effectiveSecurityControls(s, { repo: 'octo/tools', machine: 'box-1' });
    expect(e.fencing).toEqual({ on: true, from: 'repo' });
    expect(e.toolPinning).toEqual({ on: true, from: 'org' });
    expect(e.mcpRegistry).toEqual({ on: false, from: 'machine' });
    expect(e.a2aGateway).toEqual({ on: true, from: 'machine' });
    expect(e.promptFilters).toEqual({ on: false, from: 'unset' });
    expect(effectiveSecurityControls(s, { repo: 'octo/site' }).fencing).toEqual({ on: false, from: 'org' });
    expect(effectiveSecurityControls(s, { repo: 'other/site' }).fencing).toEqual({ on: true, from: 'all' });
    expect(effectiveSecurityControls(s, {}).toolPinning).toEqual({ on: false, from: 'unset' });
  });

  it('offers the raw text only with fencing on', () => {
    const s = normalSecurityControls({ all: { fencingRaw: true }, orgs: {}, repos: { 'octo/tools': { fencing: true } }, machines: {} });
    expect(effectiveSecurityControls(s, { repo: 'octo/site' }).fencingRaw).toEqual({ on: false, from: 'all' });
    expect(effectiveSecurityControls(s, { repo: 'octo/tools' }).fencingRaw).toEqual({ on: true, from: 'all' });
  });

  it('keeps names in lowercase and drops a scope that sets nothing', () => {
    const s = normalSecurityControls({ all: {}, orgs: { Octo: {} }, repos: { 'Octo/Tools': { policyHook: true } }, machines: { 'Box-1': {} } });
    expect(s).toEqual({ all: {}, orgs: {}, repos: { 'octo/tools': { policyHook: true } }, machines: {} });
    expect(securityControlsCounts(s)).toEqual({ orgs: 0, repos: 1, machines: 0, on: ['policyHook'] });
  });
});

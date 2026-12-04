// Issue #3164 part 12: an MCP-backed signal source. Pure: what a tool's answer comes to (the deliveries it lists, the items
// it refuses), a tool's pin, the Signal of an item and its request card.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MCP_SIGNALS, MCP_SIGNALS_MAX, mcpSignalsOfAnswer, mcpToolHash } from '../../src/domain/signal-mcp.ts';
import { webhookItem, webhookRequest, webhookSignal } from '../../src/domain/signal-webhook.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';

const room = { waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'] };
const read = (a: Parameters<typeof mcpSignalsOfAnswer>[0]) => {
  const r = mcpSignalsOfAnswer(a);
  if ('error' in r) throw new Error(r.error);
  return r;
};
const item = { id: 'alarm-1', title: 'Checkout errors', body: 'One call in twenty fails.', url: 'https://github.com/acme/shop/pull/12', labels: ['hopper:hot'], repo: 'acme/shop' };

describe('an MCP tool\'s answer as Signals (issue #3164 part 12)', () => {
  it('reads the items of structuredContent.signals', () => {
    const r = mcpSignalsOfAnswer({ content: [], structuredContent: { signals: [item] } });
    expect(r).toEqual({ deliveries: [expect.objectContaining({ id: 'alarm-1', title: 'Checkout errors', repo: 'acme/shop', links: [], labels: ['hopper:hot'] })], refused: [], cut: 0 });
  });

  it('reads a text content that is a JSON array, or an object with signals', () => {
    expect(read({ content: [{ type: 'text', text: JSON.stringify([item]) }] }).deliveries.map((d) => d.id)).toEqual(['alarm-1']);
    const two = read({ content: [{ type: 'text', text: JSON.stringify({ signals: [item, { ...item, id: 'alarm-2' }] }) }, { type: 'image', data: '', mimeType: 'image/png' }] });
    expect(two.deliveries.map((d) => d.id)).toEqual(['alarm-1', 'alarm-2']);
  });

  it('refuses an item that is no delivery, and says why; keeps the others', () => {
    const r = read({ content: [], structuredContent: { signals: [item, { id: 'x' }, { ...item, id: 'has space' }] } });
    expect(r.deliveries.map((d) => d.id)).toEqual(['alarm-1']);
    expect(r.refused).toHaveLength(2);
    expect(r.refused[0]).toMatch(/^item 2: title/);
  });

  it('an error answer, or an answer with no list, is an error', () => {
    expect(mcpSignalsOfAnswer({ isError: true, content: [{ type: 'text', text: 'no access' }] })).toEqual({ error: 'the tool answered an error: no access' });
    expect(mcpSignalsOfAnswer({ content: [{ type: 'text', text: 'hello' }] })).toEqual({ error: 'the tool answered no list of Signals: structuredContent.signals, or a text that is a JSON array or an object with signals' });
  });

  it('takes at most MCP_SIGNALS_MAX items of one answer, and counts the rest', () => {
    const many = Array.from({ length: MCP_SIGNALS_MAX + 3 }, (_, i) => ({ ...item, id: `a-${i}` }));
    const r = mcpSignalsOfAnswer({ content: [], structuredContent: { signals: many } });
    expect(r).toMatchObject({ cut: 3 });
    if ('deliveries' in r) expect(r.deliveries).toHaveLength(MCP_SIGNALS_MAX);
  });

  it('a tool\'s hash is the SHA-256 of its definition as JSON with its keys sorted, as the pin gateway\'s', () => {
    const tool = { name: 'open_alerts', inputSchema: { type: 'object', properties: {} }, description: 'Open alerts' };
    const sorted = '{"description":"Open alerts","inputSchema":{"properties":{},"type":"object"},"name":"open_alerts"}';
    expect(mcpToolHash(tool)).toBe(createHash('sha256').update(sorted).digest('hex'));
  });
});

describe('the Signal of an MCP item (issue #3164 part 12)', () => {
  it('is keyed by its kind, its source and its id; untrusted; its card and its job name the MCP tool', () => {
    const r = mcpSignalsOfAnswer({ content: [], structuredContent: { signals: [item] } });
    if (!('deliveries' in r)) throw new Error('no deliveries');
    const draft = webhookSignal('tickets', r.deliveries[0]!, room, MCP_SIGNALS);
    expect(draft).toMatchObject({
      key: 'mcp-signals:tickets:alarm-1', sourceType: 'mcp-signals', source: 'tickets', trust: 'pending', hot: true,
      provenance: { author: 'mcp-signals:tickets' }, links: [{ kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }],
    });
    const s: IntakeSignal = { ...draft, id: 'sig_1', jobIds: [], receivedAt: '2026-12-04T00:00:00.000Z' } as IntakeSignal;
    expect(webhookRequest(s).why).toEqual(['an MCP tool\'s answer: an external trigger, not of a trusted origin']);
    expect(webhookItem(s, { title: s.summary, body: 'x' }, { executor: 'test' }).prompt).toMatch(/^\[hopper signal\] This job comes from the answer of an MCP tool/);
  });
});

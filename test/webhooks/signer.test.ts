import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { sign, signedHeaders, verify } from '../../src/webhooks/index.ts';

describe('signer', () => {
  it('signs "<timestamp>.<body>" with HMAC-SHA256 as sha256=<hex>', () => {
    const expected = 'sha256=' + createHmac('sha256', 'k').update('123.{"a":1}').digest('hex');
    expect(sign('k', '123', '{"a":1}')).toBe(expected);
  });

  it('verifies a good signature and rejects a wrong secret, body, timestamp or shape', () => {
    const sig = sign('k', '123', 'body');
    expect(verify('k', '123', 'body', sig)).toBe(true);
    expect(verify('other', '123', 'body', sig)).toBe(false);
    expect(verify('k', '123', 'bodY', sig)).toBe(false);
    expect(verify('k', '124', 'body', sig)).toBe(false);
    expect(verify('k', '123', 'body', 'sha256=abc')).toBe(false);
    expect(verify('k', '123', 'body', '')).toBe(false);
  });
});

// Issue #3346: each signing mode, checked as a receiver of that scheme checks it, written here apart from the signer.
describe('signing modes', () => {
  const m = { id: 'd-1', timestamp: '1700000000', body: '{"a":1}' };
  const hmac = (key: string | Buffer, text: string, enc: 'hex' | 'base64' = 'hex') => createHmac('sha256', key).update(text).digest(enc);

  it('hopper (and no mode, a subscription from before): x-hopper-signature of "<timestamp>.<body>"', () => {
    const want = { 'x-hopper-signature': sign('k', m.timestamp, m.body) };
    expect(signedHeaders({ mode: 'hopper' }, 'k', m)).toEqual(want);
    expect(signedHeaders(undefined, 'k', m)).toEqual(want);
  });

  it('bearer: the secret as is in Authorization', () => {
    expect(signedHeaders({ mode: 'bearer' }, 'the-secret', m)).toEqual({ authorization: 'Bearer the-secret' });
  });

  it('github: X-Hub-Signature-256 of the raw body', () => {
    expect(signedHeaders({ mode: 'github' }, 'k', m)).toEqual({ 'x-hub-signature-256': `sha256=${hmac('k', m.body)}` });
  });

  it('standard-webhooks: webhook-id, webhook-timestamp, webhook-signature v1 of "<id>.<timestamp>.<body>", the key the base64 after whsec_', () => {
    const key = Buffer.from('c2VjcmV0LWtleS1ieXRlcw==', 'base64');
    const want = { 'webhook-id': m.id, 'webhook-timestamp': m.timestamp, 'webhook-signature': `v1,${hmac(key, `${m.id}.${m.timestamp}.${m.body}`, 'base64')}` };
    expect(signedHeaders({ mode: 'standard-webhooks' }, 'whsec_c2VjcmV0LWtleS1ieXRlcw==', m)).toEqual(want);
    expect(signedHeaders({ mode: 'standard-webhooks' }, 'c2VjcmV0LWtleS1ieXRlcw==', m)).toEqual(want);
  });

  it('stripe: t=<unix>,v1=<hmac of "<t>.<body>"> in Stripe-Signature, or the header named', () => {
    const value = `t=${m.timestamp},v1=${hmac('k', `${m.timestamp}.${m.body}`)}`;
    expect(signedHeaders({ mode: 'stripe' }, 'k', m)).toEqual({ 'stripe-signature': value });
    expect(signedHeaders({ mode: 'stripe', header: 'X-Signature' }, 'k', m)).toEqual({ 'x-signature': value });
  });
});

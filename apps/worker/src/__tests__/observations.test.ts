import { afterEach, it, expect, vi } from 'vitest';
import { httpFinding, normalizeDNSResponses } from '@tracepilot/shared';
import { dnsDohTool } from '../tools/dns-doh';
import { httpProbeTool } from '../tools/http-probe';
import { deriveSummaryFromEvidence } from '../agent/playbook-steps';
const logger = { info: vi.fn(), warn: vi.fn() } as any;
const env = { KV: { get: async () => null, put: async () => {} } } as any;
afterEach(() => vi.unstubAllGlobals());
const query = (resolver: string, ips: string[]) => ({
    resolver,
    recordType: 'A',
    latencyMs: 0,
    response: { Status: 0, Answer: ips.map((data) => ({ name: 'example.test.', data, type: 1, TTL: 60 })) },
});
it('compares equal-size sets by value, independent of order', () => {
    const a = '192.0.2.1',
        b = '192.0.2.2';
    expect(
        normalizeDNSResponses([query('cf', [a]), query('google', [b])], 'example.test').resolverComparison
            ?.differences,
    ).toEqual(['A']);
    expect(
        normalizeDNSResponses([query('cf', [a, b]), query('google', [b, a])], 'example.test')
            .resolverComparison?.mismatch,
    ).toBe(false);
});
it('preserves all resolver/family pairs', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
        const v6 = url.endsWith('=AAAA');
        return Response.json({
            Status: 0,
            Answer: [
                { name: 'example.test', TTL: 60, type: v6 ? 28 : 1, data: v6 ? '2001:db8::1' : '192.0.2.1' },
            ],
        });
    });
    const r = await dnsDohTool({ target: 'example.test' }, env, logger);
    expect(r.evidence?.payload.queries.map((q: any) => q.resolver + ':' + q.recordType).sort()).toEqual([
        'cloudflare:A',
        'cloudflare:AAAA',
        'google:A',
        'google:AAAA',
    ]);
    expect(r.evidence?.payload.records).toHaveLength(2);
});
it('reports network failure with a null status, observer and error', async () => {
    vi.stubGlobal('fetch', async () => {
        throw new Error('connection timed out');
    });
    const { evidence } = await httpProbeTool({ target: '192.0.2.1' }, env, logger);
    expect(evidence).toMatchObject({
        observer: 'cloudflare-worker',
        payload: { status: null, errorCode: 'Error' },
    });
    expect(deriveSummaryFromEvidence([evidence!]).whatFound).toEqual([httpFinding(evidence!.payload)]);
    expect(httpFinding(evidence!.payload)).toContain('No HTTP response received');
});

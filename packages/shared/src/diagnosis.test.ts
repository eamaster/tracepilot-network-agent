import { expect, it } from 'vitest';
import { diagnoseEvidence, dnsStats } from './diagnosis';
import { normalizeDNSResponses } from './normalizers/dns';
import type { EvidenceCard } from './schemas/evidence';

const card = (type: EvidenceCard['type'], payload: EvidenceCard['payload']): EvidenceCard => ({
    id: type,
    type,
    title: type,
    timestamp: new Date().toISOString(),
    sources: [],
    confidence: 'high',
    payload,
});
it.each([
    [200, 'Reachable from Cloudflare'],
    [403, 'Worker request refused'],
    [404, 'Page not found'],
    [429, 'Worker request rate limited'],
    [502, 'Server error returned'],
    [null, 'No HTTP response received'],
] as const)('interprets HTTP %s from the observer’s perspective', (status, title) => {
    const result = diagnoseEvidence([card('http', { status })]);
    expect(result.headline).toBe(title);
    expect(JSON.stringify(result.summary)).not.toMatch(/residential|reputation|HTTP 0/);
    expect(result.questions.join(' ')).not.toMatch(/redirect/i);
});
it('reserves redirect guidance for observed redirects with a destination', () => {
    const redirect = (status: number, location?: string) =>
        diagnoseEvidence([card('http', { status, headers: { location } })]).questions.join(' ');
    expect(redirect(302, '/next')).toMatch(/redirect/);
    expect(redirect(302)).not.toMatch(/redirect/);
    expect(redirect(304, '/next')).not.toMatch(/redirect/);
});
it('does not infer HTTP success from a TCP connection, popularity or missing evidence', () => {
    expect(
        diagnoseEvidence([
            card('radar', { ranking: { global: 1 } }),
            card('http', { tcpProbe: { ports: [{ port: 443, success: true }] } }),
        ]).tone,
    ).toBe('neutral');
    expect(diagnoseEvidence([]).headline).toBe('HTTP check unavailable');
});
it('counts unique addresses without dumping them into the summary or hiding partial queries', () => {
    const dns = normalizeDNSResponses(
        ['cloudflare', 'google'].map((resolver) => ({
            resolver,
            recordType: 'A',
            latencyMs: 0,
            response: { Status: 0, Answer: [{ type: 1, name: 'example.test', data: '192.0.2.1', TTL: 1 }] },
        })),
        'example.test',
    );
    expect(dnsStats(dns)).toMatchObject({ v4: 1, v6: 0, label: 'Resolvers agree' });
    expect(diagnoseEvidence([card('dns', dns)]).summary.whatFound.join(' ')).not.toContain('192.0.2.1');
    dns.queries![0].rcode = null;
    expect(dnsStats(dns).label).toBe('Partial DNS results');
});
it('distinguishes NXDOMAIN from empty answers and provider matches from failure records', () => {
    const dns = normalizeDNSResponses(
        [{ resolver: 'google', recordType: 'A', latencyMs: 5, response: { Status: 3 } }],
        'example.test',
    );
    expect(dnsStats(dns).label).toBe('Name not found');
    const ok = card('http', { status: 200 });
    expect(diagnoseEvidence([ok, card('check', { error: 'unavailable' })]).headline).toBe(
        'Reachable from Cloudflare',
    );
    expect(diagnoseEvidence([ok, card('reputation', { match: true })]).tone).toBe('warn');
});

import { mergeIdentityData } from './normalizers/identity';
it('accepts numeric RIPEstat ASNs and reports when provider data is missing', () => {
    const result = mergeIdentityData(null, null, { data: { asns: [13335] } }, '192.0.2.1');
    expect(result.asn?.number).toBe(13335);
    expect(result.degraded).toBe(true);
    expect(mergeIdentityData(null, null, null, '192.0.2.1').asn).toBeUndefined();
});

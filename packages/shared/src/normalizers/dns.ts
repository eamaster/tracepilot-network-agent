import type { DNSPayload } from '../schemas/evidence.js';

const names: Record<number, string> = {
    1: 'A',
    2: 'NS',
    5: 'CNAME',
    6: 'SOA',
    12: 'PTR',
    15: 'MX',
    16: 'TXT',
    28: 'AAAA',
};
export interface ResolverReply {
    resolver: string;
    recordType: string;
    latencyMs: number;
    error?: string;
    response?: { Status: number; Answer?: { type: number; name: string; data: string; TTL: number }[] };
}

export function normalizeDNSResponses(replies: ResolverReply[], domain: string): DNSPayload {
    const queries = replies.map(({ resolver, recordType, latencyMs, response, error }) => ({
        resolver,
        recordType,
        latencyMs,
        error,
        rcode: response?.Status ?? null,
        records: (response?.Answer ?? []).map((answer) => {
            const type = names[answer.type] ?? 'TYPE' + answer.type;
            let value = answer.data.trim();
            if (['A', 'AAAA', 'CNAME', 'PTR', 'NS'].includes(type))
                value = value.toLowerCase().replace(/\.$/, '');
            return { type, name: answer.name.toLowerCase().replace(/\.$/, ''), value, ttl: answer.TTL };
        }),
    }));
    const key = (r: { name: string; type: string; value: string }) =>
        JSON.stringify([r.name, r.type, r.value]);
    const differences: string[] = [];
    for (const family of new Set(queries.map((q) => q.recordType))) {
        const results = queries.filter((q) => q.recordType === family && q.rcode !== null);
        const signatures = results.map((q) =>
            JSON.stringify([q.rcode, [...new Set(q.records.map(key))].sort()]),
        );
        if (new Set(signatures).size > 1) differences.push(family);
    }
    const records = [...new Map(queries.flatMap((q) => q.records).map((r) => [key(r), r])).values()];
    const anomalies = queries
        .filter((q) => q.rcode !== 0)
        .map((q) => q.resolver + ' ' + q.recordType + ': ' + (q.error ?? 'RCODE ' + q.rcode));
    if (!records.length) anomalies.push('No DNS records found for ' + domain);
    return {
        queries,
        records,
        anomalies,
        resolverComparison: { mismatch: !!differences.length, differences },
    };
}

import type { DNSPayload } from '../schemas/evidence.js';

/**
 * DNS response normalization across different DoH providers
 */

interface DNSRecord {
    type: string;
    name: string;
    value: string;
    ttl?: number;
}

interface CloudflareDOHResponse {
    Status: number;
    Answer?: Array<{
        name: string;
        type: number;
        TTL: number;
        data: string;
    }>;
}

interface GoogleDOHResponse {
    Status: number;
    Answer?: Array<{
        name: string;
        type: number;
        TTL: number;
        data: string;
    }>;
}

const DNS_TYPES: Record<number, string> = {
    1: 'A',
    2: 'NS',
    5: 'CNAME',
    6: 'SOA',
    15: 'MX',
    16: 'TXT',
    28: 'AAAA',
};

function normalizeRecord(record: { name: string; type: number; TTL: number; data: string }): DNSRecord {
    return {
        type: DNS_TYPES[record.type] || `TYPE${record.type}`,
        name: record.name,
        value: record.data,
        ttl: record.TTL,
    };
}

export function normalizeDNSResponses(
    cloudflareResponse: CloudflareDOHResponse | null,
    googleResponse: GoogleDOHResponse | null,
    domain: string
): DNSPayload {
    const records: DNSRecord[] = [];
    const seenRecords = new Set<string>();

    // Merge records from both providers
    const cfRecords = cloudflareResponse?.Answer || [];
    const googleRecords = googleResponse?.Answer || [];

    for (const record of [...cfRecords, ...googleRecords]) {
        const normalized = normalizeRecord(record);
        const key = `${normalized.type}:${normalized.name}:${normalized.value}`;

        if (!seenRecords.has(key)) {
            seenRecords.add(key);
            records.push(normalized);
        }
    }

    // Compare resolvers
    const cfSet = new Set(cfRecords.map((r) => `${r.type}:${r.data}`));
    const googleSet = new Set(googleRecords.map((r) => `${r.type}:${r.data}`));

    const mismatch = cfRecords.length > 0 && googleRecords.length > 0 && cfSet.size !== googleSet.size;
    const anomalies: string[] = [];

    // Detect anomalies
    if (cloudflareResponse?.Status !== 0 && googleResponse?.Status !== 0) {
        anomalies.push('Both resolvers returned error status');
    } else if (cloudflareResponse?.Status !== 0) {
        anomalies.push('Cloudflare resolver error');
    } else if (googleResponse?.Status !== 0) {
        anomalies.push('Google resolver error');
    }

    if (records.length === 0) {
        anomalies.push(`No DNS records found for ${domain}`);
    }

    return {
        records,
        resolverComparison: {
            mismatch,
            details: mismatch ? 'Resolvers returned different results' : undefined,
        },
        anomalies: anomalies.length > 0 ? anomalies : undefined,
    };
}

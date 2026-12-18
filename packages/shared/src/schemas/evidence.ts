import { z } from 'zod';

/**
 * Evidence card schemas for diagnostic results
 */

export const EvidenceTypeSchema = z.enum([
    'check',
    'packet',
    'comparison',
    'dns',
    'identity',
    'http',
    'tls',
    'routing',
    'radar',
    'uptime',
    // New diagnostic tool types (Option A: minimal additions)
    'ripestat',    // RIPEstat routing/registry context (distinct from 'routing' = RIPE Atlas)
    'reputation',  // Spamhaus DROP and reputation lists
    'threat',      // URLhaus malicious URL intelligence
]);

export const ConfidenceLevelSchema = z.enum(['low', 'med', 'high']);

export const SourceProvenanceSchema = z.object({
    provider: z.string(),
    endpoint: z.string().optional(),
    queriedAt: z.string().datetime(),
});

export const EvidenceCardSchema = z.object({
    observer: z.enum(['cloudflare-worker','external-provider','local-capture']).optional(), // Older stored runs omit this field.
    observerLabel: z.string().optional(),
    id: z.string(),
    type: EvidenceTypeSchema,
    title: z.string(),
    sources: z.array(SourceProvenanceSchema),
    timestamp: z.string().datetime(),
    payload: z.record(z.any()), // Normalized data (type-specific)
    notes: z.string().optional(), // Agent interpretation
    confidence: ConfidenceLevelSchema,
    rawRef: z.string().optional(), // Internal reference to raw data (not exposed to frontend)
});

// Type exports
export type EvidenceType = z.infer<typeof EvidenceTypeSchema>;
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
export type SourceProvenance = z.infer<typeof SourceProvenanceSchema>;
export type EvidenceCard = z.infer<typeof EvidenceCardSchema>;

// DNS-specific payload schema
export const DNSRecordSchema = z.object({
    type: z.string(),
    name: z.string(),
    value: z.string(),
    ttl: z.number().optional(),
});

export const DNSPayloadSchema = z.object({
    records: z.array(DNSRecordSchema),
    queries: z.array(z.object({ resolver:z.string(), recordType:z.string(), latencyMs:z.number(), rcode:z.number().nullable(), error:z.string().optional(), records:z.array(DNSRecordSchema) })).optional(),
    resolverComparison: z
        .object({
            differences: z.array(z.string()).optional(),
            mismatch: z.boolean(),
            details: z.string().optional(),
        })
        .optional(),
    anomalies: z.array(z.string()).optional(),
});

// Identity payload schema
export const IdentityPayloadSchema = z.object({
    ip: z.string(),
    geo: z
        .object({
            country: z.string().optional(),
            region: z.string().optional(),
            city: z.string().optional(),
            lat: z.number().optional(),
            lon: z.number().optional(),
        })
        .optional(),
    asn: z
        .object({
            number: z.number().optional(),
            name: z.string().optional(),
            org: z.string().optional(),
        })
        .optional(),
    prefix: z.string().optional(),
    provenance: z.record(z.string()), // Which provider gave which field
    degraded: z.boolean().optional(), // True if some sources failed
    // Optional fields for folded tools (Option A)
    rdap: z.record(z.any()).optional(),      // RDAP registration/allocation context
    peeringdb: z.record(z.any()).optional(), // PeeringDB network/peering info
});

// HTTP probe payload schema
export const HTTPPayloadSchema = z.object({
    url: z.string(),
    status: z.number().int().min(100).max(599).nullable(),
    errorCode: z.string().optional(),
    statusText: z.string().optional(),
    headers: z.record(z.string()).optional(),
    timing: z
        .object({
            dns: z.number().optional(),
            connect: z.number().optional(),
            total: z.number(),
        })
        .optional(),
    redirectChain: z.array(z.string()).optional(),
    potentialBlock: z.boolean().optional(),
    blockReason: z.enum(['bot_protection', 'rate_limited', 'forbidden']).optional(),
    error: z.string().optional(),
    // Optional field for folded TCP probe tool (Option A)
    tcpProbe: z.record(z.any()).optional(), // TCP connectivity test results
});

// TLS payload schema (SSL Labs)
export const TLSPayloadSchema = z.object({
    host: z.string(), // SSL Labs uses host (not target) as job identifier
    protocols: z.array(z.string()), // e.g., ["TLSv1.2", "TLSv1.3"]
    cipherSuites: z.array(z.string()),
    grade: z.string().optional(), // SSL Labs grade (A+, A, B, etc.)
    weaknesses: z.array(z.string()).optional(),
    certExpiry: z.string().datetime().optional(),
    // Optional fields for folded deep TLS tools (Option A)
    sslLabs: z.record(z.any()).optional(),  // SSL Labs comprehensive assessment
    ctSearch: z.record(z.any()).optional(), // Certificate Transparency search results
});

// Routing payload schema (RIPE Atlas)
export const RoutingPayloadSchema = z.object({
    target: z.string(),
    measurementId: z.string(), // Actual measurement ID from Atlas API
    probeCount: z.number(),
    region: z.string().optional(),
    latency: z
        .object({
            min: z.number(),
            avg: z.number(),
            max: z.number(),
        })
        .optional(),
    packetLoss: z.number().optional(),
    pathDiversity: z.number().optional(), // Different AS paths seen
});

// Type exports for payloads
export type DNSPayload = z.infer<typeof DNSPayloadSchema>;
export type IdentityPayload = z.infer<typeof IdentityPayloadSchema>;
export type HTTPPayload = z.infer<typeof HTTPPayloadSchema>;
export type TLSPayload = z.infer<typeof TLSPayloadSchema>;
export type RoutingPayload = z.infer<typeof RoutingPayloadSchema>;

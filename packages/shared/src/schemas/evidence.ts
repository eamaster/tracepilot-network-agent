import { z } from 'zod';

/**
 * Evidence card schemas for diagnostic results
 */

export const EvidenceTypeSchema = z.enum([
    'dns',
    'identity',
    'http',
    'tls',
    'routing',
    'radar',
    'uptime',
]);

export const ConfidenceLevelSchema = z.enum(['low', 'med', 'high']);

export const SourceProvenanceSchema = z.object({
    provider: z.string(),
    endpoint: z.string().optional(),
    queriedAt: z.string().datetime(),
});

export const EvidenceCardSchema = z.object({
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
    resolverComparison: z
        .object({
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
});

// HTTP probe payload schema
export const HTTPPayloadSchema = z.object({
    url: z.string(),
    status: z.number().optional(),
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
    error: z.string().optional(),
});

// Type exports for payloads
export type DNSPayload = z.infer<typeof DNSPayloadSchema>;
export type IdentityPayload = z.infer<typeof IdentityPayloadSchema>;
export type HTTPPayload = z.infer<typeof HTTPPayloadSchema>;

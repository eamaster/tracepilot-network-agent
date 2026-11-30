import { z } from 'zod';
import { DIAGNOSTICS as C } from '../config.js';

const label = z.string().trim().min(1).max(C.maxText);
const frames = z.array(z.number().int().positive()).min(1).max(C.maxFrames);
const count = z.number().int().nonnegative();
const port = z.number().int().min(1).max(65535);
const base = z.object({
    frameNumbers: frames,
    timestampIso: z.string().datetime(),
    observationPoint: label,
    summaryText: label,
});
const endpoint = { dstIp: z.string().ip(), dstPort: port };
const dns = base
    .extend({
        category: z.literal('dns'),
        queryName: label,
        queryType: label,
        resolvedAddresses: z.array(z.string().ip()).max(C.maxFrames),
        rcode: count.nullable(),
        status: z.enum(['answered', 'nxdomain', 'servfail', 'no_reply']),
    })
    .strict();
const tcp = base
    .extend({
        category: z.literal('tcp'),
        ...endpoint,
        synCount: count,
        synAckObserved: z.boolean(),
        rstObserved: z.boolean(),
        rstBy: z.enum(['remote', 'local', 'unknown']).nullable(),
        retransmissionCount: count,
        status: z.enum(['established', 'reset', 'no_reply', 'incomplete']),
    })
    .strict();
const tls = base
    .extend({
        category: z.literal('tls'),
        ...endpoint,
        sni: label.nullable(),
        alertLevel: z.enum(['warning', 'fatal', 'unknown']),
        alertDescription: label,
        alertCode: count,
    })
    .strict();
const finding = z.discriminatedUnion('category', [dns, tcp, tls]);
export const LocalCaptureSummarySchema = z
    .object({
        schemaVersion: z.literal(1),
        captureTool: z.literal('tshark'),
        observationPoint: label,
        timeWindow: z
            .object({ startIso: z.string().datetime(), endIso: z.string().datetime(), durationMs: count })
            .strict(),
        targetFilter: label.nullable(),
        totalFramesInspected: count,
        findings: z.array(finding).max(C.maxFindings),
    })
    .strict()
    .superRefine((s, ctx) => {
        const start = Date.parse(s.timeWindow.startIso),
            end = Date.parse(s.timeWindow.endIso);
        const invalid = (message: string) => ctx.addIssue({ code: 'custom', message });
        if (end - start !== s.timeWindow.durationMs) invalid('Invalid capture interval');
        for (const f of s.findings) {
            if (
                f.observationPoint !== s.observationPoint ||
                f.frameNumbers.some((n) => n > s.totalFramesInspected) ||
                Date.parse(f.timestampIso) < start ||
                Date.parse(f.timestampIso) > end
            )
                invalid('Finding outside capture bounds');
            if ('status' in f && f.status === 'no_reply' && !f.summaryText.includes(C.noReply))
                invalid('Missing capture qualification');
        }
    });
export type LocalCaptureSummary = z.infer<typeof LocalCaptureSummarySchema>;
export type PacketFinding = z.infer<typeof finding>;

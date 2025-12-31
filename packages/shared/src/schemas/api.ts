import { z } from 'zod';
import { EvidenceCardSchema } from './evidence.js';
import { ToolCallSchema } from './tool.js';

/**
 * API request/response schemas for Worker endpoints
 */

// Chat request
export const ChatRequestSchema = z.object({
    symptom: z.string().min(1).max(500),
    sessionId: z.string().optional(),
    mode: z.enum(['playbook', 'llm']).default('playbook'),
    options: z
        .object({
            dnsRecordTypes: z.array(z.string()).optional(),
            atlasRegion: z.string().optional(),
        })
        .optional(),
});

// Chat SSE events
export const ChatEventSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('run.started'),
        data: z.object({ runId: z.string() }),
    }),
    z.object({
        type: z.literal('assistant.delta'),
        data: z.object({ text: z.string() }),
    }),
    z.object({
        type: z.literal('tool.started'),
        data: z.object({ tool: z.string(), target: z.string() }),
    }),
    z.object({
        type: z.literal('tool.result'),
        data: z.object({ evidence: EvidenceCardSchema }),
    }),
    z.object({
        type: z.literal('agent.summary'),
        data: z.object({
            whatChecked: z.array(z.string()),
            whatFound: z.array(z.string()),
            nextSteps: z.array(z.string()),
        }),
    }),
    z.object({
        type: z.literal('agent.needs_confirmation'),
        data: z.object({
            tools: z.array(z.string()),
            estimatedCost: z.string().optional(),
            reason: z.string(),
        }),
    }),
    z.object({
        type: z.literal('error'),
        data: z.object({ message: z.string(), code: z.string().optional() }),
    }),
]);

// Run storage schema
export const RunSchema = z.object({
    id: z.string(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    symptom: z.string(),
    target: z.string().optional(), // Parsed and SSRF-validated target
    mode: z.enum(['playbook', 'llm']),
    status: z.enum(['running', 'completed', 'failed', 'awaiting_confirmation']),
    evidence: z.array(EvidenceCardSchema),
    messages: z.array(
        z.object({
            role: z.enum(['user', 'assistant']),
            content: z.string(),
            timestamp: z.string().datetime(),
        })
    ),
    toolCalls: z.array(
        z.object({
            tool: z.string(),
            timestamp: z.string().datetime(),
            duration: z.number().optional(),
            success: z.boolean(),
        })
    ),
    summary: z
        .object({
            whatChecked: z.array(z.string()),
            whatFound: z.array(z.string()),
            nextSteps: z.array(z.string()),
        })
        .optional(),
    // Confirmation tracking
    confirmedTools: z.record(z.boolean()).optional(),
    // Async job tracking
    asyncJobs: z
        .record(
            z.object({
                tool: z.string(),
                attempts: z.number().default(0),
                lastChecked: z.string().datetime(),
                status: z.enum(['pending', 'in_progress', 'completed', 'timed_out', 'failed']),
                startedAt: z.string().datetime(),
                host: z.string().optional(), // For SSL Labs
                measurementId: z.string().optional(), // For RIPE Atlas
                target: z.string(),
            })
        )
        .optional(),
});

// Confirmation request
export const ConfirmationRequestSchema = z.object({
    runId: z.string(),
    sessionId: z.string().optional(), // Optional for frontend flexibility
    tools: z.array(z.string()), // Tool-specific confirmation
    confirmed: z.boolean(),
});

// Type exports
export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type ChatEvent = z.infer<typeof ChatEventSchema>;
export type Run = z.infer<typeof RunSchema>;
export type ConfirmationRequest = z.infer<typeof ConfirmationRequestSchema>;

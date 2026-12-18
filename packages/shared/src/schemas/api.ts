import {LocalCaptureSummarySchema} from './capture.js';
import { z } from 'zod';
import { EvidenceCardSchema } from './evidence.js';

/**
 * API request/response schemas for Worker endpoints
 */

// Chat request (discriminated union for clean mode separation)
export const ChatRequestSchema = z.discriminatedUnion('mode', [
    // Playbook mode (existing behavior)
    z.object({
        mode: z.literal('playbook'),
        localCapture: LocalCaptureSummarySchema.optional(),
        symptom: z.string().min(1).max(500),
        sessionId: z.string().optional(),
        options: z
            .object({
                dnsRecordTypes: z.array(z.string()).optional(),
                atlasRegion: z.string().optional(),
            })
            .optional(),
    }),
    // Agent mode (new - multi-turn conversation)
    z.object({
        mode: z.literal('agent'),
        sessionId: z.string(), // Required for agent mode
        message: z.string().min(1).max(1000),
        runId: z.string().optional(), // For continuing an existing run
        confirmedTools: z.array(z.string()).optional(), // Deep tool confirmation (Option A)
    }),
]);

// Chat SSE events
export const ChatEventSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('run.started'),
        data: z.object({
            runId: z.string(),
            sessionId: z.string().optional(), // For agent mode session tracking
        }),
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
        type: z.literal('app.action'),
        data: z.object({
            type: z.enum(['download_report', 'new_diagnostic', 'run_deep_diagnostics']),
            params: z.record(z.any()).optional(),
        }),
    }),
    z.object({
        type: z.literal('error'),
        data: z.object({ message: z.string(), code: z.string().optional() }),
    }),
]);


// Agent plan schema (LLM output for agent mode)
export const AgentPlanSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('assistant_response'),
        content: z.string(),
    }),
    z.object({
        action: z.literal('tool_requests'),
        tools: z.array(
            z.object({
                toolName: z.string(),
                input: z.record(z.any()),
                reasoning: z.string().optional(),
            })
        ),
    }),
    z.object({
        action: z.literal('needs_clarification'),
        question: z.string(),
    }),
    z.object({
        action: z.literal('app_actions'),
        actions: z.array(
            z.object({
                type: z.enum(['download_report', 'new_diagnostic', 'run_deep_diagnostics']),
                params: z.record(z.any()).optional(),
            })
        ),
    }),
]);

// Run storage schema
export const RunSchema = z.object({
    id: z.string(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    symptom: z.string(),
    target: z.string().optional(), // Parsed and SSRF-validated target
    mode: z.enum(['playbook', 'llm', 'agent']),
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
                status: z.enum(['pending', 'in_progress', 'completed', 'timed_out', 'failed', 'skipped']),
                startedAt: z.string().datetime(),
                error: z.string().optional(),
                skipReason: z.string().optional(),
                // Generic job identifier (returned by adapter.start)
                job: z.any().optional(),
                // Tool input used to start the job
                input: z.any().optional(),
                // Legacy fields (for backward compat)
                host: z.string().optional(), // For SSL Labs
                measurementId: z.string().optional(), // For RIPE Atlas
                target: z.string(),
            })
        )
        .optional(),
    // Log events for deep diagnostics tracking
    logEvents: z
        .array(
            z.object({
                timestamp: z.string(),
                toolName: z.string().optional(),
                status: z.string(),
                message: z.string(),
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
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

export const AiFailureSchema=z.enum(['missing_binding','model_error','parse_error','rate_limited','timeout']);
export type AiFailure=z.infer<typeof AiFailureSchema>;
export const HealthSchema=z.object({status:z.literal('ok'),aiAvailable:z.boolean().optional().default(false),aiModel:z.string().nullable().optional().default(null)});
export type WorkerHealth=z.infer<typeof HealthSchema>;

export type ChatResponse = {runId:string;target?:string;messages:Run['messages'];evidence:Run['evidence'];summary:NonNullable<Run['summary']>};

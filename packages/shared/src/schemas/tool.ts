import { z } from 'zod';
import { EvidenceCardSchema } from './evidence.js';

/**
 * Tool input/output schemas for the diagnostic tool system
 */

// Tool input schema (what the agent provides to a tool)
export const ToolInputSchema = z.object({
    target: z.string(), // Domain, IP, or URL
    options: z.record(z.any()).optional(), // Tool-specific options
});

// Tool output schema (what a tool returns)
export const ToolOutputSchema = z.object({
    success: z.boolean(),
    evidence: EvidenceCardSchema.optional(),
    error: z.string().optional(),
    requiresConfirmation: z.boolean().default(false), // Deep tests need user approval
    metadata: z
        .object({
            duration: z.number(), // Execution time in ms
            cached: z.boolean().default(false), // Required field with default
            estimatedCost: z.string().optional(), // For Atlas credit estimation
            jobId: z.string().optional(), // For async tools (SSL Labs, Atlas)
            pollState: z
                .object({
                    attempts: z.number(),
                    lastChecked: z.string().datetime(),
                    status: z.enum(['pending', 'in_progress', 'completed', 'timed_out', 'failed']),
                })
                .optional(),
        })
        .optional(),
});

// Tool call schema (for LLM mode)
export const ToolCallSchema = z.object({
    tool: z.string(),
    input: ToolInputSchema,
    reasoning: z.string().optional(), // Why the agent chose this tool
});

// Tool registry entry
export const ToolDefinitionSchema = z.object({
    name: z.string(),
    description: z.string(),
    category: z.enum(['default', 'deep']), // Default runs automatically, deep needs confirmation
    inputSchema: z.any(), // Zod schema for input validation
    estimatedDuration: z.number().optional(), // Expected duration in ms
    requiresSecret: z.string().optional(), // e.g., "RIPE_ATLAS_KEY"
});

// Type exports
export type ToolInput = z.infer<typeof ToolInputSchema>;
export type ToolOutput = z.infer<typeof ToolOutputSchema>;
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export type ToolMeta=Pick<ToolDefinition,'name'|'description'|'category'|'estimatedDuration'|'requiresSecret'>;

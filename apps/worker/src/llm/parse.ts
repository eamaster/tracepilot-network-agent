import type { Logger } from '../middleware/logging.js';
import { AgentPlanSchema, type AgentPlan } from '@tracepilot/shared';

/**
 * Parse LLM output and validate against AgentPlanSchema
 * Handles various LLM output formats robustly
 */
export function parseAgentPlan(rawOutput: string, logger: Logger): AgentPlan {
    // Extract JSON from markdown code blocks if present
    let jsonStr = rawOutput.trim();
    const codeBlockMatch = jsonStr.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (codeBlockMatch) {
        jsonStr = codeBlockMatch[1].trim();
    }

    try {
        let parsed = JSON.parse(jsonStr);

        // Handle array wrapper (common LLM quirk)
        if (Array.isArray(parsed)) {
            if (parsed.length === 0) {
                throw new Error('LLM returned empty array; expected single plan object');
            } else if (parsed.length === 1 && typeof parsed[0] === 'object' && parsed[0] !== null) {
                logger.warn('LLM returned array wrapper, unwrapping single element');
                parsed = parsed[0];
            } else {
                const preview = JSON.stringify(parsed).substring(0, 200);
                throw new Error(
                    `LLM returned array with ${parsed.length} elements; expected single plan object. First 200 chars: ${preview}`
                );
            }
        }

        // Validate with Zod schema
        const validated = AgentPlanSchema.parse(parsed);
        return validated;
    } catch (error) {
        logger.error('Failed to parse LLM output', {
            error: String(error),
            rawOutput: rawOutput.substring(0, 500), // Log first 500 chars
        });
        throw new Error(`LLM output validation failed: ${error}`);
    }
}

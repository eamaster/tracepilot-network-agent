import { z } from 'zod';

/**
 * Environment validation with zod
 * Required secrets crash the Worker if missing
 * Optional secrets gracefully disable features
 */

const EnvSchema = z.object({
    // Required secrets
    ALLOWED_ORIGINS: z.string().min(1),
    CF_RADAR_TOKEN: z.string().min(1),
    IPINFO_TOKEN: z.string().min(1),
    KV: z.any(), // KV namespace binding

    // Optional secrets (graceful degradation)
    GEMINI_API_KEY: z.string().optional(),
    RIPE_ATLAS_KEY: z.string().optional(),
    UPTIMEROBOT_KEY: z.string().optional(),
    DEBUG_RADAR: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function validateEnv(env: unknown): Env {
    try {
        return EnvSchema.parse(env);
    } catch (error) {
        if (error instanceof z.ZodError) {
            const missingRequired = error.errors
                .filter((e) => e.path.length > 0)
                .filter((e) => ['ALLOWED_ORIGINS', 'CF_RADAR_TOKEN', 'IPINFO_TOKEN', 'KV'].includes(String(e.path[0])))
                .map((e) => e.path[0]);

            if (missingRequired.length > 0) {
                throw new Error(
                    `FATAL: Missing required environment variables: ${missingRequired.join(', ')}. ` +
                    `Worker cannot start. Please set these secrets via 'wrangler secret put <NAME>'.`
                );
            }
        }
        throw error;
    }
}

/**
 * Check if optional features are available
 */
export function hasFeature(env: Env, feature: 'llm' | 'atlas' | 'uptime'): boolean {
    switch (feature) {
        case 'llm':
            return !!env.GEMINI_API_KEY;
        case 'atlas':
            return !!env.RIPE_ATLAS_KEY;
        case 'uptime':
            return !!env.UPTIMEROBOT_KEY;
    }
}

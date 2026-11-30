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

    // Optional secrets (graceful degradation)
    KV: z.any().optional(), // KV Namespace for caching
    AI: z.custom<{run:(model:string,input:unknown,options?:unknown)=>Promise<{response?:unknown}>}>().optional(),
    AI_MODEL_PRIMARY:z.string().optional(), AI_MODEL_FALLBACK:z.string().optional(), AI_MODEL_LIGHT:z.string().optional(),
    RIPE_ATLAS_KEY: z.string().optional(), // Optional RIPE Atlas key for deep diagnostics
    UPTIMEROBOT_KEY: z.string().optional(), // Optional UptimeRobot key for uptime checks
    DEBUG_RADAR: z.string().optional(), // Enable debug logging for Radar tool (set to "true")
    URLHAUS_AUTH_KEY: z.string().optional(), // Optional URLhaus API key for threat intelligence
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
            return !!env.AI;
        case 'atlas':
            return !!env.RIPE_ATLAS_KEY;
        case 'uptime':
            return !!env.UPTIMEROBOT_KEY;
    }
}

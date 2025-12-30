import type { Env } from '../env.js';
import { CONFIG } from '@tracepilot/shared';

/**
 * KV-backed rate limiter using sliding window
 */

interface RateLimitState {
    requests: number[];
    lastReset: number;
}

export async function rateLimitMiddleware(
    request: Request,
    env: Env,
    sessionId?: string
): Promise<Response | null> {
    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    const key = `ratelimit:${clientIP}:${sessionId || 'anonymous'}`;

    const now = Date.now();
    const windowMs = CONFIG.RATE_LIMIT.WINDOW_SECONDS * 1000;

    // Get current state from KV
    const stateJson = await env.KV.get(key);
    let state: RateLimitState = stateJson
        ? JSON.parse(stateJson)
        : { requests: [], lastReset: now };

    // Remove requests outside the sliding window
    state.requests = state.requests.filter((timestamp) => now - timestamp < windowMs);

    // Check if limit exceeded
    if (state.requests.length >= CONFIG.RATE_LIMIT.MAX_REQUESTS) {
        const oldestRequest = Math.min(...state.requests);
        const retryAfter = Math.ceil((windowMs - (now - oldestRequest)) / 1000);

        return new Response(
            JSON.stringify({
                error: 'Rate limit exceeded',
                message: `Too many requests. Please try again in ${retryAfter} seconds.`,
                retryAfter,
            }),
            {
                status: 429,
                headers: {
                    'Content-Type': 'application/json',
                    'Retry-After': String(retryAfter),
                },
            }
        );
    }

    // Add current request
    state.requests.push(now);

    // Save state to KV with TTL
    await env.KV.put(key, JSON.stringify(state), {
        expirationTtl: CONFIG.RATE_LIMIT.WINDOW_SECONDS + 60,
    });

    return null; // Continue to next middleware
}

import type { Env } from '../env.js';

/**
 * CORS middleware with exact origin matching
 * GitHub Pages origin: https://username.github.io (NO path component)
 */

export function corsMiddleware(request: Request, env: Env): Response | null {
    const origin = request.headers.get('Origin');
    const method = request.method;

    // Parse allowed origins from env
    const allowedOrigins = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());

    // Handle preflight OPTIONS request
    if (method === 'OPTIONS') {
        if (!origin || !allowedOrigins.includes(origin)) {
            return new Response('CORS: Origin not allowed', {
                status: 403,
                headers: { 'Content-Type': 'text/plain' },
            });
        }

        return new Response(null, {
            status: 204,
            headers: {
                'Access-Control-Allow-Origin': origin,
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                'Access-Control-Max-Age': '86400',
            },
        });
    }

    // Validate origin for actual requests
    if (origin && !allowedOrigins.includes(origin)) {
        return new Response(JSON.stringify({ error: 'CORS: Origin not allowed' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
        });
    }

    return null; // Continue to next middleware
}

/**
 * Add CORS headers to response
 */
export function addCORSHeaders(response: Response, origin: string | null, allowedOrigins: string[]): Response {
    if (!origin || !allowedOrigins.includes(origin)) {
        return response;
    }

    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');

    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

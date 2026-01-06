/**
 * Centralized configuration for TracePilot
 * All timeouts, TTLs, limits, and constants in one place
 */

export const CONFIG = {
    // Cache TTLs (in seconds)
    CACHE_TTL: {
        DNS: 5 * 60, // 5 minutes
        IDENTITY: 24 * 60 * 60, // 1 day
        RADAR: 30 * 60, // 30 minutes
        UPTIME_ROBOT: 10 * 60, // 10 minutes
        RUN_STORAGE: 7 * 24 * 60 * 60, // 7 days
        SESSION: 24 * 60 * 60, // 24 hours (agent conversation sessions)
    },

    // Rate limiting
    RATE_LIMIT: {
        WINDOW_SECONDS: 60,
        MAX_REQUESTS: 30,
    },

    // Request timeouts (in milliseconds)
    TIMEOUT: {
        DNS_DOH: 5000,
        IDENTITY_API: 10000,
        RADAR_API: 10000,
        HTTP_PROBE: 15000,
        SSL_LABS: 120000,
        RIPE_ATLAS: 10000,
        UPTIME_ROBOT: 8000,
    },

    // Bounded polling for async tools
    POLLING: {
        MAX_ATTEMPTS: 20,
        TIMEOUT_WINDOW_MS: 5 * 60 * 1000, // 5 minutes
        INTERVAL_MS: 5000, // Poll every 5 seconds
    },

    // HTTP probe limits
    HTTP_PROBE: {
        MAX_REDIRECTS: 5,
        MAX_RESPONSE_SIZE: 1024 * 1024, // 1MB
    },

    // RIPE Atlas region presets (limit probe count for free tier)
    ATLAS_REGIONS: {
        GLOBAL_LIGHT: { probeCount: 5, description: 'Light global coverage' },
        GLOBAL_MEDIUM: { probeCount: 10, description: 'Medium global coverage' },
        NORTH_AMERICA: { probeCount: 8, description: 'North America focus' },
        EUROPE: { probeCount: 8, description: 'Europe focus' },
        ASIA_PACIFIC: { probeCount: 8, description: 'Asia-Pacific focus' },
    },

    // SSRF protection: blocked IP ranges
    SSRF_BLOCKLIST: {
        // IPv4 private ranges (RFC1918)
        IPV4_PRIVATE: [
            '10.0.0.0/8',
            '172.16.0.0/12',
            '192.168.0.0/16',
        ],
        // IPv4 special ranges
        IPV4_SPECIAL: [
            '0.0.0.0/8', // Current network
            '127.0.0.0/8', // Loopback
            '169.254.0.0/16', // Link-local
            '224.0.0.0/4', // Multicast
            '240.0.0.0/4', // Reserved
            '255.255.255.255/32', // Broadcast
        ],
        // IPv6 special ranges
        IPV6_SPECIAL: [
            '::1/128', // Loopback
            'fe80::/10', // Link-local
            'fc00::/7', // Unique local
            'ff00::/8', // Multicast
        ],
    },

    // Sensitive header patterns to redact from storage
    SENSITIVE_HEADERS: [
        'authorization',
        'cookie',
        'set-cookie',
        'x-api-key',
        'x-auth-token',
        'cf-ray', // Can leak CF infrastructure info
    ],

    // Secret detection patterns (warn user if input matches)
    SECRET_PATTERNS: [
        /sk-[a-zA-Z0-9]{32,}/i, // OpenAI-style keys
        /[a-f0-9]{32,64}/i, // Generic hex tokens
        /Bearer\s+[a-zA-Z0-9\-_]+\.[a-zA-Z0-9\-_]+/i, // JWT tokens
    ],
} as const;

export type AtlasRegionPreset = keyof typeof CONFIG.ATLAS_REGIONS;

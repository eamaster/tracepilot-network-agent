/**
 * Rate limiting utilities for diagnostic tools
 * Implements token bucket and semaphore patterns
 */

interface TokenBucketConfig {
    maxTokens: number;
    refillRate: number; // tokens per second
    refillInterval: number; // milliseconds
}

/**
 * Token bucket rate limiter
 * Allows bursts up to maxTokens, then refills at a steady rate
 */
export class TokenBucket {
    private tokens: number;
    private lastRefill: number;
    private config: TokenBucketConfig;

    constructor(config: TokenBucketConfig) {
        this.config = config;
        this.tokens = config.maxTokens;
        this.lastRefill = Date.now();
    }

    /**
     * Try to consume a token
     * Returns true if successful, false if rate limited
     */
    async consume(count = 1): Promise<boolean> {
        this.refill();

        if (this.tokens >= count) {
            this.tokens -= count;
            return true;
        }

        return false;
    }

    /**
     * Refill tokens based on time elapsed
     */
    private refill(): void {
        const now = Date.now();
        const elapsed = now - this.lastRefill;
        const tokensToAdd = (elapsed / this.config.refillInterval) * this.config.refillRate;

        this.tokens = Math.min(this.config.maxTokens, this.tokens + tokensToAdd);
        this.lastRefill = now;
    }

    /**
     * Get current token count (for debugging)
     */
    getTokens(): number {
        this.refill();
        return Math.floor(this.tokens);
    }
}

/**
 * Semaphore for concurrency control
 * Limits number of concurrent operations
 */
export class ConcurrencySemaphore {
    private maxConcurrent: number;
    private current: number;
    private queue: Array<() => void>;

    constructor(maxConcurrent: number) {
        this.maxConcurrent = maxConcurrent;
        this.current = 0;
        this.queue = [];
    }

    /**
     * Acquire a slot (wait if at limit)
     */
    async acquire(): Promise<void> {
        if (this.current < this.maxConcurrent) {
            this.current++;
            return Promise.resolve();
        }

        // Wait for a slot to become available
        return new Promise<void>((resolve) => {
            this.queue.push(resolve);
        });
    }

    /**
     * Release a slot and process queue
     */
    release(): void {
        this.current--;

        if (this.queue.length > 0) {
            const next = this.queue.shift();
            if (next) {
                this.current++;
                next();
            }
        }
    }

    /**
     * Execute a function with semaphore protection
     */
    async execute<T>(fn: () => Promise<T>): Promise<T> {
        await this.acquire();
        try {
            return await fn();
        } finally {
            this.release();
        }
    }

    /**
     * Get current stats (for debugging)
     */
    getStats(): { current: number; max: number; queued: number } {
        return {
            current: this.current,
            max: this.maxConcurrent,
            queued: this.queue.length,
        };
    }
}

/**
 * Predefined rate limiters for various services
 */
export const RateLimiters = {
    // RIPEstat: 6-8 concurrent requests per IP
    ripestat: new ConcurrencySemaphore(6),

    // PeeringDB: 20 requests per minute (anonymous)
    peeringdb: new TokenBucket({
        maxTokens: 20,
        refillRate: 20 / 60, // 20 per 60 seconds
        refillInterval: 1000, // refill every second
    }),

    // SSLMate CT Search: 100 queries per hour (free tier)
    ctSearch: new TokenBucket({
        maxTokens: 100,
        refillRate: 100 / 3600, // 100 per hour
        refillInterval: 1000,
    }),

    // URLhaus: Conservative rate limit (API doesn't specify, be careful)
    urlhaus: new TokenBucket({
        maxTokens: 30,
        refillRate: 30 / 60, // 30 per minute
        refillInterval: 1000,
    }),

    // SSL Labs: Very conservative (assessments are slow anyway)
    sslLabs: new TokenBucket({
        maxTokens: 5,
        refillRate: 5 / 300, // 5 per 5 minutes
        refillInterval: 1000,
    }),
};

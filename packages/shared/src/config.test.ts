import { describe, it, expect } from 'vitest';
import { CONFIG } from './config.js';

describe('Shared Config', () => {
    it('should have basic security configuration', () => {
        expect(CONFIG.SSRF_BLOCKLIST).toBeDefined();
        expect(Array.isArray(CONFIG.SSRF_BLOCKLIST.IPV4_PRIVATE)).toBe(true);
        expect(Array.isArray(CONFIG.SENSITIVE_HEADERS)).toBe(true);
    });

    it('should have cache TTLs defined', () => {
        expect(CONFIG.CACHE_TTL.DNS).toBeGreaterThan(0);
        expect(CONFIG.CACHE_TTL.IDENTITY).toBeGreaterThan(0);
    });
});

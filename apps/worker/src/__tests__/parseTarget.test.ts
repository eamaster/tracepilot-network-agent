import { describe, it, expect } from 'vitest';

describe('parseTarget function', () => {
    // Test the parseTarget regex patterns
    it('should parse domain itwiki.ir', () => {
        const symptom = 'itwiki.ir';

        // Domain pattern from playbook.ts
        const domainMatch = symptom.match(/\b([a-z0-9-]+\.)+[a-z]{2,}\b/i);

        expect(domainMatch).toBeTruthy();
        if (domainMatch) {
            expect(domainMatch[0]).toBe('itwiki.ir');
        }
    });

    it('should parse domain google.com', () => {
        const symptom = 'google.com';
        const domainMatch = symptom.match(/\b([a-z0-9-]+\.)+[a-z]{2,}\b/i);

        expect(domainMatch).toBeTruthy();
        if (domainMatch) {
            expect(domainMatch[0]).toBe('google.com');
        }
    });
});

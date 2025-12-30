import { CONFIG } from '@tracepilot/shared';

/**
 * Input validation and secret detection
 */

export function detectSecretInInput(input: string): { detected: boolean; pattern?: string } {
    for (const pattern of CONFIG.SECRET_PATTERNS) {
        if (pattern.test(input)) {
            return { detected: true, pattern: pattern.source };
        }
    }
    return { detected: false };
}

/**
 * Sanitize user input
 */
export function sanitizeInput(input: string, maxLength: number = 500): string {
    // Trim and limit length
    let sanitized = input.trim().slice(0, maxLength);

    // Remove any null bytes
    sanitized = sanitized.replace(/\0/g, '');

    return sanitized;
}

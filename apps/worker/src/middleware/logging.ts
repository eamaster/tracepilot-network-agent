import { CONFIG } from '@tracepilot/shared';

/**
 * Structured logging with automatic redaction of sensitive data
 */

interface LogContext {
    requestId: string;
    method?: string;
    path?: string;
    duration?: number;
    status?: number;
    error?: string;
    [key: string]: unknown;
}

const REDACT_PATTERN = new RegExp(
    `(${CONFIG.SENSITIVE_HEADERS.join('|')}|password|secret|token|key)`,
    'i'
);

function redactSensitive(obj: Record<string, any>): Record<string, any> {
    const redacted: Record<string, any> = {};

    for (const [key, value] of Object.entries(obj)) {
        if (REDACT_PATTERN.test(key)) {
            redacted[key] = '[REDACTED]';
        } else if (typeof value === 'object' && value !== null) {
            redacted[key] = redactSensitive(value);
        } else {
            redacted[key] = value;
        }
    }

    return redacted;
}

export class Logger {
    constructor(private requestId: string) { }

    private log(level: string, message: string, context?: Partial<LogContext>) {
        const logData = {
            level,
            message,
            requestId: this.requestId,
            timestamp: new Date().toISOString(),
            ...redactSensitive(context || {}),
        };

        console.log(JSON.stringify(logData));
    }

    info(message: string, context?: Partial<LogContext>) {
        this.log('INFO', message, context);
    }

    warn(message: string, context?: Partial<LogContext>) {
        this.log('WARN', message, context);
    }

    error(message: string, context?: Partial<LogContext>) {
        this.log('ERROR', message, context);
    }
}

export function generateRequestId(): string {
    return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

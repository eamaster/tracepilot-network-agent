import type { AiFailure } from '@tracepilot/shared';
const messages: Record<AiFailure, string> = {
    missing_binding: 'Workers AI is not configured on this Worker.',
    model_error: 'The configured AI models could not complete this request.',
    parse_error: 'The model returned an unreadable answer.',
    rate_limited: 'The AI request or quota limit was reached.',
    timeout: 'The AI provider timed out.',
};
export class AiError extends Error {
    constructor(readonly code: AiFailure) {
        super(messages[code]);
    }
}
export function classify(error: unknown): AiError {
    if (error instanceof AiError) return error;
    const detail = String(error) + ' ' + (error as { status?: number } | null)?.status;
    if (/429|rate.limit|quota|allocation|neurons.*exceeded/i.test(detail))
        return new AiError('rate_limited');
    if (/timeout|timed out|abort/i.test(detail)) return new AiError('timeout');
    return new AiError('model_error');
}

import type { ChatEvent } from '@tracepilot/shared';

/**
 * SSE event encoder
 * Format: data: {JSON}\n\n
 */
export class SSEEncoder {
    static encode(event: ChatEvent): string {
        return `data: ${JSON.stringify(event)}\n\n`;
    }

    static encodeComment(text: string): string {
        return `: ${text}\n\n`;
    }

    static encodeKeepAlive(): string {
        return `: keepalive\n\n`;
    }
}

/**
 * Create SSE-compatible WritableStream
 */
export function createSSEStream(): { readable: ReadableStream; writer: WritableStreamDefaultWriter<string> } {
    const { readable, writable } = new TransformStream<string, Uint8Array>({
        transform(chunk, controller) {
            controller.enqueue(new TextEncoder().encode(chunk));
        },
    });

    return {
        readable,
        writer: writable.getWriter(),
    };
}

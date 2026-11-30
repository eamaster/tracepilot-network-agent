import { describe, it, expect, vi } from 'vitest';
import { parseAgentPlan } from '../parse';
import type { Logger } from '../../middleware/logging';

describe('parseAgentPlan', () => {
    const mockLogger: Logger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    } as any;

    it('should parse object plan', () => {
        const input = '{"action":"assistant_response","content":"test"}';
        const result = parseAgentPlan(input, mockLogger);
        expect(result.action).toBe('assistant_response');
        if (result.action === 'assistant_response') {
            expect(result.content).toBe('test');
        }
    });

    it('should parse fenced codeblock plan', () => {
        const input = '```json\n{"action":"assistant_response","content":"test"}\n```';
        const result = parseAgentPlan(input, mockLogger);
        expect(result.action).toBe('assistant_response');
    });

    it('should unwrap array-of-one plan', () => {
        const input = '[{"action":"assistant_response","content":"test"}]';
        const result = parseAgentPlan(input, mockLogger);
        expect(result.action).toBe('assistant_response');
        expect(mockLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('array wrapper')
        );
    });

    it('should reject empty array', () => {
        const input = '[]';
        expect(() => parseAgentPlan(input, mockLogger)).toThrow('empty array');
    });

    it('should reject array-of-many plan', () => {
        const input =
            '[{"action":"assistant_response","content":"a"},{"action":"assistant_response","content":"b"}]';
        expect(() => parseAgentPlan(input, mockLogger)).toThrow('array with 2 elements');
    });

    it('should preserve a plain-text answer', () => {
        const input = 'This is not JSON';
        expect(parseAgentPlan(input, mockLogger)).toEqual({action:'assistant_response',content:input});
    });

    it('should handle tool_requests action', () => {
        const input = JSON.stringify({
            action: 'tool_requests',
            tools: [
                {
                    toolName: 'identity',
                    input: { target: '1.1.1.1' },
                    reasoning: 'Check IP',
                },
            ],
        });
        const result = parseAgentPlan(input, mockLogger);
        expect(result.action).toBe('tool_requests');
    });

    it('should handle needs_clarification action', () => {
        const input = JSON.stringify({
            action: 'needs_clarification',
            question: 'What error are you seeing?',
        });
        const result = parseAgentPlan(input, mockLogger);
        expect(result.action).toBe('needs_clarification');
    });
});

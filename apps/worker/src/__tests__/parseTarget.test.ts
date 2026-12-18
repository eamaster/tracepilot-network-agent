import { it, expect } from 'vitest';
import { parseTarget, targetURL } from '@tracepilot/shared';

it.each([
    ['itwiki.ir', 'itwiki.ir'],
    ['google.com slow in Asia', 'google.com'],
    ['httpbin.org', 'httpbin.org'],
    ['192.0.2.1', '192.0.2.1'],
    ['example.test/path', 'https://example.test/path'],
    ['Open https://example.test/a?b=1#private', 'https://example.test/a?b=1'],
    ['999.1.1.1', null],
    ['ftp://example.test', null],
    ['https://user:password@example.test', null],
    ['just words', null],
])('extracts the intended public target from %s', (input, expected) => {
    expect(parseTarget(input)).toBe(expected);
});
it('adds the default scheme even to hosts starting with http', () => {
    expect(targetURL('httpbin.org').href).toBe('https://httpbin.org/');
});

#!/usr/bin/env node
import { access, writeFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { parseArgs, promisify } from 'node:util';
import { DIAGNOSTICS as C } from '@tracepilot/shared';
import { correlate } from './parser.js';

async function main() {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            target: { type: 'string' },
            observer: { type: 'string' },
            out: { type: 'string' },
            serve: { type: 'boolean' },
        },
    });
    if (positionals.length !== 2 || positionals[0] !== 'analyze')
        throw new Error(
            'Usage: tracepilot-capture analyze file.pcapng [--target host] [--observer label] [--out summary.json] [--serve]',
        );
    const file = resolve(positionals[1]);
    if (!['.pcapng', '.pcap', '.cap'].includes(extname(file).toLowerCase()) || !(await stat(file)).isFile())
        throw new Error('Select a saved capture file');
    await access(file);
    const args = [
        '-r',
        file,
        '-n',
        '-T',
        'fields',
        '-E',
        'separator=/t',
        '-E',
        'occurrence=a',
        '-E',
        'aggregator=,',
        ...C.fields.flatMap((f) => ['-e', f]),
    ];
    const { stdout } = await promisify(execFile)(process.env.TSHARK_PATH || 'tshark', args, {
        timeout: C.tsharkTimeoutMs,
        maxBuffer: C.tsharkBuffer,
    });
    const summary = JSON.stringify(
        correlate(stdout, values.target ?? null, values.observer ?? 'Local device'),
        null,
        2,
    );
    if (Buffer.byteLength(summary) > C.maxBytes)
        throw new Error('Summary exceeds import limit. Select a smaller capture or specify --target.');
    if (values.out) await writeFile(values.out, summary, { flag: 'wx' });
    else console.log(summary);
    if (values.serve) {
        const origin = new URL(process.env.TRACEPILOT_ORIGIN || C.origin).origin;
        const server = createServer((req, res) => {
            if (req.method !== 'GET' || req.url !== '/summary' || req.headers.origin !== origin) {
                res.writeHead(403).end();
                return;
            }
            res.writeHead(200, {
                'Access-Control-Allow-Origin': origin,
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
            }).end(summary);
        });
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            if (addr && typeof addr !== 'string')
                console.error('Preview at http://127.0.0.1:' + addr.port + '/summary');
        });
    }
}
main().catch((error) => {
    console.error(
        error.code === 'ENOENT'
            ? 'File or TShark unavailable. Check the capture path and install Wireshark CLI tools or set TSHARK_PATH.'
            : error.message,
    );
    process.exitCode = 1;
});

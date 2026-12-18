import type { Run, ToolMeta } from '@tracepilot/shared';
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';

export async function request(path: string, options: RequestInit = {}) {
    const res = await fetch(API_BASE_URL + '/api/' + path, { cache: 'no-store', ...options });
    if (!res.ok) {
        const { error } = await res.json().catch(() => ({}));
        throw new Error(
            typeof error === 'string' ? error : 'Request failed (HTTP ' + res.status + '). Please retry.',
        );
    }
    return res;
}

export async function getRun(id: string, signal: AbortSignal): Promise<Run> {
    return (await request('run/' + encodeURIComponent(id), { signal })).json();
}

export async function getTools(signal: AbortSignal): Promise<ToolMeta[]> {
    return (await (await request('tools', { signal })).json()).tools;
}

export async function getReport(id: string) {
    const markdown = await (await request('report/' + encodeURIComponent(id))).text();
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'TracePilot-' + id + '.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

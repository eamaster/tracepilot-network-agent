import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import manifest from '../../../package.json';
import { projectLinks } from '../projectLinks';
import { ProjectSupport } from '../src/components/ProjectSupport';

const links = projectLinks(manifest)!;
const full_name = new URL(manifest.repository.url).pathname.slice(1);

it('keeps the reviewed public destinations consistent across the app, README and funding file', () => {
    const read = (path: string) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
    const readme = read('README.md');
    expect(full_name).toBe('eamaster/' + manifest.name);
    expect(projectLinks(manifest, { full_name, visibility: 'public' })).toEqual(links);
    expect(links.donation).toBeTruthy();
    expect(read('.github/FUNDING.yml').trim()).toBe('custom: ' + JSON.stringify([links.donation]));
    expect(readme).toContain('[Support this project](' + links.donation + ')');
    expect(readme).toContain('[Star on GitHub](' + links.repository + ')');
});

it('omits support on a private, internal, unknown or different repository', () => {
    for (const visibility of ['private', 'internal', '']) {
        expect(projectLinks(manifest, { full_name, visibility })).toBeNull();
    }
    expect(projectLinks(manifest, { full_name: 'someone/fork', visibility: 'public' })).toBeNull();
});

it('rejects altered hosts, userinfo, insecure protocols, redirects and embedded paths', () => {
    for (const change of [
        (url: string) => url.replace('https:', 'http:'),
        (url: string) => url.replace('://', '://user@'),
        (url: string) => url.replace('.io/', '.io.invalid/').replace('.com/', '.com.invalid/'),
        (url: string) => url + '?next=https://example.org',
        (url: string) => url + '/../other',
        () => 'javascript:void(0)',
    ]) {
        const repository = { url: change(manifest.repository.url) };
        const funding = { url: change(manifest.funding.url) };
        expect(projectLinks({ ...manifest, repository })).toBeNull();
        expect(projectLinks({ ...manifest, funding })?.donation).toBeNull();
    }
});

it('renders a closed dialog with ordinary isolated links and no external scripts or forms', () => {
    const html = renderToStaticMarkup(<ProjectSupport links={links} />);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('Support Independent Innovation');
    expect(html).toContain('Dreamwebapp');
    expect(html).not.toMatch(/<dialog[^>]* open|<script|<iframe|<form[^>]* action=/);
    const anchors = html.match(/<a [^>]*>/g) ?? [];
    expect(anchors).toHaveLength(3);
    for (const anchor of anchors) {
        expect(anchor).toContain('target="_blank"');
        expect(anchor).toContain('rel="noopener noreferrer"');
        expect([links.repository, links.donation]).toContain(anchor.match(/href="([^"]+)"/)?.[1]);
    }
});

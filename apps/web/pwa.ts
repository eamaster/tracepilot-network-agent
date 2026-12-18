import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import type { Plugin } from 'vite';

const background = '#09121f';
const logo = 'tracepilot-mark.svg';
const manifest = 'manifest.webmanifest';
const iconFile = (size: number) => 'icon-' + size + '.png';

/** Generate install icons and a content-versioned, closed list of public shell files at build time. */
export function pwa(): Plugin {
    let root: string;
    return {
        name: 'tracepilot-pwa',
        apply: 'build',
        enforce: 'post',
        configResolved(config) {
            root = config.root;
        },
        transformIndexHtml() {
            return [
                { tag: 'link', attrs: { rel: 'manifest', href: './' + manifest } },
                { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './' + iconFile(180) } },
                { tag: 'meta', attrs: { name: 'theme-color', content: background } },
            ];
        },
        async generateBundle(_, bundle) {
            const mark = readFileSync(resolve(root, 'public', logo));
            const worker = readFileSync(resolve(root, 'service-worker.js'), 'utf8');
            const hash = createHash('sha256').update(mark).update(worker);
            const files = [logo];
            const add = (fileName: string, source: string | Uint8Array) => {
                hash.update(fileName).update(source);
                files.push(fileName);
            };
            for (const item of Object.values(bundle)) {
                if (item.type === 'chunk' || /\.(?:html|css|woff2)$/.test(item.fileName))
                    add(item.fileName, item.type === 'chunk' ? item.code : item.source);
            }
            const asset = (fileName: string, source: string | Buffer) => {
                this.emitFile({ type: 'asset', fileName, source });
                add(fileName, source);
            };
            const icons = [];
            for (const size of [180, 192, 512]) {
                const src = iconFile(size);
                const image = sharp(mark, { density: 720 }).resize(size);
                asset(src, await image.png().toBuffer());
                if (size !== 180)
                    icons.push({ src, sizes: size + 'x' + size, type: 'image/png', purpose: 'any' });
            }
            const inset = 64;
            const maskable = await sharp(mark, { density: 720 })
                .resize(512 - 2 * inset)
                .flatten({ background: '#214dcc' })
                .extend({ top: inset, bottom: inset, left: inset, right: inset, background: '#214dcc' })
                .png()
                .toBuffer();
            asset('maskable.png', maskable);
            icons.push({ src: 'maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' });
            asset(
                manifest,
                JSON.stringify({
                    name: 'TracePilot Network Diagnostics',
                    short_name: 'TracePilot',
                    id: './',
                    scope: './',
                    start_url: './',
                    display: 'standalone',
                    background_color: background,
                    theme_color: background,
                    icons,
                    description: 'Compare public network checks with a local Wireshark capture.',
                }),
            );
            this.emitFile({
                type: 'asset',
                fileName: 'sw.js',
                source: worker
                    .replace('__ASSETS__', JSON.stringify(files))
                    .replace('__REVISION__', hash.digest('hex')),
            });
        },
    };
}

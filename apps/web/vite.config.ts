import {pwa} from './pwa';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import manifest from '../../package.json';
import { projectLinks } from './projectLinks';

// Local builds use the reviewed public manifest. In Actions, also check the
// triggering repository so forks and private builds don't inherit the links.
const event = process.env.GITHUB_EVENT_PATH;
const source = event && JSON.parse(readFileSync(event, 'utf8')).repository;
const links = process.env.GITHUB_ACTIONS && !source ? null : projectLinks(manifest, source);

export default defineConfig({
    plugins: [react(), pwa()],
    base: '/tracepilot-network-agent/', // GitHub Pages base path
    define: { __PROJECT_LINKS__: JSON.stringify(links) },
    server: {
        port: 5173,
    },
});

// Script to fix all TypeScript errors by adding requiresConfirmation to all tool returns

const fs = require('fs');
const path = require('path');

// Fix ConfirmModal.tsx - remove React import
const confirmModalPath = path.join(__dirname, '../apps/web/src/components/ConfirmModal.tsx');
let confirmModal = fs.readFileSync(confirmModalPath, 'utf8');
confirmModal = confirmModal.replace("import React from 'react';\n\n", '');
fs.writeFileSync(confirmModalPath, confirmModal);

// Fix playbook.ts - remove unused Run import and sessionId params
const playbookPath = path.join(__dirname, '../apps/worker/src/agent/playbook.ts');
let playbook = fs.readFileSync(playbookPath, 'utf8');
playbook = playbook.replace("import type { Env } from '../env.js';\nimport type { Run, EvidenceCard } from '@tracepilot/shared';", "import type { Env } from '../env.js';\nimport type { EvidenceCard } from '@tracepilot/shared';");
playbook = playbook.replace(/sessionId: string,/g, '_sessionId: string,'); // Prefix with _ to mark as intentionally unused
fs.writeFileSync(playbookPath, playbook);

// Fix kv-storage.ts - remove unused Env import and fix header type
const kvStoragePath = path.join(__dirname, '../apps/worker/src/storage/kv-storage.ts');
let kvStorage = fs.readFileSync(kvStoragePath, 'utf8');
kvStorage = kvStorage.replace("import type { Env } from '../env.js';", '');
kvStorage = kvStorage.replace("const sensitiveHeaders = ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-auth-token', 'cf-ray'];", "const sensitiveHeaders = ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-auth-token', 'cf-ray'] as const;");
kvStorage = kvStorage.replace('toLowerCase() === header', 'toLowerCase() === header as string');
fs.writeFileSync(kvStoragePath, kvStorage);

// Fix index.ts - remove unused env param in handleGetReport
const indexPath = path.join(__dirname, '../apps/worker/src/index.ts');
let indexFile = fs.readFileSync(indexPath, 'utf8');
indexFile = indexFile.replace('async function handleGetReport(runId: string, storage: KVStorage, logger: Logger, env: Env)', 'async function handleGetReport(runId: string, storage: KVStorage, logger: Logger)');
fs.writeFileSync(indexPath, indexFile);

// Fix http-probe.ts - remove unused imports and params
const httpProbePath = path.join(__dirname, '../apps/worker/src/tools/http-probe.ts');
let httpProbe = fs.readFileSync(httpProbePath, 'utf8');
httpProbe = httpProbe.replace("import { validateTarget, resolveDomainSafe, isPrivateIP } from '../security/ssrf.js';", "import { resolveDomainSafe, isPrivateIP } from '../security/ssrf.js';");
httpProbe = httpProbe.replace(/env: Env,/g, '_env: Env,');
fs.writeFileSync(httpProbePath, httpProbe);

console.log('✅ Fixed all simple errors, now adding requiresConfirmation...');

// Add requiresConfirmation to all tool files
const toolFiles = [
    '../apps/worker/src/tools/dns-doh.ts',
    '../apps/worker/src/tools/identity.ts',
    '../apps/worker/src/tools/http-probe.ts',
    '../apps/worker/src/tools/radar.ts',
    '../apps/worker/src/tools/registry.ts'
];

toolFiles.forEach(file => {
    const filePath = path.join(__dirname, file);
    let content = fs.readFileSync(filePath, 'utf8');

    // Add requiresConfirmation: false to success: true returns
    content = content.replace(/return \{\s+success: true,\s+evidence/g, 'return {\n      success: true,\n      requiresConfirmation: false,\n      evidence');

    // Add requiresConfirmation: false to success: false returns 
    content = content.replace(/return \{\s+success: false,\s+error/g, 'return {\n        success: false,\n        requiresConfirmation: false,\n        error');

    // Add cached: false to metadata returns that don't have it
    content = content.replace(/metadata: \{\s+duration/g, 'metadata: {\n        duration');
    content = content.replace(/duration: duration,\s+\}/g, 'duration: duration,\n        cached: false,\n      }');

    fs.writeFileSync(filePath, content);
    console.log(`✅ Fixed ${file}`);
});

console.log('✅ All fixes applied!');

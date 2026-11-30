#!/usr/bin/env node
try {
    await import('../dist/cli.js');
} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    console.error('Build the local helper first: npm run build --workspace=tracepilot-capture');
    process.exitCode = 1;
}

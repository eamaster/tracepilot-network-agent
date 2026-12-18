import {readFileSync} from 'node:fs';
// An explicit post-deployment inference check on the existing Worker.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const {version} = JSON.parse(readFileSync(new URL('../apps/worker/package.json',import.meta.url),'utf8'));
const endpoint = new URL(process.argv[2]);
async function request(path, body) {
    const res = await fetch(
        new URL(path, endpoint),
        body
            ? {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(body),
              }
            : {},
    );
    assert.ok(res.ok, path + ' returned HTTP ' + res.status);
    return res.json();
}
// An edge can briefly serve the previous version while deployment propagates.
let health = await request('/api/health');
for (let attempt = 1; (health.aiAvailable !== true || health.version !== version) && attempt < 12; attempt++) {
    await delay(5000);
    health = await request('/api/health');
}
assert.equal(health.version,version,'The previous Worker version is still serving traffic');
assert.equal(health.aiAvailable, true, 'Missing AI binding in deployed health response');
const sessionId = randomUUID(),
    marker = randomUUID();
const run = await request('/api/chat', { mode: 'playbook', sessionId, symptom: 'example.com' });
assert.ok(run.runId && run.evidence.length, 'Expected a completed diagnostic');
const answer = await request('/api/chat', {
    mode: 'agent',
    sessionId,
    runId: run.runId,
    message:
        'Answer using existing evidence only. Include this verification marker in your answer: ' + marker,
});
assert.ok(answer.response?.includes(marker), 'Live follow-up did not return the verification marker');
console.log('Verified deployed diagnostic and AI-generated follow-up.');

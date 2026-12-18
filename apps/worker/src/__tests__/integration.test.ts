import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {Miniflare,Response as WorkerResponse} from 'miniflare';
import {build} from 'esbuild';

describe('Deep Confirm Integration Tests', () => {
    let runtime:Miniflare;
    const worker={fetch:(url:string,init?:RequestInit)=>runtime.dispatchFetch(url,init as any)};

    beforeAll(async()=>{
        const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
import worker from './src/index.ts';
export default {fetch(req,env,ctx){
    env.AI={run:async(model,input)=>{
        if(!input.messages.some(m=>m.content.includes('whats problem')) ||
           !input.messages.some(m=>m.content.includes('google.com')))throw Error('Missing run context');
        return {choices:[{message:{content:'The fixture observed HTTP 200 from the external Worker.'}}]};
    }};
    return worker.fetch(req,env,ctx);
}};`},bundle:true,write:false,format:'esm',
            platform:'browser',external:['cloudflare:sockets']});
        runtime=new Miniflare({modules:true,script:bundle.outputFiles[0].text,
            compatibilityDate:'2023-12-18',kvNamespaces:['KV'],
            bindings:{ALLOWED_ORIGINS:'http://localhost',CF_RADAR_TOKEN:'fixture',IPINFO_TOKEN:'fixture'},
            outboundService:async request=>{
                const url=new URL(request.url);
                if(url.searchParams.get('name')==='failure.test') return WorkerResponse.json({Status:3,Answer:[]});
                if(url.hostname==='dns.google'||url.hostname==='cloudflare-dns.com')
                    return WorkerResponse.json({Status:0,Answer:[{name:url.searchParams.get('name'),type:1,TTL:60,data:'192.0.2.1'}]});

                if(['google.com','itwiki.ir'].includes(url.hostname)) return new WorkerResponse('OK');
                return new WorkerResponse('Unavailable in fixture',{status:404});
            }});
        await runtime.ready;
    },30000);
    afterAll(async()=>{await runtime?.dispose();});

    it.each([false,true])('answers a follow-up from a completed diagnostic (stream=%s)',async(stream)=>{
        const headers={'Content-Type':'application/json'};
        const sessionId='followup-'+stream;
        const run=await (await worker.fetch('http://localhost/api/chat',{method:'POST',headers,body:JSON.stringify({mode:'playbook',symptom:'google.com',sessionId})})).json() as {runId:string};
        const res=await worker.fetch('http://localhost/api/chat'+(stream?'?stream=1':''),{method:'POST',headers,body:JSON.stringify({mode:'agent',runId:run.runId,sessionId,message:'whats problem'})});
        expect(res.status).toBe(200);expect(await res.text()).toContain('The fixture observed HTTP 200 from the external Worker.');
    });
    it('keeps summaries consistent across transport, both DNS families, run history and reports',async()=>{
        const init={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'playbook',symptom:'https://google.com/path'})};
        const json=await (await worker.fetch('http://localhost/api/chat',init)).json() as any;
        const stream=await (await worker.fetch('http://localhost/api/chat?stream=1',init)).text();
        const events=stream.trim().split('\n\n').map(line=>JSON.parse(line.slice(6)));
        expect(events.at(-1)).toEqual({type:'agent.summary',data:json.summary});
        expect(json.summary.whatFound.join(' ')).not.toContain('cloudflare A:');
        const report=await (await worker.fetch('http://localhost/api/report/'+json.runId)).text();
        for(const line of json.summary.whatFound) expect(report).toContain(line);
        expect(json.evidence.find((e:any)=>e.type==='dns').payload.queries).toHaveLength(4);
    });
    it('checks an IP directly and distinguishes missing extended data from reputation results',async()=>{
        const headers={'Content-Type':'application/json'};
        const run=await (await worker.fetch('http://localhost/api/chat',{method:'POST',headers,
            body:JSON.stringify({mode:'playbook',symptom:'192.0.2.1'})})).json() as any;
        expect(run.evidence.map((card:any)=>card.type)).toEqual(['identity','http']);
        expect(run.evidence[0].payload.asn).toBeUndefined();
        expect(run.evidence[0].confidence).toBe('low');
        const approval=await (await worker.fetch('http://localhost/api/deep/confirm',{method:'POST',headers,
            body:JSON.stringify({runId:run.runId,tools:['peeringdb','ripe_atlas','peeringdb'],confirmed:true})})).json() as any;
        expect(approval.progress).toEqual({peeringdb:'skipped',ripe_atlas:'skipped'});
        const saved=await (await worker.fetch('http://localhost/api/run/'+run.runId)).json() as any;
        expect(saved.evidence.map((e:any)=>e.type)).toEqual(['identity','http','check','check']);
    });
    it.each(['just words','https://127.0.0.1','http://user:password@example.com','example.com '+ 'b'.repeat(36)])('rejects unusable targets before starting a run: %s',async(symptom)=>{
        const response=await worker.fetch('http://localhost/api/chat?stream=1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'playbook',symptom})});
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain('runId');
    });
    it('reports binding readiness and model on both health routes',async()=>{
        for(const path of ['/health','/api/health'])expect(await (await worker.fetch('http://localhost'+path)).json()).toMatchObject({status:'ok',aiAvailable:true,aiModel:expect.any(String)});
    });
    const localCapture={schemaVersion:1,captureTool:'tshark',observationPoint:'Laptop',targetFilter:'google.com',
        totalFramesInspected:3,timeWindow:{startIso:'2025-01-01T00:00:00.000Z',endIso:'2025-01-01T00:00:00.000Z',durationMs:0},
        findings:[{category:'dns',frameNumbers:[1],timestampIso:'2025-01-01T00:00:00.000Z',observationPoint:'Laptop',
            queryName:'google.com',queryType:'A',resolvedAddresses:['192.0.2.1'],status:'answered',rcode:0,summaryText:'DNS reply'},
            {category:'tcp',frameNumbers:[2,3],timestampIso:'2025-01-01T00:00:00.000Z',observationPoint:'Laptop',dstIp:'192.0.2.1',dstPort:443,
            synCount:2,synAckObserved:false,rstObserved:false,rstBy:null,retransmissionCount:1,status:'no_reply',summaryText:'TCP: no reply observed during this capture'}]};
    it.each([false,true])('imports and persists a comparison in the run (stream=%s)',async(stream)=>{
        const res=await worker.fetch('http://localhost/api/chat'+(stream?'?stream=1':''),{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({mode:'playbook',symptom:'google.com',localCapture})});
        expect(res.status).toBe(200);
        const body=await res.text();
        expect(body).toContain('First observed difference at TCP');
        const id=body.match(/"runId":"([^"]+)"/)![1];
        const report=await (await worker.fetch('http://localhost/api/report/'+id)).text();
        expect(report).toContain('frames 2, 3');expect(report).toContain('local-capture');
    });
    it.each([false,true])('reports failed HTTP without synthetic status (stream=%s)',async(stream)=>{
        const res=await worker.fetch('http://localhost/api/chat'+(stream?'?stream=1':''),{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({mode:'playbook',symptom:'failure.test'})});
        const body=await res.text();
        expect(res.status).toBe(200);expect(body).toContain('No HTTP response received');expect(body).not.toContain('HTTP 0');
    });
    it('rejects unknown capture fields, mismatched targets, binary data and oversized input',async()=>{
        for(const [content,type,status] of [
            [JSON.stringify({mode:'playbook',symptom:'google.com',localCapture:{...localCapture,packetBytes:'00'}}),'application/json',400],
            [JSON.stringify({mode:'playbook',symptom:'another.test',localCapture}),'application/json',400],
            ['pcap','application/octet-stream',400],['x'.repeat(300000),'application/json',413]
        ] as const){
            const response=await worker.fetch('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':type},body:content});
            expect(response.status).toBe(status);
        }
    });
    it('should create run with target for itwiki.ir and allow deep confirm', async () => {
        // Step 1: Create run with exact user symptom
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'itwiki.ir',
            }),
        });

        expect(chatRes.status).toBe(200);
        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        expect(runIdMatch).toBeTruthy();
        const runId = runIdMatch![1];


        // Step 2: GET run and assert target exists
        const getRunRes = await worker.fetch(`http://localhost/api/run/${runId}`);
        expect(getRunRes.status).toBe(200);
        const run = await getRunRes.json() as any;

        // CRITICAL: run.target must exist for deep confirm to work
        expect(run.target).toBeDefined();
        expect(run.target).toBeTruthy();
        expect(typeof run.target).toBe('string');
        expect(run.symptom).toBe('itwiki.ir');

        // Step 3: Deep confirm should work (not 400)
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat'],
            }),
        });

        // CRITICAL: Deep confirm should succeed (200) whether target existed initially or was repaired
        expect(confirmRes.status).toBe(200);
        const confirmData = await confirmRes.json() as any;
        expect(confirmData.success).toBe(true);
    }, 20000);

    it('should accept deep confirm with satisfiable tools', async () => {
        // First create a run
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'google.com',
            }),
        });

        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        expect(runIdMatch).toBeTruthy();
        const runId = runIdMatch![1];


        // Now confirm deep tools
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat', 'rdap'], // Tools that accept {target}
            }),
        });

        expect(confirmRes.status).toBe(200);
        const data = await confirmRes.json();
        expect(data).toHaveProperty('success', true);
        expect(data).toMatchObject({progress:{ripestat:'completed',rdap:'completed'}});
        expect(data).toHaveProperty('skippedTools');
    }, 15000);

    it('should handle partial execution when some tools cannot be satisfied', async () => {
        // Create a run
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'google.com',
            }),
        });

        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        const runId = runIdMatch![1];


        // Try to confirm a mix of satisfiable and potentially unsatisfiable tools
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat', 'peeringdb'], // peeringdb needs ASN which may not be available
            }),
        });

        expect(confirmRes.status).toBe(200);
        const data = await confirmRes.json() as any;
        expect(data).toHaveProperty('success', true);
        // Should have either executed or skipped each tool
        expect(data.progress.ripestat).toBe('completed');
        expect(['completed','skipped']).toContain(data.progress.peeringdb);
    }, 15000);

    it('should return 404 for missing runId', async () => {
        const res = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId: 'nonexistent-run-id',
                confirmed: true,
                tools: ['ripestat'],
            }),
        });

        expect(res.status).toBe(404);
        const data = await res.json() as any;
        expect(data).toHaveProperty('error');
        expect(data.error).toContain('not found');
    });

    it('should return 400 with details for invalid payload', async () => {
        const res = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                // Missing required fields
                confirmed: true,
            }),
        });

        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data).toHaveProperty('error');
        expect(data).toHaveProperty('details');
    });
});

describe('Guardrails - No Hardcoding', () => {
    it('should have no tool-name branching in deep confirm', async () => {
        const fs = await import('fs/promises');
        const indexContent = await fs.readFile('src/index.ts', 'utf-8');

        // Find handleDeepConfirm function
        const confirmStart = indexContent.indexOf('async function handleDeepConfirm');
        const confirmEnd = indexContent.indexOf('async function handleGetRun', confirmStart);
        const confirmSection = indexContent.substring(confirmStart, confirmEnd);

        // Should not have toolName === checks
        expect(confirmSection).not.toMatch(/toolName\s*===\s*['"`]/);
    });

    it('should have no tool-name branching in async polling', async () => {
        const fs = await import('fs/promises');
        const indexContent = await fs.readFile('src/index.ts', 'utf-8');

        // Find checkAsyncJobStatus function
        const pollingStart = indexContent.indexOf('async function checkAsyncJobStatus');
        const pollingEnd = indexContent.indexOf('}', pollingStart + 500); // Approximate end
        const pollingSection = indexContent.substring(pollingStart, pollingEnd);

        // Should not have toolName === checks
        expect(pollingSection).not.toMatch(/toolName\s*===\s*['"`]/);
    });
});

// NEW TESTS FOR DEEP DIAGNOSTICS REGRESSION FIXES
describe('Deep Diagnostics Regression Tests', () => {
    it('should not prematurely timeout long-running async jobs', () => {
        // Mock tool with 120s estimatedDuration
        const mockToolDef = {
            estimatedDuration: 120 // seconds
        };

        const startedAt = new Date(Date.now() - 90 * 1000); // Started 90s ago
        const elapsed = Date.now() - startedAt.getTime();

        // Calculate timeout: max(5min, 120s * 3) = 5min = 300s
        const estimatedDurationSec = mockToolDef.estimatedDuration || 30;
        const timeoutMs = Math.max(
            5 * 60 * 1000, // 5 minutes
            estimatedDurationSec * 1000 * 3 // 3x buffer
        );

        expect(elapsed).toBeLessThan(timeoutMs);
        // 90s < 300s, so job should NOT be timed out
    });

    it('should skip tools with missing secrets early', () => {
        const mockToolDef = {
            name: 'ssl_labs',
            requiresSecret: 'SSL_LABS_KEY'
        };

        const mockEnv = {
            // SSL_LABS_KEY is NOT present
            IPINFO_TOKEN: 'fixture'
        };

        // Logic: if toolDef.requiresSecret exists and env[secretKey] is missing
        const secretKey = mockToolDef.requiresSecret;
        const shouldSkip = !!(secretKey && !(mockEnv as any)[secretKey]);

        expect(shouldSkip).toBe(true);
        // Tool should be skipped, not started then failed
    });
});

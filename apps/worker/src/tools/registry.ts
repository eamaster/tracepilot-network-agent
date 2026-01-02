import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, ToolDefinition } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';
import { dnsDoHTool } from './dns-doh.js';
import { identityTool } from './identity.js';
import { httpProbeTool } from './http-probe.js';
import { radarTool } from './radar.js';
// New diagnostic tools
import { ripestatTool } from './ripestat.js';
import { rdapTool } from './rdap.js';
import { tcpProbeTool } from './tcp-probe.js';
import { spamhausDropTool } from './spamhaus-drop.js';
import { urlhausTool } from './urlhaus.js';
import { sslLabsTool } from './ssllabs.js';
import { ctSearchTool } from './ct-search.js';
import { peeringdbTool } from './peeringdb.js';

/**
 * Tool registry with plugin architecture
 */

export type ToolHandler = (input: ToolInput, env: Env, logger: Logger) => Promise<ToolOutput>;

export class ToolRegistry {
    private tools: Map<string, { definition: ToolDefinition; handler: ToolHandler }> = new Map();

    constructor() {
        // Core diagnostic tools (always available)
        // Note: inputSchema and requiresSecret are not defined here, they should be part of the tool definition objects themselves
        // For now, we'll use placeholder schemas and no secret requirement.
        this.register(dnsDoHTool.definition.name, dnsDoHTool.handler, dnsDoHTool.definition);
        this.register(identityTool.definition.name, identityTool.handler, identityTool.definition);
        this.register(httpProbeTool.definition.name, httpProbeTool.handler, httpProbeTool.definition);
        this.register(radarTool.definition.name, radarTool.handler, radarTool.definition);

        // New diagnostic tools (deep diagnostics)
        this.register(ripestatTool.definition.name, ripestatTool.handler, ripestatTool.definition);
        this.register(rdapTool.definition.name, rdapTool.handler, rdapTool.definition);
        this.register(tcpProbeTool.definition.name, tcpProbeTool.handler, tcpProbeTool.definition);
        this.register(spamhausDropTool.definition.name, spamhausDropTool.handler, spamhausDropTool.definition);
        this.register(urlhausTool.definition.name, urlhausTool.handler, urlhausTool.definition);
        this.register(sslLabsTool.definition.name, sslLabsTool.handler, sslLabsTool.definition);
        this.register(ctSearchTool.definition.name, ctSearchTool.handler, ctSearchTool.definition);
        this.register(peeringdbTool.definition.name, peeringdbTool.handler, peeringdbTool.definition);
    }

    register(name: string, handler: ToolHandler, definition: ToolDefinition): void {
        this.tools.set(name, { definition, handler });
    }

    getDefinition(name: string): ToolDefinition | undefined {
        return this.tools.get(name)?.definition;
    }

    getAllDefinitions(): ToolDefinition[] {
        return Array.from(this.tools.values()).map((t) => t.definition);
    }

    async execute(name: string, input: ToolInput, env: Env, logger: Logger): Promise<ToolOutput> {
        const tool = this.tools.get(name);

        if (!tool) {
            return {
                success: false,
                requiresConfirmation: false,
                error: `Tool '${name}' not found`,
            };
        }

        // Check if required secret is available
        if (tool.definition.requiresSecret) {
            const secretName = tool.definition.requiresSecret as keyof Env;
            if (!env[secretName]) {
                return {
                    success: false,
                    requiresConfirmation: false,
                    error: `Tool '${name}' requires ${tool.definition.requiresSecret} but it's not configured`,
                };
            }
        }

        // Validate input against schema
        try {
            tool.definition.inputSchema.parse(input);
        } catch (error) {
            return {
                success: false,
                requiresConfirmation: false,
                error: `Invalid input for tool '${name}': ${error}`,
            };
        }

        // Execute tool
        const startTime = Date.now();
        try {
            const result = await tool.handler(input, env, logger);
            const duration = Date.now() - startTime;

            return {
                ...result,
                metadata: {
                    ...result.metadata,
                    duration,
                    cached: result.metadata?.cached ?? false,
                },
            };
        } catch (error) {
            const duration = Date.now() - startTime;
            logger.error(`Tool '${name}' failed`, { tool: name, error: String(error), duration });

            return {
                success: false,
                requiresConfirmation: false,
                error: `Tool execution failed: ${error}`,
                metadata: { duration, cached: false },
            };
        }
    }

    isDeepTool(name: string): boolean {
        return this.tools.get(name)?.definition.category === 'deep';
    }
}

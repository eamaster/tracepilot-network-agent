import type { Env } from '../env.js';
import type { ToolInput, ToolOutput, ToolDefinition } from '@tracepilot/shared';
import { Logger } from '../middleware/logging.js';

/**
 * Tool registry with plugin architecture
 */

export type ToolHandler = (input: ToolInput, env: Env, logger: Logger) => Promise<ToolOutput>;

export class ToolRegistry {
    private tools: Map<string, { definition: ToolDefinition; handler: ToolHandler }> = new Map();

    register(definition: ToolDefinition, handler: ToolHandler): void {
        this.tools.set(definition.name, { definition, handler });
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

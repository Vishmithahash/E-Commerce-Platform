import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { RequestContextService } from '../common/request-context/request-context.service';
import {
  AgentExecutionContext,
  AgentTool,
  StandardToolResultEnvelope,
} from './agent-tool.interface';
import { AgentToolRegistryService } from './agent-tool-registry.service';
import { QaRunInstrumentationService } from './qa-run-instrumentation.service';

export interface ExecuteToolInput {
  agentToolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  providerCallId?: string;
  sequenceNumber: number;
}

export interface ExecuteToolResult {
  status: 'SUCCEEDED' | 'FAILED' | 'INVALID_ARGUMENTS';
  result: StandardToolResultEnvelope;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

@Injectable()
export class AgentToolExecutorService {
  private readonly logger = new Logger(AgentToolExecutorService.name);

  constructor(
    private readonly toolRegistry: AgentToolRegistryService,
    private readonly requestContextService: RequestContextService,
    private readonly qaInstrumentation: QaRunInstrumentationService,
  ) {}

  async executeTool(
    input: ExecuteToolInput,
    context: AgentExecutionContext,
  ): Promise<ExecuteToolResult> {
    const result = await this.executeToolInternal(input, context);
    const tool = this.toolRegistry.getTool(input.toolName);
    await this.qaInstrumentation.notifyToolCompleted(context.qaRunId, {
      sequenceNumber: input.sequenceNumber,
      agentToolCallId: input.agentToolCallId,
      toolName: input.toolName,
      isStateChanging: tool?.isStateChanging ?? false,
      status: result.status,
      idempotencyKey: tool?.isStateChanging
        ? this.resolveIdempotencyKey(tool, input, context)
        : undefined,
    });
    return result;
  }

  /**
   * Idempotency key passed to state-changing tools: the tool's logical-operation key when it
   * defines one, otherwise a key per provider tool call (runId + providerCallId).
   */
  private resolveIdempotencyKey(
    tool: AgentTool,
    input: ExecuteToolInput,
    context: AgentExecutionContext,
  ): string {
    const logicalKey = tool.idempotencyKeyFor?.(input.arguments, context);
    if (logicalKey) {
      return logicalKey;
    }
    const keySeed = `${context.agentRunId}:${input.providerCallId ?? input.sequenceNumber}`;
    return createHash('sha256').update(keySeed).digest('hex').substring(0, 32);
  }

  private async executeToolInternal(
    input: ExecuteToolInput,
    context: AgentExecutionContext,
  ): Promise<ExecuteToolResult> {
    const startTime = Date.now();

    const tool = this.toolRegistry.getTool(input.toolName);
    if (!tool) {
      const durationMs = Date.now() - startTime;
      return {
        status: 'INVALID_ARGUMENTS',
        result: {
          ok: false,
          error: {
            errorCode: 'AGENT_TOOL_NOT_FOUND',
            message: `Tool "${input.toolName}" is not registered or permitted.`,
            statusCode: 400,
          },
        },
        durationMs,
        errorCode: 'AGENT_TOOL_NOT_FOUND',
        errorMessage: `Tool "${input.toolName}" is not registered or permitted.`,
      };
    }

    const derivedIdempotencyKey = this.resolveIdempotencyKey(tool, input, context);

    const enrichedContext: AgentExecutionContext & {
      derivedIdempotencyKey: string;
    } = {
      ...context,
      derivedIdempotencyKey,
    };

    try {
      // Execute tool inside a RequestContext scope overriding toolCallId = input.agentToolCallId
      const envelope = await this.requestContextService.runWithOverrides(
        { toolCallId: input.agentToolCallId },
        () =>
          this.qaInstrumentation.executeWithFaults(
            context.qaRunId,
            {
              toolName: input.toolName,
              sequenceNumber: input.sequenceNumber,
              agentToolCallId: input.agentToolCallId,
            },
            () => tool.execute(input.arguments, enrichedContext),
          ),
      );

      const durationMs = Date.now() - startTime;

      if (envelope.ok) {
        return {
          status: 'SUCCEEDED',
          result: envelope,
          durationMs,
        };
      } else {
        return {
          status:
            envelope.error?.errorCode === 'AGENT_TOOL_INVALID_ARGUMENTS'
              ? 'INVALID_ARGUMENTS'
              : 'FAILED',
          result: envelope,
          durationMs,
          errorCode: envelope.error?.errorCode ?? 'AGENT_TOOL_EXECUTION_FAILED',
          errorMessage: envelope.error?.message,
        };
      }
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      const message = err?.message ?? 'Unexpected tool execution error';
      this.logger.error(`Error executing tool ${input.toolName}: ${message}`);

      return {
        status: 'FAILED',
        result: {
          ok: false,
          error: {
            errorCode: err?.errorCode ?? 'AGENT_TOOL_EXECUTION_FAILED',
            message,
            statusCode: err?.status ?? 400,
          },
        },
        durationMs,
        errorCode: err?.errorCode ?? 'AGENT_TOOL_EXECUTION_FAILED',
        errorMessage: message,
      };
    }
  }
}

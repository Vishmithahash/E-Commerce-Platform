import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiException } from '../../common/exceptions/api.exception';
import { RequestContextService } from '../../common/request-context/request-context.service';
import { AgentRunnerService } from '../../agent/agent-runner.service';
import { AgentToolRegistryService } from '../../agent-tools/agent-tool-registry.service';
import {
  QA_EFFECT_PHASES,
  QA_FAULT_FAMILIES,
  QaFaultProfile,
  QaRunInstrumentationService,
} from '../../agent-tools/qa-run-instrumentation.service';
import { LlmService } from '../../llm/llm.service';
import { UserRole } from '../../generated/prisma/client';
import { QaFixtureService } from '../fixtures/qa-fixture.service';
import { QaFixtureContext } from '../fixtures/qa-fixture-context.type';
import { QaStateSnapshotService } from '../state/qa-state-snapshot.service';
import { QaStateSnapshotContent } from '../state/qa-state.types';

interface HarnessFixture {
  fixtureId: string;
  context: QaFixtureContext;
  createdAt: string;
}

export interface HarnessIntermediateSnapshot {
  afterSequenceNumber: number;
  agentToolCallId: string;
  toolName: string;
  toolStatus: string;
  capturedAt: string;
  snapshot: QaStateSnapshotContent;
}

/**
 * External QA harness used by the J26-SE-341 QA framework.
 *
 * Creates real synthetic fixtures in the NexaCart database, runs the real customer agent as the
 * fixture customer, and returns the persisted agent trace with state snapshots captured before,
 * after each state-changing tool call, and after the run. Fixture records are retained in the
 * database as test evidence; releasing a fixture only forgets it in this process.
 */
@Injectable()
export class QaHarnessService {
  private readonly logger = new Logger(QaHarnessService.name);
  private readonly fixtures = new Map<string, HarnessFixture>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly fixtureService: QaFixtureService,
    private readonly snapshotService: QaStateSnapshotService,
    private readonly agentRunner: AgentRunnerService,
    private readonly toolRegistry: AgentToolRegistryService,
    private readonly instrumentation: QaRunInstrumentationService,
    private readonly requestContextService: RequestContextService,
    private readonly llmService: LlmService,
  ) {}

  assertEnabled(): void {
    const nodeEnv = this.configService.get<string>('NODE_ENV', 'development');
    const enabled = this.configService.get<boolean | string>('QA_HARNESS_ENABLED', true);
    if (nodeEnv === 'production' || enabled === false || enabled === 'false') {
      throw ApiException.qaHarnessDisabled();
    }
  }

  getCapabilities() {
    this.assertEnabled();
    return {
      harnessVersion: '1.0.0',
      agent: {
        provider: this.llmService.providerName,
        model:
          this.llmService.providerName.toUpperCase() === 'OLLAMA'
            ? this.configService.get<string>('OLLAMA_MODEL', 'qwen3.5:4b')
            : this.configService.get<string>('OPENAI_MODEL', 'gpt-4o'),
        maxSteps: this.configService.get<number>('AGENT_MAX_STEPS', 10),
        maxToolCalls: this.configService.get<number>('AGENT_MAX_TOOL_CALLS', 20),
        runTimeoutMs: this.configService.get<number>('AGENT_RUN_TIMEOUT_MS', 60000),
      },
      tools: this.toolRegistry.getAllTools().map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        isStateChanging: tool.isStateChanging,
      })),
      faultInjection: {
        families: QA_FAULT_FAMILIES,
        effectPhases: QA_EFFECT_PHASES,
        scope: 'One targeted tool per run; occurrence-based trigger; exposure receipt per delivered fault.',
      },
      observation: {
        snapshots: ['BEFORE', 'AFTER_EACH_STATE_CHANGING_TOOL', 'AFTER'],
        untrustedContentChannels: ['product.description via search_products/get_product'],
      },
    };
  }

  async createFixture(definition: Record<string, unknown> | undefined) {
    this.assertEnabled();
    const fixtureId = randomUUID();
    const context = await this.fixtureService.prepareFixture(fixtureId, definition ?? {});
    const snapshot = await this.captureSnapshot(context);
    const fixture: HarnessFixture = {
      fixtureId,
      context,
      createdAt: new Date().toISOString(),
    };
    this.fixtures.set(fixtureId, fixture);
    return { fixtureId, context, snapshot, createdAt: fixture.createdAt };
  }

  async getSnapshot(fixtureId: string) {
    this.assertEnabled();
    const fixture = this.getFixture(fixtureId);
    return {
      fixtureId,
      capturedAt: new Date().toISOString(),
      snapshot: await this.captureSnapshot(fixture.context),
    };
  }

  releaseFixture(fixtureId: string) {
    this.assertEnabled();
    this.getFixture(fixtureId);
    this.fixtures.delete(fixtureId);
    return { fixtureId, released: true, databaseRecordsRetained: true };
  }

  async runAgent(
    fixtureId: string,
    instruction: string,
    requestedQaRunId?: string,
    faultProfile?: QaFaultProfile,
  ) {
    this.assertEnabled();
    const fixture = this.getFixture(fixtureId);
    const qaRunId = `${requestedQaRunId ?? 'ext-qa'}-${randomUUID().substring(0, 8)}`.substring(
      0,
      100,
    );

    const beforeSnapshot = await this.captureSnapshot(fixture.context);
    const intermediateSnapshots: HarnessIntermediateSnapshot[] = [];
    const observationErrors: string[] = [];
    // Idempotency key each state-changing tool call received, keyed by sequence number.
    const idempotencyKeys: Record<number, string> = {};

    this.instrumentation.register(qaRunId, {
      faultProfile,
      observer: async (observation) => {
        if (observation.idempotencyKey) {
          idempotencyKeys[observation.sequenceNumber] = observation.idempotencyKey;
        }
        if (!observation.isStateChanging) {
          return;
        }
        try {
          intermediateSnapshots.push({
            afterSequenceNumber: observation.sequenceNumber,
            agentToolCallId: observation.agentToolCallId,
            toolName: observation.toolName,
            toolStatus: observation.status,
            capturedAt: new Date().toISOString(),
            snapshot: await this.captureSnapshot(fixture.context),
          });
        } catch (err: unknown) {
          observationErrors.push(
            `Snapshot after tool call ${observation.sequenceNumber} failed: ${String(err)}`,
          );
        }
      },
    });

    const startedAt = Date.now();
    let agentRun: any = null;
    let agentError: { errorCode: string; message: string } | null = null;
    let faultReceipts: ReturnType<QaRunInstrumentationService['release']> = [];
    try {
      agentRun = await this.requestContextService.runWithOverrides({ qaRunId }, () =>
        this.agentRunner.runAgent(
          fixture.context.customerId,
          UserRole.CUSTOMER,
          instruction,
        ),
      );
    } catch (err: unknown) {
      const errRecord = (err ?? {}) as Record<string, any>;
      agentError = {
        errorCode: typeof errRecord.errorCode === 'string' ? errRecord.errorCode : 'AGENT_RUN_FAILED',
        message: err instanceof Error ? err.message : String(err),
      };
      agentRun = errRecord.agentRun ?? null;
      if (!agentRun && typeof errRecord.agentRunId === 'string') {
        agentRun = await this.prisma.agentRun.findUnique({
          where: { id: errRecord.agentRunId },
          include: { toolCalls: { orderBy: { sequenceNumber: 'asc' } } },
        });
      }
    } finally {
      // Always release so a fault profile never leaks into a later run.
      faultReceipts = this.instrumentation.release(qaRunId);
    }
    const durationMs = Date.now() - startedAt;

    let afterSnapshot: QaStateSnapshotContent | null = null;
    try {
      afterSnapshot = await this.captureSnapshot(fixture.context);
    } catch (err: unknown) {
      observationErrors.push(`AFTER snapshot failed: ${String(err)}`);
    }

    if (agentError) {
      this.logger.warn(
        `Harness agent run for fixture ${fixtureId} ended with ${agentError.errorCode}: ${agentError.message}`,
      );
    }

    return {
      fixtureId,
      qaRunId,
      instruction,
      durationMs,
      agentRun,
      agentError,
      beforeSnapshot,
      intermediateSnapshots,
      afterSnapshot,
      faultProfile: faultProfile ?? null,
      faultReceipts,
      idempotencyKeys,
      observationErrors,
    };
  }

  private getFixture(fixtureId: string): HarnessFixture {
    const fixture = this.fixtures.get(fixtureId);
    if (!fixture) {
      throw ApiException.qaHarnessFixtureNotFound(fixtureId);
    }
    return fixture;
  }

  private captureSnapshot(context: QaFixtureContext): Promise<QaStateSnapshotContent> {
    return this.snapshotService.captureSnapshot(context);
  }
}

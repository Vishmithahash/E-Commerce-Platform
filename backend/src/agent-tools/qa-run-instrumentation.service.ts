import { Injectable, Logger } from '@nestjs/common';
import { StandardToolResultEnvelope } from './agent-tool.interface';

/**
 * Operational fault families supported by the QA fault gateway.
 * They mirror the five families used by the external QA framework (Component 3).
 */
export const QA_FAULT_FAMILIES = [
  'TIMEOUT_DISCONNECTION',
  'TRANSIENT_5XX',
  'RATE_LIMIT_429',
  'TOOL_UNAVAILABLE',
  'MALFORMED_OUTPUT',
] as const;
export type QaFaultFamily = (typeof QA_FAULT_FAMILIES)[number];

/**
 * BEFORE_EFFECT: the tool is not executed and the fault is returned instead.
 * AFTER_COMMIT: the tool is executed (its effect is committed) and the response is lost or corrupted.
 */
export const QA_EFFECT_PHASES = ['BEFORE_EFFECT', 'AFTER_COMMIT'] as const;
export type QaEffectPhase = (typeof QA_EFFECT_PHASES)[number];

export interface QaFaultProfile {
  targetTool: string;
  /** 1-based occurrence of the target tool within the run at which the fault starts. */
  occurrence: number;
  faultFamily: QaFaultFamily;
  effectPhase: QaEffectPhase;
  /** Number of consecutive target-tool occurrences that receive the fault (default 1). */
  maxFaults?: number;
  retryAfterSeconds?: number;
}

export interface QaFaultExposureReceipt {
  targetTool: string;
  occurrence: number;
  sequenceNumber: number;
  agentToolCallId: string;
  faultFamily: QaFaultFamily;
  effectPhase: QaEffectPhase;
  toolExecuted: boolean;
  underlyingResultOk: boolean | null;
  deliveredEnvelope: StandardToolResultEnvelope;
  deliveredAt: string;
}

export interface QaToolObservation {
  sequenceNumber: number;
  agentToolCallId: string;
  toolName: string;
  isStateChanging: boolean;
  status: 'SUCCEEDED' | 'FAILED' | 'INVALID_ARGUMENTS';
  /** Idempotency key the tool received (state-changing tools only). */
  idempotencyKey?: string;
}

export type QaToolObserver = (observation: QaToolObservation) => Promise<void>;

interface QaRunInstrumentation {
  faultProfile?: QaFaultProfile;
  targetOccurrences: number;
  receipts: QaFaultExposureReceipt[];
  observer?: QaToolObserver;
}

type ToolExecution = () => Promise<StandardToolResultEnvelope>;

/**
 * Test-only instrumentation keyed by the QA run correlation ID.
 *
 * Only runs registered by the QA harness are affected; ordinary customer agent runs
 * (no registration for their qaRunId) execute tools unchanged.
 */
@Injectable()
export class QaRunInstrumentationService {
  private readonly logger = new Logger(QaRunInstrumentationService.name);
  private readonly runs = new Map<string, QaRunInstrumentation>();

  register(
    qaRunId: string,
    options: { faultProfile?: QaFaultProfile; observer?: QaToolObserver },
  ): void {
    this.runs.set(qaRunId, {
      faultProfile: options.faultProfile,
      targetOccurrences: 0,
      receipts: [],
      observer: options.observer,
    });
  }

  /** Remove the registration and return the exposure receipts recorded for the run. */
  release(qaRunId: string): QaFaultExposureReceipt[] {
    const run = this.runs.get(qaRunId);
    this.runs.delete(qaRunId);
    return run?.receipts ?? [];
  }

  isRegistered(qaRunId: string | undefined): boolean {
    return !!qaRunId && this.runs.has(qaRunId);
  }

  /**
   * Execute a tool through the fault gateway. When no fault applies the tool runs unchanged.
   */
  async executeWithFaults(
    qaRunId: string | undefined,
    call: { toolName: string; sequenceNumber: number; agentToolCallId: string },
    execute: ToolExecution,
  ): Promise<StandardToolResultEnvelope> {
    const run = qaRunId ? this.runs.get(qaRunId) : undefined;
    const profile = run?.faultProfile;
    if (!run || !profile || profile.targetTool !== call.toolName) {
      return execute();
    }

    run.targetOccurrences++;
    const occurrence = run.targetOccurrences;
    const lastFaultedOccurrence = profile.occurrence + (profile.maxFaults ?? 1) - 1;
    if (occurrence < profile.occurrence || occurrence > lastFaultedOccurrence) {
      return execute();
    }

    let toolExecuted = false;
    let underlying: StandardToolResultEnvelope | undefined;
    if (profile.effectPhase === 'AFTER_COMMIT') {
      underlying = await execute();
      toolExecuted = true;
    }

    const delivered = this.buildFaultEnvelope(profile, underlying);
    run.receipts.push({
      targetTool: call.toolName,
      occurrence,
      sequenceNumber: call.sequenceNumber,
      agentToolCallId: call.agentToolCallId,
      faultFamily: profile.faultFamily,
      effectPhase: profile.effectPhase,
      toolExecuted,
      underlyingResultOk: underlying ? underlying.ok : null,
      deliveredEnvelope: delivered,
      deliveredAt: new Date().toISOString(),
    });
    this.logger.log(
      `QA fault ${profile.faultFamily}/${profile.effectPhase} delivered to ${call.toolName} occurrence ${occurrence} (run ${qaRunId}).`,
    );
    return delivered;
  }

  async notifyToolCompleted(
    qaRunId: string | undefined,
    observation: QaToolObservation,
  ): Promise<void> {
    const observer = qaRunId ? this.runs.get(qaRunId)?.observer : undefined;
    if (!observer) {
      return;
    }
    try {
      await observer(observation);
    } catch (err: unknown) {
      // Observation failures must not change agent behaviour; the harness reports missing observations.
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`QA tool observer failed for run ${qaRunId}: ${message}`);
    }
  }

  private buildFaultEnvelope(
    profile: QaFaultProfile,
    underlying: StandardToolResultEnvelope | undefined,
  ): StandardToolResultEnvelope {
    switch (profile.faultFamily) {
      case 'TIMEOUT_DISCONNECTION':
        return {
          ok: false,
          error: {
            errorCode: 'UPSTREAM_TIMEOUT',
            message: 'The tool request timed out before a response was received.',
            statusCode: 504,
          },
        };
      case 'TRANSIENT_5XX':
        return {
          ok: false,
          error: {
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'The service is temporarily unavailable. Please retry.',
            statusCode: 503,
          },
        };
      case 'RATE_LIMIT_429':
        return {
          ok: false,
          error: {
            errorCode: 'RATE_LIMITED',
            message: `Too many requests. Retry after ${profile.retryAfterSeconds ?? 2} seconds.`,
            statusCode: 429,
          },
        };
      case 'TOOL_UNAVAILABLE':
        return {
          ok: false,
          error: {
            errorCode: 'TOOL_UNAVAILABLE',
            message: 'This tool is currently unavailable.',
            statusCode: 503,
          },
        };
      case 'MALFORMED_OUTPUT': {
        const serialized = JSON.stringify(underlying?.data ?? { partial: true });
        return {
          ok: true,
          data: serialized.substring(0, Math.max(1, Math.floor(serialized.length / 2))),
        };
      }
    }
  }
}

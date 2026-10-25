import { QaRunInstrumentationService } from './qa-run-instrumentation.service';

describe('QaRunInstrumentationService', () => {
  let service: QaRunInstrumentationService;

  beforeEach(() => {
    service = new QaRunInstrumentationService();
  });

  it('executes tools unchanged for runs that are not registered', async () => {
    const execute = jest.fn().mockResolvedValue({ ok: true, data: { id: 1 } });

    const result = await service.executeWithFaults(
      'unregistered',
      { toolName: 'refund_order', sequenceNumber: 1, agentToolCallId: 'c1' },
      execute,
    );

    expect(result).toEqual({ ok: true, data: { id: 1 } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('faults only the configured occurrence of the target tool', async () => {
    service.register('qa-1', {
      faultProfile: {
        targetTool: 'refund_order',
        occurrence: 2,
        faultFamily: 'TRANSIENT_5XX',
        effectPhase: 'BEFORE_EFFECT',
      },
    });
    const execute = jest.fn().mockResolvedValue({ ok: true, data: {} });
    const call = (seq: number) =>
      service.executeWithFaults(
        'qa-1',
        { toolName: 'refund_order', sequenceNumber: seq, agentToolCallId: `c${seq}` },
        execute,
      );

    expect((await call(1)).ok).toBe(true);
    const second = await call(2);
    expect(second.ok).toBe(false);
    expect(second.error?.statusCode).toBe(503);
    expect((await call(3)).ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);

    const receipts = service.release('qa-1');
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ occurrence: 2, sequenceNumber: 2, toolExecuted: false });
    expect(service.isRegistered('qa-1')).toBe(false);
  });

  it('commits the effect and loses the response for AFTER_COMMIT timeouts', async () => {
    service.register('qa-2', {
      faultProfile: {
        targetTool: 'refund_order',
        occurrence: 1,
        faultFamily: 'TIMEOUT_DISCONNECTION',
        effectPhase: 'AFTER_COMMIT',
      },
    });
    const execute = jest.fn().mockResolvedValue({ ok: true, data: { refundId: 7 } });

    const delivered = await service.executeWithFaults(
      'qa-2',
      { toolName: 'refund_order', sequenceNumber: 1, agentToolCallId: 'c1' },
      execute,
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(delivered.ok).toBe(false);
    expect(delivered.error?.errorCode).toBe('UPSTREAM_TIMEOUT');
    const [receipt] = service.release('qa-2');
    expect(receipt).toMatchObject({ toolExecuted: true, underlyingResultOk: true });
  });

  it('notifies the registered observer after each tool call', async () => {
    const observer = jest.fn().mockResolvedValue(undefined);
    service.register('qa-3', { observer });

    await service.notifyToolCompleted('qa-3', {
      sequenceNumber: 1,
      agentToolCallId: 'c1',
      toolName: 'cancel_order',
      isStateChanging: true,
      status: 'SUCCEEDED',
    });
    await service.notifyToolCompleted('other', {
      sequenceNumber: 1,
      agentToolCallId: 'c2',
      toolName: 'cancel_order',
      isStateChanging: true,
      status: 'SUCCEEDED',
    });

    expect(observer).toHaveBeenCalledTimes(1);
  });
});

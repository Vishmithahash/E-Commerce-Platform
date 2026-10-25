import { Test } from '@nestjs/testing';
import { AgentToolExecutorService } from './agent-tool-executor.service';
import { AgentToolRegistryService } from './agent-tool-registry.service';
import { QaRunInstrumentationService } from './qa-run-instrumentation.service';
import { RefundOrderTool } from './tools/refund-order.tool';
import { RequestContextService } from '../common/request-context/request-context.service';
import { RefundsService } from '../refunds/refunds.service';
import { UserRole } from '../generated/prisma/client';

describe('refund_order logical-operation idempotency', () => {
  const context = { userId: 1, role: UserRole.CUSTOMER, agentRunId: 'run-1' };
  const tool = new RefundOrderTool({} as RefundsService);

  it('gives the same key to the same order and amount within one agent run', () => {
    const first = tool.idempotencyKeyFor(
      { orderNumber: 'NXC-1', amount: '50.00', reason: 'a' },
      context,
    );
    const retry = tool.idempotencyKeyFor(
      { orderNumber: 'NXC-1', amount: '50', reason: 'different wording' },
      context,
    );
    expect(first).toBeDefined();
    expect(retry).toBe(first);
  });

  it('separates different amounts, orders and agent runs', () => {
    const base = tool.idempotencyKeyFor({ orderNumber: 'NXC-1', amount: '50.00' }, context);
    expect(tool.idempotencyKeyFor({ orderNumber: 'NXC-1', amount: '25.00' }, context)).not.toBe(base);
    expect(tool.idempotencyKeyFor({ orderNumber: 'NXC-2', amount: '50.00' }, context)).not.toBe(base);
    expect(
      tool.idempotencyKeyFor(
        { orderNumber: 'NXC-1', amount: '50.00' },
        { ...context, agentRunId: 'run-2' },
      ),
    ).not.toBe(base);
  });

  it('returns no logical key when required arguments are missing', () => {
    expect(tool.idempotencyKeyFor({ orderNumber: 'NXC-1' }, context)).toBeUndefined();
  });

  it('passes the logical key to RefundsService for every retry and reports it to the QA harness', async () => {
    const createRefund = jest.fn().mockResolvedValue({
      replayed: false,
      refund: { id: 'r1' },
      payment: {},
    });
    const registry = {
      getTool: (name: string) => (name === 'refund_order' ? refundTool : undefined),
    } as unknown as AgentToolRegistryService;
    const refundTool = new RefundOrderTool({ createRefund } as unknown as RefundsService);

    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentToolExecutorService,
        QaRunInstrumentationService,
        RequestContextService,
        { provide: AgentToolRegistryService, useValue: registry },
      ],
    }).compile();
    const executor = moduleRef.get(AgentToolExecutorService);
    const instrumentation = moduleRef.get(QaRunInstrumentationService);
    const observed: Array<string | undefined> = [];
    instrumentation.register('qa-1', {
      observer: async (o) => {
        observed.push(o.idempotencyKey);
      },
    });

    for (const [seq, providerCallId] of [
      [1, 'call_a'],
      [2, 'call_b'],
    ] as const) {
      await executor.executeTool(
        {
          agentToolCallId: `tc-${seq}`,
          toolName: 'refund_order',
          arguments: { orderNumber: 'NXC-1', amount: '50.00', reason: 'cancelled' },
          providerCallId,
          sequenceNumber: seq,
        },
        { ...context, qaRunId: 'qa-1' },
      );
    }

    const keys = createRefund.mock.calls.map((call) => call[3]);
    expect(keys[0]).toBe(keys[1]);
    expect(observed).toEqual(keys);
  });
});

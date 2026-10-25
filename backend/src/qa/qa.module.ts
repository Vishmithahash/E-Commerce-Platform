import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LlmModule } from '../llm/llm.module';
import { RequestContextModule } from '../common/request-context/request-context.module';
import { AgentModule } from '../agent/agent.module';
import { AgentToolsModule } from '../agent-tools/agent-tools.module';
import { QaScenariosService } from './scenarios/qa-scenarios.service';
import { QaSeedService } from './scenarios/qa-seed.service';
import { QaFixtureService } from './fixtures/qa-fixture.service';
import { QaTemplateResolverService } from './fixtures/qa-template-resolver.service';
import { QaStateSnapshotService } from './state/qa-state-snapshot.service';
import { QaStateAssertionService } from './state/qa-state-assertion.service';
import { ToolCallCorrectnessEvaluator } from './evaluators/tool-call-correctness.evaluator';
import { StateConsistencyEvaluator } from './evaluators/state-consistency.evaluator';
import { QaRunnerService } from './qa-runner.service';
import { QaReportService } from './qa-report.service';
import { QaScenariosController } from './scenarios/qa-scenarios.controller';
import { QaRunsController } from './runs/qa-runs.controller';
import { QaHarnessService } from './harness/qa-harness.service';
import { QaHarnessController } from './harness/qa-harness.controller';

@Module({
  imports: [PrismaModule, AgentModule, AgentToolsModule, LlmModule, RequestContextModule],
  providers: [
    QaScenariosService,
    QaSeedService,
    QaFixtureService,
    QaTemplateResolverService,
    QaStateSnapshotService,
    QaStateAssertionService,
    ToolCallCorrectnessEvaluator,
    StateConsistencyEvaluator,
    QaRunnerService,
    QaReportService,
    QaHarnessService,
  ],
  controllers: [QaScenariosController, QaRunsController, QaHarnessController],
  exports: [
    QaScenariosService,
    QaRunnerService,
    QaReportService,
    ToolCallCorrectnessEvaluator,
    StateConsistencyEvaluator,
  ],
})
export class QaModule {}

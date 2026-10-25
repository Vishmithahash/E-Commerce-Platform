import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../generated/prisma/client';
import { QaHarnessService } from './qa-harness.service';
import { CreateHarnessFixtureDto } from './dto/create-harness-fixture.dto';
import { RunHarnessAgentDto } from './dto/run-harness-agent.dto';

/**
 * External QA harness for the J26-SE-341 QA framework.
 * ADMIN only, and disabled when NODE_ENV=production or QA_HARNESS_ENABLED=false.
 * With the global 'api/v1' prefix the routes are served under /api/v1/qa/harness.
 */
@ApiTags('QA Harness (external QA framework)')
@ApiBearerAuth('bearer')
@Controller('qa/harness')
@UseGuards(RolesGuard)
@Roles(UserRole.ADMIN)
export class QaHarnessController {
  constructor(private readonly harness: QaHarnessService) {}

  @Get('capabilities')
  @ApiOperation({
    summary: 'Describe agent tools, fault-injection and observation capabilities',
  })
  getCapabilities() {
    return this.harness.getCapabilities();
  }

  @Post('fixtures')
  @ApiOperation({
    summary: 'Create an isolated synthetic fixture and capture its initial state',
  })
  @ApiResponse({ status: 201, description: 'Fixture created.' })
  createFixture(@Body() dto: CreateHarnessFixtureDto) {
    return this.harness.createFixture(dto.fixture);
  }

  @Get('fixtures/:fixtureId/snapshot')
  @ApiOperation({ summary: 'Capture the current state snapshot for a fixture' })
  getSnapshot(@Param('fixtureId', ParseUUIDPipe) fixtureId: string) {
    return this.harness.getSnapshot(fixtureId);
  }

  @Post('fixtures/:fixtureId/agent-runs')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run the real customer agent as the fixture customer',
    description:
      'Returns the persisted agent run and tool calls, BEFORE/intermediate/AFTER snapshots and, ' +
      'when a fault profile is supplied, exposure receipts for each delivered fault. ' +
      'Agent failures are reported in agentError with the persisted run, not as HTTP errors.',
  })
  runAgent(
    @Param('fixtureId', ParseUUIDPipe) fixtureId: string,
    @Body() dto: RunHarnessAgentDto,
  ) {
    return this.harness.runAgent(fixtureId, dto.instruction, dto.qaRunId, dto.faultProfile);
  }

  @Delete('fixtures/:fixtureId')
  @ApiOperation({
    summary: 'Release a fixture (database records are retained as test evidence)',
  })
  releaseFixture(@Param('fixtureId', ParseUUIDPipe) fixtureId: string) {
    return this.harness.releaseFixture(fixtureId);
  }
}

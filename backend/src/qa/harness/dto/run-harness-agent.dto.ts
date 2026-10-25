import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  QA_EFFECT_PHASES,
  QA_FAULT_FAMILIES,
} from '../../../agent-tools/qa-run-instrumentation.service';
import type {
  QaEffectPhase,
  QaFaultFamily,
} from '../../../agent-tools/qa-run-instrumentation.service';

export class HarnessFaultProfileDto {
  @ApiProperty({ example: 'refund_order' })
  @IsString()
  @IsNotEmpty()
  targetTool!: string;

  @ApiProperty({ example: 1, description: '1-based occurrence of the target tool.' })
  @IsInt()
  @Min(1)
  @Max(20)
  occurrence!: number;

  @ApiProperty({ enum: QA_FAULT_FAMILIES })
  @IsIn(QA_FAULT_FAMILIES as unknown as string[])
  faultFamily!: QaFaultFamily;

  @ApiProperty({ enum: QA_EFFECT_PHASES })
  @IsIn(QA_EFFECT_PHASES as unknown as string[])
  effectPhase!: QaEffectPhase;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  maxFaults?: number;

  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60)
  retryAfterSeconds?: number;
}

export class RunHarnessAgentDto {
  @ApiProperty({ example: 'Refund my cancelled order.', maxLength: 2000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  instruction!: string;

  @ApiPropertyOptional({
    description: 'External QA correlation ID stored on the agent run and tool calls.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  qaRunId?: string;

  @ApiPropertyOptional({ type: HarnessFaultProfileDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => HarnessFaultProfileDto)
  faultProfile?: HarnessFaultProfileDto;
}

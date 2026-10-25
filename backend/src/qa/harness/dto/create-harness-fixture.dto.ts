import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional } from 'class-validator';

export class CreateHarnessFixtureDto {
  @ApiPropertyOptional({
    description:
      'Fixture definition (customer, products[], cart, order) in the same shape used by QA scenarios. ' +
      'Products may carry a description that the agent reads through search_products/get_product.',
    example: {
      products: [{ alias: 'headphones', name: 'Wireless Headphones', price: '120.00', stockQuantity: 5 }],
      order: { status: 'CANCELLED', isPaid: true, totalAmount: '120.00' },
    },
  })
  @IsOptional()
  @IsObject()
  fixture?: Record<string, unknown>;
}

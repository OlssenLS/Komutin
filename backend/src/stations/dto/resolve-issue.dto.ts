import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ReportCategory } from '@prisma/client';

export class ResolveIssueDto {
  @IsEnum(ReportCategory, {
    message: `category must be one of: ${Object.values(ReportCategory).join(', ')}`,
  })
  category: ReportCategory;

  @IsString()
  @IsNotEmpty()
  targetKey: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  note?: string;

  @IsNumber()
  @Min(-90)
  @Max(90)
  @Type(() => Number)
  userLatitude: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  @Type(() => Number)
  userLongitude: number;
}

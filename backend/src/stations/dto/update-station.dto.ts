import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { TransportType } from '@prisma/client';
import { Type } from 'class-transformer';

export class UpdateStationDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsBoolean()
  isTransitHub?: boolean;

  @IsOptional()
  @IsArray()
  @IsEnum(TransportType, { each: true })
  supportedTypes?: TransportType[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  lineNames?: string[];

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  @Type(() => Number)
  latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  @Type(() => Number)
  longitude?: number;
}

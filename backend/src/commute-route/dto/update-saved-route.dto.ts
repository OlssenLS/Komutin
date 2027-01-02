import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateSavedRouteDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  originStationId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  destinationStationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  label?: string | null;
}

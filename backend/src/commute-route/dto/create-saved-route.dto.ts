import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateSavedRouteDto {
  @IsString()
  @IsNotEmpty()
  originStationId: string;

  @IsString()
  @IsNotEmpty()
  destinationStationId: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  label?: string;
}

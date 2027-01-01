import { IsNotEmpty, IsString } from 'class-validator';

export class ComputeRouteQueryDto {
  @IsString()
  @IsNotEmpty()
  originStationId: string;

  @IsString()
  @IsNotEmpty()
  destinationStationId: string;
}

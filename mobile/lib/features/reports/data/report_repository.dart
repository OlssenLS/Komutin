import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../domain/report_models.dart';

final reportRepositoryProvider = Provider<ReportRepository>((ref) {
  final dio = ref.watch(apiClientProvider);
  return ReportRepository(dio);
});

class ReportRepository {
  final Dio _dio;

  ReportRepository(this._dio);

  Future<CreateReportResponseDto> createReport(CreateReportRequest req) async {
    final response = await _dio.post(
      '/report',
      data: req.toJson(),
    );
    return CreateReportResponseDto.fromJson(
      response.data as Map<String, dynamic>,
    );
  }

  Future<List<FeedCardDto>> getGlobalFeed() async {
    final response = await _dio.get('/report/feed/global');
    final data = response.data;
    if (data is List) {
      return data
          .map((e) => FeedCardDto.fromJson(e as Map<String, dynamic>))
          .toList();
    }
    return const [];
  }

  Future<List<DisruptionReportDto>> getReports({
    String? stationId,
    ReportCategory? category,
    ReportStatus? status,
    int? limit,
    int? offset,
  }) async {
    final queryParameters = <String, dynamic>{};
    if (stationId != null) queryParameters['stationId'] = stationId;
    if (category != null) queryParameters['category'] = category.value;
    if (status != null) queryParameters['status'] = status.value;
    if (limit != null) queryParameters['limit'] = limit;
    if (offset != null) queryParameters['offset'] = offset;

    final response = await _dio.get(
      '/report',
      queryParameters: queryParameters.isEmpty ? null : queryParameters,
    );
    final data = response.data;
    if (data is List) {
      return data
          .map((e) => DisruptionReportDto.fromJson(e as Map<String, dynamic>))
          .toList();
    }
    return const [];
  }

  Future<List<DisruptionReportDto>> getStationReports(String stationId) async {
    final response = await _dio.get('/stations/$stationId/reports');
    final data = response.data;
    if (data is List) {
      return data
          .map((e) => DisruptionReportDto.fromJson(e as Map<String, dynamic>))
          .toList();
    }
    return const [];
  }
}

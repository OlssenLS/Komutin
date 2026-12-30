enum ReportCategory {
  crowd('CROWD', 'Crowd Density'),
  delay('DELAY', 'Schedule Delay'),
  facility('FACILITY', 'Facility Outage'),
  disruption('DISRUPTION', 'Critical Disruption');

  final String value;
  final String label;
  const ReportCategory(this.value, this.label);

  String get defaultSubCategory {
    switch (this) {
      case ReportCategory.crowd:
        return 'NORMAL';
      case ReportCategory.delay:
        return 'MINOR';
      case ReportCategory.facility:
        return 'ESCALATOR';
      case ReportCategory.disruption:
        return 'OTHERS';
    }
  }

  static ReportCategory fromString(String value) {
    return ReportCategory.values.firstWhere(
      (e) => e.value.toUpperCase() == value.toUpperCase(),
      orElse: () => ReportCategory.delay,
    );
  }
}

enum ReportStatus {
  pendingQuorum('PENDING_QUORUM'),
  active('ACTIVE'),
  resolved('RESOLVED'),
  expired('EXPIRED');

  final String value;
  const ReportStatus(this.value);

  static ReportStatus fromString(String value) {
    final normalized = value.toUpperCase();
    return ReportStatus.values.firstWhere(
      (e) => e.value.toUpperCase() == normalized,
      orElse: () => ReportStatus.active,
    );
  }
}

class CreateReportRequest {
  final String stationId;
  final ReportCategory category;
  final String subCategory;
  final double userLatitude;
  final double userLongitude;
  final String? lineName;
  final String? lineId;
  final String? destinationStationId;
  final String? subType;
  final bool? isSkippedOrClosed;
  final bool? isStationClosed;
  final bool? isLineBlocked;
  final String? note;

  const CreateReportRequest({
    required this.stationId,
    required this.category,
    required this.subCategory,
    required this.userLatitude,
    required this.userLongitude,
    this.lineName,
    this.lineId,
    this.destinationStationId,
    this.subType,
    this.isSkippedOrClosed,
    this.isStationClosed,
    this.isLineBlocked,
    this.note,
  });

  Map<String, dynamic> toJson() {
    final map = <String, dynamic>{
      'stationId': stationId,
      'category': category.value,
      'subCategory': subCategory,
      'userLatitude': userLatitude,
      'userLongitude': userLongitude,
    };
    if (lineName != null) map['lineName'] = lineName;
    if (lineId != null) map['lineId'] = lineId;
    if (destinationStationId != null) {
      map['destinationStationId'] = destinationStationId;
    }
    if (subType != null) map['subType'] = subType;
    if (isSkippedOrClosed != null) {
      map['isSkippedOrClosed'] = isSkippedOrClosed;
    }
    if (isStationClosed != null) map['isStationClosed'] = isStationClosed;
    if (isLineBlocked != null) map['isLineBlocked'] = isLineBlocked;
    if (note != null && note!.trim().isNotEmpty) {
      map['note'] = note!.trim();
    }
    return map;
  }
}

class CreateReportResponseDto {
  final String status;
  final DisruptionReportDto report;

  const CreateReportResponseDto({
    required this.status,
    required this.report,
  });

  factory CreateReportResponseDto.fromJson(Map<String, dynamic> json) {
    final reportJson = json['report'] is Map<String, dynamic>
        ? json['report'] as Map<String, dynamic>
        : json;
    return CreateReportResponseDto(
      status: json['status'] as String? ?? 'SUCCESS',
      report: DisruptionReportDto.fromJson(reportJson),
    );
  }
}

class DisruptionReportDto {
  final String id;
  final String stationId;
  final ReportCategory category;
  final String subCategory;
  final String? subType;
  final ReportStatus status;
  final String? lineId;
  final String? destinationStationId;
  final bool isSkippedOrClosed;
  final bool? isLineBlocked;
  final bool isResolution;
  final String? note;
  final DateTime? expiresAt;
  final DateTime createdAt;
  final DateTime? updatedAt;
  final String? stationName;

  const DisruptionReportDto({
    required this.id,
    required this.stationId,
    required this.category,
    required this.subCategory,
    this.subType,
    required this.status,
    this.lineId,
    this.destinationStationId,
    this.isSkippedOrClosed = false,
    this.isLineBlocked,
    this.isResolution = false,
    this.note,
    this.expiresAt,
    required this.createdAt,
    this.updatedAt,
    this.stationName,
  });

  factory DisruptionReportDto.fromJson(Map<String, dynamic> json) {
    String? resolvedStationName;
    if (json['station'] is Map<String, dynamic>) {
      resolvedStationName = json['station']['name'] as String?;
    } else if (json['stationName'] is String) {
      resolvedStationName = json['stationName'] as String?;
    }

    return DisruptionReportDto(
      id: json['id'] as String,
      stationId: json['stationId'] as String? ?? '',
      category: ReportCategory.fromString(json['category'] as String),
      subCategory: json['subCategory'] as String? ?? '',
      subType: json['subType'] as String?,
      status: json['status'] != null
          ? ReportStatus.fromString(json['status'] as String)
          : ReportStatus.active,
      lineId: json['lineId'] as String?,
      destinationStationId: json['destinationStationId'] as String?,
      isSkippedOrClosed: json['isSkippedOrClosed'] as bool? ?? false,
      isLineBlocked: json['isLineBlocked'] as bool?,
      isResolution: json['isResolution'] as bool? ?? false,
      note: json['note'] as String?,
      expiresAt: json['expiresAt'] != null
          ? DateTime.parse(json['expiresAt'] as String)
          : null,
      createdAt: json['createdAt'] != null
          ? DateTime.parse(json['createdAt'] as String)
          : DateTime.now(),
      updatedAt: json['updatedAt'] != null
          ? DateTime.parse(json['updatedAt'] as String)
          : null,
      stationName: resolvedStationName,
    );
  }
}

class FeedCardVotesDto {
  final int upvotes;
  final int downvotes;
  final int netScore;

  const FeedCardVotesDto({
    this.upvotes = 0,
    this.downvotes = 0,
    this.netScore = 0,
  });

  factory FeedCardVotesDto.fromJson(Map<String, dynamic> json) {
    return FeedCardVotesDto(
      upvotes: (json['upvotes'] as num?)?.toInt() ?? 0,
      downvotes: (json['downvotes'] as num?)?.toInt() ?? 0,
      netScore: (json['netScore'] as num?)?.toInt() ?? 0,
    );
  }
}

class FeedCardDto {
  final String id;
  final String type;
  final String primarySubCategory;
  final String title;
  final ReportCategory category;
  final String subCategory;
  final String operator;
  final String stationId;
  final String stationName;
  final List<String> affectedStationIds;
  final List<String> affectedStationNames;
  final List<String> affectedLines;
  final int totalReports;
  final FeedCardVotesDto votes;
  final bool isStationClosed;
  final bool isLineBlocked;
  final String? downstreamImpact;
  final String? crowdImpact;
  final String? topNote;
  final List<String> topNotes;
  final ReportStatus status;
  final DateTime? updatedAt;

  const FeedCardDto({
    required this.id,
    required this.type,
    required this.primarySubCategory,
    required this.title,
    required this.category,
    required this.subCategory,
    required this.operator,
    required this.stationId,
    required this.stationName,
    this.affectedStationIds = const [],
    this.affectedStationNames = const [],
    this.affectedLines = const [],
    this.totalReports = 0,
    this.votes = const FeedCardVotesDto(),
    this.isStationClosed = false,
    this.isLineBlocked = false,
    this.downstreamImpact,
    this.crowdImpact,
    this.topNote,
    this.topNotes = const [],
    this.status = ReportStatus.active,
    this.updatedAt,
  });

  factory FeedCardDto.fromJson(Map<String, dynamic> json) {
    List<String> parseStrings(dynamic value) {
      if (value is List) {
        return value.map((e) => e.toString()).toList();
      }
      return const [];
    }

    return FeedCardDto(
      id: json['id'] as String,
      type: json['type'] as String? ?? 'SINGLE_STATION',
      primarySubCategory: json['primarySubCategory'] as String? ?? '',
      title: (json['title'] ?? json['headline'] ?? '') as String,
      category: ReportCategory.fromString(
        json['category'] as String? ?? 'DISRUPTION',
      ),
      subCategory: json['subCategory'] as String? ?? '',
      operator: json['operator'] as String? ?? '',
      stationId: json['stationId'] as String? ?? '',
      stationName: json['stationName'] as String? ?? '',
      affectedStationIds: parseStrings(json['affectedStationIds']),
      affectedStationNames: parseStrings(json['affectedStationNames']),
      affectedLines: parseStrings(json['affectedLines']),
      totalReports:
          ((json['totalReports'] ?? json['reportCount']) as num?)?.toInt() ?? 0,
      votes: json['votes'] is Map<String, dynamic>
          ? FeedCardVotesDto.fromJson(json['votes'] as Map<String, dynamic>)
          : const FeedCardVotesDto(),
      isStationClosed:
          (json['isStationClosed'] ?? json['isSkippedOrClosed']) as bool? ??
              false,
      isLineBlocked: json['isLineBlocked'] as bool? ?? false,
      downstreamImpact: json['downstreamImpact'] as String?,
      crowdImpact: json['crowdImpact'] as String?,
      topNote: json['topNote'] as String?,
      topNotes: parseStrings(json['topNotes']),
      status: json['status'] != null
          ? ReportStatus.fromString(json['status'] as String)
          : ReportStatus.active,
      updatedAt: json['updatedAt'] != null
          ? DateTime.parse(json['updatedAt'] as String)
          : null,
    );
  }
}

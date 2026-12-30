import 'package:flutter_test/flutter_test.dart';
import 'package:komuter/features/stations/domain/station_models.dart';
import 'package:komuter/features/reports/domain/report_models.dart';

void main() {
  group('Station Models Serialization', () {
    test('NearbyStationsResponse.fromJson parses valid JSON', () {
      final json = {
        'isWithinStationRadius': true,
        'radiusMeters': 500.0,
        'userLocation': {
          'latitude': -6.2099,
          'longitude': 106.8497,
        },
        'closestStation': {
          'id': 'manggarai-1',
          'name': 'Stasiun Manggarai',
          'isTransitHub': true,
          'supportedTypes': ['KRL'],
          'lineNames': ['Bogor Line', 'Cikarang Line'],
          'latitude': -6.2099,
          'longitude': 106.8497,
          'distanceMeters': 12.5,
        },
        'nearbyStations': [
          {
            'id': 'manggarai-1',
            'name': 'Stasiun Manggarai',
            'isTransitHub': true,
            'supportedTypes': ['KRL'],
            'lineNames': ['Bogor Line', 'Cikarang Line'],
            'latitude': -6.2099,
            'longitude': 106.8497,
            'distanceMeters': 12.5,
          }
        ],
      };

      final response = NearbyStationsResponse.fromJson(json);

      expect(response.isWithinStationRadius, isTrue);
      expect(response.radiusMeters, 500.0);
      expect(response.closestStation?.name, 'Stasiun Manggarai');
      expect(response.closestStation?.distanceMeters, 12.5);
      expect(response.nearbyStations.length, 1);
    });
  });

  group('Report Models Serialization', () {
    test('CreateReportRequest.toJson serializes backend contract fields only', () {
      const request = CreateReportRequest(
        stationId: 'st-1',
        category: ReportCategory.crowd,
        subCategory: 'HIGH',
        userLatitude: -6.2099,
        userLongitude: 106.8497,
        note: 'Large queue at tap gates',
      );

      final json = request.toJson();

      expect(json['stationId'], 'st-1');
      expect(json['category'], 'CROWD');
      expect(json['subCategory'], 'HIGH');
      expect(json['userLatitude'], -6.2099);
      expect(json['userLongitude'], 106.8497);
      expect(json['note'], 'Large queue at tap gates');
      expect(json.containsKey('title'), isFalse);
      expect(json.containsKey('impactLevel'), isFalse);
      expect(json.containsKey('description'), isFalse);
    });

    test('CreateReportResponseDto.fromJson unwraps report envelope', () {
      final json = {
        'status': 'SUCCESS',
        'report': {
          'id': 'rep-123',
          'stationId': 'st-1',
          'category': 'DISRUPTION',
          'subCategory': 'TRACK_INCIDENT',
          'status': 'PENDING_QUORUM',
          'lineId': 'Bogor Line',
          'note': 'Signal issue near platform 3',
          'isSkippedOrClosed': false,
          'isLineBlocked': true,
          'createdAt': '2026-11-11T12:00:00Z',
        },
      };

      final response = CreateReportResponseDto.fromJson(json);

      expect(response.status, 'SUCCESS');
      expect(response.report.id, 'rep-123');
      expect(response.report.category, ReportCategory.disruption);
      expect(response.report.subCategory, 'TRACK_INCIDENT');
      expect(response.report.status, ReportStatus.pendingQuorum);
      expect(response.report.lineId, 'Bogor Line');
      expect(response.report.isLineBlocked, isTrue);
      expect(response.report.note, 'Signal issue near platform 3');
    });

    test('FeedCardDto.fromJson parses global feed card JSON', () {
      final json = {
        'id': 'card-1',
        'type': 'CORRIDOR_EVENT',
        'primarySubCategory': 'TRACK_INCIDENT',
        'title': 'Kendala Jalur Rel di Stasiun Manggarai',
        'category': 'DISRUPTION',
        'subCategory': 'TRACK_INCIDENT',
        'operator': 'KRL',
        'stationId': 'st-1',
        'stationName': 'Stasiun Manggarai',
        'affectedLines': ['Bogor Line'],
        'totalReports': 5,
        'votes': {'upvotes': 4, 'downvotes': 1, 'netScore': 3},
        'isStationClosed': false,
        'isLineBlocked': true,
        'topNote': 'Train holding at platform',
        'topNotes': ['Train holding at platform'],
        'status': 'ACTIVE',
        'updatedAt': '2026-11-12T10:00:00Z',
      };

      final card = FeedCardDto.fromJson(json);

      expect(card.id, 'card-1');
      expect(card.type, 'CORRIDOR_EVENT');
      expect(card.category, ReportCategory.disruption);
      expect(card.totalReports, 5);
      expect(card.votes.upvotes, 4);
      expect(card.votes.netScore, 3);
      expect(card.topNote, 'Train holding at platform');
      expect(card.affectedLines, ['Bogor Line']);
    });
  });
}

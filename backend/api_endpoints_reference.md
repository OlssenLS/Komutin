# Komutin Backend API Endpoint Reference

This document provides a clean, consolidated reference for all active endpoints in the Komutin backend after the Step 1 & 2 Station-Centric Materialized State refactor and legacy route pruning.

---

## 1. Route Summary Table

| Module | Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **App** | `GET` | `/` | Public | System health check ("Hello World!") |
| **Auth** | `POST` | `/auth/signup` | Public | Register a new commuter account |
| **Auth** | `POST` | `/auth/login` | Public | Login with credentials and receive JWT Access & Refresh tokens |
| **Auth** | `POST` | `/auth/refresh` | Public | Rotate / refresh an expired access token |
| **Auth** | `POST` | `/auth/logout` | JWT | Logout and invalidate active refresh session |
| **Auth** | `GET` | `/auth/me` | JWT | Get current authenticated user profile & role |
| **Stations** | `POST` | `/stations/nearby` | Public | Locate stations within radius (default `500m`, max `50000m`) of user GPS (`latitude`, `longitude`, optional `radius`) |
| **Stations** | `GET` | `/stations` | Public | List all transit stations across Jabodetabek (sorted by name) |
| **Stations** | `GET` | `/stations/:id` | Public | **Canonical Station Profile**: Metadata (`validDestinations`) + live status (`crowd`, `delays`, `facilities`, `disruptions`) |
| **Stations** | `POST` | `/stations/:id/resolve` | JWT | **Symmetric Resolution**: Vote issue resolved ("Sudah Normal") with quorum threshold |
| **Stations** | `GET` | `/stations/:id/reports` | Public | Station report history |
| **Stations** | `POST` | `/stations` | JWT (`ADMIN`) | Create new station (admin only) |
| **Report** | `POST` | `/reports` (alias: `/report`) | JWT | **Atomic Write Engine**: Submit report with server-side 500m Haversine geofence, anti-spam TTL, quorum, & materialization |
| **Report** | `GET` | `/report/feed/global` | Public | **Active Alerts Feed**: Global ticker banner of active emergencies, closures, and disruptions |
| **Report** | `GET` | `/report` | Public | List reports with optional filters (`stationId`, `category`, `status`, pagination) |
| **Report** | `GET` | `/report/:id` | Public | Get one report by ID |

---

## 2. Core Flutter Consumer Flows

### Recommended Geofencing Call Flow
1. **Startup (once)**: Call `GET /stations` and cache the station list locally in Flutter.
2. **UI Proximity Check (local)**: Compute Haversine distance locally (`Geolocator.distanceBetween`) against the cached list to check the 500m threshold and pre-select the nearest station without extra network calls. *(Optional fallback if not cached yet: call `POST /stations/nearby` once on app open or Report tap — do not poll it on GPS streams.)*
3. **Report Submission**: Call `POST /reports` (or `/report`) with `stationId`, `userLatitude`, and `userLongitude`. The backend **independently re-validates** the 500m Haversine distance and returns `400 Bad Request` if outside range.

### A. Geolocation & Home Nearby Detection (`POST /stations/nearby`)

```http
POST /stations/nearby
Content-Type: application/json

{
  "latitude": -6.2099,
  "longitude": 106.8497,
  "radius": 500
}
```
Response (`200 OK`) — returns **both** the single closest station (unconditionally, even if outside `radius`) and the list of all stations within `radius` (sorted closest-first):
```json
{
  "isWithinStationRadius": true,
  "radiusMeters": 500,
  "userLocation": {
    "latitude": -6.2099,
    "longitude": 106.8497
  },
  "closestStation": {
    "id": "cmw4tswm2000hvpj4qpddhzcf",
    "name": "Stasiun Manggarai",
    "isTransitHub": true,
    "supportedTypes": ["KRL"],
    "lineNames": ["Bogor Line", "Cikarang Line"],
    "latitude": -6.2099,
    "longitude": 106.8502,
    "validDestinations": [],
    "createdAt": "2026-11-06T10:22:47.027Z",
    "updatedAt": "2026-11-12T03:58:50.130Z",
    "distanceMeters": 55.3
  },
  "nearbyStations": [
    {
      "id": "cmw4tswm2000hvpj4qpddhzcf",
      "name": "Stasiun Manggarai",
      "isTransitHub": true,
      "supportedTypes": ["KRL"],
      "lineNames": ["Bogor Line", "Cikarang Line"],
      "latitude": -6.2099,
      "longitude": 106.8502,
      "validDestinations": [],
      "createdAt": "2026-11-06T10:22:47.027Z",
      "updatedAt": "2026-11-12T03:58:50.130Z",
      "distanceMeters": 55.3
    }
  ]
}
```

### A2. Startup Station List (`GET /stations`)
```http
GET /stations
```
Response (`200 OK`) — array of full `Station` records sorted by `name` ascending (same shape as above, without `distanceMeters`):
```json
[
  {
    "id": "cmw4tswm2000hvpj4qpddhzcf",
    "name": "Stasiun Manggarai",
    "isTransitHub": true,
    "supportedTypes": ["KRL"],
    "lineNames": ["Bogor Line", "Cikarang Line"],
    "latitude": -6.2099,
    "longitude": 106.8502,
    "validDestinations": [],
    "createdAt": "2026-11-06T10:22:47.027Z",
    "updatedAt": "2026-11-12T03:58:50.130Z"
  }
]
```

### B. View Station Live Status Profile
```http
GET /stations/:id
```
Returns:
- Complete station metadata (including `validDestinations` formatted with `lineName`, `destinationStationId`, and `destinationName`).
- Materialized `crowd` breakdown and level (`LOW`, `NORMAL`, `HIGH`, `VERY_HIGH`).
- Materialized `delays` keyed strictly by `${lineName}:${destinationStationId}`.
- Materialized `facilities` keyed by subcategory (e.g. `ESCALATOR`, `LIFT`).
- Materialized `disruptions` keyed by subcategory (`TRACK_INCIDENT`, `FLOOD_WEATHER`, `FIRE_HAZARD`, `PUBLIC_SECURITY`, `OTHERS`) or `INFRASTRUCTURE_FAULT:<subType>` (e.g. `INFRASTRUCTURE_FAULT:POWER_OUTAGE`).

### C. Submit Live Report (`POST /reports` or `POST /report`)
> Body requires **`userLatitude`** and **`userLongitude`** (not `userLat` / `userLng`). Server always re-validates distance to `stationId` via Haversine (`MAX_GEOFENCE_METERS = 500`).

```http
POST /reports
Authorization: Bearer <access_token>
Content-Type: application/json

{
  "stationId": "cmw4tswm2000hvpj4qpddhzcf",
  "category": "DELAY",
  "subCategory": "MAJOR",
  "userLatitude": -6.2099,
  "userLongitude": 106.8502,
  "lineName": "Bogor Line",
  "destinationStationId": "cmw4tswml000nvpj4v0r3196m",
  "note": "kereta tertahan"
}
```
Response (`200 OK`):
```json
{
  "status": "SUCCESS",
  "report": {
    "id": "cmw50ab...",
    "userId": "usr-123",
    "category": "DELAY",
    "subCategory": "MAJOR",
    "subType": null,
    "note": "kereta tertahan",
    "stationId": "cmw4tswm2000hvpj4qpddhzcf",
    "lineId": "Bogor Line",
    "destinationStationId": "cmw4tswml000nvpj4v0r3196m",
    "isSkippedOrClosed": false,
    "isLineBlocked": null,
    "isResolution": false,
    "userLatitude": -6.2099,
    "userLongitude": 106.8502,
    "status": "ACTIVE",
    "expiresAt": "2026-11-12T16:00:00.000Z",
    "createdAt": "2026-11-12T15:15:00.000Z",
    "updatedAt": "2026-11-12T15:15:00.000Z"
  }
}
```
Geofence Rejection (`400 Bad Request` when `distanceMeters > 500`):
```json
{
  "message": "You are outside the required 500m radius of station \"Stasiun Manggarai\" (1245.6m away). Live reports can only be submitted within station radius.",
  "error": "Bad Request",
  "statusCode": 400
}
```

### D. Vote Issue Resolved
Requires `userLatitude` and `userLongitude` within 500m of the station. An issue only clears after **3** distinct resolution votes.
```http
POST /stations/:id/resolve
Authorization: Bearer <access_token>
Content-Type: application/json

{
  "category": "FACILITY",
  "targetKey": "ESCALATOR",
  "userLatitude": -6.2099,
  "userLongitude": 106.8502
}
```

### E. Global Emergency Alert Ticker
```http
GET /report/feed/global
```
Returns array of active emergency alert cards for the app bar or banner.

### F. Public Report Lists (`GET /report`, `GET /report/:id`, `GET /stations/:id/reports`)
For privacy, these public endpoints **do not** return `userId`, `userLatitude`, or `userLongitude`.
```json
{
  "id": "cmw50ab...",
  "category": "DELAY",
  "subCategory": "MAJOR",
  "subType": null,
  "note": "kereta tertahan",
  "stationId": "cmw4tswm2000hvpj4qpddhzcf",
  "lineId": "Bogor Line",
  "destinationStationId": "cmw4tswml000nvpj4v0r3196m",
  "isSkippedOrClosed": false,
  "isLineBlocked": null,
  "isResolution": false,
  "status": "ACTIVE",
  "expiresAt": "2026-11-12T16:00:00.000Z",
  "createdAt": "2026-11-12T15:15:00.000Z",
  "updatedAt": "2026-11-12T15:15:00.000Z",
  "station": {
    "id": "cmw4tswm2000hvpj4qpddhzcf",
    "name": "Stasiun Manggarai"
  }
}
```
*(Note: `GET /report` and `GET /report/:id` return the full `station` object; `GET /stations/:id/reports` returns `{ id, name }`.)*

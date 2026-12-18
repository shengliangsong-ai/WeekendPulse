export interface LatLngPoint {
  lat: number;
  lng: number;
  elevationM?: number;
  timestamp?: number;
  speedMps?: number;
  accuracyM?: number;
  heartRateBpm?: number;
  systolicMmHg?: number;
  diastolicMmHg?: number;
}

export interface ElevationSample {
  distanceMi: number;
  elevationFt: number;
  lat: number;
  lng: number;
  gradePct?: number;
  heartRateBpm?: number;
}

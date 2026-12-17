import {haversineMeters} from './gpsFilter';

interface LocalPlace {
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
}

const OFFLINE_LANDMARKS: LocalPlace[] = [
  {name: 'Sausalito Waterfront, CA', lat: 37.8591, lng: -122.4853, radiusM: 2500},
  {name: 'Marin Headlands / Hawk Hill, CA', lat: 37.8266, lng: -122.4995, radiusM: 2800},
  {name: 'Mill Valley, CA', lat: 37.906, lng: -122.545, radiusM: 3200},
  {name: 'Mt. Tamalpais / Pantoll, CA', lat: 37.9041, lng: -122.6042, radiusM: 4500},
  {name: 'Crissy Field / Presidio, SF', lat: 37.8045, lng: -122.4648, radiusM: 2800},
  {name: 'Golden Gate Bridge, SF', lat: 37.8199, lng: -122.4783, radiusM: 1800},
  {name: 'Golden Gate Park, SF', lat: 37.7694, lng: -122.4862, radiusM: 3500},
  {name: 'Skyline / Alice’s Restaurant, CA', lat: 37.3865, lng: -122.2652, radiusM: 5000},
  {name: 'Berkeley Marina / Tilden, CA', lat: 37.882, lng: -122.26, radiusM: 4500},
  {name: 'Palo Alto Baylands, CA', lat: 37.4586, lng: -122.1066, radiusM: 3500},
];

const geocodeCache = new Map<string, string>();

/**
 * Resolves a human-readable start/end place name purely as optional derived metadata.
 * Works offline via local landmarks and optionally queries Google Maps JS Geocoder /
 * OpenStreetMap Nominatim when online & explicitly permitted—never throwing or blocking tracking.
 */
export async function resolveOptionalAddress(
  latitude: number,
  longitude: number,
  allowOnlineLookup = false
): Promise<string | undefined> {
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  if (geocodeCache.has(key)) {
    return geocodeCache.get(key);
  }

  // 1. Offline landmark match (zero API calls)
  let bestPlace: LocalPlace | null = null;
  let bestDist = Infinity;
  for (const place of OFFLINE_LANDMARKS) {
    const dist = haversineMeters(latitude, longitude, place.lat, place.lng);
    if (dist <= place.radiusM && dist < bestDist) {
      bestDist = dist;
      bestPlace = place;
    }
  }
  if (bestPlace) {
    geocodeCache.set(key, bestPlace.name);
    return bestPlace.name;
  }

  if (!allowOnlineLookup || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return undefined;
  }

  // 2. Optional browser Google Maps Geocoder if loaded
  try {
    const g = (window as unknown as {google?: typeof google}).google;
    if (g?.maps?.Geocoder) {
      const geocoder = new g.maps.Geocoder();
      const res = await geocoder.geocode({location: {lat: latitude, lng: longitude}});
      const formatted = res.results?.[0]?.formatted_address;
      if (formatted) {
        geocodeCache.set(key, formatted);
        return formatted;
      }
    }
  } catch {
    // Fallback gracefully
  }

  // 3. Optional lightweight Nominatim reverse lookup
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        latitude.toFixed(5)
      )}&lon=${encodeURIComponent(longitude.toFixed(5))}`,
      {signal: controller.signal}
    );
    window.clearTimeout(timer);
    if (res.ok) {
      const data = (await res.json()) as {display_name?: string};
      if (data.display_name) {
        const short = data.display_name.split(',').slice(0, 3).join(',').trim();
        geocodeCache.set(key, short);
        return short;
      }
    }
  } catch {
    // Coordinates remain authoritative; never block on address failure
  }

  return undefined;
}

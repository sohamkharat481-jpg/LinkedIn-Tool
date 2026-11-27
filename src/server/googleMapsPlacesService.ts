/**
 * Google Maps Platform Places API (New) Service
 * 
 * Provides server-side discovery for local businesses using:
 * - Text Search (New): POST https://places.googleapis.com/v1/places:searchText
 * - Place Details (New): GET https://places.googleapis.com/v1/places/{placeId}
 * 
 * Compliance & Terms of Service:
 * - Respects caching and storage restrictions (stores Place IDs where permitted, separates independently sourced contact enrichment data).
 * - Enforces explicit field masks to minimize data transfer and costs.
 * - Server-side key security (never exposed in frontend code).
 */

export interface GoogleMapsSearchParams {
  niche: string;
  category?: string;
  country: string;
  state?: string;
  city?: string;
  radiusMeters?: number;
  maxResults?: number;
}

export interface GoogleMapsPlaceResult {
  placeId: string;
  businessName: string;
  category?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  googleMapsUrl?: string;
  rating?: number;
  userRatingCount?: number;
  latitude?: number;
  longitude?: number;
  dataSource: 'Google Maps Places API (New)';
  cachedAt: string;
}

export interface GoogleMapsDiagnostics {
  providerName: string;
  connectionStatus: 'Connected' | 'Not Configured' | 'Error';
  authStatus: 'API Key Configured' | 'Missing API Key';
  requestCount: number;
  lastResponseTimeMs: number;
  lastError: string | null;
  quotaStatus: 'Active' | 'Unknown';
}

let requestCount = 0;
let lastResponseTimeMs = 0;
let lastError: string | null = null;
let lastSuccessTimestamp: string | null = null;

export class GoogleMapsPlacesService {
  private static getApiKey(): string | undefined {
    return process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;
  }

  static getDiagnostics(): GoogleMapsDiagnostics {
    const apiKey = this.getApiKey();
    const hasKey = Boolean(apiKey && apiKey.trim().length > 5);

    return {
      providerName: 'Google Maps Places API (New)',
      connectionStatus: hasKey ? (lastError ? 'Error' : 'Connected') : 'Not Configured',
      authStatus: hasKey ? 'API Key Configured' : 'Missing API Key',
      requestCount,
      lastResponseTimeMs,
      lastError,
      quotaStatus: 'Active'
    };
  }

  /**
   * Performs a Text Search (New) on Google Maps Places API.
   */
  static async searchPlaces(params: GoogleMapsSearchParams): Promise<GoogleMapsPlaceResult[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Google Maps API key is not configured. Set GOOGLE_MAPS_API_KEY or VITE_GOOGLE_MAPS_API_KEY in environment variables.');
    }

    const locationQueryParts = [
      params.city,
      params.state,
      params.country
    ].filter(Boolean);

    const textQuery = `${params.niche} ${params.category || ''} in ${locationQueryParts.join(', ')}`.trim();
    const pageSize = Math.min(Math.max(Number(params.maxResults) || 20, 1), 20);

    const startTime = Date.now();
    requestCount++;

    try {
      // Endpoint: Text Search (New)
      const url = 'https://places.googleapis.com/v1/places:searchText';
      
      // Explicit Field Mask per Google Maps Platform guidelines to minimize payload and cost
      const fieldMask = [
        'places.id',
        'places.displayName',
        'places.formattedAddress',
        'places.nationalPhoneNumber',
        'places.websiteUri',
        'places.googleMapsUri',
        'places.primaryType',
        'places.rating',
        'places.userRatingCount',
        'places.location'
      ].join(',');

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': fieldMask
        },
        body: JSON.stringify({
          textQuery,
          pageSize
        })
      });

      lastResponseTimeMs = Date.now() - startTime;

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Google Maps Places API returned HTTP ${res.status}: ${errText}`);
      }

      const data = await res.json();
      const places = Array.isArray(data?.places) ? data.places : [];
      lastSuccessTimestamp = new Date().toISOString();
      lastError = null;

      return places.map((p: any): GoogleMapsPlaceResult => ({
        placeId: p.id || '',
        businessName: p.displayName?.text || 'Unknown Business',
        category: p.primaryType || params.niche,
        address: p.formattedAddress || 'Address not provided',
        phoneNumber: p.nationalPhoneNumber || undefined,
        website: p.websiteUri || undefined,
        googleMapsUrl: p.googleMapsUri || undefined,
        rating: p.rating,
        userRatingCount: p.userRatingCount,
        latitude: p.location?.latitude,
        longitude: p.location?.longitude,
        dataSource: 'Google Maps Places API (New)',
        cachedAt: new Date().toISOString()
      }));
    } catch (err: any) {
      lastResponseTimeMs = Date.now() - startTime;
      const safeError = String(err?.message || 'Google Maps search failed').replaceAll(apiKey, '[REDACTED]');
      lastError = safeError;
      console.error('[GoogleMapsPlacesService] Search error:', safeError);
      throw new Error(safeError);
    }
  }

  /**
   * Retrieves Place Details (New) for a specific Place ID.
   */
  static async getPlaceDetails(placeId: string): Promise<GoogleMapsPlaceResult | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;

    const startTime = Date.now();
    requestCount++;

    try {
      const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`;
      const fieldMask = [
        'id',
        'displayName',
        'formattedAddress',
        'nationalPhoneNumber',
        'websiteUri',
        'googleMapsUri',
        'primaryType',
        'rating',
        'userRatingCount',
        'location'
      ].join(',');

      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': fieldMask
        }
      });

      lastResponseTimeMs = Date.now() - startTime;
      if (!res.ok) return null;

      const p = await res.json();
      lastSuccessTimestamp = new Date().toISOString();
      lastError = null;

      return {
        placeId: p.id || placeId,
        businessName: p.displayName?.text || 'Unknown Business',
        category: p.primaryType,
        address: p.formattedAddress,
        phoneNumber: p.nationalPhoneNumber || undefined,
        website: p.websiteUri || undefined,
        googleMapsUrl: p.googleMapsUri || undefined,
        rating: p.rating,
        userRatingCount: p.userRatingCount,
        latitude: p.location?.latitude,
        longitude: p.location?.longitude,
        dataSource: 'Google Maps Places API (New)',
        cachedAt: new Date().toISOString()
      };
    } catch (err: any) {
      lastError = String(err?.message || 'Google Maps place details failed').replaceAll(apiKey, '[REDACTED]');
      return null;
    }
  }
}

// Address matches describe the vicinity of a GPS fix, not a confirmed house or lane.
export function addressFromResult(result) {
  const components = result.address_components ?? [];
  const part = (types, short = false) => {
    for (const type of types) {
      const item = components.find(c => c.types?.includes(type));
      const value = item?.[short ? 'short_name' : 'long_name'];
      if (typeof value === 'string' && value) return value.slice(0, 512);
    }
    return null;
  };
  return {
    formatted: typeof result.formatted_address === 'string' ? result.formatted_address.slice(0, 1024) : null,
    country: part(['country']), country_code: part(['country'], true),
    region: part(['administrative_area_level_1']), county: part(['administrative_area_level_2']),
    locality: part(['locality', 'postal_town', 'administrative_area_level_3']),
    district: part(['sublocality_level_1', 'sublocality', 'neighborhood']),
    postal_code: part(['postal_code']), road: part(['route']), house_number: part(['street_number']),
  };
}

export class ReverseGeocoder {
  constructor(cfg, fetcher = fetch) { this.cfg = cfg; this.fetcher = fetcher; this.cache = new Map(); }
  async lookup(location, signal) {
    if (!this.cfg.googleMapsKey) return null;
    const coordinates = `${location.latitude},${location.longitude}`;
    const cached = this.cache.get(coordinates);
    if (cached && Date.now() - cached.time < 300000) return cached.result;
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.search = new URLSearchParams({ latlng: coordinates, language: this.cfg.geocodingLanguage ?? 'en', key: this.cfg.googleMapsKey });
    try {
      const response = await this.fetcher(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      if (!response.ok) { await response.body?.cancel(); return { provider: 'google', status: 'unavailable' }; }
      const data = await response.json();
      let result;
      if (data.status === 'ZERO_RESULTS') result = { provider: 'google', status: 'no_result' };
      else if (data.status === 'OK' && data.results?.[0]) {
        const match = data.results[0];
        result = { provider: 'google', status: 'ok', address: addressFromResult(match),
          precision: match.geometry?.location_type ?? null, fetched_at: new Date().toISOString() };
      } else return { provider: 'google', status: 'unavailable' };
      // Short-lived, bounded cache; coordinates and provider responses stay out of logs/disk.
      this.cache.delete(coordinates);
      this.cache.set(coordinates, { time: Date.now(), result });
      while (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value);
      return result;
    } catch { return { provider: 'google', status: 'unavailable' }; }
  }
}

export function webhookBody(location, geocoding) {
  const measured = new Date(location.timestamp * 1000).toISOString();
  const age = Math.max(0, Math.floor(Date.now() / 1000) - location.timestamp);
  const address = geocoding?.status === 'ok' ? geocoding.address : null;
  const label = address?.formatted || (address ? [address.road, address.house_number, address.postal_code, address.locality, address.country].filter(Boolean).join(', ') : '');
  return { event_id: `owntracks:${location.device}:${location.timestamp}`,
    text: `OwnTracks ${location.device}: ${location.latitude}, ${location.longitude}` +
      (label ? `\nNearby address: ${label}` : '') +
      `\nMeasured: ${measured}; age: ${age}s; accuracy: ${location.accuracy_m ?? 'unknown'}m`,
    payload: { ...location, event: 'owntracks.location', age_seconds: age, ...(geocoding ? { geocoding } : {}) } };
}

(function (global) {
  "use strict";

  const GEO_CACHE_KEY = "courtside_geo_cache_v1";
  const WEATHER_CACHE_KEY = "courtside_weather_cache_v1";
  const GEO_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  const WEATHER_TTL_MS = 30 * 60 * 1000; // 30 minutes

  const US_STATES = {
    AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
    CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
    HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
    KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
    MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
    MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
    NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
    OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
    SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
    VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
    DC: "District of Columbia"
  };

  const memoryCache = new Map();
  const inFlight = new Map();

  function readStorageJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function writeStorageJson(key, obj) {
    try {
      localStorage.setItem(key, JSON.stringify(obj));
    } catch (_) {}
  }

  function describeWmoCode(code) {
    const c = Number(code);
    if (c === 0) return { label: "Sunny", icon: "☀️", severity: 0 };
    if (c === 1 || c === 2) return { label: "Partly Cloudy", icon: "⛅", severity: 1 };
    if (c === 3) return { label: "Cloudy", icon: "☁️", severity: 2 };
    if (c === 45 || c === 48) return { label: "Foggy", icon: "🌫️", severity: 3 };
    if ([51, 53, 55, 56, 57].includes(c)) return { label: "Drizzle", icon: "🌦️", severity: 4 };
    if ([61, 63, 65, 66, 67, 80, 81, 82].includes(c)) return { label: "Rain", icon: "🌧️", severity: 5 };
    if ([71, 73, 75, 77, 85, 86].includes(c)) return { label: "Snow", icon: "❄️", severity: 5 };
    if ([95, 96, 99].includes(c)) return { label: "Thunderstorms", icon: "⛈️", severity: 6 };
    return { label: "Clear", icon: "🌤️", severity: 0 };
  }

  function getMatchWeatherKey(match) {
    if (!match) return "";
    return [
      match.id || "",
      match.date || "",
      match.time || "",
      (match.location || "").trim().toLowerCase(),
      (match.address || "").trim().toLowerCase()
    ].join("|");
  }

  function getDaysUntilMatch(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const [yr, mo, dy] = dateStr.split("-").map(Number);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const target = new Date(yr, mo - 1, dy);
    return Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  }

  function inferFallbackCity(players) {
    const counts = new Map();
    (players || []).forEach((p) => {
      const cs = String(p.cityState || "").trim();
      if (!cs) return;
      const norm = cs.replace(/\s+/g, " ");
      counts.set(norm, (counts.get(norm) || 0) + 1);
    });
    let best = "";
    let bestCount = 0;
    counts.forEach((cnt, val) => {
      if (cnt > bestCount) {
        best = val;
        bestCount = cnt;
      }
    });
    return best;
  }

  function extractCityState(text) {
    const s = String(text || "").trim();
    if (!s) return null;
    // Match "City, ST" or "City, ST 12345"
    const m = s.match(/([A-Za-z][A-Za-z.\s-]{1,40}),\s*([A-Z]{2})(?:\s+\d{5})?\b/);
    if (m) {
      return { city: m[1].trim(), stateCode: m[2].toUpperCase(), stateName: US_STATES[m[2].toUpperCase()] || "" };
    }
    return null;
  }

  function getCachedGeo(queryKey) {
    const store = readStorageJson(GEO_CACHE_KEY);
    const entry = store[queryKey];
    if (entry && Date.now() - entry.ts < GEO_TTL_MS && typeof entry.lat === "number" && typeof entry.lon === "number") {
      return entry;
    }
    return null;
  }

  function saveCachedGeo(queryKey, geo) {
    const store = readStorageJson(GEO_CACHE_KEY);
    store[queryKey] = { ...geo, ts: Date.now() };
    writeStorageJson(GEO_CACHE_KEY, store);
  }

  async function geocodeWithNominatim(query) {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data) && data.length > 0) {
      const lat = parseFloat(data[0].lat);
      const lon = parseFloat(data[0].lon);
      if (!isNaN(lat) && !isNaN(lon)) {
        return { lat, lon, placeLabel: query };
      }
    }
    return null;
  }

  async function geocodeWithOpenMeteo(city, stateName) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=8&language=en&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data && data.results) ? data.results : [];
    if (!list.length) return null;

    let chosen = null;
    if (stateName) {
      chosen = list.find(
        (r) =>
          String(r.country_code || "").toUpperCase() === "US" &&
          String(r.admin1 || "").toLowerCase() === stateName.toLowerCase()
      );
    }
    if (!chosen) {
      chosen = list.find((r) => String(r.country_code || "").toUpperCase() === "US") || list[0];
    }
    if (!chosen) return null;
    return {
      lat: chosen.latitude,
      lon: chosen.longitude,
      placeLabel: chosen.admin1 ? `${chosen.name}, ${chosen.admin1}` : chosen.name
    };
  }

  async function resolveCoordinates(match, team, players) {
    const fallbackCity = inferFallbackCity(players);
    const addr = String((match && match.address) || "").trim();
    const loc = String((match && match.location) || "").trim();
    const homeFac = String((team && team.homeFacility) || "").trim();

    const candidates = [];
    const hasRegion = (s) => /,\s*[A-Z]{2}\b|\b\d{5}\b/.test(s);

    if (addr) {
      candidates.push(hasRegion(addr) || !fallbackCity ? addr : `${addr}, ${fallbackCity}`);
    }
    if (loc) {
      candidates.push(hasRegion(loc) || !fallbackCity ? loc : `${loc}, ${fallbackCity}`);
    }
    if (fallbackCity) {
      candidates.push(fallbackCity);
    }
    if (homeFac) {
      candidates.push(hasRegion(homeFac) || !fallbackCity ? homeFac : `${homeFac}, ${fallbackCity}`);
    }

    const uniqueCandidates = Array.from(new Set(candidates.map((c) => c.trim()).filter(Boolean)));
    if (!uniqueCandidates.length) return null;

    // 1. Check localStorage cache for any candidate first
    for (const q of uniqueCandidates) {
      const cached = getCachedGeo(q.toLowerCase());
      if (cached) return cached;
    }

    // 2. Try Open-Meteo city/state geocoding first if a clean city/state is available (fast & reliable)
    const cityCandidate =
      extractCityState(addr) ||
      extractCityState(loc) ||
      extractCityState(fallbackCity) ||
      extractCityState(homeFac);

    // Try Nominatim for exact club/street address first when available, then fall back to Open-Meteo city
    for (const q of uniqueCandidates.slice(0, 2)) {
      if (q === fallbackCity) continue;
      try {
        const hit = await geocodeWithNominatim(q);
        if (hit) {
          saveCachedGeo(q.toLowerCase(), hit);
          return hit;
        }
      } catch (_) {}
    }

    if (cityCandidate) {
      try {
        const hit = await geocodeWithOpenMeteo(cityCandidate.city, cityCandidate.stateName);
        if (hit) {
          const cacheKey = (uniqueCandidates[0] || `${cityCandidate.city}, ${cityCandidate.stateCode}`).toLowerCase();
          saveCachedGeo(cacheKey, hit);
          return hit;
        }
      } catch (_) {}
    }

    // Last resort: try Open-Meteo on first candidate token
    try {
      const hit = await geocodeWithOpenMeteo(uniqueCandidates[0], "");
      if (hit) {
        saveCachedGeo(uniqueCandidates[0].toLowerCase(), hit);
        return hit;
      }
    } catch (_) {}

    return null;
  }

  function getCachedMatchWeather(match) {
    const key = getMatchWeatherKey(match);
    if (!key) return null;

    const mem = memoryCache.get(key);
    if (mem && Date.now() - mem.fetchedAt < WEATHER_TTL_MS) {
      return mem;
    }

    const persisted = readStorageJson(WEATHER_CACHE_KEY);
    const entry = persisted[key];
    if (entry && Date.now() - entry.fetchedAt < WEATHER_TTL_MS) {
      memoryCache.set(key, entry);
      return entry;
    }
    return null;
  }

  function saveMatchWeather(key, result) {
    const stamped = { ...result, fetchedAt: Date.now() };
    memoryCache.set(key, stamped);
    if (result.status === "ok" || result.status === "too_far") {
      const persisted = readStorageJson(WEATHER_CACHE_KEY);
      // Keep cache bounded to most recent 20 entries
      const keys = Object.keys(persisted);
      if (keys.length > 20) {
        keys
          .sort((a, b) => (persisted[a].fetchedAt || 0) - (persisted[b].fetchedAt || 0))
          .slice(0, keys.length - 15)
          .forEach((k) => delete persisted[k]);
      }
      persisted[key] = stamped;
      writeStorageJson(WEATHER_CACHE_KEY, persisted);
    }
    return stamped;
  }

  async function fetchMatchWeather(match, team, players) {
    const key = getMatchWeatherKey(match);
    if (!key) return { status: "error", message: "No match selected" };

    const cached = getCachedMatchWeather(match);
    if (cached) return cached;

    if (inFlight.has(key)) return inFlight.get(key);

    const promise = (async () => {
      try {
        const diffDays = getDaysUntilMatch(match.date);
        if (diffDays === null) {
          return saveMatchWeather(key, { status: "error", message: "Match date TBD" });
        }
        if (diffDays < 0) {
          return saveMatchWeather(key, { status: "past", message: "Match already played" });
        }
        if (diffDays > 15) {
          return saveMatchWeather(key, {
            status: "too_far",
            message: "Forecast available within 15 days of match"
          });
        }

        const geo = await resolveCoordinates(match, team, players);
        if (!geo) {
          return saveMatchWeather(key, { status: "error", message: "Could not locate match facility" });
        }

        const url =
          `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(geo.lat)}` +
          `&longitude=${encodeURIComponent(geo.lon)}` +
          `&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m` +
          `&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto` +
          `&start_date=${encodeURIComponent(match.date)}&end_date=${encodeURIComponent(match.date)}`;

        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const hourly = data && data.hourly;
        if (!hourly || !Array.isArray(hourly.temperature_2m) || !hourly.temperature_2m.length) {
          throw new Error("Empty hourly forecast");
        }

        const M = global.CourtSideModels;
        const warmup24 = M && M.getWarmupTime24h ? M.getWarmupTime24h(match.time) : "";
        let startHour = 12;
        if (warmup24 && /^\d{2}:\d{2}$/.test(warmup24)) {
          startHour = parseInt(warmup24.split(":")[0], 10);
        } else if (match.time) {
          const tm = String(match.time).match(/^(\d{1,2}):/);
          if (tm) startHour = parseInt(tm[1], 10);
        }
        startHour = Math.max(0, Math.min(23, startHour));
        const endHour = Math.min(hourly.temperature_2m.length - 1, startHour + 2);

        let tempMin = Infinity;
        let tempMax = -Infinity;
        let maxRain = 0;
        let maxWind = 0;
        let worstCond = { label: "Clear", icon: "☀️", severity: -1 };

        for (let h = startHour; h <= endHour; h++) {
          const t = Number(hourly.temperature_2m[h]);
          if (!isNaN(t)) {
            if (t < tempMin) tempMin = t;
            if (t > tempMax) tempMax = t;
          }
          const rp = Number(hourly.precipitation_probability && hourly.precipitation_probability[h]);
          if (!isNaN(rp) && rp > maxRain) maxRain = rp;

          const ws = Number(hourly.wind_speed_10m && hourly.wind_speed_10m[h]);
          if (!isNaN(ws) && ws > maxWind) maxWind = ws;

          const wc = describeWmoCode(hourly.weather_code && hourly.weather_code[h]);
          if (wc.severity > worstCond.severity) worstCond = wc;
        }

        const tMinR = Math.round(tempMin === Infinity ? 70 : tempMin);
        const tMaxR = Math.round(tempMax === -Infinity ? tMinR : tempMax);
        const tempText = tMaxR - tMinR >= 3 ? `${tMinR}-${tMaxR}°F` : `${Math.round((tMinR + tMaxR) / 2)}°F`;
        const rainChance = Math.round(maxRain);
        const windMph = Math.round(maxWind);

        // Plain-text, emoji-free summary for SMS Match Day Reminder
        const summaryText = `${worstCond.label}, ${tempText}, ${rainChance}% chance of rain, ${windMph} mph wind`;

        return saveMatchWeather(key, {
          status: "ok",
          icon: worstCond.icon,
          condition: worstCond.label,
          tempText,
          rainChance,
          windMph,
          placeLabel: geo.placeLabel || "",
          summaryText
        });
      } catch (err) {
        console.warn("Weather fetch failed:", err && err.message ? err.message : err);
        return saveMatchWeather(key, { status: "error", message: "Weather unavailable" });
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, promise);
    return promise;
  }

  global.CourtSideWeather = {
    getMatchWeatherKey,
    getCachedMatchWeather,
    fetchMatchWeather
  };
})(window);

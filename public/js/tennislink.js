(function (global) {
  "use strict";

  /**
   * Parses raw HTML (such as TennisLink's "Send to Excel" .xls HTML table),
   * CSV, TSV, or pasted table text into a 2D array of trimmed cell strings.
   */
  function extractTableRows(rawText, options) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return [];
    const opts = options || {};

    // 1. HTML table detection (TennisLink "Send to Excel" exports HTML tables in .xls files)
    if (/<table[\s>]|<tr[\s>]/i.test(trimmed)) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(trimmed, "text/html");
      // Preserve line breaks inside cells (e.g. TennisLink "3<br>C<br>12/31/2026")
      doc.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
      // TennisLink uses 1px divider images between Captain and Co-Captain in schedule exports
      doc.querySelectorAll("td img, th img").forEach((img) => img.replaceWith(" | "));

      const tables = Array.from(doc.querySelectorAll("table"));
      let bestPreferredRows = [];
      let bestFallbackRows = [];

      tables.forEach((tbl) => {
        const rows = Array.from(tbl.querySelectorAll("tr"))
          .filter((tr) => tr.closest("table") === tbl)
          .map((tr) =>
            Array.from(tr.querySelectorAll("th, td"))
              .filter((cell) => cell.closest("tr") === tr)
              .map((cell) => cell.textContent.replace(/\s+/g, " ").trim())
          )
          .filter((r) => r.some((c) => c.length > 0));

        if (!rows.length) return;

        if (opts.preferredHeaderRegex) {
          const headerText = rows.slice(0, 3).map((r) => r.join(" ")).join(" ");
          const matchesPreferred = opts.preferredHeaderRegex.test(headerText);
          const matchesExcluded = opts.excludeHeaderRegex && opts.excludeHeaderRegex.test(headerText);
          if (matchesPreferred && !matchesExcluded && rows.length > bestPreferredRows.length) {
            bestPreferredRows = rows;
          }
        }

        if (rows.length > bestFallbackRows.length) {
          bestFallbackRows = rows;
        }
      });

      if (bestPreferredRows.length) return bestPreferredRows;
      if (bestFallbackRows.length) return bestFallbackRows;
    }

    // 2. Line-based TSV / CSV / multi-space separated text
    const lines = trimmed
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    if (!lines.length) return [];

    const hasTabs = lines.some((l) => l.includes("\t"));
    if (hasTabs) {
      return lines.map((l) => l.split("\t").map((c) => c.trim()));
    }

    const hasCommas = lines.filter((l) => l.includes(",")).length >= Math.ceil(lines.length * 0.5);
    if (hasCommas) {
      return lines.map(parseCsvLine);
    }

    // Fallback: split on 2+ spaces
    return lines.map((l) => l.split(/\s{2,}/).map((c) => c.trim()));
  }

  function parseCsvLine(line) {
    const result = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  }

  function normalizeDateToIso(str) {
    if (!str) return "";
    const s = String(str).trim();

    // YYYY-MM-DD or YYYY/MM/DD
    const iso = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
    }

    // MM/DD/YYYY or MM/DD/YY (TennisLink standard)
    const us = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (us) {
      let yr = parseInt(us[3], 10);
      if (yr < 100) yr += 2000;
      return `${yr}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
    }

    // "Sun Dec 20, 2026" or "Dec 20, 2026" (append local noon if no time present so UTC midnight never shifts date back 1 day)
    const safeDateStr = /\d{1,2}:\d{2}/.test(s) ? s : `${s} 12:00:00`;
    const parsed = Date.parse(safeDateStr);
    if (!isNaN(parsed)) {
      const d = new Date(parsed);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    return "";
  }

  function normalizeTimeTo24h(str) {
    if (!str) return "";
    const s = String(str).trim();
    const m = s.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (!m) return "";
    let h = parseInt(m[1], 10);
    const min = m[2];
    const meridiem = m[3] ? m[3].toLowerCase() : "";
    if (meridiem === "pm" && h < 12) h += 12;
    if (meridiem === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${min}`;
  }

  function flipLastFirst(rawName) {
    const clean = String(rawName || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    // Convert "Rivera, Alex" -> "Alex Rivera"
    if (clean.includes(",")) {
      const parts = clean.split(",").map((p) => p.trim()).filter(Boolean);
      if (parts.length === 2 && !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(parts[1])) {
        return `${parts[1]} ${parts[0]}`;
      }
    }
    return clean;
  }

  function parseNtrpToken(str, options) {
    const opts = options || {};
    const raw = String(str || "").trim();
    if (!raw) return null;

    // 1. Decimal NTRP rating like "3.5 C 12/31/2026", "4.0C", "3.0", "2.5 S"
    const dec = raw.match(/(?:^|[\s,(])([2-6]\.[05])(?:\s*([CSAMTBE])(?=$|[\s,)/]))?(?=$|[\s,)/])/i);
    if (dec) {
      return {
        ntrp: Number(dec[1]).toFixed(1),
        ratingType: (dec[2] || "C").toUpperCase()
      };
    }

    // 2. Whole-number NTRP rating with type letter (TennisLink exports e.g. "3<br>C<br>12/31/2026" or "4C")
    const intWithType = raw.match(/(?:^|[\s,(])([2-6])\s*([CSAMTBE])(?=$|[\s,)/])/i);
    if (intWithType) {
      return {
        ntrp: Number(intWithType[1]).toFixed(1),
        ratingType: intWithType[2].toUpperCase()
      };
    }

    // 3. Bare whole-number NTRP rating (only when reading an identified NTRP/Rating column)
    if (opts.allowBareInteger) {
      const bareInt = raw.match(/^([2-6])(?=$|[\s,)])/);
      if (bareInt) {
        return {
          ntrp: Number(bareInt[1]).toFixed(1),
          ratingType: "C"
        };
      }
    }

    return null;
  }

  function toTitleCase(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }

  /**
   * Matches only formatted phone strings with actual separators or parentheses
   * (e.g. "512-555-1234", "(512) 555-1234", "512.555.1234") — NEVER bare 8-12 digit
   * USTA membership numbers like "2019828422".
   */
  function isFormattedPhoneCell(str) {
    const s = String(str || "").trim();
    if (!s) return false;
    return /^(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]*|\d{3}[-.\s]+)\d{3}[-.\s]+\d{4}$/.test(s);
  }

  /**
   * Cleans a value read directly from an identified "Phone" column.
   * Rejects empty cells, non-phone tokens, or values that accidentally equal the row's USTA#.
   */
  function sanitizeExplicitPhoneCell(str, ustaDigits) {
    const raw = String(str || "").trim();
    if (!raw) return "";
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return "";
    if (ustaDigits && digits === ustaDigits) return "";
    return raw;
  }

  /**
   * Extracts Captain / Co-Captain metadata (name -> email/phone) from TennisLink HTML roster/summary exports.
   */
  function extractTennisLinkCaptains(rawText) {
    const map = {};
    if (!/<table[\s>]|<tr[\s>]/i.test(String(rawText || ""))) return map;
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(String(rawText), "text/html");
      const tables = Array.from(doc.querySelectorAll("table"));
      tables.forEach((tbl) => {
        const rows = Array.from(tbl.querySelectorAll("tr"))
          .filter((tr) => tr.closest("table") === tbl)
          .map((tr) =>
            Array.from(tr.querySelectorAll("th, td"))
              .filter((cell) => cell.closest("tr") === tr)
              .map((cell) => cell.textContent.replace(/\s+/g, " ").trim())
          )
          .filter((r) => r.some((c) => c.length > 0));
        if (rows.length < 2) return;
        const hdr = rows[0].join(" ").toLowerCase();
        if (hdr.includes("captain name")) {
          rows.slice(1).forEach((r) => {
            const name = flipLastFirst(r[0] || "").toLowerCase();
            if (!name) return;
            const phoneCell = r.find((c) => isFormattedPhoneCell(c)) || "";
            const emailCell = r.find((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) || "";
            map[name] = { isCaptain: true, phone: phoneCell, email: emailCell };
          });
        } else {
          // Also inspect TeamSummaryTable rows where headers are "Captain" / "Co-Captain"
          for (let i = 0; i < rows.length - 1; i++) {
            const lowered = rows[i].map((c) => c.toLowerCase());
            const nextRow = rows[i + 1];
            lowered.forEach((col, idx) => {
              if ((col === "captain" || col === "co-captain") && nextRow[idx]) {
                const cell = nextRow[idx];
                const emailMatch = cell.match(/[^\s@]+@[^\s@]+\.[^\s@]+/);
                const phoneMatch = cell.match(/(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]*|\d{3}[-.\s]+)\d{3}[-.\s]+\d{4}/);
                const cutIdx = Math.min(
                  phoneMatch ? phoneMatch.index : cell.length,
                  emailMatch ? emailMatch.index : cell.length
                );
                const capName = flipLastFirst(cell.slice(0, cutIdx).trim()).toLowerCase();
                if (capName && capName.length >= 3) {
                  const prev = map[capName] || {};
                  map[capName] = {
                    isCaptain: true,
                    phone: prev.phone || (phoneMatch ? phoneMatch[0].trim() : ""),
                    email: prev.email || (emailMatch ? emailMatch[0].trim() : "")
                  };
                }
              }
            });
          }
        }
      });
    } catch (_) {}
    return map;
  }

  /**
   * Extracts a "City, ST" fallback from TennisLink Facility / Facility Address tables
   * (e.g., "7401 STATE HIGHWAY 45 AUSTIN TX 78739" -> "Austin, TX").
   */
  function extractTennisLinkFacilityCityState(rawText) {
    if (!/<table[\s>]|<tr[\s>]/i.test(String(rawText || ""))) return "";
    const US_STATE_CODES = new Set([
      "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD",
      "MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC",
      "SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC"
    ]);
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(String(rawText), "text/html");
      const tables = Array.from(doc.querySelectorAll("table"));
      for (const tbl of tables) {
        const rows = Array.from(tbl.querySelectorAll("tr"))
          .filter((tr) => tr.closest("table") === tbl)
          .map((tr) =>
            Array.from(tr.querySelectorAll("th, td"))
              .filter((cell) => cell.closest("tr") === tr)
              .map((cell) => cell.textContent.replace(/\s+/g, " ").trim())
          )
          .filter((r) => r.some((c) => c.length > 0));
        for (let i = 0; i < rows.length - 1; i++) {
          const lowered = rows[i].map((c) => c.toLowerCase());
          const addrIdx = lowered.findIndex((c) => c.includes("facility address") || c === "facility");
          if (addrIdx >= 0 && rows[i + 1] && rows[i + 1][addrIdx]) {
            const addr = rows[i + 1][addrIdx];
            // Match "City, ST" or "... CITY ST 12345"
            const commaHit = addr.match(/([A-Za-z][A-Za-z.\s-]{1,32}),\s*([A-Za-z]{2})\b/);
            if (commaHit && US_STATE_CODES.has(commaHit[2].toUpperCase())) {
              return `${toTitleCase(commaHit[1].trim())}, ${commaHit[2].toUpperCase()}`;
            }
            const zipHit = addr.match(/(?:^|\b(?:RD|ST|AVE|BLVD|DR|LN|CT|PKWY|HWY|WAY|CIR|PL|TER|HIGHWAY|ROAD|STREET|AVENUE|DRIVE|LOOP)\s+|\d+\s+)([A-Za-z][A-Za-z\s.-]{1,26}?)\s+([A-Za-z]{2})\s+\d{5}\b/i);
            if (zipHit && US_STATE_CODES.has(zipHit[2].toUpperCase())) {
              const cityTokens = zipHit[1].trim().split(/\s+/).slice(-2).join(" ");
              return `${toTitleCase(cityTokens)}, ${zipHit[2].toUpperCase()}`;
            }
          }
        }
      }
    } catch (_) {}
    return "";
  }

  function parseCaptainPhoneCell(cellText) {
    const raw = String(cellText || "").trim();
    if (!raw) return { name: "", phone: "" };
    const primary = raw.split("|")[0].trim();
    const phoneMatch = primary.match(/(\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4})/);
    if (phoneMatch) {
      const phone = phoneMatch[1].trim();
      const name = primary.slice(0, phoneMatch.index).replace(/[-,:;]+$/, "").trim();
      return { name, phone };
    }
    return { name: primary, phone: "" };
  }

  /**
   * Parses TennisLink schedule paste, CSV/TSV, HTML .xls export, or bookmarklet JSON.
   */
  function parseTennisLinkSchedule(rawText, teamNameHint, seasonId) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return { matches: [], warnings: ["Paste schedule data or upload a TennisLink export file first."] };

    // Bookmarklet JSON support
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const json = JSON.parse(trimmed);
        const list = Array.isArray(json) ? json : (Array.isArray(json.matches) ? json.matches : []);
        if (list.length) {
          const matches = list.map((item) => ({
            id: global.CourtSideModels.uid("m"),
            seasonId,
            matchNumber: String(item.matchNumber || ""),
            date: normalizeDateToIso(item.date) || item.date || "",
            time: normalizeTimeTo24h(item.time) || item.time || "13:00",
            opponent: String(item.opponent || "TBD Opponent").trim(),
            homeAway: /away|visit/i.test(String(item.homeAway || "")) ? "Away" : "Home",
            location: String(item.location || "").trim(),
            address: String(item.address || "").trim(),
            opposingCaptainName: String(item.opposingCaptainName || "").trim(),
            opposingCaptainPhone: String(item.opposingCaptainPhone || "").trim(),
            status: item.teamScore ? "completed" : "scheduled",
            teamScore: String(item.teamScore || "").trim(),
            lineupPublished: Boolean(item.teamScore),
            notes: "",
            lineup: {}
          }));
          return { matches, warnings: [] };
        }
      } catch (_) {}
    }

    const rows = extractTableRows(trimmed, {
      preferredHeaderRegex: /\b(match\s*#|match\s*id|schedule\s*date|opponent|home\s*team|visiting\s*team|match\s*date)\b/i
    });
    if (!rows.length) {
      return { matches: [], warnings: ["Could not find any rows in the pasted data."] };
    }

    const warnings = [];
    let teamHintLower = String(teamNameHint || "").toLowerCase().trim();

    // Detect header row
    let headerIdx = -1;
    let colMap = {};
    for (let i = 0; i < Math.min(4, rows.length); i++) {
      const lowered = rows[i].map((c) => c.toLowerCase());
      const hasDate = lowered.some((c) => c.includes("date"));
      const hasTeam = lowered.some((c) => c.includes("opponent") || c.includes("home") || c.includes("visiting") || c.includes("away") || c.includes("team"));
      if (hasDate || hasTeam) {
        headerIdx = i;
        lowered.forEach((col, idx) => {
          if (col.includes("match") && (col.includes("#") || col.includes("id") || col.includes("num"))) colMap.matchNumber = idx;
          else if (col.includes("date")) colMap.date = idx;
          else if (col.includes("time")) colMap.time = idx;
          else if (col.includes("home team") || col === "home") colMap.homeTeam = idx;
          else if (col.includes("visiting") || col.includes("away team") || col === "away") colMap.awayTeam = idx;
          else if (col.includes("h/a") || col.includes("home/away") || col === "site") colMap.homeAway = idx;
          else if (col.includes("opponent") || col.includes("vs")) colMap.opponent = idx;
          else if (col.includes("facility") || col.includes("location") || col.includes("court") || col.includes("club")) colMap.location = idx;
          else if (col.includes("score") || col.includes("result")) colMap.score = idx;
          else if (col.includes("captain")) {
            if (colMap.homeTeam !== undefined && colMap.awayTeam === undefined && colMap.homeCaptain === undefined) {
              colMap.homeCaptain = idx;
            } else if (colMap.awayTeam !== undefined && colMap.awayCaptain === undefined) {
              colMap.awayCaptain = idx;
            } else if (colMap.captain === undefined) {
              colMap.captain = idx;
            }
          }
        });
        break;
      }
    }

    const dataRows = headerIdx >= 0 ? rows.slice(headerIdx + 1) : rows;

    // Auto-detect our own team name when both Home Team & Visiting Team columns exist
    if (colMap.homeTeam !== undefined && colMap.awayTeam !== undefined) {
      const validTeamRows = dataRows.filter((r) => r && (r[colMap.homeTeam] || r[colMap.awayTeam]));
      const hintMatchesAny =
        teamHintLower &&
        validTeamRows.some(
          (r) =>
            String(r[colMap.homeTeam] || "").toLowerCase().includes(teamHintLower) ||
            String(r[colMap.awayTeam] || "").toLowerCase().includes(teamHintLower)
        );
      if (!hintMatchesAny && validTeamRows.length >= 2) {
        const counts = {};
        validTeamRows.forEach((r) => {
          const h = String(r[colMap.homeTeam] || "").trim().toLowerCase();
          const a = String(r[colMap.awayTeam] || "").trim().toLowerCase();
          if (h) counts[h] = (counts[h] || 0) + 1;
          if (a && a !== h) counts[a] = (counts[a] || 0) + 1;
        });
        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        if (sorted.length && sorted[0][1] >= Math.ceil(validTeamRows.length * 0.5)) {
          teamHintLower = sorted[0][0];
        }
      }
    }

    const matches = [];

    dataRows.forEach((row) => {
      if (!row || row.every((c) => !c)) return;
      const joined = row.join(" ");
      // Skip non-data footer lines
      if (/^(total|printed|copyright|tennislink|page \d)/i.test(joined)) return;

      let date = colMap.date !== undefined ? normalizeDateToIso(row[colMap.date]) : "";
      let time = colMap.time !== undefined ? normalizeTimeTo24h(row[colMap.time]) : "";
      let matchNumber = colMap.matchNumber !== undefined ? (row[colMap.matchNumber] || "") : "";
      let opponent = colMap.opponent !== undefined ? (row[colMap.opponent] || "") : "";
      let homeAway = colMap.homeAway !== undefined ? (row[colMap.homeAway] || "") : "";
      let location = colMap.location !== undefined ? (row[colMap.location] || "") : "";
      let score = colMap.score !== undefined ? (row[colMap.score] || "") : "";
      let captainRaw = colMap.captain !== undefined ? (row[colMap.captain] || "") : "";

      // Handle TennisLink "Home Team" + "Visiting Team" columns (and matching opposing Captain/Phone column)
      if (!opponent && (colMap.homeTeam !== undefined || colMap.awayTeam !== undefined)) {
        const homeTeam = colMap.homeTeam !== undefined ? (row[colMap.homeTeam] || "") : "";
        const awayTeam = colMap.awayTeam !== undefined ? (row[colMap.awayTeam] || "") : "";
        const homeCap = colMap.homeCaptain !== undefined ? (row[colMap.homeCaptain] || "") : "";
        const awayCap = colMap.awayCaptain !== undefined ? (row[colMap.awayCaptain] || "") : "";

        if (teamHintLower && homeTeam.toLowerCase().includes(teamHintLower)) {
          homeAway = "Home";
          opponent = awayTeam;
          if (!captainRaw && awayCap) captainRaw = awayCap;
        } else if (teamHintLower && awayTeam.toLowerCase().includes(teamHintLower)) {
          homeAway = "Away";
          opponent = homeTeam;
          if (!captainRaw && homeCap) captainRaw = homeCap;
        } else if (homeTeam && awayTeam) {
          homeAway = homeAway || "Home";
          opponent = awayTeam;
          if (!captainRaw && awayCap) captainRaw = awayCap;
        } else {
          opponent = homeTeam || awayTeam;
          if (!captainRaw) captainRaw = awayCap || homeCap;
        }
      }

      const capParsed = parseCaptainPhoneCell(captainRaw);

      // Pattern-based fallback when no header was detected
      if (headerIdx === -1) {
        row.forEach((cell) => {
          if (!date && normalizeDateToIso(cell)) {
            date = normalizeDateToIso(cell);
            if (!time && normalizeTimeTo24h(cell)) time = normalizeTimeTo24h(cell);
          } else if (!time && normalizeTimeTo24h(cell)) {
            time = normalizeTimeTo24h(cell);
          } else if (!matchNumber && /^\d{6,10}$/.test(cell)) {
            matchNumber = cell;
          } else if (!homeAway && /^(home|away|h|a|vs\.?|@)$/i.test(cell)) {
            homeAway = /^(away|a|@)$/i.test(cell) ? "Away" : "Home";
          } else if (!opponent && cell.length >= 3 && !/^\d+$/.test(cell)) {
            opponent = cell;
          } else if (!location && cell.length >= 3 && cell !== opponent) {
            location = cell;
          }
        });
      }

      // Also check if date cell contained time (e.g. "12/20/2026 2:00 PM")
      if (!time && colMap.date !== undefined) {
        time = normalizeTimeTo24h(row[colMap.date]);
      }

      if (!date && !opponent) return;

      const normalizedHA = /^(away|a|visiting|@)/i.test(String(homeAway).trim()) ? "Away" : "Home";

      matches.push({
        id: global.CourtSideModels.uid("m"),
        seasonId,
        matchNumber: matchNumber.replace(/[^\w-]/g, ""),
        date: date || "",
        time: time || "13:00",
        opponent: opponent.replace(/^(vs\.?|@)\s*/i, "").trim() || "TBD Opponent",
        homeAway: normalizedHA,
        location: location.trim(),
        address: "",
        opposingCaptainName: capParsed.name,
        opposingCaptainPhone: capParsed.phone,
        status: score && /[wl0-5]/i.test(score) ? "completed" : "scheduled",
        teamScore: score.trim(),
        lineupPublished: Boolean(score && /[wl0-5]/i.test(score)),
        notes: "",
        lineup: {}
      });
    });

    if (!matches.length) {
      warnings.push("No match rows could be recognized. Make sure each line includes a date (e.g. 12/20/2026) and opponent.");
    }

    return { matches, warnings };
  }

  /**
   * Parses TennisLink Player Roster paste, CSV/TSV, HTML .xls export, or bookmarklet JSON.
   */
  function parseTennisLinkRoster(rawText) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return { players: [], warnings: ["Paste roster data or upload a TennisLink roster export first."] };

    // Bookmarklet JSON support
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const json = JSON.parse(trimmed);
        const list = Array.isArray(json) ? json : (Array.isArray(json.players) ? json.players : []);
        if (list.length) {
          const players = list.map((item) => {
            const parsed = parseNtrpToken(`${item.ntrp || ""} ${item.ratingType || ""}`, { allowBareInteger: true }) || { ntrp: "4.0", ratingType: "C" };
            return {
              id: global.CourtSideModels.uid("p"),
              name: flipLastFirst(item.name || ""),
              ntrp: parsed.ntrp,
              ratingType: parsed.ratingType,
              preferredCourt: item.preferredCourt || "Both",
              isCaptain: Boolean(item.isCaptain),
              active: true,
              cityState: String(item.cityState || "").trim(),
              phone: String(item.phone || "").trim(),
              email: String(item.email || "").trim(),
              notes: String(item.notes || "").trim()
            };
          }).filter((p) => p.name);
          return { players, warnings: [] };
        }
      } catch (_) {}
    }

    const rows = extractTableRows(trimmed, {
      preferredHeaderRegex: /\b(player|ntrp|rating|usta#)\b/i,
      excludeHeaderRegex: /\bcaptain name\b/i
    });
    if (!rows.length) {
      return { players: [], warnings: ["Could not find any player rows in the pasted data."] };
    }
    const captainMap = extractTennisLinkCaptains(trimmed);
    const defaultCityState = extractTennisLinkFacilityCityState(trimmed);

    let headerIdx = -1;
    let colMap = {};
    let multiNameCols = [];
    for (let i = 0; i < Math.min(4, rows.length); i++) {
      const lowered = rows[i].map((c) => c.toLowerCase());
      if (lowered.some((c) => c.includes("player") || c.includes("name") || c.includes("ntrp") || c.includes("rating"))) {
        headerIdx = i;
        const nameIndices = [];
        lowered.forEach((col, idx) => {
          if (col.includes("usta") || col === "id" || col === "member #" || col.includes("member id")) {
            if (colMap.ustaId === undefined) colMap.ustaId = idx;
          } else if (col.includes("expir")) {
            if (colMap.expiry === undefined) colMap.expiry = idx;
          } else if (col.includes("name") || col === "player") {
            nameIndices.push(idx);
            if (colMap.name === undefined) colMap.name = idx;
          } else if (col.includes("ntrp") || col.includes("rating") || col.includes("level")) {
            if (colMap.rating === undefined) colMap.rating = idx;
          } else if (col.includes("city") || col.includes("state") || col.includes("location")) {
            if (colMap.city === undefined) colMap.city = idx;
          } else if (col.includes("phone") || col.includes("cell") || col.includes("mobile")) {
            if (colMap.phone === undefined) colMap.phone = idx;
          } else if (col.includes("email")) {
            if (colMap.email === undefined) colMap.email = idx;
          } else if (col.includes("court") || col.includes("pref")) {
            if (colMap.pref === undefined) colMap.pref = idx;
          }
        });
        if (nameIndices.length > 1) {
          multiNameCols = nameIndices;
        }
        break;
      }
    }

    const dataRows = headerIdx >= 0 ? rows.slice(headerIdx + 1) : rows;
    const playersByKey = new Map();
    const warnings = [];

    const pushParsedPlayer = (rawName, rating, cityState, phone, email, preferredCourt, ustaNumber) => {
      const cleanName = flipLastFirst(rawName).replace(/\s*\(C\)\s*$/i, "").trim();
      if (!cleanName || cleanName.length < 2) return;
      if (/^(player name|player|name|ntrp|total|none)$/i.test(cleanName)) return;
      const key = cleanName.toLowerCase();
      const capMeta = captainMap[key];
      const isCaptain = /\(C\)|\bCaptain\b/i.test(rawName) || Boolean(capMeta && capMeta.isCaptain);
      const cleanUsta = String(ustaNumber || "").replace(/\D/g, "");
      const rawPhone = sanitizeExplicitPhoneCell(phone, cleanUsta);
      const capPhone = capMeta && capMeta.phone ? sanitizeExplicitPhoneCell(capMeta.phone, cleanUsta) : "";
      const finalPhone = rawPhone || capPhone || "";
      const finalEmail = String(email || "").trim() || (capMeta && capMeta.email) || "";
      const finalCity = String(cityState || "").trim() || defaultCityState;

      const existing = playersByKey.get(key);
      if (existing) {
        if (!existing.phone && finalPhone) existing.phone = finalPhone;
        if (!existing.email && finalEmail) existing.email = finalEmail;
        if (!existing.cityState && finalCity) existing.cityState = finalCity;
        if (!existing.ustaNumber && cleanUsta) existing.ustaNumber = cleanUsta;
        if (isCaptain) existing.isCaptain = true;
        return;
      }

      const playerObj = {
        id: global.CourtSideModels.uid("p"),
        name: cleanName,
        ntrp: rating ? rating.ntrp : "4.0",
        ratingType: rating ? rating.ratingType : "C",
        preferredCourt: /^(singles|doubles|both)$/i.test(preferredCourt)
          ? preferredCourt[0].toUpperCase() + preferredCourt.slice(1).toLowerCase()
          : "Both",
        isCaptain,
        active: true,
        cityState: finalCity,
        phone: finalPhone,
        email: finalEmail,
        notes: ""
      };
      if (cleanUsta) playerObj.ustaNumber = cleanUsta;
      playersByKey.set(key, playerObj);
    };

    dataRows.forEach((row) => {
      if (!row || row.every((c) => !c)) return;
      const joined = row.join(" ");
      if (/^(total|player roster|captain|co-captain|copyright|page \d)/i.test(joined) && row.length <= 2) return;

      // Handle TennisLink Team Summary multi-column roster grid ("Player Name | NTRP | Player Name | NTRP | Player Name | NTRP")
      if (multiNameCols.length > 1) {
        multiNameCols.forEach((startIdx, gIdx) => {
          const endIdx = gIdx + 1 < multiNameCols.length ? multiNameCols[gIdx + 1] : row.length;
          const group = row.slice(startIdx, endIdx);
          const gName = group[0] || "";
          if (!gName || !/[a-zA-Z]{2,}/.test(gName)) return;
          let gRating = null;
          for (let j = 1; j < group.length; j++) {
            const parsed = parseNtrpToken(group[j], { allowBareInteger: true });
            if (parsed) {
              gRating = parsed;
              break;
            }
          }
          pushParsedPlayer(gName, gRating, "", "", "", "");
        });
        return;
      }

      const ustaNumber = colMap.ustaId !== undefined ? String(row[colMap.ustaId] || "").replace(/\D/g, "") : "";
      let name = colMap.name !== undefined ? row[colMap.name] : "";
      let rating = colMap.rating !== undefined ? parseNtrpToken(row[colMap.rating], { allowBareInteger: true }) : null;
      let cityState = colMap.city !== undefined ? (row[colMap.city] || "") : "";
      let phone = colMap.phone !== undefined ? sanitizeExplicitPhoneCell(row[colMap.phone], ustaNumber) : "";
      let email = colMap.email !== undefined ? (row[colMap.email] || "") : "";
      let preferredCourt = colMap.pref !== undefined ? (row[colMap.pref] || "") : "";

      // Pattern fallback ONLY for columns not explicitly mapped in the header,
      // and NEVER pull phone numbers from USTA# or other unformatted numeric columns.
      row.forEach((cell, idx) => {
        if (idx === colMap.ustaId || idx === colMap.expiry) return;
        if (colMap.rating === undefined && !rating && parseNtrpToken(cell)) {
          rating = parseNtrpToken(cell);
        } else if (colMap.email === undefined && !email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cell)) {
          email = cell;
        } else if (colMap.phone === undefined && !phone && isFormattedPhoneCell(cell)) {
          phone = cell;
        } else if (colMap.name === undefined && !name && /[a-zA-Z]{2,}/.test(cell) && !parseNtrpToken(cell) && !/^\d+-\d+$/.test(cell)) {
          name = cell;
        } else if (colMap.city === undefined && !cityState && /^[A-Za-z\s.-]+,\s*[A-Z]{2}$/.test(cell)) {
          cityState = cell;
        }
      });

      pushParsedPlayer(name, rating, cityState, phone, email, preferredCourt, ustaNumber);
    });

    const players = Array.from(playersByKey.values());

    if (!players.length) {
      warnings.push("No player rows detected. Paste lines with player names (and optional NTRP ratings like 4.0C).");
    }

    return { players, warnings };
  }

  /**
   * Returns a safe client-side bookmarklet snippet captains can run on their own
   * logged-in TennisLink Team Summary / Match Schedule / Roster tab to copy JSON.
   */
  function getBookmarkletCode() {
    const fn = `(function(){try{var out={matches:[],players:[]};var tables=document.querySelectorAll('table');tables.forEach(function(t){var rows=Array.from(t.querySelectorAll('tr')).map(function(tr){return Array.from(tr.querySelectorAll('th,td')).map(function(c){return c.innerText.replace(/\\s+/g,' ').trim();});}).filter(function(r){return r.length>=2;});if(!rows.length)return;var hdr=rows[0].join(' ').toLowerCase();if(hdr.indexOf('date')>-1&&(hdr.indexOf('team')>-1||hdr.indexOf('opponent')>-1||hdr.indexOf('facility')>-1)){rows.slice(1).forEach(function(r){if(r.join(' ').match(/\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}/)){out.matches.push({date:r[0]||'',time:r[1]||'',opponent:r[2]||r[3]||'',location:r[r.length-1]||''});}});}if(hdr.indexOf('player')>-1||hdr.indexOf('ntrp')>-1||hdr.indexOf('rating')>-1){rows.slice(1).forEach(function(r){var txt=r.join(' ');var m=txt.match(/(?:^|\\s)([2-6]\\.[05])\\s*([CSAMTBE])?(?=\\s|$)/i)||txt.match(/(?:^|\\s)([2-6])\\s*([CSAMTBE])(?=\\s|$)/i);if(r[0]&&r[0].length>2&&!/player|name/i.test(r[0])){out.players.push({name:r[0],ntrp:m?Number(m[1]).toFixed(1):'4.0',ratingType:m&&m[2]?m[2].toUpperCase():'C',cityState:r[1]||''});}});}});var json=JSON.stringify(out,null,2);navigator.clipboard.writeText(json).then(function(){alert('Copied '+out.matches.length+' matches and '+out.players.length+' players! Paste into CourtSide USTA -> Sync.');}).catch(function(){prompt('Copy this JSON and paste into CourtSide USTA:',json);});}catch(e){alert('TennisLink copy helper error: '+e.message);}})();`;
    return `javascript:${fn}`;
  }

  const SAMPLE_SCHEDULE_PASTE = `Date\tTime\tMatch #\tHome/Away\tOpponent\tFacility
02/07/2027\t1:00 PM\t1004901\tHome\tRound Rock Lobsters\tSouth Austin Tennis Center
02/14/2027\t10:00 AM\t1004912\tAway\tDripping Springs Spin\tPolo Tennis Club
02/21/2027\t2:30 PM\t1004925\tHome\tOak Hill Volleys\tSouth Austin Tennis Center`;

  const SAMPLE_ROSTER_PASTE = `Player Name\tCity, State\tNTRP Rating\tPhone
Gomez, Sofia\tAustin, TX\t4.0C\t(555) 010-2490
Kim, Daniel\tAustin, TX\t4.0S\t(555) 010-2491
O'Connor, Liam\tAustin, TX\t3.5C\t(555) 010-2492`;

  global.CourtSideTennisLink = {
    extractTableRows,
    parseTennisLinkSchedule,
    parseTennisLinkRoster,
    getBookmarkletCode,
    SAMPLE_SCHEDULE_PASTE,
    SAMPLE_ROSTER_PASTE
  };
})(window);

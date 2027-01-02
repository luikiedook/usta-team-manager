(function (global) {
  "use strict";

  const DEFAULT_USTA_URL =
    "https://tennislink.usta.com/Leagues/Main/HomePage.aspx";

  function generateTeamSlug(teamName) {
    const base = String(teamName || "usta-team")
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 26) || "usta-team";
    const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
    let suffix = "";
    if (global.crypto && global.crypto.getRandomValues) {
      const bytes = new Uint8Array(4);
      global.crypto.getRandomValues(bytes);
      for (let i = 0; i < 4; i++) suffix += alphabet[bytes[i] % alphabet.length];
    } else {
      for (let i = 0; i < 4; i++) suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return `${base}-${suffix}`;
  }

  const SEASON_PRESETS = {
    winter: { label: "Winter (1 Singles / 4 Doubles)", singlesCount: 1, doublesCount: 4 },
    spring: { label: "Spring (2 Singles / 3 Doubles)", singlesCount: 2, doublesCount: 3 },
    summer: { label: "Summer (2 Singles / 3 Doubles)", singlesCount: 2, doublesCount: 3 },
    fall:   { label: "Fall (2 Singles / 3 Doubles)",   singlesCount: 2, doublesCount: 3 },
    custom: { label: "Custom Format",                  singlesCount: 2, doublesCount: 3 }
  };

  function uid(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    const ts = Date.now().toString(36).slice(-4);
    return `${prefix}_${ts}${rand}`;
  }

  /**
   * Returns ordered court definitions for a match/season.
   * Example Winter (1S/4D): [1S, 1D, 2D, 3D, 4D] -> 9 player spots
   * Example Spring (2S/3D): [1S, 2S, 1D, 2D, 3D] -> 8 player spots
   */
  function getCourtSlots(singlesCount, doublesCount) {
    const sCount = Math.max(0, Math.min(6, Number(singlesCount) || 0));
    const dCount = Math.max(0, Math.min(6, Number(doublesCount) || 0));
    const slots = [];
    for (let i = 1; i <= sCount; i++) {
      slots.push({
        key: `${i}S`,
        label: `Singles ${i}`,
        shortLabel: `${i}S`,
        type: "singles",
        size: 1
      });
    }
    for (let i = 1; i <= dCount; i++) {
      slots.push({
        key: `${i}D`,
        label: `Doubles ${i}`,
        shortLabel: `${i}D`,
        type: "doubles",
        size: 2
      });
    }
    return slots;
  }

  function getMatchFormat(match, season) {
    if (match && match.formatOverride && typeof match.formatOverride.singlesCount === "number") {
      return {
        singlesCount: match.formatOverride.singlesCount,
        doublesCount: match.formatOverride.doublesCount
      };
    }
    if (season) {
      return {
        singlesCount: season.singlesCount != null ? Number(season.singlesCount) : 2,
        doublesCount: season.doublesCount != null ? Number(season.doublesCount) : 3
      };
    }
    return { singlesCount: 2, doublesCount: 3 };
  }

  function getTotalSpots(singlesCount, doublesCount) {
    return (Number(singlesCount) || 0) + (Number(doublesCount) || 0) * 2;
  }

  function getLocalTodayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function isMatchDatePast(match) {
    if (!match || !match.date || !/^\d{4}-\d{2}-\d{2}$/.test(match.date)) return false;
    return match.date < getLocalTodayIso();
  }

  function isMatchPast(match) {
    if (!match) return false;
    if (match.status === "completed") return true;
    if (match.status === "rained_out") return false;
    return isMatchDatePast(match);
  }

  function formatMatchDate(dateStr) {
    if (!dateStr) return "TBD";
    const parts = dateStr.split("-").map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric"
    });
  }

  function formatMatchDateFull(dateStr) {
    if (!dateStr) return "Date TBD";
    const parts = dateStr.split("-").map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric"
    });
  }

  function formatTime12h(timeStr) {
    if (!timeStr) return "TBD";
    if (/am|pm/i.test(timeStr)) return timeStr.trim();
    const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return timeStr;
    let h = parseInt(match[1], 10);
    const m = match[2];
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  }

  function getWarmupTime24h(timeStr, minutesBefore) {
    if (!timeStr) return "";
    const offset = typeof minutesBefore === "number" ? minutesBefore : 30;
    const s = String(timeStr).trim();
    const m = s.match(/^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
    if (!m) return "";
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const meridiem = m[3] ? m[3].toLowerCase() : "";
    if (meridiem === "pm" && h < 12) h += 12;
    if (meridiem === "am" && h === 12) h = 0;
    const total = ((h * 60 + min - offset) % 1440 + 1440) % 1440;
    const wh = Math.floor(total / 60);
    const wm = total % 60;
    return `${String(wh).padStart(2, "0")}:${String(wm).padStart(2, "0")}`;
  }

  function formatWarmupTime12h(timeStr, minutesBefore) {
    const w24 = getWarmupTime24h(timeStr, minutesBefore);
    return w24 ? formatTime12h(w24) : formatTime12h(timeStr);
  }

  function formatCourtLabel(slotKey) {
    const m = String(slotKey || "").match(/^(\d+)([SD])$/i);
    if (!m) return String(slotKey || "");
    return m[2].toUpperCase() === "S" ? `Singles ${m[1]}` : `Doubles ${m[1]}`;
  }

  function buildMapsUrl(location, address) {
    const q = [location, address].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
    if (!q) return "";
    const ua = (global.navigator && global.navigator.userAgent) || "";
    if (/iPhone|iPad|iPod|Macintosh/i.test(ua)) {
      return `https://maps.apple.com/?q=${encodeURIComponent(q)}`;
    }
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  }

  function escapeIcsText(str) {
    return String(str || "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  }

  function buildIcsContent(matches, teamName) {
    const list = (matches || []).filter((m) => m && m.date && /^\d{4}-\d{2}-\d{2}$/.test(m.date));
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//CourtSide USTA//League Team Manager//EN",
      "CALSCALE:GREGORIAN",
      `X-WR-CALNAME:${escapeIcsText(teamName || "USTA Tennis")}`
    ];

    list.forEach((m) => {
      const [yr, mo, dy] = m.date.split("-").map(Number);
      const start24 = getWarmupTime24h(m.time) || "09:00";
      const [sh, sm] = start24.split(":").map((n) => parseInt(n, 10) || 0);
      const startDt = new Date(yr, mo - 1, dy, sh, sm, 0);
      const endDt = new Date(startDt.getTime() + 150 * 60 * 1000); // 2.5 hrs (warm-up + match)
      const fmtLocal = (d) =>
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}00`;

      const loc = [m.location, m.address].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
      const descParts = [
        `Warm-up: ${formatWarmupTime12h(m.time)} | Match: ${formatTime12h(m.time)}`,
        `${m.homeAway || "Home"} vs ${m.opponent || "Opponent"}`
      ];
      if (m.notes) descParts.push(`Notes: ${m.notes}`);

      lines.push("BEGIN:VEVENT");
      lines.push(`UID:${escapeIcsText(m.id || uid("ev"))}@courtside-usta`);
      lines.push(`DTSTAMP:${stamp}`);
      lines.push(`DTSTART:${fmtLocal(startDt)}`);
      lines.push(`DTEND:${fmtLocal(endDt)}`);
      lines.push(`SUMMARY:${escapeIcsText(`USTA Tennis vs ${m.opponent || "TBD"} (${m.homeAway || "Home"})`)}`);
      if (loc) lines.push(`LOCATION:${escapeIcsText(loc)}`);
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n"))}`);
      lines.push("END:VEVENT");
    });

    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  function downloadIcsFile(matches, teamName, filename) {
    const ics = buildIcsContent(matches, teamName);
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename || "usta-tennis-schedule.ics";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function normalizePhone(phone) {
    if (!phone) return "";
    return String(phone).replace(/[^\d+]/g, "");
  }

  function formatPhoneDisplay(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    if (digits.length === 10) {
      return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    }
    if (digits.length === 11 && digits.startsWith("1")) {
      return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
    }
    return phone || "";
  }

  const DEFAULT_LINE_MARKER = "__DEFAULT__";

  const CAPTAIN_CHECKLIST_KEYS = ["oppConfirmed", "lineupSent", "lineupsExchanged", "scoresPosted"];

  function normalizeCaptainChecklist(cl) {
    const src = cl && typeof cl === "object" ? cl : {};
    return {
      oppConfirmed: Boolean(src.oppConfirmed),
      lineupSent: Boolean(src.lineupSent),
      lineupsExchanged: Boolean(src.lineupsExchanged),
      scoresPosted: Boolean(src.scoresPosted)
    };
  }

  function hasAnyLineupAssignment(match) {
    if (!match || !match.lineup || typeof match.lineup !== "object") return false;
    for (const arr of Object.values(match.lineup)) {
      if (!Array.isArray(arr)) continue;
      if (arr.some((id) => Boolean(id))) return true;
    }
    return false;
  }

  function isLineupPublished(match) {
    if (!match) return false;
    if (match.status === "completed") return true;
    if (!hasAnyLineupAssignment(match)) return false;
    return match.lineupPublished === true;
  }

  function isLineupVisible(match, isCaptainUnlocked) {
    if (isCaptainUnlocked) return true;
    if (!match) return false;
    return isLineupPublished(match);
  }

  function getLineupAvailabilityConflicts(match, players, availabilityMap) {
    const result = { unavailable: [], maybe: [], inactive: [], total: 0, byPlayerId: {} };
    if (!match || !match.lineup) return result;
    const byId = Object.fromEntries((players || []).map((p) => [p.id, p]));
    const avail = availabilityMap || {};

    Object.entries(match.lineup).forEach(([slotKey, arr]) => {
      if (!Array.isArray(arr) || arr.includes(DEFAULT_LINE_MARKER)) return;
      arr.forEach((pid) => {
        if (!pid || pid === DEFAULT_LINE_MARKER || result.byPlayerId[pid]) return;
        const player = byId[pid];
        if (!player) return;
        if (player.active === false) {
          const item = { playerId: pid, name: player.name, slotKey, type: "inactive", label: "Inactive" };
          result.inactive.push(item);
          result.byPlayerId[pid] = item;
          return;
        }
        const av = avail[`${match.id}_${pid}`];
        const st = av ? av.status : "pending";
        if (st === "unavailable") {
          const item = { playerId: pid, name: player.name, slotKey, type: "unavailable", label: "Marked No" };
          result.unavailable.push(item);
          result.byPlayerId[pid] = item;
        } else if (st === "maybe") {
          const item = { playerId: pid, name: player.name, slotKey, type: "maybe", label: "Marked Maybe" };
          result.maybe.push(item);
          result.byPlayerId[pid] = item;
        }
      });
    });

    result.total = result.unavailable.length + result.maybe.length + result.inactive.length;
    return result;
  }

  function isCourtDefaulted(match, slotKey) {
    const arr = match && match.lineup && match.lineup[slotKey];
    return Array.isArray(arr) && arr.includes(DEFAULT_LINE_MARKER);
  }

  function getAssignedPlayerIds(match) {
    const ids = new Set();
    if (!match || !match.lineup) return ids;
    Object.values(match.lineup).forEach((arr) => {
      if (Array.isArray(arr)) {
        arr.forEach((pid) => {
          if (pid && pid !== DEFAULT_LINE_MARKER) ids.add(pid);
        });
      }
    });
    return ids;
  }

  function getPlayerSeasonStats(playerId, matches, availabilityMap, season) {
    let assigned = 0;
    let available = 0;
    let maybe = 0;
    let unavailable = 0;
    let regularPlayed = 0;
    let defaultWinsPlayed = 0;

    (matches || []).forEach((m) => {
      const assignedSet = getAssignedPlayerIds(m);
      if (assignedSet.has(playerId)) {
        assigned += 1;
        // Count played matches for USTA 2-match playoff eligibility (max 1 default win counts)
        let playerSlotKey = "";
        if (m.lineup) {
          for (const [k, arr] of Object.entries(m.lineup)) {
            if (Array.isArray(arr) && arr.includes(playerId)) {
              playerSlotKey = k;
              break;
            }
          }
        }
        if (playerSlotKey && !isCourtDefaulted(m, playerSlotKey)) {
          const ev = evaluateMatchScore(m, season);
          const cEv = ev.perCourt[playerSlotKey];
          const cRaw = m.courtScores && m.courtScores[playerSlotKey];
          const rawOutcome = cRaw ? cRaw.outcome : "";
          const hasCourtResult = Boolean(cEv && cEv.hasScore);
          const isMatchFinished = m.status === "completed" || hasCourtResult;
          if (isMatchFinished) {
            if (rawOutcome === "default_win") {
              defaultWinsPlayed += 1;
            } else if (rawOutcome !== "default_loss" && rawOutcome !== "double_default") {
              regularPlayed += 1;
            }
          }
        }
      }
      const key = `${m.id}_${playerId}`;
      const avail = availabilityMap[key];
      const status = avail ? avail.status : "pending";
      if (status === "available") available += 1;
      else if (status === "maybe") maybe += 1;
      else if (status === "unavailable") unavailable += 1;
    });

    const played = regularPlayed + defaultWinsPlayed;
    const playoffMatches = regularPlayed + Math.min(1, defaultWinsPlayed);

    return {
      assigned,
      available,
      maybe,
      unavailable,
      totalMatches: (matches || []).length,
      played,
      playoffMatches,
      playoffEligible: playoffMatches >= 2
    };
  }

  function parseScoreInt(val) {
    if (val === "" || val === null || val === undefined) return null;
    const s = String(val).trim();
    if (!/^\d{1,2}$/.test(s)) return null;
    return parseInt(s, 10);
  }

  /**
   * Evaluates a single court's score object (Set 1, Set 2, Set 3 / 10-pt Match TB, or Default/Retire).
   */
  function evaluateCourtScore(entry) {
    const e = entry || {};
    const mode = e.outcome || "auto";
    const pairs = [
      [parseScoreInt(e.s1Us), parseScoreInt(e.s1Them)],
      [parseScoreInt(e.s2Us), parseScoreInt(e.s2Them)],
      [parseScoreInt(e.s3Us), parseScoreInt(e.s3Them)]
    ];

    let setsUs = 0;
    let setsThem = 0;
    let gamesUs = 0;
    let gamesThem = 0;
    const scoreParts = [];

    pairs.forEach(([u, t], idx) => {
      if (u === null || t === null) return;
      scoreParts.push(`${u}-${t}`);
      const isThirdSetTb = idx === 2 && ((u >= 8 || t >= 8) || (u + t === 1));
      if (u > t) setsUs += 1;
      else if (t > u) setsThem += 1;

      if (isThirdSetTb) {
        if (u > t) gamesUs += 1;
        else if (t > u) gamesThem += 1;
      } else {
        gamesUs += u;
        gamesThem += t;
      }
    });

    if (mode === "default_win") {
      return {
        outcome: "win",
        outcomeLabel: "W (Def)",
        setsUs: 2,
        setsThem: 0,
        gamesUs: 12,
        gamesThem: 0,
        scoreText: "Default Win",
        hasScore: true
      };
    }
    if (mode === "default_loss") {
      return {
        outcome: "loss",
        outcomeLabel: "L (Def)",
        setsUs: 0,
        setsThem: 2,
        gamesUs: 0,
        gamesThem: 12,
        scoreText: "Default Loss",
        hasScore: true
      };
    }
    if (mode === "double_default") {
      return {
        outcome: "double_default",
        outcomeLabel: "2x Def",
        setsUs: 0,
        setsThem: 0,
        gamesUs: 0,
        gamesThem: 0,
        scoreText: "Double Default",
        hasScore: true
      };
    }

    let outcome = "";
    let outcomeLabel = "";
    const baseScore = scoreParts.join(", ");

    if (mode === "retired_win") {
      outcome = "win";
      outcomeLabel = "W (Ret)";
      return {
        outcome,
        outcomeLabel,
        setsUs: Math.max(setsUs, 2),
        setsThem,
        gamesUs,
        gamesThem,
        scoreText: baseScore ? `${baseScore} (ret.)` : "Win (Retired)",
        hasScore: true
      };
    }
    if (mode === "retired_loss") {
      outcome = "loss";
      outcomeLabel = "L (Ret)";
      return {
        outcome,
        outcomeLabel,
        setsUs,
        setsThem: Math.max(setsThem, 2),
        gamesUs,
        gamesThem,
        scoreText: baseScore ? `${baseScore} (ret.)` : "Loss (Retired)",
        hasScore: true
      };
    }
    if (mode === "win") {
      outcome = "win";
      outcomeLabel = "W";
    } else if (mode === "loss") {
      outcome = "loss";
      outcomeLabel = "L";
    } else if (scoreParts.length > 0) {
      if (setsUs > setsThem) {
        outcome = "win";
        outcomeLabel = "W";
      } else if (setsThem > setsUs) {
        outcome = "loss";
        outcomeLabel = "L";
      } else if (gamesUs > gamesThem) {
        outcome = "win";
        outcomeLabel = "W";
      } else if (gamesThem > gamesUs) {
        outcome = "loss";
        outcomeLabel = "L";
      }
    }

    return {
      outcome,
      outcomeLabel,
      setsUs,
      setsThem,
      gamesUs,
      gamesThem,
      scoreText: baseScore || (outcome === "win" ? "Win" : outcome === "loss" ? "Loss" : ""),
      hasScore: scoreParts.length > 0 || Boolean(outcome)
    };
  }

  /**
   * Computes court-level & team-level summary for a match.
   */
  function evaluateMatchScore(match, season) {
    const fmt = getMatchFormat(match, season);
    const slots = getCourtSlots(fmt.singlesCount, fmt.doublesCount);
    const courtScores = (match && match.courtScores) || {};

    let courtsWon = 0;
    let courtsLost = 0;
    let courtsRecorded = 0;
    let setsWon = 0;
    let setsLost = 0;
    let gamesWon = 0;
    let gamesLost = 0;
    const perCourt = {};

    slots.forEach((slot) => {
      const ev = evaluateCourtScore(courtScores[slot.key]);
      perCourt[slot.key] = ev;
      if (ev.hasScore) {
        courtsRecorded += 1;
        if (ev.outcome === "win") courtsWon += 1;
        else if (ev.outcome === "loss") courtsLost += 1;
        setsWon += ev.setsUs;
        setsLost += ev.setsThem;
        gamesWon += ev.gamesUs;
        gamesLost += ev.gamesThem;
      }
    });

    let teamScore = (match && match.teamScore) || "";
    let result = "";

    if (courtsRecorded > 0) {
      if (courtsWon > courtsLost) {
        result = "win";
        teamScore = `W ${courtsWon}-${courtsLost}`;
      } else if (courtsLost > courtsWon) {
        result = "loss";
        teamScore = `L ${courtsWon}-${courtsLost}`;
      } else {
        result = "tie";
        teamScore = `T ${courtsWon}-${courtsLost}`;
      }
    } else if (teamScore) {
      if (/^w\b/i.test(teamScore.trim())) result = "win";
      else if (/^l\b/i.test(teamScore.trim())) result = "loss";
      else if (/^t\b/i.test(teamScore.trim())) result = "tie";
      const m = teamScore.match(/(\d+)\s*-\s*(\d+)/);
      if (m) {
        const a = parseInt(m[1], 10);
        const b = parseInt(m[2], 10);
        if (result === "loss" && a > b) {
          courtsWon = b;
          courtsLost = a;
        } else {
          courtsWon = a;
          courtsLost = b;
          if (!result) result = a > b ? "win" : a < b ? "loss" : "tie";
        }
      }
    }

    return {
      slots,
      perCourt,
      courtsWon,
      courtsLost,
      courtsRecorded,
      setsWon,
      setsLost,
      gamesWon,
      gamesLost,
      teamScore,
      result
    };
  }

  /**
   * Aggregates season team record, USTA tiebreaker stats (courts/sets/games), and player W-L records.
   */
  function getSeasonScoreSummary(matches, season, players) {
    let teamWins = 0;
    let teamLosses = 0;
    let teamTies = 0;
    let courtsWon = 0;
    let courtsLost = 0;
    let setsWon = 0;
    let setsLost = 0;
    let gamesWon = 0;
    let gamesLost = 0;

    const pMap = {};
    (players || []).forEach((p) => {
      pMap[p.id] = {
        playerId: p.id,
        name: p.name,
        ntrp: p.ntrp,
        ratingType: p.ratingType || "",
        wins: 0,
        losses: 0,
        singlesW: 0,
        singlesL: 0,
        doublesW: 0,
        doublesL: 0,
        setsW: 0,
        setsL: 0,
        byCourt: {}
      };
    });

    const pairMap = {};

    (matches || []).forEach((match) => {
      const ev = evaluateMatchScore(match, season);
      const isScored = match.status === "completed" || ev.courtsRecorded > 0 || Boolean(ev.result);
      if (!isScored) return;

      if (ev.result === "win") teamWins += 1;
      else if (ev.result === "loss") teamLosses += 1;
      else if (ev.result === "tie") teamTies += 1;

      courtsWon += ev.courtsWon;
      courtsLost += ev.courtsLost;
      setsWon += ev.setsWon;
      setsLost += ev.setsLost;
      gamesWon += ev.gamesWon;
      gamesLost += ev.gamesLost;

      const lineup = match.lineup || {};
      ev.slots.forEach((slot) => {
        const cEv = ev.perCourt[slot.key];
        if (!cEv || (cEv.outcome !== "win" && cEv.outcome !== "loss")) return;
        const pids = Array.isArray(lineup[slot.key]) ? lineup[slot.key] : [];
        pids.forEach((pid) => {
          if (!pid || !pMap[pid]) return;
          const rec = pMap[pid];
          if (!rec.byCourt[slot.key]) {
            rec.byCourt[slot.key] = { wins: 0, losses: 0 };
          }
          if (cEv.outcome === "win") {
            rec.wins += 1;
            rec.byCourt[slot.key].wins += 1;
            if (slot.type === "singles") rec.singlesW += 1;
            else rec.doublesW += 1;
          } else {
            rec.losses += 1;
            rec.byCourt[slot.key].losses += 1;
            if (slot.type === "singles") rec.singlesL += 1;
            else rec.doublesL += 1;
          }
          rec.setsW += cEv.setsUs;
          rec.setsL += cEv.setsThem;
        });

        // Aggregate doubles partner chemistry
        if (slot.type === "doubles") {
          const validPair = pids.filter((pid) => pid && pid !== DEFAULT_LINE_MARKER && pMap[pid]);
          if (validPair.length === 2 && validPair[0] !== validPair[1]) {
            const sortedIds = validPair.slice().sort();
            const pairKey = sortedIds.join("|");
            if (!pairMap[pairKey]) {
              const names = sortedIds
                .map((id) => pMap[id].name)
                .sort((a, b) => a.localeCompare(b))
                .join(" & ");
              pairMap[pairKey] = {
                key: pairKey,
                playerIds: sortedIds,
                names,
                wins: 0,
                losses: 0,
                setsW: 0,
                setsL: 0
              };
            }
            if (cEv.outcome === "win") pairMap[pairKey].wins += 1;
            else pairMap[pairKey].losses += 1;
            pairMap[pairKey].setsW += cEv.setsUs;
            pairMap[pairKey].setsL += cEv.setsThem;
          }
        }
      });
    });

    const playerRecords = Object.values(pMap)
      .filter((r) => r.wins + r.losses > 0)
      .sort((a, b) => {
        if (b.wins !== a.wins) return b.wins - a.wins;
        const pctA = a.wins / Math.max(1, a.wins + a.losses);
        const pctB = b.wins / Math.max(1, b.wins + b.losses);
        if (pctB !== pctA) return pctB - pctA;
        return a.name.localeCompare(b.name);
      });

    const doublesPairs = Object.values(pairMap).sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      const pctA = a.wins / Math.max(1, a.wins + a.losses);
      const pctB = b.wins / Math.max(1, b.wins + b.losses);
      if (pctB !== pctA) return pctB - pctA;
      return a.names.localeCompare(b.names);
    });

    return {
      teamWins,
      teamLosses,
      teamTies,
      courtsWon,
      courtsLost,
      setsWon,
      setsLost,
      gamesWon,
      gamesLost,
      playerRecords,
      playerRecordsById: pMap,
      doublesPairs
    };
  }

  function formatCourtBreakdown(byCourt) {
    if (!byCourt || typeof byCourt !== "object") return "";
    const keys = Object.keys(byCourt).sort((a, b) => {
      const aS = a.endsWith("S") ? 0 : 1;
      const bS = b.endsWith("S") ? 0 : 1;
      if (aS !== bS) return aS - bS;
      return parseInt(a, 10) - parseInt(b, 10);
    });
    return keys
      .map((k) => `${k} ${byCourt[k].wins}-${byCourt[k].losses}`)
      .join(" • ");
  }

  function buildSmartAutoFillLineup({ match, season, seasonMatches, players, availabilityMap, mode }) {
    const fillMode = mode === "strongest" ? "strongest" : "fair";
    const fmt = getMatchFormat(match, season);
    const slots = getCourtSlots(fmt.singlesCount, fmt.doublesCount);
    const nextLineup = JSON.parse(JSON.stringify((match && match.lineup) || {}));
    const used = getAssignedPlayerIds(match);
    const avail = availabilityMap || {};
    const warnings = [];
    let filledSpots = 0;

    const summary = getSeasonScoreSummary(seasonMatches || [], season, players || []);
    const statsById = {};
    (players || []).forEach((p) => {
      statsById[p.id] = getPlayerSeasonStats(p.id, seasonMatches || [], avail, season);
    });
    const hasFinished = (seasonMatches || []).some(
      (m) => m.status === "completed" || evaluateMatchScore(m, season).courtsRecorded > 0
    );

    const singlesScore = (p) => {
      const r = summary.playerRecordsById[p.id];
      const overall = r ? (r.wins + 1) / (r.wins + r.losses + 2) : 0.5;
      const sRate = r ? (r.singlesW + 0.5) / (r.singlesW + r.singlesL + 1) : 0.5;
      return sRate * 0.65 + overall * 0.35;
    };

    const doublesScore = (p) => {
      const r = summary.playerRecordsById[p.id];
      const overall = r ? (r.wins + 1) / (r.wins + r.losses + 2) : 0.5;
      const dRate = r ? (r.doublesW + 0.5) / (r.doublesW + r.doublesL + 1) : 0.5;
      return dRate * 0.65 + overall * 0.35;
    };

    const pool = (players || [])
      .filter((p) => {
        if (p.active === false || used.has(p.id)) return false;
        const av = avail[`${match.id}_${p.id}`];
        return av && av.status === "available";
      })
      .slice();

    const sortPoolFor = (courtType) => {
      pool.sort((a, b) => {
        if (fillMode === "strongest") {
          const diff = courtType === "singles" ? singlesScore(b) - singlesScore(a) : doublesScore(b) - doublesScore(a);
          if (Math.abs(diff) > 1e-6) return diff;
        } else {
          const sa = statsById[a.id] || { assigned: 0, playoffEligible: true };
          const sb = statsById[b.id] || { assigned: 0, playoffEligible: true };
          if (hasFinished && sa.playoffEligible !== sb.playoffEligible) {
            return sa.playoffEligible ? 1 : -1;
          }
          if (sa.assigned !== sb.assigned) return sa.assigned - sb.assigned;
        }
        return a.name.localeCompare(b.name);
      });
    };

    const takeFromPool = (courtType, slotLabel) => {
      sortPoolFor(courtType);
      const exactPref = courtType === "singles" ? "Singles" : "Doubles";
      const exactIdx = pool.findIndex((p) => p.preferredCourt === exactPref);
      if (exactIdx >= 0) return pool.splice(exactIdx, 1)[0];
      const bothIdx = pool.findIndex((p) => !p.preferredCourt || p.preferredCourt === "Both");
      if (bothIdx >= 0) return pool.splice(bothIdx, 1)[0];
      const fallback = pool.shift() || null;
      if (fallback) {
        warnings.push(`${fallback.name} prefers ${fallback.preferredCourt} (placed on ${slotLabel})`);
      }
      return fallback;
    };

    const pairChemistryScore = (idA, idB) => {
      const key = [idA, idB].sort().join("|");
      const pair = summary.doublesPairs.find((x) => x.key === key);
      if (!pair) return 0;
      return (pair.wins - pair.losses) * 2 + pair.wins * 0.5;
    };

    slots.forEach((slot) => {
      if (isCourtDefaulted(match, slot.key)) return;
      if (!Array.isArray(nextLineup[slot.key])) nextLineup[slot.key] = [];

      // In Strongest mode on empty Doubles courts, try slotting proven winning chemistry pairs first
      if (
        fillMode === "strongest" &&
        slot.type === "doubles" &&
        !nextLineup[slot.key][0] &&
        !nextLineup[slot.key][1] &&
        pool.length >= 2
      ) {
        const doublesEligible = pool.filter((p) => p.preferredCourt !== "Singles");
        let bestPair = null;
        let bestScore = 0.5; // require positive proven chemistry
        for (let i = 0; i < doublesEligible.length; i++) {
          for (let j = i + 1; j < doublesEligible.length; j++) {
            const pA = doublesEligible[i];
            const pB = doublesEligible[j];
            const chem = pairChemistryScore(pA.id, pB.id);
            if (chem > 0) {
              const totalScore = chem + doublesScore(pA) + doublesScore(pB);
              if (totalScore > bestScore) {
                bestScore = totalScore;
                bestPair = [pA, pB];
              }
            }
          }
        }
        if (bestPair) {
          bestPair.forEach((chosen, idx) => {
            const pIdx = pool.findIndex((x) => x.id === chosen.id);
            if (pIdx >= 0) pool.splice(pIdx, 1);
            nextLineup[slot.key][idx] = chosen.id;
            filledSpots += 1;
          });
          return;
        }
      }

      for (let i = 0; i < slot.size; i++) {
        if (!nextLineup[slot.key][i]) {
          // If Strongest mode & partner already sits in the other half of this Doubles court, favor chemistry
          const partnerId = slot.type === "doubles" ? (nextLineup[slot.key][i === 0 ? 1 : 0] || "") : "";
          if (fillMode === "strongest" && partnerId && pool.length > 0) {
            let bestIdx = -1;
            let bestVal = -Infinity;
            pool.forEach((cand, idx) => {
              const prefPenalty = cand.preferredCourt === "Singles" ? -1.5 : 0;
              const val = pairChemistryScore(partnerId, cand.id) + doublesScore(cand) + prefPenalty;
              if (val > bestVal) {
                bestVal = val;
                bestIdx = idx;
              }
            });
            if (bestIdx >= 0) {
              const chosen = pool.splice(bestIdx, 1)[0];
              if (chosen.preferredCourt === "Singles") {
                warnings.push(`${chosen.name} prefers Singles (placed on ${slot.shortLabel})`);
              }
              nextLineup[slot.key][i] = chosen.id;
              filledSpots += 1;
              continue;
            }
          }

          const p = takeFromPool(slot.type, slot.shortLabel);
          if (p) {
            nextLineup[slot.key][i] = p.id;
            filledSpots += 1;
          }
        }
      }
    });

    return { lineup: nextLineup, filledSpots, warnings };
  }

  function getOpponentHistory(targetMatch, allMatches, seasons, players) {
    const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
    const targetOpp = targetMatch && targetMatch.opponent ? norm(targetMatch.opponent) : "";
    if (!targetOpp) return { pastMeetings: [], priorScoutingNotes: [] };

    const seasonById = Object.fromEntries((seasons || []).map((s) => [s.id, s]));
    const playerById = Object.fromEntries((players || []).map((p) => [p.id, p]));

    const others = (allMatches || [])
      .filter((m) => m && m.id !== targetMatch.id && norm(m.opponent) === targetOpp)
      .slice()
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

    const priorScoutingNotes = [];
    const pastMeetings = [];

    others.forEach((m) => {
      const note = String(m.scoutingNotes || "").trim();
      if (note) {
        priorScoutingNotes.push({ matchId: m.id, date: m.date, note });
      }
      const sn = seasonById[m.seasonId] || null;
      const ev = evaluateMatchScore(m, sn);
      const isPlayed = m.status === "completed" || ev.courtsRecorded > 0 || Boolean(ev.teamScore);
      if (isPlayed) {
        const lines = [];
        ev.slots.forEach((slot) => {
          const cEv = ev.perCourt[slot.key];
          const defaulted = isCourtDefaulted(m, slot.key);
          const pids = (m.lineup && Array.isArray(m.lineup[slot.key])) ? m.lineup[slot.key] : [];
          const names = defaulted
            ? "DEFAULT"
            : pids.map((id) => (playerById[id] ? playerById[id].name : "")).filter(Boolean).join(" & ") || "TBD";
          const oppNames = m.courtScores && m.courtScores[slot.key] && m.courtScores[slot.key].opponents
            ? ` vs ${m.courtScores[slot.key].opponents}`
            : "";
          if ((cEv && cEv.hasScore) || defaulted) {
            lines.push({
              court: slot.shortLabel,
              names,
              oppNames,
              outcome: cEv ? cEv.outcome : "",
              scoreText: cEv && cEv.hasScore ? `${cEv.outcomeLabel} ${cEv.scoreText}`.trim() : (defaulted ? "DEFAULT" : "")
            });
          }
        });
        pastMeetings.push({
          matchId: m.id,
          date: m.date,
          homeAway: m.homeAway,
          teamScore: ev.teamScore || "Completed",
          result: ev.result,
          lines
        });
      }
    });

    return { pastMeetings, priorScoutingNotes };
  }

  function formatScorecardText(match, season, players, teamName) {
    if (!match) return "";
    const ev = evaluateMatchScore(match, season);
    const byId = Object.fromEntries((players || []).map((p) => [p.id, p]));
    const lines = [];
    lines.push(`${teamName || "USTA Team"} vs ${match.opponent}${ev.teamScore ? ` - ${ev.teamScore}` : ""}`);
    lines.push(`${formatMatchDate(match.date)} (${match.homeAway || "Home"})${match.location ? ` - ${match.location}` : ""}`);
    lines.push("");
    ev.slots.forEach((slot) => {
      const defaulted = isCourtDefaulted(match, slot.key);
      const pids = (match.lineup && match.lineup[slot.key]) || [];
      const names = defaulted
        ? "DEFAULT"
        : pids.map((id) => (byId[id] ? byId[id].name : "")).filter(Boolean).join(" / ") || "TBD";
      const cEv = ev.perCourt[slot.key];
      const opp = match.courtScores && match.courtScores[slot.key] && match.courtScores[slot.key].opponents
        ? ` vs ${match.courtScores[slot.key].opponents}`
        : "";
      const resStr = cEv && cEv.hasScore ? ` — ${cEv.outcomeLabel} ${cEv.scoreText}`.trim() : " — Pending";
      lines.push(`${slot.shortLabel}: ${names}${opp}${resStr}`);
    });
    return lines.join("\n");
  }

  async function hashPin(pin) {
    const text = `courtside_pin_v1:${String(pin || "").trim()}`;
    if (global.crypto && global.crypto.subtle) {
      const data = new TextEncoder().encode(text);
      const buf = await global.crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    // Simple deterministic fallback for insecure non-HTTPS file:// contexts
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `fnv_${(h >>> 0).toString(16)}`;
  }

  function createDemoData() {
    const winterId = "season_winter_2026";
    const springId = "season_spring_2027";
    const offsetDate = (days) => {
      const d = new Date();
      d.setDate(d.getDate() + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };

    const players = [
      { id: "p_01", name: "Alex Rivera",     ntrp: "4.0", ratingType: "C", preferredCourt: "Both",    isCaptain: true,  active: true, cityState: "Austin, TX", phone: "(555) 010-2401", email: "alex.rivera@example.com", notes: "Captain — prefers 1D or 1S" },
      { id: "p_02", name: "Jordan Patel",    ntrp: "4.0", ratingType: "C", preferredCourt: "Singles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2402", email: "jordan.patel@example.com", notes: "Strong baseliner, great for 1S" },
      { id: "p_03", name: "Marcus Chen",     ntrp: "4.0", ratingType: "C", preferredCourt: "Doubles", isCaptain: true,  active: true, cityState: "Austin, TX", phone: "(555) 010-2403", email: "marcus.chen@example.com", notes: "Co-Captain — lefty net player" },
      { id: "p_04", name: "Samira Brooks",   ntrp: "4.0", ratingType: "S", preferredCourt: "Both",    isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2404", email: "samira.brooks@example.com", notes: "Big serve, flexible court" },
      { id: "p_05", name: "Devon Holloway",  ntrp: "4.0", ratingType: "C", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2405", email: "devon.h@example.com", notes: "Pairs well with Marcus" },
      { id: "p_06", name: "Elena Kowalski",  ntrp: "4.0", ratingType: "C", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2406", email: "elena.k@example.com", notes: "Steady ad-side returner" },
      { id: "p_07", name: "Tyler Nguyen",    ntrp: "4.0", ratingType: "C", preferredCourt: "Singles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2407", email: "tyler.n@example.com", notes: "Prefers 2S or 2D" },
      { id: "p_08", name: "Rachel Foster",   ntrp: "3.5", ratingType: "C", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2408", email: "rachel.f@example.com", notes: "Playing up from 3.5 — super reliable" },
      { id: "p_09", name: "Chris Delgado",   ntrp: "4.0", ratingType: "C", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2409", email: "chris.d@example.com", notes: "Available most weekends" },
      { id: "p_10", name: "Maya Lin",        ntrp: "4.0", ratingType: "A", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2410", email: "maya.lin@example.com", notes: "Quick hands at the net" },
      { id: "p_11", name: "Benji Wallace",   ntrp: "4.0", ratingType: "C", preferredCourt: "Both",    isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2411", email: "benji.w@example.com", notes: "Good singles backup" },
      { id: "p_12", name: "Nadia Okafor",    ntrp: "3.5", ratingType: "C", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2412", email: "nadia.o@example.com", notes: "Great lob and poach game" },
      { id: "p_13", name: "Grant Whitaker",  ntrp: "4.0", ratingType: "S", preferredCourt: "Doubles", isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2413", email: "grant.w@example.com", notes: "Afternoon matches only" },
      { id: "p_14", name: "Priya Menon",     ntrp: "4.0", ratingType: "C", preferredCourt: "Both",    isCaptain: false, active: true, cityState: "Austin, TX", phone: "(555) 010-2414", email: "priya.m@example.com", notes: "Consistent 3D/4D anchor" }
    ];

    const seasons = [
      {
        id: winterId,
        name: "Winter 2026-27",
        seasonType: "winter",
        singlesCount: 1,
        doublesCount: 4,
        teamNumber: "8042193841",
        flight: "Adult 18+ 4.0 Flight A",
        tennisLinkUrl: DEFAULT_USTA_URL
      },
      {
        id: springId,
        name: "Spring 2027",
        seasonType: "spring",
        singlesCount: 2,
        doublesCount: 3,
        teamNumber: "8042295104",
        flight: "Adult 18+ 4.0 Flight B",
        tennisLinkUrl: DEFAULT_USTA_URL
      }
    ];

    const matches = [
      {
        id: "m_w1",
        seasonId: winterId,
        matchNumber: "1004821",
        date: offsetDate(-7),
        time: "13:00",
        opponent: "Westlake Baseline 4.0",
        homeAway: "Home",
        location: "South Austin Tennis Center",
        address: "1000 Cumberland Rd, Austin, TX",
        opposingCaptainName: "Derek Morales",
        opposingCaptainPhone: "(555) 019-8801",
        status: "completed",
        teamScore: "W 4-1",
        ballsAssignedTo: "Alex Rivera",
        captainChecklist: { oppConfirmed: true, lineupSent: true, lineupsExchanged: true, scoresPosted: true },
        notes: "Courts 1-5 reserved. Bring 1 can of Penn Extra Duty per court.",
        lineup: {
          "1S": ["p_02"],
          "1D": ["p_01", "p_03"],
          "2D": ["p_05", "p_06"],
          "3D": ["p_04", "p_10"],
          "4D": ["p_08", "p_14"]
        },
        courtScores: {
          "1S": { opponents: "D. Morales", s1Us: "6", s1Them: "3", s2Us: "6", s2Them: "4", s3Us: "", s3Them: "", outcome: "auto" },
          "1D": { opponents: "R. Vance / C. Ortiz", s1Us: "6", s1Them: "4", s2Us: "3", s2Them: "6", s3Us: "10", s3Them: "7", outcome: "auto" },
          "2D": { opponents: "B. Miller / S. Cho", s1Us: "4", s1Them: "6", s2Us: "5", s2Them: "7", s3Us: "", s3Them: "", outcome: "auto" },
          "3D": { opponents: "K. Ross / M. Diaz", s1Us: "6", s1Them: "2", s2Us: "6", s2Them: "1", s3Us: "", s3Them: "", outcome: "auto" },
          "4D": { opponents: "J. Cole / T. Hayes", s1Us: "7", s1Them: "5", s2Us: "6", s2Them: "4", s3Us: "", s3Them: "", outcome: "auto" }
        }
      },
      {
        id: "m_w2",
        seasonId: winterId,
        matchNumber: "1004829",
        date: offsetDate(3),
        time: "14:00",
        opponent: "Barton Creek Aces",
        homeAway: "Home",
        location: "South Austin Tennis Center",
        address: "1000 Cumberland Rd, Austin, TX",
        opposingCaptainName: "Lauren Vega",
        opposingCaptainPhone: "(555) 019-8802",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "Marcus Chen",
        lineupPublished: true,
        scoutingNotes: "Their 1D poaches heavily on second serves; Court 2 has late-afternoon sun glare on the north side.",
        captainChecklist: { oppConfirmed: true, lineupSent: true, lineupsExchanged: false, scoresPosted: false },
        notes: "Arrive by 1:30 PM for warm-up. Courts 2-6 reserved.",
        lineup: {
          "1S": ["p_02"],
          "1D": ["p_03", "p_05"],
          "2D": ["p_01", "p_04"],
          "3D": ["p_06", "p_10"],
          "4D": ["p_09", "p_14"]
        }
      },
      {
        id: "m_w3",
        seasonId: winterId,
        matchNumber: "1004837",
        date: offsetDate(10),
        time: "10:30",
        opponent: "Cedar Park Net Rushers",
        homeAway: "Away",
        location: "Brushy Creek Tennis Club",
        address: "2400 Brushy Creek Rd, Cedar Park, TX",
        opposingCaptainName: "Kevin Park",
        opposingCaptainPhone: "(555) 019-8803",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        lineupPublished: false,
        notes: "$10 guest court fee per player — pay at front desk.",
        lineup: {
          "1S": ["p_07"],
          "1D": ["p_01", "p_03"],
          "2D": ["p_05", "p_10"],
          "3D": ["", ""],
          "4D": ["", ""]
        }
      },
      {
        id: "m_w4",
        seasonId: winterId,
        matchNumber: "1004845",
        date: offsetDate(17),
        time: "13:30",
        opponent: "Lakeway Topspin",
        homeAway: "Home",
        location: "South Austin Tennis Center",
        address: "1000 Cumberland Rd, Austin, TX",
        opposingCaptainName: "Tanya Alverez",
        opposingCaptainPhone: "(555) 019-8804",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        notes: "",
        lineup: {}
      },
      {
        id: "m_w5",
        seasonId: winterId,
        matchNumber: "1004853",
        date: offsetDate(24),
        time: "15:00",
        opponent: "Westlake Baseline 4.0",
        homeAway: "Away",
        location: "Pharr Tennis Center",
        address: "4201 Brookview Rd, Austin, TX",
        opposingCaptainName: "Greg Thornton",
        opposingCaptainPhone: "(555) 019-8805",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        notes: "",
        lineup: {}
      },
      {
        id: "m_s1",
        seasonId: springId,
        matchNumber: "2009101",
        date: offsetDate(60),
        time: "09:30",
        opponent: "Zilker Clay Breakers",
        homeAway: "Home",
        location: "South Austin Tennis Center",
        address: "1000 Cumberland Rd, Austin, TX",
        opposingCaptainName: "Monica Shah",
        opposingCaptainPhone: "(555) 019-9901",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        notes: "Spring opener — 2 Singles / 3 Doubles format!",
        lineup: {
          "1S": ["p_02"],
          "2S": ["p_07"],
          "1D": ["p_01", "p_03"],
          "2D": ["p_05", "p_06"],
          "3D": ["p_04", "p_10"]
        }
      },
      {
        id: "m_s2",
        seasonId: springId,
        matchNumber: "2009112",
        date: offsetDate(67),
        time: "11:00",
        opponent: "Domain Tiebreakers",
        homeAway: "Away",
        location: "Northside Racquet Club",
        address: "11800 Burnet Rd, Austin, TX",
        opposingCaptainName: "Paul Lindqvist",
        opposingCaptainPhone: "(555) 019-9902",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        notes: "",
        lineup: {}
      },
      {
        id: "m_s3",
        seasonId: springId,
        matchNumber: "2009124",
        date: offsetDate(74),
        time: "13:00",
        opponent: "River Place Ralliers",
        homeAway: "Home",
        location: "South Austin Tennis Center",
        address: "1000 Cumberland Rd, Austin, TX",
        opposingCaptainName: "Hannah Cho",
        opposingCaptainPhone: "(555) 019-9903",
        status: "scheduled",
        teamScore: "",
        ballsAssignedTo: "",
        notes: "",
        lineup: {}
      }
    ];

    const availability = {};
    const seedAvail = (matchId, list) => {
      list.forEach(([playerId, status, note, confirmed]) => {
        availability[`${matchId}_${playerId}`] = {
          matchId,
          playerId,
          status,
          note: note || "",
          confirmed: Boolean(confirmed),
          updatedAt: new Date().toISOString()
        };
      });
    };

    seedAvail("m_w2", [
      ["p_01", "available", "", false],
      ["p_02", "available", "Ready for 1S — arriving early", true],
      ["p_03", "available", "Bringing 5 cans of Extra Duty balls", true],
      ["p_04", "available", "", true],
      ["p_05", "available", "Might be 10 min late for warm-up", true],
      ["p_06", "available", "Prefer doubles only this week", true],
      ["p_07", "unavailable", "Out of town", false],
      ["p_08", "maybe", "Can sub if anyone drops out", false],
      ["p_09", "available", "", true],
      ["p_10", "available", "", false],
      ["p_11", "available", "Happy to sub if needed", false],
      ["p_12", "unavailable", "Family event", false]
    ]);

    seedAvail("m_w3", [
      ["p_01", "available", ""],
      ["p_02", "unavailable", "Work travel"],
      ["p_03", "available", ""],
      ["p_04", "maybe", "Need to confirm childcare"],
      ["p_05", "available", ""],
      ["p_06", "available", ""],
      ["p_07", "available", "Can cover 1S"],
      ["p_08", "available", ""],
      ["p_09", "available", ""],
      ["p_10", "available", ""],
      ["p_11", "available", ""],
      ["p_12", "available", ""],
      ["p_13", "unavailable", "Morning conflict"],
      ["p_14", "maybe", ""]
    ]);

    seedAvail("m_w4", [
      ["p_01", "available", ""],
      ["p_02", "available", ""],
      ["p_03", "available", ""],
      ["p_04", "available", ""],
      ["p_05", "maybe", ""],
      ["p_06", "available", ""],
      ["p_07", "available", ""],
      ["p_08", "available", ""],
      ["p_10", "available", ""],
      ["p_14", "available", ""]
    ]);

    seedAvail("m_s1", [
      ["p_01", "available", ""],
      ["p_02", "available", ""],
      ["p_03", "available", ""],
      ["p_04", "available", ""],
      ["p_05", "available", ""],
      ["p_06", "available", ""],
      ["p_07", "available", ""],
      ["p_08", "available", ""],
      ["p_10", "available", ""],
      ["p_11", "maybe", ""]
    ]);

    const messageTemplates = [
      {
        id: "tpl_demo_stagger",
        title: "3-Court Staggered Start",
        audience: "all",
        body: "Facility note for {date} at {location}: We have 3 courts reserved, so Doubles will start first at {time} ({warmup} warm-up) and Singles will follow as the first court opens.",
        updatedAt: new Date().toISOString()
      }
    ];

    return {
      team: {
        id: "demo-team",
        name: "Austin Hard Court 4.0",
        homeFacility: "South Austin Tennis Center",
        activeSeasonId: winterId,
        tennisLinkUrl: DEFAULT_USTA_URL,
        teamNotice: "Courts 2-6 reserved this week — Doubles warms up at 1:30 PM; Singles starts right after as courts open.",
        captainPinHash: null, // Computed lazily for default PIN "1234"
        defaultPinHint: "1234",
        teammateMessagingEnabled: true
      },
      seasons,
      players,
      matches,
      availability,
      messageTemplates
    };
  }

  /**
   * Assigns newPlayerId (or "" to clear) into lineup[slotKey][idx].
   * If newPlayerId is already assigned in another slot, swaps the previous
   * occupant of (slotKey, idx) into that other slot (or clears it if empty).
   * Returns { lineup, movedFromSlotKey, swappedWithPlayerId }.
   */
  function applyLineupSlotChange(lineup, slotKey, idx, newPlayerId) {
    const nextLineup = JSON.parse(JSON.stringify(lineup || {}));
    if (!Array.isArray(nextLineup[slotKey])) nextLineup[slotKey] = [];
    while (nextLineup[slotKey].length <= idx) nextLineup[slotKey].push("");

    const prevPlayerId = nextLineup[slotKey][idx] || "";
    const targetPlayerId = newPlayerId || "";
    let movedFromSlotKey = null;
    let swappedWithPlayerId = "";

    if (targetPlayerId && targetPlayerId !== prevPlayerId) {
      let swapped = false;
      Object.keys(nextLineup).forEach((k) => {
        const arr = nextLineup[k];
        if (!Array.isArray(arr) || arr[0] === DEFAULT_LINE_MARKER) return;
        for (let i = 0; i < arr.length; i++) {
          if (k === slotKey && i === idx) continue;
          if (arr[i] === targetPlayerId) {
            if (!swapped) {
              arr[i] = prevPlayerId;
              movedFromSlotKey = k;
              swappedWithPlayerId = prevPlayerId;
              swapped = true;
            } else {
              arr[i] = "";
            }
          }
        }
      });
    }

    nextLineup[slotKey][idx] = targetPlayerId;
    return {
      lineup: nextLineup,
      movedFromSlotKey,
      swappedWithPlayerId
    };
  }

  global.CourtSideModels = {
    DEFAULT_USTA_URL,
    SEASON_PRESETS,
    uid,
    generateTeamSlug,
    getCourtSlots,
    getMatchFormat,
    getTotalSpots,
    getLocalTodayIso,
    isMatchDatePast,
    isMatchPast,
    formatMatchDate,
    formatMatchDateFull,
    formatTime12h,
    getWarmupTime24h,
    formatWarmupTime12h,
    formatCourtLabel,
    buildMapsUrl,
    buildIcsContent,
    downloadIcsFile,
    normalizePhone,
    formatPhoneDisplay,
    DEFAULT_LINE_MARKER,
    CAPTAIN_CHECKLIST_KEYS,
    normalizeCaptainChecklist,
    hasAnyLineupAssignment,
    isLineupPublished,
    isLineupVisible,
    getLineupAvailabilityConflicts,
    isCourtDefaulted,
    getAssignedPlayerIds,
    applyLineupSlotChange,
    getPlayerSeasonStats,
    evaluateCourtScore,
    evaluateMatchScore,
    getSeasonScoreSummary,
    formatCourtBreakdown,
    buildSmartAutoFillLineup,
    getOpponentHistory,
    formatScorecardText,
    hashPin,
    createDemoData
  };
})(window);

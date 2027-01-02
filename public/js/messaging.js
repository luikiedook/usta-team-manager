(function (global) {
  "use strict";

  function getPlayerById(players, id) {
    return players.find((p) => p.id === id) || null;
  }

  function formatNaturalNameList(names) {
    if (!names || !names.length) return "";
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  }

  function getOrderedTeamCaptains(players, currentPlayerId) {
    return (players || [])
      .filter((p) => p.active !== false && p.isCaptain)
      .slice()
      .sort((a, b) => {
        if (currentPlayerId) {
          if (a.id === currentPlayerId) return -1;
          if (b.id === currentPlayerId) return 1;
        }
        return String(a.name || "").localeCompare(String(b.name || ""));
      });
  }

  function formatCaptainFirstNames(players, currentPlayerId) {
    const firstNames = getOrderedTeamCaptains(players, currentPlayerId)
      .map((p) => String(p.name || "").trim().split(/\s+/)[0])
      .filter(Boolean);
    return formatNaturalNameList(firstNames);
  }

  function formatCaptainIntro(captains, teamName) {
    const firstNames = (captains || [])
      .map((p) => String(p.name || "").trim().split(/\s+/)[0])
      .filter(Boolean);
    if (!firstNames.length) {
      return `captain of ${teamName} here`;
    }
    const noun = firstNames.length > 1 ? "captains" : "captain";
    return `${formatNaturalNameList(firstNames)} here, ${noun} of ${teamName}`;
  }

  /**
   * Formats a clean, text-message-ready USTA lineup block.
   */
  function formatLineupText(match, season, players, teamName, options) {
    const opts = Object.assign(
      { includeRatings: false, includeNotes: true, forOpposingCaptain: false },
      options || {}
    );
    const M = global.CourtSideModels;
    const fmt = M.getMatchFormat(match, season);
    const slots = M.getCourtSlots(fmt.singlesCount, fmt.doublesCount);

    const dateStr = M.formatMatchDate(match.date);
    const timeStr = M.formatTime12h(match.time);
    const warmupStr = M.formatWarmupTime12h(match.time);
    const lines = [];

    if (opts.forOpposingCaptain) {
      lines.push(`USTA Lineup - ${teamName}`);
      lines.push(`${dateStr} at ${timeStr} vs ${match.opponent}`);
    } else {
      lines.push(`Lineup vs ${match.opponent} (${(match.homeAway || "Home").toUpperCase()})`);
      lines.push(`${dateStr} - ${warmupStr} warm-up (${timeStr} match)`);
      if (match.location) {
        const addr = match.address ? ` - ${match.address}` : "";
        lines.push(`${match.location}${addr}`);
      }
      lines.push(`Format: ${fmt.singlesCount} Singles / ${fmt.doublesCount} Doubles`);
    }

    lines.push("");

    slots.forEach((slot) => {
      if (M.isCourtDefaulted && M.isCourtDefaulted(match, slot.key)) {
        lines.push(`${slot.shortLabel}: DEFAULT`);
        return;
      }
      const assigned = (match.lineup && Array.isArray(match.lineup[slot.key])) ? match.lineup[slot.key] : [];
      const names = [];
      for (let i = 0; i < slot.size; i++) {
        const pid = assigned[i];
        const p = pid ? getPlayerById(players, pid) : null;
        if (p) {
          const rating = opts.includeRatings ? ` (${p.ntrp}${p.ratingType || ""})` : "";
          names.push(`${p.name}${rating}`);
        } else {
          names.push("TBD");
        }
      }
      lines.push(`${slot.shortLabel}: ${names.join(" / ")}`);
    });

    if (!opts.forOpposingCaptain) {
      if (opts.includeNotes && match.notes) {
        lines.push("");
        lines.push(`Notes: ${match.notes}`);
      }
      lines.push("");
      lines.push("Reply to confirm.");
    }

    return lines.join("\n");
  }

  /**
   * Builds cross-platform sms: URI.
   * Note: iOS uses `&body=` (or `sms:/open?addresses=...&body=...` for multiple);
   * Android uses `sms:num1,num2?body=`.
   */
  function buildSmsUri(phones, body, subject) {
    const cleanPhones = Array.from(
      new Set(
        (phones || [])
          .map((p) => global.CourtSideModels.normalizePhone(p))
          .filter((p) => p.length >= 7)
      )
    );
    const encodedBody = encodeURIComponent(body || "");
    const encodedSubject = subject ? encodeURIComponent(subject) : "";
    const subjectParam = encodedSubject ? `&subject=${encodedSubject}` : "";
    const ua = navigator.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(ua);

    if (!cleanPhones.length) {
      return isIOS
        ? `sms:&body=${encodedBody}${subjectParam}`
        : `sms:?body=${encodedBody}${subjectParam}`;
    }

    const recipients = cleanPhones.join(",");
    if (isIOS) {
      if (cleanPhones.length > 1) {
        return `sms://open?addresses=${recipients}&body=${encodedBody}${subjectParam}`;
      }
      return `sms:${recipients}&body=${encodedBody}${subjectParam}`;
    }
    return `sms:${recipients}?body=${encodedBody}${subjectParam}`;
  }

  /**
   * Generates pre-filled SMS message templates for Whole Team, Match Lineup/Players,
   * and Opposing Captain workflows.
   */
  function buildTemplate({ audience, templateId, team, season, match, upcomingMatches, players, availability, shareUrl, singlePlayerId, currentPlayerId, weatherSummary }) {
    const M = global.CourtSideModels;
    const teamName = team.name || "Our USTA Team";

    if (audience === "team") {
      const recipients = players.filter((p) => p.active !== false);
      const nextMatch = match || (upcomingMatches && upcomingMatches[0]) || null;

      if (templateId === "availability") {
        const matchLine = nextMatch
          ? `- ${M.formatMatchDate(nextMatch.date)} ${M.formatWarmupTime12h(nextMatch.time)} warm-up (${M.formatTime12h(nextMatch.time)} match) vs ${nextMatch.opponent} (${nextMatch.homeAway})`
          : "- Upcoming match on the schedule";
        let rosterNeedLine = "";
        const defaultExcludedIds = [];
        if (nextMatch) {
          let yesCount = 0;
          recipients.forEach((p) => {
            const av = availability ? availability[`${nextMatch.id}_${p.id}`] : null;
            if (av && av.status === "available") yesCount += 1;
            if (p.isCaptain) return;
            const hasResponded = Boolean(av && av.status && av.status !== "pending");
            if (hasResponded) defaultExcludedIds.push(p.id);
          });
          const fmt = M.getEffectiveFormat
            ? M.getEffectiveFormat(nextMatch, season)
            : { singlesCount: (season && season.singlesCount) || 2, doublesCount: (season && season.doublesCount) || 3 };
          const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
          const stillNeeded = Math.max(0, needed - yesCount);
          rosterNeedLine = stillNeeded > 0
            ? `\n\nWe still need ${stillNeeded} more ${stillNeeded === 1 ? "player" : "players"} for a full roster (${yesCount}/${needed} available).`
            : `\n\nWe have ${yesCount}/${needed} available for a full roster.`;
        }
        return {
          title: "Availability Check-In",
          recipients,
          defaultExcludedIds,
          body: `Please update your availability for our next match:\n\n${matchLine}${rosterNeedLine}\n\n${shareUrl}`
        };
      }

      if (templateId === "reminder" && match) {
        const addr = match.address ? ` (${match.address})` : "";
        const parts = [
          `Match reminder: ${M.formatMatchDate(match.date)} - ${M.formatWarmupTime12h(match.time)} warm-up (${M.formatTime12h(match.time)} match) vs ${match.opponent} (${match.homeAway}) at ${match.location || "TBD"}${addr}.`
        ];
        if (weatherSummary) {
          parts.push(`Forecast: ${weatherSummary}.`);
        }
        if (match.ballsAssignedTo) {
          parts.push(`Match balls: ${match.ballsAssignedTo}.`);
        }
        if (match.notes) {
          parts.push(match.notes);
        }
        return {
          title: "Match Day Reminder",
          recipients,
          body: parts.join("\n\n")
        };
      }

      if (templateId === "rain" && match) {
        return {
          title: "Weather / Rain Delay Update",
          recipients,
          body: `Weather update (${M.formatMatchDate(match.date)} vs ${match.opponent}): Monitoring courts at ${match.location || "the facility"}. Will text once the opposing captain and I have a call.`
        };
      }

      return {
        title: "Custom Team Announcement",
        recipients,
        body: ""
      };
    }

    if (audience === "players") {
      if (templateId === "single") {
        const target = getPlayerById(players, singlePlayerId) || players[0];
        const firstName = target ? target.name.split(" ")[0] : "there";
        const matchInfo = match ? ` for ${M.formatMatchDate(match.date)} vs ${match.opponent}` : "";
        return {
          title: "Direct Player Text",
          recipients: target ? [target] : [],
          body: `${firstName}, are you still good to play${matchInfo}?`
        };
      }

      const assignedIds = match ? M.getAssignedPlayerIds(match) : new Set();
      const lineupPlayers = players.filter((p) => assignedIds.has(p.id));

      if (templateId === "sub" && match) {
        const subCandidates = players.filter((p) => {
          if (p.active === false || assignedIds.has(p.id)) return false;
          const av = availability[`${match.id}_${p.id}`];
          return !av || av.status === "available" || av.status === "maybe";
        });
        return {
          title: "Sub / Backup Request",
          recipients: subCandidates,
          body: `Open spot for ${M.formatMatchDate(match.date)} (${M.formatTime12h(match.time)}) vs ${match.opponent} at ${match.location || "TBD"}. Can anyone fill in?`
        };
      }

      if (templateId === "confirm" && match) {
        const defaultExcludedIds = [];
        lineupPlayers.forEach((p) => {
          const av = availability ? availability[`${match.id}_${p.id}`] : null;
          if (av && av.confirmed === true) {
            defaultExcludedIds.push(p.id);
          }
        });
        return {
          title: "Lineup Confirmation Check",
          recipients: lineupPlayers,
          defaultExcludedIds,
          body: `Confirming lineup for ${M.formatMatchDate(match.date)} (${M.formatWarmupTime12h(match.time)} warm-up / ${M.formatTime12h(match.time)} match) vs ${match.opponent} at ${match.location || "TBD"}. Reply to confirm.`
        };
      }

      // Default: official lineup announcement
      const body = match
        ? formatLineupText(match, season, players, teamName, { includeRatings: false, includeNotes: true })
        : "Select a match to generate the lineup message.";
      return {
        title: "Official Match Lineup",
        recipients: lineupPlayers.length ? lineupPlayers : players.filter((p) => p.active !== false),
        body
      };
    }

    // Opposing Captain(s) + Our Team Captains
    const oppRecipients = [];
    if (match && (match.opposingCaptainName || match.opposingCaptainPhone)) {
      const rawPhones = String(match.opposingCaptainPhone || "")
        .split(/[,;/]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const rawNames = String(match.opposingCaptainName || "")
        .split(/[,;/]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (rawPhones.length > 1) {
        rawPhones.forEach((ph, i) => {
          oppRecipients.push({
            id: `opp_${i}`,
            name: rawNames[i] || (i === 0 ? (match.opposingCaptainName || "Opposing Captain") : `Opposing Co-Captain ${i}`),
            phone: ph
          });
        });
      } else {
        oppRecipients.push({
          id: "opp",
          name: match.opposingCaptainName || "Opposing Captain",
          phone: match.opposingCaptainPhone || ""
        });
      }
    }
    const ourCaptains = getOrderedTeamCaptains(players, currentPlayerId);
    const captainIntro = formatCaptainIntro(ourCaptains, teamName);
    const oppAndTeamCaptains = oppRecipients.concat(ourCaptains);
    const oppFirst = match && match.opposingCaptainName ? match.opposingCaptainName.split(" ")[0] : "Captain";
    const dateStr = match ? M.formatMatchDate(match.date) : "this weekend";
    const timeStr = match ? M.formatTime12h(match.time) : "";
    const warmupStr = match ? M.formatWarmupTime12h(match.time) : "";

    if (templateId === "opp_lineup" && match) {
      const lineupBlock = formatLineupText(match, season, players, teamName, {
        includeRatings: false,
        includeNotes: false,
        forOpposingCaptain: true
      });
      return {
        title: "Exchange Lineups",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, our lineup for ${dateStr} (${timeStr}):\n\n${lineupBlock}\n\nReady to exchange when you are.`
      };
    }

    if (templateId === "opp_rain" && match) {
      return {
        title: "Weather / Reschedule Check",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, ${captainIntro}. Checking on court conditions for our ${dateStr} (${timeStr}) match at ${match.location || "the courts"}. How are things looking on your end?`
      };
    }

    if (templateId === "opp_thanks" && match) {
      const ev = M.evaluateMatchScore(match, season);
      if (ev.courtsRecorded > 0) {
        const scorecardBlock = M.formatScorecardText(match, season, players, teamName);
        return {
          title: "Post-Match Thank You",
          recipients: oppAndTeamCaptains,
          body: `Hi ${oppFirst}, thanks for the match today. Here are our recorded scores:\n\n${scorecardBlock}\n\nI'll enter/confirm scores on TennisLink shortly.`
        };
      }
      if (ev.teamScore) {
        return {
          title: "Post-Match Thank You",
          recipients: oppAndTeamCaptains,
          body: `Hi ${oppFirst}, thanks for the match today (${ev.teamScore}). I'll enter/confirm scores on TennisLink shortly.`
        };
      }
      return {
        title: "Post-Match Thank You",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, thanks for the match today. I'll enter/confirm scores on TennisLink shortly.`
      };
    }

    // Default: Pre-match confirmation
    const isHome = !match || match.homeAway === "Home";
    const timeClause = timeStr ? ` on ${dateStr} at ${timeStr}` : ` on ${dateStr}`;
    let confirmBody = "";
    if (isHome) {
      const homeFacility = (match && match.location) || team.homeFacility || "our home facility";
      const warmupClause = warmupStr ? ` with courts available for warm-up at ${warmupStr}` : "";
      confirmBody = `Hi ${oppFirst}, ${captainIntro} confirming our match at ${homeFacility}${timeClause}${warmupClause}.`;
    } else {
      const awayFacility = match && match.location ? ` at ${match.location}` : "";
      const warmupAsk = warmupStr ? `warm-up court availability at ${warmupStr}` : "warm-up court availability";
      const locAsk = awayFacility ? warmupAsk : `court location, ${warmupAsk},`;
      confirmBody = `Hi ${oppFirst}, ${captainIntro} confirming our match${awayFacility}${timeClause}. Could you confirm ${locAsk} and any gate or guest info?`;
    }

    return {
      title: "Pre-Match Confirmation",
      recipients: oppAndTeamCaptains,
      body: confirmBody
    };
  }

  /**
   * Expands optional placeholders in a captain's saved custom template for the selected match.
   */
  function renderCustomTemplateBody(rawBody, { match, team, season, players, currentPlayerId, shareUrl, weatherSummary }) {
    const M = global.CourtSideModels;
    const body = String(rawBody || "");
    const oppFirst = match && match.opposingCaptainName ? match.opposingCaptainName.split(" ")[0] : "Captain";
    const captainNames = formatCaptainFirstNames(players, currentPlayerId) || "Captain";
    const tokens = {
      "{date}": match ? M.formatMatchDate(match.date) : "TBD",
      "{time}": match ? M.formatTime12h(match.time) : "TBD",
      "{warmup}": match ? M.formatWarmupTime12h(match.time) : "TBD",
      "{opponent}": (match && match.opponent) || "Opponent",
      "{location}": (match && match.location) || (team && team.homeFacility) || "TBD",
      "{address}": (match && match.address) || "",
      "{opp_captain}": oppFirst,
      "{captains}": captainNames,
      "{balls}": (match && match.ballsAssignedTo) || "TBD",
      "{weather}": weatherSummary || "",
      "{season}": (season && season.name) || "",
      "{link}": shareUrl || ""
    };
    return body.replace(/\{[a-z_]+\}/gi, (tok) => {
      const key = tok.toLowerCase();
      return Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] : tok;
    });
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  }

  global.CourtSideMessaging = {
    formatLineupText,
    buildSmsUri,
    buildTemplate,
    renderCustomTemplateBody,
    copyToClipboard
  };
})(window);

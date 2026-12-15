(function (global) {
  "use strict";

  function getPlayerById(players, id) {
    return players.find((p) => p.id === id) || null;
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
      lines.push(`USTA Lineup — ${teamName}`);
      lines.push(`${dateStr} at ${timeStr} vs ${match.opponent}`);
    } else {
      lines.push(`🎾 ${teamName} — Match Lineup`);
      lines.push(`📅 ${dateStr} — ${warmupStr} warm-up (${timeStr} match) vs ${match.opponent} (${(match.homeAway || "Home").toUpperCase()})`);
      if (match.location) {
        const addr = match.address ? ` — ${match.address}` : "";
        lines.push(`📍 ${match.location}${addr}`);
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
      lines.push("Please reply to confirm you're good to go!");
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
  function buildTemplate({ audience, templateId, team, season, match, upcomingMatches, players, availability, shareUrl, singlePlayerId }) {
    const M = global.CourtSideModels;
    const teamName = team.name || "Our USTA Team";

    if (audience === "team") {
      const recipients = players.filter((p) => p.active !== false);
      const nextList = (upcomingMatches || []).slice(0, 3);

      if (templateId === "availability") {
        const matchLines = nextList.length
          ? nextList.map((m) => `• ${M.formatMatchDate(m.date)} ${M.formatWarmupTime12h(m.time)} warm-up (${M.formatTime12h(m.time)} match) vs ${m.opponent} (${m.homeAway})`).join("\n")
          : "• Upcoming matches on the schedule";
        const targetMatch = match || nextList[0] || null;
        const defaultExcludedIds = [];
        if (targetMatch) {
          recipients.forEach((p) => {
            if (p.isCaptain) return;
            const av = availability ? availability[`${targetMatch.id}_${p.id}`] : null;
            const hasResponded = Boolean(av && av.status && av.status !== "pending");
            if (hasResponded) defaultExcludedIds.push(p.id);
          });
        }
        return {
          title: "Availability Check-In",
          recipients,
          defaultExcludedIds,
          body: `Hey ${teamName}! Please update your availability for our upcoming matches so I can lock in lineups:\n\n${matchLines}\n\nUpdate here: ${shareUrl}\nThanks!`
        };
      }

      if (templateId === "reminder" && match) {
        const addr = match.address ? ` (${match.address})` : "";
        return {
          title: "Match Day Reminder",
          recipients,
          body: `Reminder for ${teamName}: ${M.formatMatchDate(match.date)} — ${M.formatWarmupTime12h(match.time)} warm-up (${M.formatTime12h(match.time)} match) vs ${match.opponent} (${match.homeAway}) at ${match.location || "TBD"}${addr}.${match.notes ? `\n\n${match.notes}` : ""}`
        };
      }

      if (templateId === "rain" && match) {
        return {
          title: "Weather / Rain Delay Update",
          recipients,
          body: `Weather update for ${teamName} (${M.formatMatchDate(match.date)} vs ${match.opponent}): Keeping an eye on the courts at ${match.location || "the facility"}. I'm in touch with the opposing captain and will text as soon as we have a final call.`
        };
      }

      return {
        title: "Custom Team Announcement",
        recipients,
        body: `Hey ${teamName} — `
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
          body: `Hey ${firstName}! Quick check-in${matchInfo} — are you still good to play?`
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
          body: `Hey everyone! We have an open spot for our ${M.formatMatchDate(match.date)} (${M.formatTime12h(match.time)}) match vs ${match.opponent} at ${match.location || "TBD"}. Any chance you can jump in? First to reply gets the court!`
        };
      }

      if (templateId === "confirm" && match) {
        return {
          title: "Lineup Confirmation Check",
          recipients: lineupPlayers,
          body: `Hey lineup crew! Confirming everyone is still locked in for ${M.formatMatchDate(match.date)} at ${M.formatTime12h(match.time)} vs ${match.opponent} (${match.location || "TBD"}). Please give a quick thumbs up!`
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
    const ourCaptains = (players || []).filter((p) => p.active !== false && p.isCaptain);
    const oppAndTeamCaptains = oppRecipients.concat(ourCaptains);
    const oppFirst = match && match.opposingCaptainName ? match.opposingCaptainName.split(" ")[0] : "Captain";
    const dateStr = match ? M.formatMatchDate(match.date) : "this weekend";
    const timeStr = match ? M.formatTime12h(match.time) : "";

    if (templateId === "opp_lineup" && match) {
      const lineupBlock = formatLineupText(match, season, players, teamName, {
        includeRatings: false,
        includeNotes: false,
        forOpposingCaptain: true
      });
      return {
        title: "Exchange Lineups",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, here is our lineup for ${dateStr} (${timeStr}):\n\n${lineupBlock}\n\nReady to exchange whenever you are!`
      };
    }

    if (templateId === "opp_rain" && match) {
      return {
        title: "Weather / Reschedule Check",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, this is the captain of ${teamName}. Checking in on the weather forecast for our ${dateStr} (${timeStr}) match at ${match.location || "the courts"}. How are the courts looking on your end?`
      };
    }

    if (templateId === "opp_thanks" && match) {
      return {
        title: "Post-Match Thank You",
        recipients: oppAndTeamCaptains,
        body: `Hi ${oppFirst}, thanks for a great match today! I'll enter/confirm scores on TennisLink shortly. Good luck with the rest of your season!`
      };
    }

    // Default: Pre-match confirmation
    const isHome = !match || match.homeAway === "Home";
    const detailLine = isHome
      ? `We'll have courts reserved at ${match ? (match.location || team.homeFacility || "our home facility") : "our home facility"} and new cans of balls ready.`
      : `Just confirming court location (${match ? (match.location || "TBD") : "TBD"}), guest court fees if any, and warm-up court availability.`;

    return {
      title: "Pre-Match Confirmation",
      recipients: oppAndTeamCaptains,
      body: `Hi ${oppFirst}! This is the captain of ${teamName} confirming our USTA match on ${dateStr} at ${timeStr} (${match ? match.homeAway : "Home"} vs ${match ? match.opponent : "your team"}). ${detailLine} Looking forward to a fun match!`
    };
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
    copyToClipboard
  };
})(window);

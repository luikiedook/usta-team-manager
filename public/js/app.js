(function (global) {
  "use strict";

  const M = global.CourtSideModels;
  const WX = global.CourtSideWeather;
  const TL = global.CourtSideTennisLink;
  const MSG = global.CourtSideMessaging;

  const store = new global.CourtSideStore();
  const PREFS_KEY = "courtside_usta_prefs_v1";

  function loadUserPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        largeText: Boolean(parsed.largeText),
        sharedTeams: parsed.sharedTeams && typeof parsed.sharedTeams === "object" ? parsed.sharedTeams : {},
        dismissedSetupTeams: parsed.dismissedSetupTeams && typeof parsed.dismissedSetupTeams === "object" ? parsed.dismissedSetupTeams : {}
      };
    } catch (_) {
      return { largeText: false, sharedTeams: {}, dismissedSetupTeams: {} };
    }
  }

  function saveUserPrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {}
  }

  const savedPrefs = loadUserPrefs();

  const ui = {
    isLoading: true,
    largeText: Boolean(savedPrefs.largeText),
    justCreatedTeam: false,
    dismissedDemoTour: false,
    scorecardDirty: false,
    savedPlayerPrefId: "",
    pendingStoreRender: false,
    pendingRenderTimer: null,
    directUserAction: false,
    isTouchingMain: false,
    scrollCooldownUntil: 0,
    savedScrollByKey: {},
    lastRenderContextKey: "",
    pendingAnchorSelector: "",
    autoFillMode: "fair",
    manifestBlobUrl: "",
    manifestTeamKey: "",
    activeTab: "schedule",
    selectedMatchId: "",
    scoreMatchId: "",
    matchSubTab: "lineup", // "availability" | "lineup" | "scores"
    availViewMode: "auto", // "auto" | "my" | "grid"
    scheduleFilter: "upcoming", // "upcoming" | "past"
    skippedWelcome: false,
    savedMatchIds: {}, // matchId -> timestamp for inline "Saved ✓" badge
    weatherRequestedKeys: new Set(),
    lineupOpts: {
      includeRatings: false,
      includeNotes: true,
      forOpposingCaptain: false
    },
    rosterSearch: "",
    rosterFilter: "all",
    msgAudience: "team", // "team" | "players" | "opposing"
    msgTemplateId: "availability",
    msgMatchId: "",
    msgSinglePlayerId: "",
    msgIncludeWeather: true,
    msgUserEdited: false,
    msgBody: "",
    msgExcludedIds: new Set(),
    syncSubTab: "schedule", // "schedule" | "roster"
    syncPasteText: "",
    syncPreview: null,
    session: store.getSession()
  };

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message) {
    const region = document.getElementById("toastRegion");
    if (!region) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    region.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function getActiveSeason() {
    const s = store.state;
    return s.seasons.find((x) => x.id === s.team.activeSeasonId) || s.seasons[0];
  }

  function getSeasonMatches() {
    const season = getActiveSeason();
    if (!season) return [];
    return store.state.matches
      .filter((m) => m.seasonId === season.id)
      .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
  }

  function getUpcomingMatches() {
    const matches = getSeasonMatches();
    const scheduled = matches.filter((m) => !M.isMatchPast(m));
    return scheduled.length ? scheduled : matches;
  }

  function applyTextSizePref() {
    document.documentElement.classList.toggle("text-large", Boolean(ui.largeText));
    const btn = document.getElementById("btnTextSizeToggle");
    if (btn) {
      btn.textContent = ui.largeText ? "🔍 Normal Text (A)" : "🔍 Larger Text (A+)";
    }
  }

  function updateOfflineBanner() {
    const banner = document.getElementById("offlineBanner");
    if (!banner) return;
    banner.hidden = global.navigator && global.navigator.onLine === false ? false : true;
  }

  async function runSave(actionFn, errLabel) {
    try {
      ui.directUserAction = true;
      let promise;
      try {
        promise = actionFn();
      } finally {
        ui.directUserAction = false;
      }
      await promise;
      return true;
    } catch (err) {
      console.error(errLabel || "Save error:", err);
      const msg = err && err.message ? err.message : String(err || "Unknown error");
      showToast(`${errLabel || "Could not save"} — check your connection (${msg.slice(0, 60)})`);
      return false;
    }
  }

  function instantScrollWindowTo(left, top) {
    try {
      if (typeof global.scrollTo === "function") {
        global.scrollTo({ left, top, behavior: "instant" });
      }
    } catch (_) {
      if (typeof global.scrollTo === "function") {
        global.scrollTo(left, top);
      }
    }
  }

  function isUserActivelyScrollingMain() {
    return Boolean(ui.isTouchingMain || Date.now() < ui.scrollCooldownUntil);
  }

  function schedulePendingStoreRender(delayMs) {
    if (ui.pendingRenderTimer) clearTimeout(ui.pendingRenderTimer);
    ui.pendingRenderTimer = setTimeout(() => {
      ui.pendingRenderTimer = null;
      if (!ui.pendingStoreRender || ui.isLoading) return;
      if (isUserActivelyEditing() || isUserActivelyScrollingMain()) {
        schedulePendingStoreRender(180);
        return;
      }
      ui.pendingStoreRender = false;
      renderMain();
    }, typeof delayMs === "number" ? delayMs : 140);
  }

  function requestBackgroundMainRender() {
    if (ui.isLoading) return;
    if (isUserActivelyEditing() || isUserActivelyScrollingMain()) {
      ui.pendingStoreRender = true;
      schedulePendingStoreRender(180);
      return;
    }
    renderMain();
  }

  function syncSessionFromStore() {
    ui.session = store.getSession(store.activeTeamId);
  }

  function scrollToTop() {
    try {
      if (typeof global.scrollTo === "function") {
        global.scrollTo({ top: 0, behavior: "instant" });
      }
    } catch (_) {
      try {
        global.scrollTo(0, 0);
      } catch (__) {}
    }
  }

  function getActiveTeamPrefKey() {
    return (store.state && store.state.team && store.state.team.id) || store.activeTeamId || "";
  }

  function isTeamLinkShared() {
    const key = getActiveTeamPrefKey();
    return Boolean(key && savedPrefs.sharedTeams && savedPrefs.sharedTeams[key]);
  }

  function markTeamLinkShared() {
    const key = getActiveTeamPrefKey();
    if (!key || key === "demo-team") return;
    if (!savedPrefs.sharedTeams) savedPrefs.sharedTeams = {};
    if (!savedPrefs.sharedTeams[key]) {
      savedPrefs.sharedTeams[key] = true;
      saveUserPrefs(savedPrefs);
    }
  }

  function isSetupChecklistDismissed() {
    const key = getActiveTeamPrefKey();
    return Boolean(key && savedPrefs.dismissedSetupTeams && savedPrefs.dismissedSetupTeams[key]);
  }

  function dismissSetupChecklist() {
    const key = getActiveTeamPrefKey();
    if (!key) return;
    if (!savedPrefs.dismissedSetupTeams) savedPrefs.dismissedSetupTeams = {};
    savedPrefs.dismissedSetupTeams[key] = true;
    saveUserPrefs(savedPrefs);
  }

  function resetTeamUiState() {
    Object.values(ui.savedMatchIds).forEach((t) => clearTimeout(t));
    ui.savedMatchIds = {};
    ui.selectedMatchId = "";
    ui.scoreMatchId = "";
    ui.matchSubTab = "lineup";
    ui.availViewMode = "auto";
    ui.scheduleFilter = "upcoming";
    ui.skippedWelcome = false;
    ui.scorecardDirty = false;
    ui.savedPlayerPrefId = "";
    ui.weatherRequestedKeys.clear();
    ui.rosterSearch = "";
    ui.rosterFilter = "all";
    ui.msgAudience = "team";
    ui.msgTemplateId = "availability";
    ui.msgMatchId = "";
    ui.msgSinglePlayerId = "";
    ui.msgUserEdited = false;
    ui.msgBody = "";
    ui.msgExcludedIds = new Set();
    ui.syncPasteText = "";
    ui.syncPreview = null;
    ui.dismissedDemoTour = false;
    ui.savedScrollByKey = {};
    ui.lastRenderContextKey = "";
    ui.pendingAnchorSelector = "";
  }

  function getSuggestedSeason() {
    const now = new Date();
    const m = now.getMonth(); // 0=Jan..11=Dec
    const y = now.getFullYear();
    if (m <= 1) return { name: `Spring ${y}`, type: "spring", singles: 2, doubles: 3 };
    if (m <= 4) return { name: `Summer ${y}`, type: "summer", singles: 2, doubles: 3 };
    if (m <= 7) return { name: `Fall ${y}`, type: "fall", singles: 2, doubles: 3 };
    if (m <= 10) return { name: `Winter ${y}-${String((y + 1) % 100).padStart(2, "0")}`, type: "winter", singles: 1, doubles: 4 };
    return { name: `Winter ${y + 1}`, type: "winter", singles: 1, doubles: 4 };
  }

  function openSwitchTeamDialog() {
    const recent = store.getRecentTeams();
    const curId = store.activeTeamId;
    openDialog(
      "Switch Team",
      `<p class="section-sub" style="margin:0 0 14px">Jump between teams you've opened on this device.</p>
       <div class="recent-teams-list">
         ${recent
           .map(
             (t) => `<div class="recent-team-row">
               <button type="button" class="recent-team-btn ${t.id === curId ? "is-current" : ""}" data-modal-switch-team="${esc(t.id)}">
                 <div>
                   <div class="recent-team-name">${esc(t.name || t.id)}</div>
                   <div class="recent-team-slug">?team=${esc(t.id)}</div>
                 </div>
                 <span class="recent-team-arrow">${t.id === curId ? "Current" : "Open →"}</span>
               </button>
             </div>`
           )
           .join("")}
       </div>
       <div class="btn-row" style="justify-content:space-between;margin-top:16px">
         <button type="button" class="btn btn-sm" id="btnSwitchModalHome">Home / Open Another</button>
         ${store.canUseCloud() ? `<button type="button" class="btn btn-primary btn-sm" id="btnSwitchModalCreate">+ Create Team</button>` : ""}
       </div>`,
      (body) => {
        body.querySelectorAll("[data-modal-switch-team]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const tid = btn.getAttribute("data-modal-switch-team");
            closeDialog();
            if (tid === store.activeTeamId) return;
            resetTeamUiState();
            ui.justCreatedTeam = false;
            ui.isLoading = true;
            renderAll();
            const ok = await store.openTeamById(tid, { updateUrl: true });
            syncSessionFromStore();
            ui.isLoading = false;
            if (ok) {
              ui.activeTab = "schedule";
              refreshMsgDraft();
            }
            renderAll();
          });
        });
        const homeBtn = body.querySelector("#btnSwitchModalHome");
        if (homeBtn) {
          homeBtn.addEventListener("click", () => {
            closeDialog();
            resetTeamUiState();
            ui.justCreatedTeam = false;
            store.openLanding();
            renderAll();
          });
        }
        const createBtn = body.querySelector("#btnSwitchModalCreate");
        if (createBtn) {
          createBtn.addEventListener("click", () => {
            closeDialog();
            openCreateTeamDialog();
          });
        }
      }
    );
  }

  function getShareUrl() {
    const url = new URL(global.location.href);
    url.searchParams.delete("home");
    const activeTeam =
      (store.state && store.state.team && store.state.team.id) ||
      store.activeTeamId ||
      store.getDefaultTeamId();
    if (activeTeam && activeTeam !== "demo-team") {
      url.searchParams.set("team", activeTeam);
    } else {
      url.searchParams.delete("team");
    }
    return url.toString();
  }

  function getUstaPageUrl() {
    const season = getActiveSeason();
    const isCustom = (u) => {
      const s = String(u || "").trim();
      return Boolean(s && s !== M.DEFAULT_USTA_URL);
    };
    const sUrl = season && isCustom(season.tennisLinkUrl) ? season.tennisLinkUrl.trim() : "";
    const tUrl = store.state && store.state.team && isCustom(store.state.team.tennisLinkUrl) ? store.state.team.tennisLinkUrl.trim() : "";
    return sUrl || tUrl || M.DEFAULT_USTA_URL;
  }

  function ensureSelectedMatches() {
    const matches = getSeasonMatches();
    const upcoming = getUpcomingMatches();
    if (!matches.some((m) => m.id === ui.selectedMatchId)) {
      ui.selectedMatchId = (upcoming[0] || matches[0] || {}).id || "";
    }
    if (!matches.some((m) => m.id === ui.scoreMatchId)) {
      const completed = matches.filter((m) => m.status === "completed");
      ui.scoreMatchId = (completed[completed.length - 1] || upcoming[0] || matches[0] || {}).id || "";
    }
    if (!matches.some((m) => m.id === ui.msgMatchId)) {
      ui.msgMatchId = (upcoming[0] || matches[0] || {}).id || "";
    }
    if (!ui.msgSinglePlayerId && store.state.players.length) {
      ui.msgSinglePlayerId = store.state.players[0].id;
    }
  }

  function requestMatchWeather(match) {
    if (!WX || !match || !match.date) return null;
    const cached = WX.getCachedMatchWeather(match);
    if (cached) return cached;

    const key = WX.getMatchWeatherKey(match);
    if (key && !ui.weatherRequestedKeys.has(key)) {
      ui.weatherRequestedKeys.add(key);
      WX.fetchMatchWeather(match, store.state.team, store.state.players).then(() => {
        if (ui.isLoading) return;
        if (ui.activeTab === "schedule") {
          requestBackgroundMainRender();
        } else if (ui.activeTab === "messaging" && ui.msgMatchId === match.id) {
          if (ui.msgAudience === "team" && ui.msgTemplateId === "reminder" && ui.msgIncludeWeather && !ui.msgUserEdited) {
            refreshMsgDraft();
          }
          const activeEl = document.activeElement;
          if (!activeEl || activeEl.id !== "msgComposerBody") {
            requestBackgroundMainRender();
          }
        }
      });
    }
    return null;
  }

  function getSavedTemplates() {
    return (store.state && Array.isArray(store.state.messageTemplates)) ? store.state.messageTemplates : [];
  }

  function getSelectedSavedTemplate() {
    if (!String(ui.msgTemplateId || "").startsWith("saved:")) return null;
    const id = ui.msgTemplateId.slice(6);
    return getSavedTemplates().find((t) => t.id === id) || null;
  }

  function buildActiveMsgTemplateData(match, season, weatherSummary) {
    const savedTpl = getSelectedSavedTemplate();
    const baseTemplateId = savedTpl
      ? (ui.msgAudience === "players" ? "lineup" : ui.msgAudience === "opposing" ? "opp_confirm" : "custom")
      : ui.msgTemplateId;

    const tpl = MSG.buildTemplate({
      audience: ui.msgAudience,
      templateId: baseTemplateId,
      team: store.state.team,
      season,
      match,
      upcomingMatches: getUpcomingMatches(),
      players: store.state.players,
      availability: store.state.availability,
      shareUrl: getShareUrl(),
      singlePlayerId: ui.msgSinglePlayerId,
      currentPlayerId: ui.session.currentPlayerId,
      weatherSummary
    });

    if (savedTpl) {
      return {
        ...tpl,
        title: savedTpl.title,
        defaultExcludedIds: [],
        body: MSG.renderCustomTemplateBody(savedTpl.body, {
          match,
          team: store.state.team,
          season,
          players: store.state.players,
          currentPlayerId: ui.session.currentPlayerId,
          shareUrl: getShareUrl(),
          weatherSummary
        })
      };
    }
    return tpl;
  }

  function refreshMsgDraft() {
    if (!store.state || store.viewState !== "team") return;
    ensureSelectedMatches();
    const season = getActiveSeason();
    const match = getSeasonMatches().find((m) => m.id === ui.msgMatchId) || null;
    const wx = match ? requestMatchWeather(match) : null;
    const weatherSummary =
      ui.msgIncludeWeather && wx && wx.status === "ok" ? wx.summaryText : "";
    const tpl = buildActiveMsgTemplateData(match, season, weatherSummary);
    ui.msgBody = tpl.body;
    ui.msgUserEdited = false;
    ui.msgExcludedIds = new Set(Array.isArray(tpl.defaultExcludedIds) ? tpl.defaultExcludedIds : []);
  }

  function openSaveTemplateDialog(existingTpl) {
    const isEdit = Boolean(existingTpl);
    const defaultAud = existingTpl ? existingTpl.audience : "all";
    const initialBody = existingTpl ? existingTpl.body : (ui.msgBody || "");
    const placeholders = [
      { tok: "{date}", label: "Match Date" },
      { tok: "{time}", label: "Match Time" },
      { tok: "{warmup}", label: "Warm-up Time" },
      { tok: "{opponent}", label: "Opponent" },
      { tok: "{location}", label: "Facility" },
      { tok: "{opp_captain}", label: "Opp Captain" },
      { tok: "{captains}", label: "Our Captain(s)" },
      { tok: "{balls}", label: "Match Balls" }
    ];

    openDialog(
      isEdit ? "Edit Saved Template" : "Save Reusable Message Template",
      `<p class="section-sub" style="margin:0 0 12px">Save messages you reuse often (like staggered 3-court start times, gate codes, or club parking instructions). Syncs automatically with your co-captain.</p>
       <form id="saveTplForm" class="form-grid">
         <div class="form-field full">
           <label for="tplTitleInput">Template Name *</label>
           <input id="tplTitleInput" class="input" maxlength="60" value="${esc(existingTpl ? existingTpl.title : "")}" placeholder="e.g., 3-Court Staggered Start" required />
         </div>
         <div class="form-field full">
           <label for="tplAudSelect">Show Under Audience</label>
           <select id="tplAudSelect" class="select">
             <option value="all" ${defaultAud === "all" ? "selected" : ""}>All Audiences (Team, Lineup &amp; Opposing Captain)</option>
             <option value="team" ${defaultAud === "team" ? "selected" : ""}>Whole Team Only</option>
             <option value="players" ${defaultAud === "players" ? "selected" : ""}>Lineup &amp; Players Only</option>
             <option value="opposing" ${defaultAud === "opposing" ? "selected" : ""}>Opposing Captain Only</option>
           </select>
         </div>
         <div class="form-field full">
           <label for="tplBodyInput">Template Text *</label>
           <textarea id="tplBodyInput" class="textarea" rows="6" maxlength="1500" placeholder="Type your reusable message..." required>${esc(initialBody)}</textarea>
           <div class="placeholder-chips" style="margin-top:8px">
             <span style="font-size:0.76rem;color:var(--ink-500);font-weight:700">Tap to insert auto-fill:</span>
             ${placeholders.map((p) => `<button type="button" class="chip-token-btn" data-insert-token="${esc(p.tok)}" title="Auto-fills ${esc(p.label)} for the selected match">${esc(p.tok)}</button>`).join("")}
           </div>
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <div>${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="btnDlgDelTpl">Delete Template</button>` : ""}</div>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">${isEdit ? "Save Changes" : "⭐ Save Template"}</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const ta = body.querySelector("#tplBodyInput");
        body.querySelectorAll("[data-insert-token]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const tok = btn.getAttribute("data-insert-token");
            const start = ta.selectionStart != null ? ta.selectionStart : ta.value.length;
            const end = ta.selectionEnd != null ? ta.selectionEnd : ta.value.length;
            ta.value = ta.value.slice(0, start) + tok + ta.value.slice(end);
            ta.focus();
            ta.setSelectionRange(start + tok.length, start + tok.length);
          });
        });

        const delBtn = body.querySelector("#btnDlgDelTpl");
        if (delBtn && existingTpl) {
          delBtn.addEventListener("click", async () => {
            if (!global.confirm(`Delete saved template "${existingTpl.title}"?`)) return;
            const ok = await runSave(() => store.deleteMessageTemplate(existingTpl.id), "Could not delete template");
            if (!ok) return;
            const defaults = { team: "availability", players: "lineup", opposing: "opp_confirm" };
            ui.msgTemplateId = defaults[ui.msgAudience] || "availability";
            refreshMsgDraft();
            closeDialog();
            renderMain();
            showToast("Template deleted");
          });
        }

        body.querySelector("#saveTplForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const title = body.querySelector("#tplTitleInput").value.trim();
          const audience = body.querySelector("#tplAudSelect").value;
          const text = ta.value.trim();
          if (!title || !text) return;
          let saved;
          const ok = await runSave(async () => {
            saved = await store.upsertMessageTemplate({
              id: existingTpl ? existingTpl.id : undefined,
              title,
              audience,
              body: text
            });
          }, "Could not save template");
          if (!ok || !saved) return;
          if (audience !== "all" && audience !== ui.msgAudience) {
            ui.msgAudience = audience;
          }
          ui.msgTemplateId = `saved:${saved.id}`;
          refreshMsgDraft();
          closeDialog();
          renderMain();
          showToast(isEdit ? `Updated template "${saved.title}"` : `Saved template "${saved.title}"!`);
        });
      }
    );
  }

  // ---- Dialog Helper ----
  function openDialog(title, bodyHtml, onBind) {
    const dlg = document.getElementById("appDialog");
    document.getElementById("dialogTitle").textContent = title;
    const body = document.getElementById("dialogBody");
    body.innerHTML = bodyHtml;
    if (typeof onBind === "function") onBind(body, dlg);
    if (!dlg.open) dlg.showModal();
  }

  function closeDialog() {
    const dlg = document.getElementById("appDialog");
    if (dlg.open) dlg.close();
  }

  function promptCaptainPin(onSuccess) {
    const hint = store.mode !== "firebase" && store.state.team.defaultPinHint
      ? `<p class="callout" style="margin:0 0 14px">Demo Captain PIN is <strong>${esc(store.state.team.defaultPinHint)}</strong>. You can customize this anytime under Admin.</p>`
      : "";

    openDialog(
      "Unlock Captain Mode",
      `${hint}
       <form id="pinForm" class="form-grid">
         <div class="form-field full">
           <label for="pinInput">Captain PIN</label>
           <input id="pinInput" class="input" type="password" inputmode="numeric" autocomplete="off" placeholder="Enter 4+ digit PIN" required />
         </div>
         <div id="pinErr" class="form-field full" style="color:var(--red);font-size:0.84rem;font-weight:700;display:none"></div>
         <div class="form-field full btn-row" style="justify-content:flex-end">
           <button type="button" class="btn" data-close-dlg>Cancel</button>
           <button type="submit" class="btn btn-primary">Unlock Captain Mode</button>
         </div>
       </form>`,
      (body) => {
        const input = body.querySelector("#pinInput");
        setTimeout(() => input && input.focus(), 40);
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        body.querySelector("#pinForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const ok = await store.verifyCaptainPin(input.value);
          if (ok) {
            ui.session.isCaptainUnlocked = true;
            store.saveSession(ui.session);
            store.logAnalyticsEvent("captain_unlocked");
            closeDialog();
            showToast("Captain Mode unlocked");
            renderAll();
            if (typeof onSuccess === "function") onSuccess();
          } else {
            const err = body.querySelector("#pinErr");
            err.textContent = "Incorrect PIN. Try again.";
            err.style.display = "block";
            input.select();
          }
        });
      }
    );
  }

  function promptTeammatePasscode(onSuccess) {
    openDialog(
      "Unlock Team Texting",
      `<p class="section-sub" style="margin:0 0 14px">Enter the 4-digit Team Passcode from your captain to start group texts. Saved on this phone so you only enter it once.</p>
       <form id="memberPinForm" class="form-grid">
         <div class="form-field full">
           <label for="memberPinInput">Team Passcode</label>
           <input id="memberPinInput" class="input" type="password" inputmode="numeric" autocomplete="off" placeholder="Enter Team Passcode" required />
         </div>
         <div id="memberPinErr" class="form-field full" style="color:var(--red);font-size:0.84rem;font-weight:700;display:none"></div>
         <div class="form-field full btn-row" style="justify-content:flex-end">
           <button type="button" class="btn" data-close-dlg>Cancel</button>
           <button type="submit" class="btn btn-primary" id="memberPinSubmitBtn">Unlock Texting</button>
         </div>
       </form>`,
      (body) => {
        const input = body.querySelector("#memberPinInput");
        const err = body.querySelector("#memberPinErr");
        const submitBtn = body.querySelector("#memberPinSubmitBtn");
        setTimeout(() => input && input.focus(), 40);
        const closeBtn = body.querySelector("[data-close-dlg]");
        if (closeBtn) closeBtn.addEventListener("click", closeDialog);
        body.querySelector("#memberPinForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          err.style.display = "none";
          submitBtn.disabled = true;
          submitBtn.textContent = "Checking...";
          try {
            const ok = await store.verifyTeammatePasscode(input.value);
            if (ok) {
              syncSessionFromStore();
              store.logAnalyticsEvent("teammate_messaging_unlocked");
              closeDialog();
              showToast("Team texting unlocked on this phone");
              if (typeof onSuccess === "function") onSuccess();
            } else {
              err.textContent = "Incorrect Team Passcode. Ask your captain and try again.";
              err.style.display = "block";
              submitBtn.disabled = false;
              submitBtn.textContent = "Unlock Texting";
              input.select();
            }
          } catch (ex) {
            err.textContent = `Could not verify passcode: ${ex && ex.message ? ex.message : ex}`;
            err.style.display = "block";
            submitBtn.disabled = false;
            submitBtn.textContent = "Unlock Texting";
          }
        });
      }
    );
  }

  function openTeammateMessageDialog({ mode, match }) {
    if (!store.state || !store.state.team) return;
    const isCap = ui.session.isCaptainUnlocked;
    const enabled = Boolean(store.state.team.teammateMessagingEnabled);
    if (!isCap && !enabled) {
      showToast("Teammate group texting hasn't been enabled by your captain yet.");
      return;
    }
    if (!isCap && store.mode === "firebase" && !ui.session.isTeammateMessagingUnlocked) {
      promptTeammatePasscode(() => openTeammateMessageDialog({ mode, match }));
      return;
    }

    const meId = ui.session.currentPlayerId;
    const activePlayers = store.state.players.filter((p) => p.active !== false);
    const assignedIds = mode === "lineup" && match ? M.getAssignedPlayerIds(match) : new Set();

    const baseList =
      mode === "lineup" && match
        ? activePlayers.filter((p) => assignedIds.has(p.id) || p.isCaptain)
        : activePlayers;

    // Auto-exclude the sender's own phone/player ID
    const recipients = baseList
      .filter((p) => !meId || p.id !== meId)
      .slice()
      .sort((a, b) => (b.isCaptain ? 1 : 0) - (a.isCaptain ? 1 : 0) || a.name.localeCompare(b.name));

    const excludedIds = new Set();
    const isLineupMode = mode === "lineup" && Boolean(match);
    const modalTitle = isLineupMode
      ? `Text Lineup — vs ${match.opponent}`
      : `Text Team — ${store.state.team.name || "Roster"}`;
    const subject = isLineupMode
      ? `${M.formatMatchDate(match.date)} vs ${match.opponent}`
      : (store.state.team.name || "Team Group Text");

    openDialog(
      modalTitle,
      `<p class="section-sub" style="margin:0 0 12px">
         ${
           isLineupMode
             ? "Includes everyone playing in this lineup plus team captains. Tap any name to include or exclude."
             : "Tap any name to include or exclude. Your own number is automatically excluded."
         }
       </p>
       <div id="tmRecipChips" class="recipient-chips" style="margin-bottom:10px"></div>
       <div id="tmMissingWarn" class="callout callout-warn" style="display:none;margin-bottom:10px;padding:9px 12px;font-size:0.82rem"></div>
       <div class="form-field full" style="margin-bottom:12px">
         <label for="tmMsgBody">Message (optional)</label>
         <textarea id="tmMsgBody" class="textarea" rows="3" maxlength="800" placeholder="Type a message, or leave blank to type directly in your Messages app..."></textarea>
       </div>
       <div class="btn-row" style="justify-content:space-between;align-items:center">
         <button type="button" class="btn btn-sm" id="btnTmCopyPhones">📋 Copy Numbers</button>
         <div class="btn-row">
           <button type="button" class="btn btn-sm" data-close-dlg>Close</button>
           <a class="btn btn-sm btn-primary" id="btnTmOpenSms" href="#">💬 Open in Messages App</a>
         </div>
       </div>`,
      (body) => {
        const chipsWrap = body.querySelector("#tmRecipChips");
        const warnBox = body.querySelector("#tmMissingWarn");
        const msgInput = body.querySelector("#tmMsgBody");
        const copyBtn = body.querySelector("#btnTmCopyPhones");
        const smsLink = body.querySelector("#btnTmOpenSms");
        const closeBtn = body.querySelector("[data-close-dlg]");
        if (closeBtn) closeBtn.addEventListener("click", closeDialog);

        const getSelected = () => recipients.filter((r) => !excludedIds.has(r.id));

        const syncModalUi = () => {
          chipsWrap.innerHTML = recipients.length
            ? recipients
                .map((r) => {
                  const inc = !excludedIds.has(r.id);
                  const hasPh = Boolean(M.normalizePhone(r.phone));
                  const capTag = isLineupMode && r.isCaptain && !assignedIds.has(r.id) ? " (Cap)" : "";
                  return `<button type="button" class="recipient-chip ${inc ? "selected" : ""}" data-tm-recip="${esc(r.id)}">
                    <span>${inc ? "✓" : "+"}</span>
                    <span>${esc(r.name)}${capTag}</span>
                    ${hasPh ? "" : `<span style="color:#B45309;font-weight:700">(⚠️ no phone)</span>`}
                  </button>`;
                })
                .join("")
            : `<span style="color:var(--ink-500);font-size:0.84rem">No other teammates found.</span>`;

          chipsWrap.querySelectorAll("[data-tm-recip]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const id = btn.getAttribute("data-tm-recip");
              if (excludedIds.has(id)) excludedIds.delete(id);
              else excludedIds.add(id);
              syncModalUi();
            });
          });

          const selected = getSelected();
          const phones = selected.map((r) => r.phone).filter((ph) => Boolean(M.normalizePhone(ph)));
          const missing = selected.filter((r) => !M.normalizePhone(r.phone));

          if (missing.length > 0) {
            warnBox.style.display = "block";
            warnBox.innerHTML = `⚠️ <strong>Missing phone number:</strong> ${esc(missing.map((r) => r.name).join(", "))} won't be included in the group text.`;
          } else {
            warnBox.style.display = "none";
          }

          copyBtn.textContent = `📋 Copy Numbers (${phones.length})`;
          smsLink.textContent = `💬 Open in Messages App (${phones.length})`;
          smsLink.setAttribute("href", MSG.buildSmsUri(phones, msgInput.value, subject));
        };

        msgInput.addEventListener("input", () => {
          const phones = getSelected().map((r) => r.phone).filter((ph) => Boolean(M.normalizePhone(ph)));
          smsLink.setAttribute("href", MSG.buildSmsUri(phones, msgInput.value, subject));
        });

        smsLink.addEventListener("click", (e) => {
          const phones = getSelected().map((r) => r.phone).filter((ph) => Boolean(M.normalizePhone(ph)));
          if (!phones.length) {
            e.preventDefault();
            showToast("No phone numbers available for the selected teammates.");
            return;
          }
          store.logAnalyticsEvent("teammate_sms_opened", { mode: isLineupMode ? "lineup" : "team", count: phones.length });
        });

        copyBtn.addEventListener("click", async () => {
          const phones = getSelected()
            .map((r) => M.formatPhoneDisplay(r.phone))
            .filter(Boolean);
          if (!phones.length) {
            showToast("No phone numbers found for the selected teammates.");
            return;
          }
          await MSG.copyToClipboard(phones.join(", "));
          showToast(`Copied ${phones.length} phone number${phones.length === 1 ? "" : "s"}!`);
        });

        syncModalUi();
      }
    );
  }

  function nextAvailabilityStatus(current) {
    if (current === "available") return "maybe";
    if (current === "maybe") return "unavailable";
    return "available";
  }

  function getPlayerCourtInMatch(match, playerId) {
    if (!match || !match.lineup || !playerId) return null;
    if (!M.isLineupVisible(match, ui.session.isCaptainUnlocked)) return null;
    for (const [slotKey, arr] of Object.entries(match.lineup)) {
      if (Array.isArray(arr) && arr.includes(playerId)) {
        const partnerId = arr.find((id) => id && id !== playerId && id !== M.DEFAULT_LINE_MARKER);
        const partner = partnerId ? store.state.players.find((p) => p.id === partnerId) : null;
        return { key: slotKey, partnerName: partner ? partner.name : "" };
      }
    }
    return null;
  }

  function syncDynamicTeamManifest() {
    try {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link || typeof Blob === "undefined" || !global.URL || typeof global.URL.createObjectURL !== "function") return;
      const teamId =
        store.viewState === "team" && store.state && store.state.team
          ? store.cleanTeamId(store.state.team.id || store.activeTeamId)
          : "";
      const teamName = (store.state && store.state.team && store.state.team.name) || "CourtSide";
      const nextKey = teamId && teamId !== "demo-team" ? `${teamId}|${teamName}` : "default";
      if (ui.manifestTeamKey === nextKey) return;
      ui.manifestTeamKey = nextKey;

      if (ui.manifestBlobUrl) {
        try { global.URL.revokeObjectURL(ui.manifestBlobUrl); } catch (_) {}
        ui.manifestBlobUrl = "";
      }

      if (nextKey === "default") {
        link.setAttribute("href", "manifest.json?v=40");
        return;
      }

      const origin = (global.location && global.location.origin && global.location.origin !== "null")
        ? global.location.origin
        : "https://tennis-league.web.app";
      const manifestObj = {
        name: `${teamName} — CourtSide`,
        short_name: String(teamName).slice(0, 14) || "CourtSide",
        description: "League tennis schedule, availability, lineups, and match scores.",
        start_url: `${origin}/?team=${encodeURIComponent(teamId)}`,
        scope: `${origin}/`,
        display: "standalone",
        background_color: "#0B1F3A",
        theme_color: "#0B1F3A",
        icons: [
          { src: `${origin}/icon-192.png?v=40`, sizes: "192x192", type: "image/png", purpose: "any" },
          { src: `${origin}/icon-512.png?v=40`, sizes: "512x512", type: "image/png", purpose: "any maskable" }
        ]
      };
      const blob = new Blob([JSON.stringify(manifestObj)], { type: "application/manifest+json" });
      ui.manifestBlobUrl = global.URL.createObjectURL(blob);
      link.setAttribute("href", ui.manifestBlobUrl);
    } catch (_) {}
  }

  function getSeasonRecordsById(matches, season) {
    return M.getSeasonScoreSummary(matches, season, store.state.players).playerRecordsById || {};
  }

  function formatRecordText(rec) {
    const w = rec ? rec.wins : 0;
    const l = rec ? rec.losses : 0;
    return `${w}-${l}`;
  }

  function formatRecordBadgeHtml(rec) {
    const w = rec ? rec.wins : 0;
    const l = rec ? rec.losses : 0;
    const cls = w + l === 0 ? "badge-muted" : w > l ? "badge-win" : l > w ? "badge-loss" : "badge-format";
    return `<span class="badge ${cls} tabular" title="Season record">${w}-${l}</span>`;
  }

  function getEffectiveAvailViewMode() {
    if (ui.availViewMode === "my" || ui.availViewMode === "grid") return ui.availViewMode;
    return ui.session.isCaptainUnlocked ? "grid" : "my";
  }

  function markMatchSaved(matchId) {
    if (!matchId) return;
    if (ui.savedMatchIds[matchId]) {
      clearTimeout(ui.savedMatchIds[matchId]);
    }
    ui.savedMatchIds[matchId] = setTimeout(() => {
      delete ui.savedMatchIds[matchId];
      if (!ui.isLoading) requestBackgroundMainRender();
    }, 3500);
  }

  function shouldShowWelcomeScreen() {
    return Boolean(
      !ui.isLoading &&
      store.state &&
      Array.isArray(store.state.players) &&
      store.state.players.length > 0 &&
      !ui.session.currentPlayerId &&
      !ui.session.isCaptainUnlocked &&
      !ui.skippedWelcome
    );
  }

  function openPlayerPickerDialog() {
    const players = (store.state ? store.state.players : [])
      .filter((p) => p.active !== false)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
    const currentId = ui.session.currentPlayerId;

    openDialog(
      "Who are you?",
      `<p class="section-sub" style="margin:0 0 14px;font-size:0.95rem">Tap your name below. Your phone will remember you automatically.</p>
       <div class="welcome-name-grid">
         ${players
           .map(
             (p) =>
               `<button type="button" class="welcome-name-btn ${p.id === currentId ? "is-selected" : ""}" data-pick-player="${esc(p.id)}">
                 <span>${esc(p.name)}</span>
                 ${p.id === currentId ? `<span class="badge badge-home">You</span>` : ""}
               </button>`
           )
           .join("")}
       </div>
       ${
         currentId
           ? `<div style="margin-top:16px;text-align:center">
               <button type="button" class="footer-link-btn" id="btnClearIdentity">Clear selected player</button>
             </div>`
           : ""
       }`,
      (body) => {
        body.querySelectorAll("[data-pick-player]").forEach((btn) => {
          btn.addEventListener("click", () => {
            ui.session.currentPlayerId = btn.getAttribute("data-pick-player");
            ui.skippedWelcome = false;
            store.saveSession(ui.session);
            closeDialog();
            const chosen = players.find((p) => p.id === ui.session.currentPlayerId);
            showToast(chosen ? `Signed in as ${chosen.name}` : "Player selected");
            renderAll();
          });
        });
        const clr = body.querySelector("#btnClearIdentity");
        if (clr) {
          clr.addEventListener("click", () => {
            ui.session.currentPlayerId = "";
            ui.skippedWelcome = true;
            store.saveSession(ui.session);
            closeDialog();
            renderAll();
          });
        }
      }
    );
  }

  function openHomeScreenHelpDialog() {
    const activeTeam =
      store.viewState === "team" && store.state && store.state.team
        ? store.cleanTeamId(store.state.team.id || store.activeTeamId)
        : "";
    const hasRealTeam = Boolean(activeTeam && activeTeam !== "demo-team");
    const shareUrl = hasRealTeam ? getShareUrl() : "";

    openDialog(
      "Add to Your Phone Home Screen",
      `<p style="margin:0 0 14px;font-size:0.96rem;color:var(--ink-700)">
         Save this page to your phone so you can open your tennis schedule in 1 tap—no more searching through old text messages.
       </p>
       ${
         hasRealTeam
           ? `<div class="share-url-box" style="margin-bottom:12px">
               <div>
                 <div style="font-size:0.76rem;font-weight:800;color:var(--ink-500)">Your Team ID (if asked on first Home Screen launch)</div>
                 <code>${esc(activeTeam)}</code>
               </div>
               <button type="button" class="btn btn-sm btn-volt" id="btnHomeHelpCopyId">📋 Copy Team ID</button>
             </div>`
           : ""
       }
       <div style="display:grid;gap:12px">
         <div class="callout">
           <strong style="display:block;margin-bottom:4px;font-size:0.96rem">iPhone (Safari)</strong>
           <ol style="margin:0;padding-left:20px;line-height:1.6">
             <li>Make sure you're viewing your team page (<code>${esc(shareUrl || "tennis-league.web.app")}</code>) in Safari.</li>
             <li>Tap the <strong>Share</strong> icon (square with an arrow pointing up) at the bottom of your screen.</li>
             <li>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
             ${hasRealTeam ? `<li><em>Tip:</em> iPhone Home Screen apps use separate storage from Safari—if prompted once on first open, paste Team ID <strong>${esc(activeTeam)}</strong> and your icon will remember your team automatically from then on.</li>` : ""}
           </ol>
         </div>
         <div class="callout">
           <strong style="display:block;margin-bottom:4px;font-size:0.96rem">Android (Chrome)</strong>
           <ol style="margin:0;padding-left:20px;line-height:1.6">
             <li>Tap the <strong>Menu (⋮)</strong> button in the top-right corner.</li>
             <li>Tap <strong>Add to Home screen</strong> (or <strong>Install app</strong>), then tap <strong>Add</strong>.</li>
           </ol>
         </div>
       </div>
       <div class="btn-row" style="justify-content:flex-end;margin-top:16px">
         <button type="button" class="btn btn-primary" data-close-dlg>Got It</button>
       </div>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const cpBtn = body.querySelector("#btnHomeHelpCopyId");
        if (cpBtn && activeTeam) {
          cpBtn.addEventListener("click", async () => {
            await MSG.copyToClipboard(activeTeam);
            showToast(`Copied Team ID: ${activeTeam}`);
          });
        }
      }
    );
  }

  function renderWelcomeView() {
    const s = store.state;
    const players = s.players
      .filter((p) => p.active !== false)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));

    return `
      <section class="card welcome-card">
        <div style="display:grid;place-items:center">
          <div class="brand-mark" style="width:72px;height:72px;border-radius:18px;box-shadow:var(--shadow-md)" aria-hidden="true">
            <img src="icon-192.png?v=40" alt="" class="brand-mark-img" />
          </div>
        </div>
        <h2 class="welcome-title">Welcome to ${esc(s.team.name || "CourtSide")}</h2>
        <p class="welcome-sub">Tap your name below to see your schedule and mark availability.<br/>Your phone will remember you—no password needed.</p>
        <div class="welcome-name-grid">
          ${players
            .map(
              (p) =>
                `<button type="button" class="welcome-name-btn" data-welcome-pick="${esc(p.id)}">
                  <span>${esc(p.name)}</span>
                  <span style="color:var(--ink-400);font-size:0.9rem" aria-hidden="true">→</span>
                </button>`
            )
            .join("")}
        </div>
        <div class="welcome-footer-actions">
          <button type="button" class="footer-link-btn" id="btnWelcomeSkip">Browse without picking a name</button>
          <button type="button" class="footer-link-btn" id="btnWelcomeCaptain">🔒 Captain Login</button>
        </div>
      </section>
    `;
  }

  function openCreateTeamDialog() {
    const sug = getSuggestedSeason();
    openDialog(
      "Create Your League Team",
      `<p class="section-sub" style="margin:0 0 14px">Set up your own private team space in 30 seconds. Your roster, schedule, and phone numbers stay completely separate from every other team.</p>
       <form id="createTeamForm" class="form-grid">
         <div class="form-field full">
           <label for="ctName">Team Name *</label>
           <input id="ctName" class="input" maxlength="80" placeholder="e.g., Oak Ridge Aces 3.5" required />
         </div>
         <div class="form-field full">
           <label for="ctFacility">Home Facility / Club (optional)</label>
           <input id="ctFacility" class="input" maxlength="120" placeholder="e.g., Central Tennis Center" />
         </div>
         <div class="form-field">
           <label for="ctSeasonName">Season Name *</label>
           <input id="ctSeasonName" class="input" maxlength="80" value="${esc(sug.name)}" required />
         </div>
         <div class="form-field">
           <label for="ctSeasonType">Lineup Format</label>
           <select id="ctSeasonType" class="select">
             ${Object.entries(M.SEASON_PRESETS)
               .map(([k, v]) => `<option value="${k}" ${k === sug.type ? "selected" : ""}>${esc(v.label)}</option>`)
               .join("")}
           </select>
         </div>
         <div class="form-field">
           <label for="ctSingles">Singles Courts</label>
           <input id="ctSingles" class="input" type="number" min="0" max="5" value="${sug.singles}" required />
         </div>
         <div class="form-field">
           <label for="ctDoubles">Doubles Courts</label>
           <input id="ctDoubles" class="input" type="number" min="0" max="5" value="${sug.doubles}" required />
         </div>
         <div class="form-field full">
           <label for="ctFlight">Flight / Division (optional)</label>
           <input id="ctFlight" class="input" maxlength="100" placeholder="e.g., Adult 40+ 3.5" />
         </div>
         <div class="form-field full">
           <label for="ctTlUrl">USTA TennisLink Page URL (optional — you can add later)</label>
           <input id="ctTlUrl" class="input" type="url" maxlength="300" placeholder="https://tennislink.usta.com/..." />
         </div>
         <div class="form-field full">
           <label for="ctPin">Create Your Captain PIN (4+ characters) *</label>
           <input id="ctPin" class="input" type="password" minlength="4" maxlength="32" autocomplete="new-password" placeholder="Save this PIN & share only with your co-captain" required />
         </div>
         <div id="ctErr" class="form-field full" style="color:var(--red);font-size:0.84rem;font-weight:700;display:none"></div>
         <div class="form-field full btn-row" style="justify-content:flex-end">
           <button type="button" class="btn" data-close-dlg>Cancel</button>
           <button type="submit" class="btn btn-primary" id="ctSubmitBtn">Create Team &amp; Get Link</button>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const typeSel = body.querySelector("#ctSeasonType");
        const sIn = body.querySelector("#ctSingles");
        const dIn = body.querySelector("#ctDoubles");
        typeSel.addEventListener("change", () => {
          const preset = M.SEASON_PRESETS[typeSel.value];
          if (preset && typeSel.value !== "custom") {
            sIn.value = preset.singlesCount;
            dIn.value = preset.doublesCount;
          }
        });
        body.querySelector("#createTeamForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const errEl = body.querySelector("#ctErr");
          const btn = body.querySelector("#ctSubmitBtn");
          errEl.style.display = "none";
          btn.disabled = true;
          btn.textContent = "Creating team...";
          try {
            resetTeamUiState();
            await store.createNewTeam({
              teamName: body.querySelector("#ctName").value.trim(),
              homeFacility: body.querySelector("#ctFacility").value.trim(),
              seasonName: body.querySelector("#ctSeasonName").value.trim(),
              seasonType: typeSel.value,
              singlesCount: parseInt(sIn.value, 10) || 0,
              doublesCount: parseInt(dIn.value, 10) || 0,
              flight: body.querySelector("#ctFlight").value.trim(),
              tennisLinkUrl: body.querySelector("#ctTlUrl").value.trim(),
              captainPin: body.querySelector("#ctPin").value.trim()
            });
            syncSessionFromStore();
            ui.justCreatedTeam = true;
            ui.skippedWelcome = false;
            ui.activeTab = "sync";
            closeDialog();
            refreshMsgDraft();
            renderAll();
            showToast("Team created! Copy or text yourself your link below.");
          } catch (err) {
            errEl.textContent = err && err.message ? err.message : String(err);
            errEl.style.display = "block";
            btn.disabled = false;
            btn.textContent = "Create Team & Get Link";
          }
        });
      }
    );
  }

  function renderLandingView() {
    const recent = store.getRecentTeams();
    const canCloud = store.canUseCloud();

    const recentHtml = recent.length
      ? `<section class="card" style="margin-bottom:18px">
          <div class="section-head" style="margin-bottom:12px">
            <div>
              <h2 class="section-title">Your Teams</h2>
              <p class="section-sub">Tap a team you've opened on this device to jump right back in.</p>
            </div>
          </div>
          <div class="recent-teams-list">
            ${recent
              .map(
                (t) => `<div class="recent-team-row">
                  <button type="button" class="recent-team-btn" data-open-recent-team="${esc(t.id)}">
                    <div>
                      <div class="recent-team-name">${esc(t.name || t.id)}</div>
                      <div class="recent-team-slug">?team=${esc(t.id)}</div>
                    </div>
                    <span class="recent-team-arrow" aria-hidden="true">Open →</span>
                  </button>
                  <button type="button" class="icon-btn" title="Remove from this list" aria-label="Remove ${esc(t.name || t.id)}" data-forget-recent-team="${esc(t.id)}">✕</button>
                </div>`
              )
              .join("")}
          </div>
        </section>`
      : "";

    return `
      <section class="card hero-match landing-hero">
        <div class="hero-eyebrow">
          <span class="landing-club-pill">🎾 Built at Grey Rock Tennis Club • Free for League Teams</span>
        </div>
        <h2 class="hero-opponent" style="margin-top:8px">Simple League Tennis Team Management</h2>
        <p style="margin:10px 0 0;color:rgba(255,255,255,0.88);max-width:640px;font-size:0.98rem;line-height:1.5">
          One-tap player availability, match-time weather, lineup builder, scorecards, and copy-paste team texts—built for USTA League captains and non-tech-savvy players alike. No passwords or accounts required for teammates.
        </p>
        <div class="btn-row" style="margin-top:18px">
          ${
            canCloud
              ? `<button type="button" class="btn btn-volt" id="btnLandingCreateTeam" style="min-height:48px;padding:10px 20px;font-size:0.98rem">+ Create a New Team (Free)</button>`
              : ""
          }
          <button type="button" class="btn" id="btnLandingDemo" style="min-height:48px;background:rgba(255,255,255,0.14);color:#FFFFFF;border-color:rgba(255,255,255,0.28)">💬 Explore Sample Team (Try Texts &amp; Lineups)</button>
        </div>
      </section>

      ${recentHtml}

      <div class="landing-grid">
        <section class="card" style="margin-top:0">
          <h2 class="section-title">Open an Existing Team</h2>
          <p class="section-sub" style="margin:4px 0 12px">Paste the link your captain texted you, or enter your Team ID.</p>
          <form id="openTeamForm" class="form-grid">
            <div class="form-field full">
              <label for="openTeamInput">Team Link or Team ID</label>
              <input id="openTeamInput" class="input" placeholder="e.g., oak-ridge-aces-k8m2 or full URL" required />
            </div>
            <div class="form-field full">
              <button type="submit" class="btn btn-primary" style="width:100%;min-height:46px">Open Team →</button>
            </div>
          </form>
        </section>

        <section class="card" style="margin-top:0">
          <h2 class="section-title">How It Works &amp; Privacy</h2>
          <ul class="landing-feature-list">
            <li><strong>Privacy built in:</strong> Anyone with your private team link can view the schedule and mark availability. Player phone numbers, emails, and opposing captain contacts stay locked to captains with your PIN.</li>
            <li><strong>TennisLink friendly:</strong> Upload your TennisLink <em>Send to Excel</em> roster &amp; schedule files in seconds with safe Merge updates.</li>
            <li><strong>User-friendly mobile UI:</strong> Huge 1-tap Yes/Maybe/No buttons, lineup spot confirmation, Maps directions, and larger text mode.</li>
          </ul>
          <div style="margin-top:14px;font-size:0.86rem;color:var(--ink-500)">
            Enjoying this free tool? <a href="https://buymeacoffee.com/luikiedook" target="_blank" rel="noopener noreferrer" style="color:var(--court-blue);font-weight:700">☕ Buy the creator a coffee</a>
          </div>
        </section>
      </div>
    `;
  }

  function renderNotFoundView() {
    const diag = store.notFoundDiag
      ? `<div style="margin-top:14px;font-size:0.74rem;color:var(--ink-400);font-family:ui-monospace,SFMono-Regular,Menlo,monospace">${esc(store.notFoundDiag)}</div>`
      : "";
    return `
      <section class="card welcome-card" style="text-align:center">
        <div style="font-size:2.4rem">🎾</div>
        <h2 class="welcome-title">Team Not Found</h2>
        <p class="welcome-sub">
          We couldn't find a team for <strong>${esc(store.missingTeamId || "that link")}</strong>.<br/>
          Double-check the link your captain shared, or start a brand-new team below.
        </p>
        <div class="btn-row" style="justify-content:center;margin-top:16px">
          ${store.missingTeamId ? `<button type="button" class="btn btn-primary" id="btnRetryConnect">🔄 Try Again</button>` : ""}
          <button type="button" class="btn" id="btnNotFoundHome">← Back to Home</button>
          ${
            store.canUseCloud()
              ? `<button type="button" class="btn btn-volt" id="btnNotFoundCreate">+ Create a New Team</button>`
              : ""
          }
        </div>
        ${diag}
      </section>
    `;
  }

  function renderConnectionErrorView() {
    const errDetail = store.firebaseError ? String(store.firebaseError).slice(0, 220) : "Network or cloud sync error";
    return `
      <section class="card welcome-card" style="text-align:center">
        <div style="font-size:2.4rem">📡</div>
        <h2 class="welcome-title">Couldn't Connect to Your Team</h2>
        <p class="welcome-sub">
          We couldn't reach the server to load <strong>${esc(store.missingTeamId || "this team")}</strong>.<br/>
          If you opened this link inside Messages or another app, try opening it in <strong>Safari</strong> or <strong>Chrome</strong>, or check your Wi-Fi / VPN connection.
        </p>
        <div class="callout callout-warn" style="text-align:left;max-width:460px;margin:0 auto 14px;font-size:0.82rem">
          <strong>Details:</strong> ${esc(errDetail)}
        </div>
        <div class="btn-row" style="justify-content:center;margin-top:14px">
          <button type="button" class="btn btn-volt" id="btnRetryConnect">🔄 Try Again</button>
          <button type="button" class="btn" id="btnNotFoundHome">← Back to Home</button>
        </div>
      </section>
    `;
  }

  // ---- Header Render ----
  function renderHeader() {
    const desktopNav = document.getElementById("desktopNav");
    const mobileNav = document.getElementById("mobileNav");
    const appFooter = document.getElementById("appFooter");
    const idBtn = document.getElementById("playerIdentityBtn");
    const idLabel = document.getElementById("playerIdentityLabel");
    const switchHeaderBtn = document.getElementById("headerSwitchTeamBtn");
    const ustaLink = document.getElementById("headerUstaLink");
    const capBtn = document.getElementById("captainModeBtn");
    const footerCapBtn = document.getElementById("footerCaptainBtn");

    if (ui.isLoading) {
      document.getElementById("headerTeamName").textContent = "CourtSide";
      document.getElementById("headerFlight").textContent = "Loading...";
      if (idBtn) idBtn.hidden = true;
      if (switchHeaderBtn) switchHeaderBtn.hidden = true;
      if (ustaLink) ustaLink.hidden = true;
      if (capBtn) capBtn.hidden = true;
      if (desktopNav) desktopNav.hidden = true;
      if (mobileNav) mobileNav.hidden = true;
      return;
    }

    if (store.viewState === "landing" || store.viewState === "not_found" || store.viewState === "connection_error" || !store.state) {
      syncDynamicTeamManifest();
      document.getElementById("headerTeamName").textContent = "CourtSide";
      document.getElementById("headerFlight").textContent = "Free League Tennis Team Manager";
      if (idBtn) idBtn.hidden = true;
      if (switchHeaderBtn) switchHeaderBtn.hidden = true;
      if (ustaLink) ustaLink.hidden = true;
      if (capBtn) capBtn.hidden = true;
      if (desktopNav) desktopNav.hidden = true;
      if (mobileNav) mobileNav.hidden = true;
      if (appFooter) appFooter.hidden = false;
      if (footerCapBtn) footerCapBtn.hidden = true;
      return;
    }

    const s = store.state;
    const season = getActiveSeason();
    const isCap = ui.session.isCaptainUnlocked;
    const isWelcome = shouldShowWelcomeScreen();
    syncDynamicTeamManifest();

    // Never leave a locked user stranded on a captain-only tab
    if (!isCap && (ui.activeTab === "messaging" || ui.activeTab === "sync")) {
      ui.activeTab = "schedule";
    }

    document.getElementById("headerTeamName").textContent = s.team.name || "CourtSide";
    document.getElementById("headerFlight").textContent = season
      ? `${season.name} • ${season.flight || `${season.singlesCount}S / ${season.doublesCount}D`}`
      : "USTA League Team";

    const mePlayer = s.players.find((p) => p.id === ui.session.currentPlayerId);
    if (idBtn && idLabel) {
      idBtn.hidden = isWelcome || ui.isLoading;
      idLabel.textContent = mePlayer ? `Hi, ${mePlayer.name.split(" ")[0]}` : "Pick Your Name";
    }

    if (switchHeaderBtn) {
      switchHeaderBtn.hidden = isWelcome || store.getRecentTeams().length < 2;
    }

    if (ustaLink) {
      ustaLink.hidden = false;
      ustaLink.href = getUstaPageUrl();
    }

    // Header Captain pill ONLY visible when Captain Mode is actively unlocked;
    // regular players see Captain Login quietly in the page footer.
    if (capBtn) {
      capBtn.hidden = !isCap;
    }

    if (footerCapBtn) {
      footerCapBtn.hidden = false;
      footerCapBtn.textContent = isCap ? "🔓 Lock Captain Mode" : "🔒 Captain Login";
    }

    // Show/hide nav bars cleanly on Welcome screen
    if (desktopNav) desktopNav.hidden = isWelcome;
    if (mobileNav) {
      mobileNav.hidden = isWelcome;
      mobileNav.classList.toggle("has-captain-tabs", isCap);
    }
    if (appFooter) appFooter.hidden = isWelcome;

    // Show or hide captain-only tabs cleanly
    document.querySelectorAll(".captain-only-tab").forEach((el) => {
      el.hidden = !isCap;
    });

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === ui.activeTab);
    });
  }

  // ---- Tab 1: Unified Schedule & Availability ----
  function renderScheduleView() {
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const upcomingMatches = matches.filter((m) => !M.isMatchPast(m));
    const pastMatches = matches.filter((m) => M.isMatchPast(m)).slice().reverse();
    const nextMatch = upcomingMatches[0] || null;
    const players = store.state.players.filter((p) => p.active !== false);
    const isCap = ui.session.isCaptainUnlocked;
    const meId = ui.session.currentPlayerId;
    const mePlayer = players.find((p) => p.id === meId);
    const availMode = getEffectiveAvailViewMode();

    const needsScoreCount = pastMatches.filter((m) => {
      const ev = M.evaluateMatchScore(m, season);
      return m.status !== "completed" && ev.courtsRecorded === 0 && !ev.teamScore;
    }).length;

    const countMatchNotes = (matchId) => {
      let c = 0;
      players.forEach((p) => {
        const av = store.state.availability[`${matchId}_${p.id}`];
        if (av && av.note && av.note.trim()) c++;
      });
      return c;
    };

    const countConfirmed = (matchObj) => {
      const ids = M.getAssignedPlayerIds(matchObj);
      let c = 0;
      ids.forEach((pid) => {
        const av = store.state.availability[`${matchObj.id}_${pid}`];
        if (av && av.confirmed === true) c++;
      });
      return c;
    };

    // Non-responder count for next upcoming match (Captain nudge shortcut)
    let nonRespondersCount = 0;
    if (nextMatch) {
      players.forEach((p) => {
        if (p.isCaptain) return;
        const av = store.state.availability[`${nextMatch.id}_${p.id}`];
        if (!av || !av.status || av.status === "pending") nonRespondersCount++;
      });
    }

    // Next Match Hero Card with prominent "Am I Playing This Week?" callout
    let heroHtml = "";
    if (nextMatch) {
      const fmt = M.getMatchFormat(nextMatch, season);
      const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
      const heroLineupVisible = M.isLineupVisible(nextMatch, isCap);
      const assignedCount = heroLineupVisible ? M.getAssignedPlayerIds(nextMatch).size : 0;
      const confirmedCount = heroLineupVisible ? countConfirmed(nextMatch) : 0;
      const heroConflicts = isCap ? M.getLineupAvailabilityConflicts(nextMatch, store.state.players, store.state.availability) : null;
      const heroNotesCount = countMatchNotes(nextMatch.id);
      let availCount = 0;
      let maybeCount = 0;
      let outCount = 0;
      players.forEach((p) => {
        const av = store.state.availability[`${nextMatch.id}_${p.id}`];
        const st = av ? av.status : "pending";
        if (st === "available") availCount++;
        else if (st === "maybe") maybeCount++;
        else if (st === "unavailable") outCount++;
      });

      const myAv = meId ? store.state.availability[`${nextMatch.id}_${meId}`] : null;
      const mySt = myAv ? myAv.status : "pending";
      const myNote = myAv ? myAv.note : "";
      const myConfirmed = Boolean(myAv && myAv.confirmed === true);
      const myCourt = meId ? getPlayerCourtInMatch(nextMatch, meId) : null;
      const heroMapsUrl = M.buildMapsUrl(nextMatch.location, nextMatch.address);
      const heroSaved = Boolean(ui.savedMatchIds[nextMatch.id]);
      const nextDaysOut = WX && nextMatch.date ? WX.getDaysUntilMatch(nextMatch.date) : null;
      const withinWeatherWindow = nextDaysOut !== null && nextDaysOut >= 0 && nextDaysOut <= 7;
      const nextWeather = withinWeatherWindow ? requestMatchWeather(nextMatch) : null;

      let weatherStripHtml = "";
      if (withinWeatherWindow) {
        if (!nextWeather) {
          weatherStripHtml = `<div class="hero-weather-strip is-muted">⛅ Checking match-time weather...</div>`;
        } else if (nextWeather.status === "ok") {
          const rainRiskCls = nextWeather.rainChance >= 40 ? "is-rain-risk" : "";
          weatherStripHtml = `
            <div class="hero-weather-strip ${rainRiskCls}">
              <span>${nextWeather.icon} <strong>${esc(nextWeather.condition)}</strong> • ${esc(nextWeather.tempText)} • ${nextWeather.rainChance}% rain • ${nextWeather.windMph} mph wind</span>
              <span class="weather-meta-tag">Match-time forecast</span>
            </div>`;
        }
      }

      const nextLineupPublished = M.isLineupPublished(nextMatch);
      let playingBannerHtml = "";
      if (mePlayer) {
        if (myCourt && nextLineupPublished) {
          const courtFull = M.formatCourtLabel(myCourt.key);
          const withText = myCourt.partnerName ? ` with <strong>${esc(myCourt.partnerName)}</strong>` : "";
          playingBannerHtml = `
            <div class="playing-callout is-playing">
              <div>🎾 You are playing <strong>${esc(courtFull)}</strong>${withText} — Arrive at <strong>${esc(M.formatWarmupTime12h(nextMatch.time))}</strong> for warm-up.</div>
              <div class="hero-confirm-row">
                <button type="button" class="btn-confirm-spot ${myConfirmed ? "is-confirmed" : ""}" data-confirm-spot="${esc(nextMatch.id)}|${esc(mePlayer.id)}">
                  ${myConfirmed ? "✓ Confirmed — I'll be there" : "✓ Tap to Confirm Spot"}
                </button>
              </div>
            </div>`;
        } else if (nextLineupPublished && assignedCount > 0) {
          const subNote = mySt === "available" ? " (marked available as sub)" : "";
          playingBannerHtml = `
            <div class="playing-callout is-not-playing">
              You are <strong>not in this week's lineup</strong>${subNote}.
            </div>`;
        } else if (mySt === "pending") {
          playingBannerHtml = `
            <div class="playing-callout is-not-playing">
              Lineup not posted yet — tap <strong>Yes</strong>, <strong>Maybe</strong>, or <strong>No</strong> below so your captain knows your availability.
            </div>`;
        }
      }

      const hasFormatOverride = Boolean(
        nextMatch.formatOverride &&
        (nextMatch.formatOverride.singlesCount !== undefined || nextMatch.formatOverride.doublesCount !== undefined)
      );
      const todayIso = M.getLocalTodayIso();
      const nextIsTodayOrPast = Boolean(nextMatch.date && nextMatch.date <= todayIso);
      const heroStatPills = [];
      if (availCount > 0) heroStatPills.push(`<span class="hero-stat-pill">✅ ${availCount} Yes</span>`);
      if (maybeCount > 0) heroStatPills.push(`<span class="hero-stat-pill">🤔 ${maybeCount} Maybe</span>`);
      if (outCount > 0) heroStatPills.push(`<span class="hero-stat-pill">❌ ${outCount} No</span>`);
      if (nextLineupPublished) {
        heroStatPills.push(`<span class="hero-stat-pill">🎾 Lineup: ${assignedCount}/${needed}</span>`);
        if (assignedCount > 0) {
          heroStatPills.push(`<span class="hero-stat-pill">✓ Confirmed: ${confirmedCount}/${assignedCount}</span>`);
        }
      } else if (isCap && assignedCount > 0) {
        heroStatPills.push(`<span class="hero-stat-pill">🎾 Lineup: ${assignedCount}/${needed} (Draft)</span>`);
      }
      if (isCap && heroConflicts && (heroConflicts.unavailable.length > 0 || heroConflicts.inactive.length > 0)) {
        heroStatPills.push(
          `<button type="button" class="hero-stat-pill hero-stat-btn" style="background:#FEE2E2;color:#991B1B;border-color:#FCA5A5" data-open-match="${esc(nextMatch.id)}|lineup">⚠️ ${heroConflicts.unavailable.length + heroConflicts.inactive.length} Lineup Conflict</button>`
        );
      }
      if (isCap && heroNotesCount > 0) {
        heroStatPills.push(
          `<button type="button" class="hero-stat-pill hero-stat-btn" data-open-match="${esc(nextMatch.id)}|availability">📝 ${heroNotesCount} Note${heroNotesCount === 1 ? "" : "s"}</button>`
        );
      }

      heroHtml = `
        <section class="card hero-match" data-hero-match="${esc(nextMatch.id)}">
          <div class="hero-eyebrow">
            <span>Next Match</span>
            <span class="badge ${nextMatch.homeAway === "Home" ? "badge-home" : "badge-away"}">${esc(nextMatch.homeAway.toUpperCase())}</span>
            ${hasFormatOverride ? `<span class="badge badge-format">${fmt.singlesCount} Singles / ${fmt.doublesCount} Doubles</span>` : ""}
            ${nextMatch.status === "rained_out" ? `<span class="badge badge-needs-score">Rained Out</span>` : ""}
          </div>
          <div class="hero-grid">
            <div style="flex:1;min-width:0;max-width:100%">
              <h2 class="hero-opponent">vs ${esc(nextMatch.opponent)}</h2>
              <div class="hero-details">
                <span>📅 <strong>${esc(M.formatMatchDateFull(nextMatch.date))}</strong> • Warm-up <strong>${esc(M.formatWarmupTime12h(nextMatch.time))}</strong> (${esc(M.formatTime12h(nextMatch.time))} match)</span>
                <span>📍 ${
                  heroMapsUrl
                    ? `<a class="maps-inline-link" href="${esc(heroMapsUrl)}" target="_blank" rel="noopener noreferrer">${esc(nextMatch.location || nextMatch.address)} — Directions ↗</a>`
                    : esc(nextMatch.location || "Location TBD")
                }</span>
                ${nextMatch.ballsAssignedTo ? `<span>🎾 Match balls: <strong>${esc(nextMatch.ballsAssignedTo)}</strong></span>` : ""}
              </div>
              ${weatherStripHtml}
              ${playingBannerHtml}
              ${heroStatPills.length ? `<div class="hero-stats">${heroStatPills.join("")}</div>` : ""}
              <div class="btn-row" style="margin-top:12px">
                <button type="button" class="btn btn-sm" data-open-match="${esc(nextMatch.id)}|lineup">${nextIsTodayOrPast ? "View Lineup &amp; Scores →" : "View Lineup →"}</button>
                <button type="button" class="btn btn-sm" data-cal-match="${esc(nextMatch.id)}">📅 + Calendar</button>
                ${isCap ? `<button type="button" class="btn btn-sm" data-edit-match="${esc(nextMatch.id)}">✏️ Edit Match</button>` : ""}
              </div>
            </div>

            <div class="hero-quick-avail">
              <div class="hero-quick-label" style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <span>${mePlayer ? `Can you play, ${esc(mePlayer.name.split(" ")[0])}?` : "Can you play?"}</span>
                ${heroSaved ? `<span class="saved-pill hero-saved-pill">Saved ✓</span>` : ""}
              </div>
              ${
                mePlayer
                  ? `<div class="avail-btn-group">
                      <button type="button" class="avail-toggle hero-toggle-large ${mySt === "available" ? "is-available" : ""}" data-hero-avail="available" data-match-id="${esc(nextMatch.id)}">✓ Yes</button>
                      <button type="button" class="avail-toggle hero-toggle-large ${mySt === "maybe" ? "is-maybe" : ""}" data-hero-avail="maybe" data-match-id="${esc(nextMatch.id)}">? Maybe</button>
                      <button type="button" class="avail-toggle hero-toggle-large ${mySt === "unavailable" ? "is-unavailable" : ""}" data-hero-avail="unavailable" data-match-id="${esc(nextMatch.id)}">✕ No</button>
                    </div>
                    <div class="hero-note-row">
                      <button type="button" class="hero-note-btn ${myNote ? "has-note" : ""}" data-note-avail="${esc(nextMatch.id)}|${esc(mePlayer.id)}">
                        ${myNote ? "📝 Edit Note" : "+ Add Note for Captain"}
                      </button>
                      ${myNote ? `<span class="hero-note-preview">“${esc(myNote)}”</span>` : ""}
                    </div>`
                  : `<button type="button" class="btn btn-volt" style="width:100%" id="btnHeroPickName">Tap to Pick Your Name</button>`
              }
            </div>
          </div>
        </section>`;
    }

    const seasonSwitcherHtml =
      store.state.seasons.length > 1
        ? `<label class="season-inline-pill" title="Switch Season">
            <span>Season:</span>
            <select id="inlineSeasonSelect" aria-label="Switch Season">
              ${store.state.seasons
                .map(
                  (sn) =>
                    `<option value="${esc(sn.id)}" ${sn.id === season.id ? "selected" : ""}>${esc(sn.name)} (${sn.singlesCount}S/${sn.doublesCount}D)</option>`
                )
                .join("")}
            </select>
          </label>`
        : "";

    // Unified Schedule & Availability Body ("My Schedule" cards OR "Team Grid" matrix)
    const gridMatches = upcomingMatches.length ? upcomingMatches : matches;
    const recordsById = getSeasonRecordsById(matches, season);
    const unansweredUpcoming = mePlayer
      ? upcomingMatches.filter((m) => {
          const av = store.state.availability[`${m.id}_${mePlayer.id}`];
          return !av || !av.status || av.status === "pending";
        })
      : [];
    const showUnansweredBanner =
      Boolean(mePlayer && unansweredUpcoming.length > 0) &&
      (availMode === "grid" || ui.scheduleFilter !== "past");
    const unansweredBannerHtml = showUnansweredBanner
      ? `<div class="unanswered-banner">
          <div>
            <div style="font-weight:800;font-size:0.92rem">📅 You still need to reply to <strong>${unansweredUpcoming.length}</strong> upcoming match${unansweredUpcoming.length === 1 ? "" : "es"}.</div>
            <div class="unanswered-banner-sub">Only updates unanswered matches — keeps any Maybe or No replies.</div>
          </div>
          <button type="button" class="btn btn-sm btn-primary" id="btnMarkRemainingYes">✓ Mark Remaining Yes (${unansweredUpcoming.length})</button>
        </div>`
      : "";
    let bodyHtml = "";

    if (availMode === "grid") {
      if (!gridMatches.length) {
        bodyHtml = `<div class="callout">No matches in ${esc(season.name)} yet.${isCap ? " Add matches manually or import from Admin." : ""}</div>`;
      } else {
        const matrixHeaderCols = gridMatches
          .map((m) => {
            const fmt = M.getMatchFormat(m, season);
            const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
            return `
              <th style="cursor:pointer" data-open-match="${esc(m.id)}|lineup" title="Open lineup for vs ${esc(m.opponent)}">
                <div class="tabular">${esc(M.formatMatchDate(m.date))}</div>
                <div class="tabular" style="font-size:0.74rem;color:var(--court-blue);font-weight:700">${esc(M.formatWarmupTime12h(m.time))}</div>
                <div style="font-size:0.75rem;color:var(--ink-700);font-weight:700;max-width:120px;overflow:hidden;text-overflow:ellipsis;margin:0 auto">${esc(m.opponent)}</div>
                <div style="font-size:0.7rem;color:var(--ink-500)">${esc(m.homeAway)} • ${needed} needed</div>
                ${isCap ? `<button type="button" class="btn btn-sm" style="margin-top:5px;padding:3px 8px;font-size:0.72rem" data-edit-match="${esc(m.id)}">✏️ Edit</button>` : ""}
              </th>`;
          })
          .join("");

        const matrixBodyRows = players
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => {
            const isMe = p.id === meId;
            const cells = gridMatches
              .map((m) => {
                const av = store.state.availability[`${m.id}_${p.id}`];
                const st = av ? av.status : "pending";
                const note = av ? av.note : "";
                const labelMap = { available: "✓ Yes", maybe: "? Maybe", unavailable: "✕ No", pending: "— Set" };
                const isAssigned = M.isLineupVisible(m, isCap) && M.getAssignedPlayerIds(m).has(p.id);
                const title = [
                  `${p.name} — tap to cycle Yes / Maybe / No`,
                  isAssigned ? "In lineup" : "",
                  note ? `Note: ${note}` : ""
                ]
                  .filter(Boolean)
                  .join(" | ");
                return `
                  <td>
                    <div class="cell-avail-wrap">
                      <button type="button"
                        class="avail-cell-btn status-${st}"
                        title="${esc(title)}"
                        data-cell-cycle="${esc(m.id)}|${esc(p.id)}">
                        ${isAssigned ? '<span class="cell-lineup-dot" title="In lineup"></span>' : ""}
                        <span>${labelMap[st]}</span>
                      </button>
                      <button type="button"
                        class="cell-note-btn ${note ? "has-note" : ""}"
                        title="${note ? `Note: ${note}` : "Add/edit note"}"
                        data-note-avail="${esc(m.id)}|${esc(p.id)}">📝</button>
                    </div>
                  </td>`;
              })
              .join("");

            return `
              <tr class="${isMe ? "is-me" : ""}">
                <td>
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                    <span style="font-weight:700">${esc(p.name)}</span>
                    ${formatRecordBadgeHtml(recordsById[p.id])}
                  </div>
                </td>
                ${cells}
              </tr>`;
          })
          .join("");

        const matrixFooterCells = gridMatches
          .map((m) => {
            const fmt = M.getMatchFormat(m, season);
            const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
            let yes = 0;
            players.forEach((p) => {
              const av = store.state.availability[`${m.id}_${p.id}`];
              if (av && av.status === "available") yes++;
            });
            const ok = yes >= needed;
            return `<td class="tabular" style="color:${ok ? "var(--green)" : "var(--clay)"}">${yes} / ${needed}</td>`;
          })
          .join("");

        bodyHtml = `
          <div class="matrix-wrap" data-scroll-key="avail-matrix">
            <table class="matrix-table">
              <thead>
                <tr>
                  <th>Player (${players.length})</th>
                  ${matrixHeaderCols}
                </tr>
              </thead>
              <tbody>${matrixBodyRows}</tbody>
              <tfoot>
                <tr>
                  <td>Yes / Needed</td>
                  ${matrixFooterCells}
                </tr>
              </tfoot>
            </table>
          </div>`;
      }
    } else {
      // Unified "My Schedule" list (Upcoming | Past) — avoid duplicating Next Match shown in Hero Card
      const filter =
        (ui.scheduleFilter === "past" || !upcomingMatches.length) && pastMatches.length
          ? "past"
          : "upcoming";
      const laterUpcoming = nextMatch ? upcomingMatches.slice(1) : upcomingMatches;
      const visibleMatches = filter === "past" ? pastMatches : laterUpcoming;

      const showPastToggle = pastMatches.length > 0;
      const showAddAllCal = upcomingMatches.length > 1;
      const upcomingTabLabel = nextMatch ? `Later (${laterUpcoming.length})` : `Upcoming (${upcomingMatches.length})`;
      const filterBarHtml =
        showPastToggle || showAddAllCal
          ? `<div class="schedule-filter-bar">
              ${
                showPastToggle
                  ? `<div class="segmented" role="tablist" aria-label="Filter matches">
                      <button type="button" class="seg-btn ${filter === "upcoming" ? "active" : ""}" data-sched-filter="upcoming">${upcomingTabLabel}</button>
                      <button type="button" class="seg-btn ${filter === "past" ? "active" : ""}" data-sched-filter="past">Past (${pastMatches.length})</button>
                    </div>`
                  : "<span></span>"
              }
              ${
                showAddAllCal
                  ? `<button type="button" class="btn btn-sm" id="btnCalAllUpcoming">📅 Add All to Calendar</button>`
                  : ""
              }
            </div>`
          : "";

      const needsScoreBannerHtml =
        needsScoreCount > 0 && filter === "upcoming"
          ? `<div class="callout callout-warn needs-score-banner">
              <span>📝 <strong>${needsScoreCount}</strong> past match${needsScoreCount === 1 ? "" : "es"} still need${needsScoreCount === 1 ? "s" : ""} a scorecard.</span>
              <button type="button" class="btn btn-sm" data-sched-filter="past">Enter Score →</button>
            </div>`
          : "";

      if (!visibleMatches.length) {
        bodyHtml =
          filterBarHtml +
          needsScoreBannerHtml +
          `<div class="callout">${
            filter === "past"
              ? "No past matches yet this season."
              : nextMatch
              ? `Your next match vs <strong>${esc(nextMatch.opponent)}</strong> is shown above. No other upcoming matches are scheduled yet.${isCap ? " Tap + Add Match or import from Admin." : ""}`
              : `No upcoming matches in ${esc(season.name)}.${isCap ? " Add matches manually or import from Admin." : ""}`
          }</div>`;
      } else {
        const cardsHtml = visibleMatches
          .map((m) => {
            const fmt = M.getMatchFormat(m, season);
            const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
            const cardLineupVisible = M.isLineupVisible(m, isCap);
            const assigned = cardLineupVisible ? M.getAssignedPlayerIds(m).size : 0;
            const cardConflicts = isCap && filter === "upcoming"
              ? M.getLineupAvailabilityConflicts(m, store.state.players, store.state.availability)
              : null;
            const cardHardConflicts = cardConflicts ? cardConflicts.unavailable.length + cardConflicts.inactive.length : 0;
            let yes = 0;
            players.forEach((p) => {
              const av = store.state.availability[`${m.id}_${p.id}`];
              if (av && av.status === "available") yes++;
            });
            const scoreEval = M.evaluateMatchScore(m, season);
            const scoreBadgeCls =
              scoreEval.result === "loss" ? "badge-loss" : scoreEval.result === "tie" ? "badge-tie" : "badge-win";
            const needsScore = filter === "past" && m.status !== "completed" && scoreEval.courtsRecorded === 0 && !scoreEval.teamScore;
            const av = mePlayer ? store.state.availability[`${m.id}_${mePlayer.id}`] : null;
            const st = av ? av.status : "pending";
            const note = av ? av.note : "";
            const myCourt = mePlayer ? getPlayerCourtInMatch(m, mePlayer.id) : null;
            const mapsUrl = M.buildMapsUrl(m.location, m.address);
            const isSaved = Boolean(ui.savedMatchIds[m.id]);
            const dateParts = M.formatMatchDate(m.date).split(",");
            const cardNotesCount = countMatchNotes(m.id);

            let cardWeatherHtml = "";
            if (filter === "upcoming" && WX && m.date) {
              const daysOut = WX.getDaysUntilMatch(m.date);
              if (daysOut !== null && daysOut >= 0 && daysOut <= 7) {
                const wx = requestMatchWeather(m);
                if (wx && wx.status === "ok") {
                  const rainCls = wx.rainChance >= 40 ? "is-rain-risk" : "";
                  cardWeatherHtml = `<div class="card-weather-chip ${rainCls}">${wx.icon} ${esc(wx.condition)} • ${esc(wx.tempText)} • ${wx.rainChance}% rain</div>`;
                }
              }
            }

            const availRowHtml =
              filter === "upcoming" && mePlayer
                ? `<div class="unified-avail-bar">
                    <div class="avail-3grid">
                      <button type="button" class="avail-pill-btn ${st === "available" ? "active-available" : ""}" data-my-avail="${esc(m.id)}|available">✓ Yes</button>
                      <button type="button" class="avail-pill-btn ${st === "maybe" ? "active-maybe" : ""}" data-my-avail="${esc(m.id)}|maybe">? Maybe</button>
                      <button type="button" class="avail-pill-btn ${st === "unavailable" ? "active-unavailable" : ""}" data-my-avail="${esc(m.id)}|unavailable">✕ No</button>
                    </div>
                    <div class="unified-note-row">
                      <button type="button" class="btn-note-labeled ${note ? "has-note" : ""}" data-note-avail="${esc(m.id)}|${esc(mePlayer.id)}">
                        ${note ? "📝 Edit Note" : "+ Add Note"}
                      </button>
                      ${isSaved ? `<span class="saved-pill">Saved ✓</span>` : ""}
                    </div>
                  </div>`
                : "";

            return `
              <article class="unified-match-card" data-match-card="${esc(m.id)}">
                <div class="unified-match-header">
                  <div class="match-date-box tabular">
                    <div class="match-date-day">${esc(dateParts[0] || "TBD")}</div>
                    <div class="match-date-num">${esc((dateParts[1] || m.date || "").trim())}</div>
                  </div>
                  <div class="match-main">
                    <div class="match-title-row">
                      <span class="match-opponent">vs ${esc(m.opponent)}</span>
                      <span class="badge ${m.homeAway === "Home" ? "badge-home" : "badge-away"}">${esc(m.homeAway)}</span>
                      ${m.status === "rained_out" ? `<span class="badge badge-needs-score">Rained Out</span>` : ""}
                      ${isCap && !M.isLineupPublished(m) ? `<span class="badge badge-tie">Draft Lineup</span>` : ""}
                      ${cardHardConflicts > 0 ? `<span class="badge badge-loss">⚠️ ${cardHardConflicts} Lineup Conflict</span>` : ""}
                      ${myCourt ? `<span class="badge badge-ntrp">Playing ${esc(M.formatCourtLabel(myCourt.key))}</span>` : ""}
                      ${scoreEval.teamScore ? `<span class="badge ${scoreBadgeCls}">${esc(scoreEval.teamScore)}</span>` : ""}
                      ${needsScore ? `<span class="badge badge-needs-score">Needs Score</span>` : ""}
                    </div>
                    <div class="unified-match-details">
                      <div class="unified-detail-line">
                        <span class="detail-ico" aria-hidden="true">⏰</span>
                        <span class="tabular"><strong>${esc(M.formatWarmupTime12h(m.time))}</strong> warm-up <span class="detail-muted">(${esc(M.formatTime12h(m.time))} match)</span></span>
                      </div>
                      <div class="unified-detail-line">
                        <span class="detail-ico" aria-hidden="true">📍</span>
                        <span>${
                          mapsUrl
                            ? `<a class="maps-inline-link" href="${esc(mapsUrl)}" target="_blank" rel="noopener noreferrer">${esc(m.location || m.address)} — Directions ↗</a>`
                            : esc(m.location || "TBD")
                        }</span>
                      </div>
                      ${
                        m.ballsAssignedTo
                          ? `<div class="unified-detail-line"><span class="detail-ico" aria-hidden="true">🎾</span><span>Balls: <strong>${esc(m.ballsAssignedTo)}</strong></span></div>`
                          : ""
                      }
                      ${cardWeatherHtml}
                    </div>
                    <div class="unified-match-stats">
                      <span>✅ ${yes} yes</span>
                      <span>🎾 Lineup ${cardLineupVisible ? `${assigned}/${needed}` : "Draft"}</span>
                      ${
                        isCap && cardNotesCount > 0
                          ? `<button type="button" class="badge badge-notes-link" data-open-match="${esc(m.id)}|availability">📝 ${cardNotesCount} note${cardNotesCount === 1 ? "" : "s"}</button>`
                          : ""
                      }
                      ${note ? `<span class="unified-note-preview">📝 <em>${esc(note)}</em></span>` : ""}
                    </div>
                  </div>
                </div>
                ${availRowHtml}
                <div class="unified-match-actions">
                  <button type="button" class="btn btn-sm btn-primary" data-open-match="${esc(m.id)}|lineup">Lineup</button>
                  ${
                    filter === "past" || (m.date && m.date <= M.getLocalTodayIso()) || scoreEval.courtsRecorded > 0 || scoreEval.teamScore
                      ? `<button type="button" class="btn btn-sm" data-open-match="${esc(m.id)}|scores">🏆 Score</button>`
                      : ""
                  }
                  ${filter === "upcoming" ? `<button type="button" class="btn btn-sm" data-cal-match="${esc(m.id)}" title="Add to phone calendar">📅 Calendar</button>` : ""}
                  ${isCap ? `<button type="button" class="btn btn-sm" data-edit-match="${esc(m.id)}">✏️ Edit</button>` : ""}
                </div>
              </article>`;
          })
          .join("");

        bodyHtml = filterBarHtml + needsScoreBannerHtml + `<div class="match-list">${cardsHtml}</div>`;
      }
    }

    const hasRepliedAny = Boolean(
      mePlayer &&
      upcomingMatches.some((m) => {
        const av = store.state.availability[`${m.id}_${mePlayer.id}`];
        return av && av.status && av.status !== "pending";
      })
    );

    return `
      ${renderTeamNoticeBanner()}
      ${heroHtml}

      <section class="card" style="margin-top:18px">
        <div class="section-head">
          <div>
            <h2 class="section-title">${esc(season.name)} Schedule &amp; Availability</h2>
            ${
              !hasRepliedAny
                ? `<p class="section-sub">
                    ${
                      availMode === "grid"
                        ? "Tap any cell to cycle <strong>Yes → Maybe → No</strong> in 1 tap, or tap 📝 for a note. Blue dot = in lineup."
                        : "Tap <strong>Yes</strong>, <strong>Maybe</strong>, or <strong>No</strong> — your choice saves automatically."
                    }
                  </p>`
                : ""
            }
          </div>
          <div class="btn-row">
            ${seasonSwitcherHtml}
            <div class="segmented" role="tablist" aria-label="Schedule display mode">
              <button type="button" class="seg-btn ${availMode === "my" ? "active" : ""}" data-avail-mode="my">My Schedule</button>
              <button type="button" class="seg-btn ${availMode === "grid" ? "active" : ""}" data-avail-mode="grid">Team Grid</button>
            </div>
            ${isCap ? `<button type="button" class="btn btn-primary btn-sm" id="btnAddMatch">+ Add Match</button>` : ""}
          </div>
        </div>
        ${unansweredBannerHtml}
        ${bodyHtml}
      </section>
    `;
  }

  // ---- Tab 2: Match Center (Availability · Lineup · Scorecard) ----
  function renderLineupView() {
    ensureSelectedMatches();
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const match = matches.find((m) => m.id === ui.selectedMatchId) || null;
    const players = store.state.players.filter((p) => p.active !== false);
    const allPlayers = store.state.players;
    const byId = Object.fromEntries(allPlayers.map((p) => [p.id, p]));
    const isCap = ui.session.isCaptainUnlocked;
    const meId = ui.session.currentPlayerId;

    if (!match) {
      return `
        <section class="card">
          <h2 class="section-title">Match Center</h2>
          <p class="section-sub">No matches found in ${esc(season.name)}.${isCap ? " Add a match on Schedule or import from Admin." : ""}</p>
        </section>`;
    }

    const fmt = M.getMatchFormat(match, season);
    const slots = M.getCourtSlots(fmt.singlesCount, fmt.doublesCount);
    const needed = M.getTotalSpots(fmt.singlesCount, fmt.doublesCount);
    const assignedSet = M.getAssignedPlayerIds(match);
    const matchEval = M.evaluateMatchScore(match, season);
    const recordsById = getSeasonRecordsById(matches, season);
    const matchBadgeCls =
      matchEval.result === "loss" ? "badge-loss" : matchEval.result === "tie" ? "badge-tie" : matchEval.result === "win" ? "badge-win" : "badge-muted";

    const groupedPlayers = { available: [], maybe: [], pending: [], unavailable: [] };
    players.forEach((p) => {
      const av = store.state.availability[`${match.id}_${p.id}`];
      const st = av ? av.status : "pending";
      groupedPlayers[st].push({ player: p, status: st, note: av ? av.note : "" });
    });
    Object.values(groupedPlayers).forEach((arr) => arr.sort((a, b) => a.player.name.localeCompare(b.player.name)));

    let subBodyHtml = "";

    if (ui.matchSubTab === "availability") {
      const ordered = [
        ...groupedPlayers.available,
        ...groupedPlayers.maybe,
        ...groupedPlayers.pending,
        ...groupedPlayers.unavailable
      ];
      const rowsHtml = ordered
        .map(({ player, status, note }) => {
          const isMe = player.id === meId;
          const canEdit = isCap || isMe || !meId;
          const court = getPlayerCourtInMatch(match, player.id);
          return `
            <div class="match-avail-row ${isMe ? "is-me" : ""}">
              <div style="min-width:170px;flex:1">
                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
                  <strong>${esc(player.name)}</strong>
                  ${formatRecordBadgeHtml(recordsById[player.id])}
                  ${court ? `<span class="badge badge-home">${esc(court.key)}</span>` : ""}
                </div>
                ${note ? `<div style="font-size:0.8rem;color:var(--ink-500);margin-top:2px">📝 ${esc(note)}</div>` : ""}
              </div>
              <div class="my-avail-actions">
                ${
                  canEdit
                    ? `<button type="button" class="avail-pill-btn ${status === "available" ? "active-available" : ""}" data-match-avail="${esc(match.id)}|${esc(player.id)}|available">✓ Yes</button>
                       <button type="button" class="avail-pill-btn ${status === "maybe" ? "active-maybe" : ""}" data-match-avail="${esc(match.id)}|${esc(player.id)}|maybe">? Maybe</button>
                       <button type="button" class="avail-pill-btn ${status === "unavailable" ? "active-unavailable" : ""}" data-match-avail="${esc(match.id)}|${esc(player.id)}|unavailable">✕ No</button>
                       <button type="button" class="btn-note-labeled ${note ? "has-note" : ""}" data-note-avail="${esc(match.id)}|${esc(player.id)}">${note ? "📝 Note" : "+ Note"}</button>`
                    : `<span class="badge ${status === "available" ? "badge-win" : status === "maybe" ? "badge-tie" : status === "unavailable" ? "badge-loss" : "badge-muted"}">${status === "available" ? "✓ Yes" : status === "maybe" ? "? Maybe" : status === "unavailable" ? "✕ No" : "No response"}</span>`
                }
              </div>
            </div>`;
        })
        .join("");

      subBodyHtml = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px">
          <div class="btn-row" style="font-size:0.84rem">
            <span class="badge badge-win">✅ ${groupedPlayers.available.length} Yes (need ${needed})</span>
            <span class="badge badge-tie">🤔 ${groupedPlayers.maybe.length} Maybe</span>
            <span class="badge badge-muted">— ${groupedPlayers.pending.length} No response</span>
            <span class="badge badge-loss">❌ ${groupedPlayers.unavailable.length} No</span>
          </div>
          ${isCap ? `<button type="button" class="btn btn-sm" id="btnSendAvailReminder">💬 Remind Team</button>` : ""}
        </div>
        <div class="match-avail-grid">${rowsHtml}</div>
      `;
    } else if (ui.matchSubTab === "scores") {
      const courtScores = match.courtScores || {};
      const lineupVisible = M.isLineupVisible(match, isCap);
      const myCourt = meId ? getPlayerCourtInMatch(match, meId) : null;
      const orderedSlots = matchEval.slots.slice().sort((a, b) => {
        const aMine = myCourt && myCourt.key === a.key ? -1 : 0;
        const bMine = myCourt && myCourt.key === b.key ? -1 : 0;
        return aMine - bMine;
      });
      const courtRowsHtml = orderedSlots
        .map((slot) => {
          const isDefLine = lineupVisible && M.isCourtDefaulted(match, slot.key);
          const isMyCourt = Boolean(myCourt && myCourt.key === slot.key);
          const pids = lineupVisible ? ((match.lineup && match.lineup[slot.key]) || []) : [];
          const assignedNames = isDefLine
            ? []
            : pids
                .map((pid) => (byId[pid] ? `${byId[pid].name} (${formatRecordText(recordsById[pid])})` : ""))
                .filter(Boolean);
          const sc = courtScores[slot.key] || {};
          const ev = matchEval.perCourt[slot.key] || { outcome: "", outcomeLabel: "", scoreText: "" };
          const rowCls = [
            ev.outcome === "win" ? "is-win" : ev.outcome === "loss" ? "is-loss" : "",
            isMyCourt ? "is-my-court" : ""
          ].filter(Boolean).join(" ");
          const pillCls = ev.outcome === "win" ? "badge-win" : ev.outcome === "loss" ? "badge-loss" : "badge-muted";
          const curOutcome = sc.outcome || "auto";

          return `
            <div class="scorecard-court ${rowCls}" data-score-court="${esc(slot.key)}">
              <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
                <span class="badge ${slot.type === "singles" ? "badge-home" : "badge-format"}" style="font-size:0.86rem;padding:5px 10px">${esc(slot.shortLabel)}</span>
                ${isMyCourt ? `<span class="badge badge-ntrp">⭐ Your Court</span>` : ""}
              </div>

              <div style="display:grid;gap:6px;min-width:0">
                <div style="font-weight:700;font-size:0.9rem;color:var(--ink-900)">
                  ${isDefLine ? `<span class="badge badge-loss">DEFAULT</span>` : assignedNames.length ? esc(assignedNames.join(" & ")) : `<span style="color:var(--ink-400);font-weight:600">No lineup set</span>`}
                </div>
                <input
                  type="text"
                  class="input score-opp-input"
                  data-score-field="opponents"
                  placeholder="Opponent player${slot.size === 2 ? "s" : ""} (optional)"
                  value="${esc(sc.opponents || "")}"
                />
              </div>

              <div class="score-sets-row">
                <div class="set-pair">
                  <span class="set-pair-label">Set 1</span>
                  <div class="set-pair-inputs">
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s1Us" aria-label="${esc(slot.label)} Set 1 Us" placeholder="Us" value="${esc(sc.s1Us || "")}" />
                    <span class="score-dash">-</span>
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s1Them" aria-label="${esc(slot.label)} Set 1 Opp" placeholder="Opp" value="${esc(sc.s1Them || "")}" />
                  </div>
                </div>
                <div class="set-pair">
                  <span class="set-pair-label">Set 2</span>
                  <div class="set-pair-inputs">
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s2Us" aria-label="${esc(slot.label)} Set 2 Us" placeholder="Us" value="${esc(sc.s2Us || "")}" />
                    <span class="score-dash">-</span>
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s2Them" aria-label="${esc(slot.label)} Set 2 Opp" placeholder="Opp" value="${esc(sc.s2Them || "")}" />
                  </div>
                </div>
                <div class="set-pair">
                  <span class="set-pair-label">Set 3 / TB</span>
                  <div class="set-pair-inputs">
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s3Us" aria-label="${esc(slot.label)} Set 3 Us" placeholder="Us" value="${esc(sc.s3Us || "")}" />
                    <span class="score-dash">-</span>
                    <input type="text" inputmode="numeric" maxlength="2" class="score-num" data-score-field="s3Them" aria-label="${esc(slot.label)} Set 3 Opp" placeholder="Opp" value="${esc(sc.s3Them || "")}" />
                  </div>
                </div>
              </div>

              <div>
                <select class="select score-outcome-select" data-score-field="outcome" aria-label="${esc(slot.label)} Result">
                  <option value="auto" ${curOutcome === "auto" ? "selected" : ""}>Auto (sets)</option>
                  <option value="win" ${curOutcome === "win" ? "selected" : ""}>Win</option>
                  <option value="loss" ${curOutcome === "loss" ? "selected" : ""}>Loss</option>
                  <option value="default_win" ${curOutcome === "default_win" ? "selected" : ""}>Default Win</option>
                  <option value="default_loss" ${curOutcome === "default_loss" ? "selected" : ""}>Default Loss</option>
                  <option value="retired_win" ${curOutcome === "retired_win" ? "selected" : ""}>Retired (Win)</option>
                  <option value="retired_loss" ${curOutcome === "retired_loss" ? "selected" : ""}>Retired (Loss)</option>
                  <option value="double_default" ${curOutcome === "double_default" ? "selected" : ""}>Double Default</option>
                </select>
              </div>

              <div class="score-outcome-pill" data-court-pill="${esc(slot.key)}">
                <span class="badge ${pillCls}">${esc(ev.outcomeLabel || "—")}</span>
              </div>
            </div>`;
        })
        .join("");

      subBodyHtml = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <label for="scoreMatchStatus" style="font-size:0.84rem;font-weight:700;color:var(--ink-700)">Status:</label>
            <select id="scoreMatchStatus" class="select" style="width:auto;min-height:38px;padding:6px 10px">
              <option value="scheduled" ${match.status === "scheduled" ? "selected" : ""}>Scheduled</option>
              <option value="completed" ${match.status === "completed" ? "selected" : ""}>Completed</option>
              <option value="rained_out" ${match.status === "rained_out" ? "selected" : ""}>Rained Out</option>
            </select>
            <span style="font-size:0.8rem;color:var(--ink-500)">Anyone on the team can enter scores (cursor auto-advances between Set 1 &amp; 2 boxes).</span>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-sm" id="btnCopyScorecard">📋 Copy Scorecard</button>
            ${isCap ? `<button type="button" class="btn btn-sm btn-danger" id="btnClearScorecard">Clear All</button>` : ""}
            <button type="button" class="btn btn-volt btn-sm" id="btnSaveScorecard">✓ Save Scorecard</button>
          </div>
        </div>
        <div id="scorecardCourtsContainer">${courtRowsHtml}</div>
        <div class="scorecard-save-bar">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span id="scorecardDirtyBadge" class="score-dirty-pill ${ui.scorecardDirty ? "is-dirty" : ""}">
              ${ui.scorecardDirty ? "● Unsaved score changes" : "✓ All changes saved"}
            </span>
            <span id="liveTeamScoreBadgeBottom" class="badge ${matchBadgeCls}" style="font-size:0.82rem">
              ${esc(matchEval.teamScore || (match.status === "rained_out" ? "Rained Out" : "Scheduled"))}
            </span>
          </div>
          <button type="button" class="btn btn-volt" id="btnSaveScorecardBottom">✓ Save Scorecard</button>
        </div>
      `;
    } else if (!M.isLineupVisible(match, isCap)) {
      const meRosterPlayer = meId ? byId[meId] : null;
      const isRosterCaptainLocked = Boolean(meRosterPlayer && meRosterPlayer.isCaptain);
      subBodyHtml = `
        <div class="callout" style="text-align:center;padding:28px 18px">
          <div style="font-size:1.8rem;margin-bottom:6px">📝</div>
          <div style="font-weight:800;font-size:1.02rem;color:var(--navy-900);margin-bottom:4px">${
            isRosterCaptainLocked ? "Draft Lineup — Captain Access" : "Lineup in Draft"
          }</div>
          <div style="color:var(--ink-500);max-width:460px;margin:0 auto 14px">
            ${
              isRosterCaptainLocked
                ? `Hi ${esc(meRosterPlayer.name.split(" ")[0])} — unlock Captain Mode with your team PIN to edit or publish the lineup for <strong>vs ${esc(match.opponent)}</strong>.`
                : `Your captains are still finalizing court pairings for <strong>vs ${esc(match.opponent)}</strong>. Make sure your availability is marked — courts will appear here once published!`
            }
          </div>
          <div class="btn-row" style="justify-content:center">
            ${
              isRosterCaptainLocked
                ? `<button type="button" class="btn btn-sm btn-primary" id="btnUnlockFromLineup">🔒 Unlock Captain Mode to Edit &amp; Publish</button>
                   <button type="button" class="btn btn-sm" data-match-sub="availability">Check Availability</button>`
                : `<button type="button" class="btn btn-sm btn-primary" data-match-sub="availability">Check Availability</button>
                   <button type="button" class="btn btn-sm" id="btnUnlockFromLineup">🔒 Captain Login</button>`
            }
          </div>
        </div>
      `;
    } else {
      // Lineup sub-tab
      const playerStatsMap = new Map();
      players.forEach((p) => {
        playerStatsMap.set(p.id, M.getPlayerSeasonStats(p.id, matches, store.state.availability, season));
      });
      const hasFinishedSeasonMatches = matches.some(
        (m) => m.status === "completed" || M.evaluateMatchScore(m, season).courtsRecorded > 0
      );
      const conflicts = M.getLineupAvailabilityConflicts(match, allPlayers, store.state.availability);
      const isDraft = !M.isLineupPublished(match);

      let confirmedCount = 0;
      assignedSet.forEach((pid) => {
        const av = store.state.availability[`${match.id}_${pid}`];
        if (av && av.confirmed === true) confirmedCount++;
      });

      const publishBarHtml =
        isCap && match.status !== "completed"
          ? `<div class="lineup-publish-bar ${isDraft ? "is-draft" : ""}">
              <div>
                <strong>${isDraft ? "📝 Draft Lineup (Visible Only to Captains)" : "📢 Lineup Published to Team"}</strong>
                <div style="font-size:0.78rem;opacity:0.9;margin-top:1px">
                  ${isDraft ? "Tinker freely with pairings — either captain can edit or publish when ready." : "Teammates can view their court assignments and tap to confirm their spot."}
                </div>
              </div>
              <div class="btn-row">
                ${
                  isDraft
                    ? `<button type="button" class="btn btn-sm btn-primary" id="btnTogglePublishLineup">📢 Publish Lineup</button>
                       <button type="button" class="btn btn-sm btn-volt" id="btnPublishAndTextLineup">📢 Publish &amp; Text</button>`
                    : `<button type="button" class="btn btn-sm" id="btnTogglePublishLineup">📝 Switch to Draft (Hide)</button>`
                }
              </div>
            </div>`
          : "";

      let conflictBannerHtml = "";
      if (conflicts.total > 0 && match.status !== "completed") {
        const hardItems = [...conflicts.unavailable, ...conflicts.inactive];
        const maybeItems = conflicts.maybe;
        const lines = [];
        if (hardItems.length) {
          lines.push(
            `⚠️ <strong>Lineup Conflict:</strong> ${hardItems
              .map((c) => `<strong>${esc(c.name)}</strong> (${esc(c.slotKey)} — ${esc(c.label)})`)
              .join(", ")} — swap in an available sub so you don't forfeit a line!`
          );
        }
        if (maybeItems.length) {
          lines.push(
            `🤔 <strong>Heads-up:</strong> ${maybeItems
              .map((c) => `<strong>${esc(c.name)}</strong> (${esc(c.slotKey)})`)
              .join(", ")} marked <strong>Maybe</strong>.`
          );
        }
        conflictBannerHtml = `<div class="lineup-conflict-banner ${hardItems.length === 0 ? "is-maybe-only" : ""}">${lines.join("<br/>")}</div>`;
      }

      // Collect all player availability notes for this match (including players already assigned to courts!)
      const statusLabelShort = { available: "Yes", maybe: "Maybe", unavailable: "No", pending: "Pending" };
      const matchNotesList = players
        .map((p) => {
          const av = store.state.availability[`${match.id}_${p.id}`];
          const noteTxt = av && av.note ? av.note.trim() : "";
          if (!noteTxt) return null;
          const court = getPlayerCourtInMatch(match, p.id);
          return {
            player: p,
            note: noteTxt,
            courtKey: court ? court.key : "",
            status: av.status || "pending"
          };
        })
        .filter(Boolean)
        .sort((a, b) => (b.courtKey ? 1 : 0) - (a.courtKey ? 1 : 0) || a.player.name.localeCompare(b.player.name));

      const captainNotesBoxHtml =
        isCap && matchNotesList.length
          ? `<div class="captain-notes-callout">
              <div class="captain-notes-head">📝 Player Notes for This Match (${matchNotesList.length})</div>
              <ul class="captain-notes-list">
                ${matchNotesList
                  .map(
                    (item) => `<li>
                      <strong>${esc(item.player.name)}</strong>
                      ${
                        item.courtKey
                          ? `<span class="badge badge-home">${esc(item.courtKey)}</span>`
                          : `<span class="badge badge-format">${esc(statusLabelShort[item.status] || item.status)}</span>`
                      }
                      <span>${esc(item.note)}</span>
                    </li>`
                  )
                  .join("")}
              </ul>
            </div>`
          : "";

      const groupOrder = ["available", "maybe", "pending", "unavailable"];
      const groupLabels = {
        available: "✅ Available",
        maybe: "🤔 Maybe",
        pending: "— No Response",
        unavailable: "❌ Unavailable"
      };

      const buildSelectHtml = (slotKey, idx, currentPlayerId) => {
        const conflict = currentPlayerId ? conflicts.byPlayerId[currentPlayerId] : null;
        const conflictCls = conflict
          ? (conflict.type === "maybe" ? "has-conflict-maybe" : "has-conflict-unavail")
          : "";
        const curPlayer = currentPlayerId ? byId[currentPlayerId] : null;
        let innerLabelHtml = `<span class="slot-picker-placeholder">— Select Player ${idx + 1} —</span>`;
        if (curPlayer) {
          const pref = curPlayer.preferredCourt && curPlayer.preferredCourt !== "Both" ? ` • ${curPlayer.preferredCourt[0]}` : "";
          const metaTxt = curPlayer.active === false
            ? "[Inactive — Replace]"
            : `(${formatRecordText(recordsById[curPlayer.id])}${pref})`;
          innerLabelHtml = `<span class="slot-picker-name">${esc(curPlayer.name)}</span><span class="slot-picker-meta">${esc(metaTxt)}</span>`;
        }

        return `
          <button type="button" class="slot-select slot-picker-btn ${currentPlayerId ? "filled" : ""} ${conflictCls}"
            aria-label="${esc(slotKey)} Player ${idx + 1}"
            data-lineup-slot="${esc(slotKey)}|${idx}">
            <span class="slot-picker-main">${innerLabelHtml}</span>
            <span class="slot-picker-caret" aria-hidden="true">▾</span>
          </button>`;
      };

      const defaultedCount = slots.filter((slot) => M.isCourtDefaulted(match, slot.key)).length;
      const courtCardsHtml = slots
        .map((slot) => {
          const isDef = M.isCourtDefaulted(match, slot.key);
          const assignedArr = (match.lineup && Array.isArray(match.lineup[slot.key])) ? match.lineup[slot.key] : [];
          let inner = "";
          const confirmPills = [];
          if (isDef) {
            inner = `<div class="slot-default-banner">
              <span>⛔ <strong>DEFAULT</strong> — Line forfeited in lineup &amp; messages</span>
            </div>`;
          } else {
            for (let i = 0; i < slot.size; i++) {
              const pid = assignedArr[i] || "";
              const p = byId[pid] || null;
              const av = pid ? store.state.availability[`${match.id}_${pid}`] : null;
              const isConf = Boolean(av && av.confirmed === true);
              const conflict = pid ? conflicts.byPlayerId[pid] : null;
              if (isCap) {
                inner += buildSelectHtml(slot.key, i, pid);
              } else {
                inner += `<div class="slot-readonly">
                  <span>${p ? esc(p.name) : '<span style="color:var(--ink-400)">TBD</span>'}</span>
                  <span style="display:inline-flex;align-items:center;gap:6px">
                    ${conflict ? `<span class="conflict-pill ${conflict.type === "maybe" ? "is-maybe" : ""}">⚠️ ${esc(conflict.label)}</span>` : ""}
                    ${p && isConf ? `<span class="confirm-pill is-confirmed">✓ Confirmed</span>` : ""}
                    ${p ? formatRecordBadgeHtml(recordsById[p.id]) : ""}
                  </span>
                </div>`;
              }
              if (p) {
                const first = p.name.split(" ")[0];
                if (conflict && isCap) {
                  confirmPills.push(
                    `<span class="conflict-pill ${conflict.type === "maybe" ? "is-maybe" : ""}">⚠️ ${esc(first)}: ${esc(conflict.label)}</span>`
                  );
                }
                if (p.id === meId) {
                  confirmPills.push(
                    `<button type="button" class="btn-confirm-spot btn-confirm-sm ${isConf ? "is-confirmed" : ""}" data-confirm-spot="${esc(match.id)}|${esc(p.id)}">${isConf ? "✓ You Confirmed" : "✓ Confirm My Spot"}</button>`
                  );
                } else if (isCap && !conflict) {
                  confirmPills.push(
                    `<span class="confirm-pill ${isConf ? "is-confirmed" : "is-pending"}">${isConf ? `✓ ${esc(first)}` : `⏳ ${esc(first)}`}</span>`
                  );
                }
              }
            }
          }
          const confirmStripHtml = confirmPills.length
            ? `<div class="court-confirm-strip">${confirmPills.join("")}</div>`
            : "";
          return `
            <div class="court-card ${isDef ? "is-defaulted" : ""}">
              <div class="court-label-box">
                <span class="court-code ${slot.type}">${esc(slot.shortLabel)}</span>
                <span class="court-name">${esc(slot.label)}</span>
                ${
                  isCap
                    ? `<button type="button" class="btn-default-line ${isDef ? "active" : ""}" data-toggle-default-line="${esc(slot.key)}" title="${isDef ? "Restore this court to normal lineup" : "Mark this court as Default"}">${isDef ? "↩ Undo Default" : "Set Default"}</button>`
                    : isDef
                    ? `<span class="badge badge-loss" style="margin-top:4px">Default</span>`
                    : ""
                }
              </div>
              <div class="court-slots">${inner}${confirmStripHtml}</div>
            </div>`;
        })
        .join("");

      const copyPreview = MSG.formatLineupText(match, season, store.state.players, store.state.team.name, ui.lineupOpts);
      const availSubs = groupedPlayers.available.filter((x) => !assignedSet.has(x.player.id));
      const teammateMsgEnabled = Boolean(store.state.team && store.state.team.teammateMessagingEnabled);
      const canTeammateTextLineup = Boolean(
        !isCap && teammateMsgEnabled && M.isLineupPublished(match) && meId && assignedSet.has(meId)
      );

      subBodyHtml = `
        ${publishBarHtml}
        ${conflictBannerHtml}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px">
          <span style="font-size:0.86rem;color:var(--ink-700)">
            <strong>${assignedSet.size}/${needed}</strong> spots filled${assignedSet.size > 0 ? ` • <strong style="color:var(--green)">${confirmedCount} confirmed</strong>` : ""}${defaultedCount ? ` • ${defaultedCount} line${defaultedCount === 1 ? "" : "s"} defaulted` : ""}
          </span>
          <div class="btn-row">
            ${
              isCap
                ? `<button type="button" class="btn btn-sm" id="btnFormatOverride">⚙️ Format</button>
                   <div class="autofill-group">
                     <select id="autoFillModeSelect" class="select autofill-mode-select" aria-label="Auto-Fill strategy">
                       <option value="fair" ${ui.autoFillMode === "fair" ? "selected" : ""}>Fair Rotation (Playoffs)</option>
                       <option value="strongest" ${ui.autoFillMode === "strongest" ? "selected" : ""}>Strongest (Win % &amp; Pairs)</option>
                     </select>
                     <button type="button" class="btn btn-sm" id="btnAutoFill">✨ Auto-Fill</button>
                   </div>
                   <button type="button" class="btn btn-sm btn-danger" id="btnClearLineup">Clear</button>`
                : canTeammateTextLineup
                ? `<button type="button" class="btn btn-sm btn-primary" id="btnTeammateTextLineup">💬 Text Lineup</button>
                   <button type="button" class="btn btn-sm" id="btnUnlockFromLineup">🔒 Captain Login</button>`
                : `<button type="button" class="btn btn-sm btn-primary" id="btnUnlockFromLineup">🔒 Unlock Captain Mode to Edit</button>`
            }
          </div>
        </div>

        ${captainNotesBoxHtml}

        <div class="grid-lineup">
          <div class="court-grid">${courtCardsHtml}</div>

          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="card" style="padding:16px">
              <div class="section-head" style="margin-bottom:10px">
                <h3 style="margin:0;font-size:0.98rem;font-weight:800">Copy &amp; Paste Lineup</h3>
              </div>
              <div class="btn-row" style="margin-bottom:10px;font-size:0.82rem">
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer">
                  <input type="checkbox" id="chkOptNotes" ${ui.lineupOpts.includeNotes ? "checked" : ""}/> Notes
                </label>
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer">
                  <input type="checkbox" id="chkOptOpp" ${ui.lineupOpts.forOpposingCaptain ? "checked" : ""}/> Opposing Captain format
                </label>
              </div>
              <div id="lineupCopyPreview" class="copy-preview-box">${esc(copyPreview)}</div>
              <div class="btn-row" style="margin-top:12px">
                <button type="button" class="btn btn-volt" id="btnCopyLineupMain" style="flex:1">📋 Copy Lineup</button>
                ${isCap ? `<button type="button" class="btn btn-primary" id="btnTextLineup">💬 Text Lineup</button>` : ""}
              </div>
            </div>

            <div class="card" style="padding:16px">
              <h3 style="margin:0 0 10px;font-size:0.95rem;font-weight:800">Bench &amp; Responses</h3>
              <div style="display:grid;gap:8px;font-size:0.84rem">
                <div>
                  <strong style="color:var(--green)">Available Subs (${availSubs.length}):</strong>
                  <div style="color:var(--ink-700);margin-top:2px">
                    ${availSubs.length ? availSubs.map((x) => `${esc(x.player.name)}${x.note ? ` <em>(${esc(x.note)})</em>` : ""}`).join(", ") : "Everyone available is already assigned."}
                  </div>
                </div>
                <div>
                  <strong style="color:var(--amber)">Maybe (${groupedPlayers.maybe.length}):</strong>
                  <div style="color:var(--ink-700);margin-top:2px">
                    ${groupedPlayers.maybe.length ? groupedPlayers.maybe.map((x) => `${esc(x.player.name)}${x.note ? ` <em>(${esc(x.note)})</em>` : ""}`).join(", ") : "None"}
                  </div>
                </div>
                <div>
                  <strong style="color:var(--red)">Unavailable (${groupedPlayers.unavailable.length}):</strong>
                  <div style="color:var(--ink-700);margin-top:2px">
                    ${groupedPlayers.unavailable.length ? groupedPlayers.unavailable.map((x) => `${esc(x.player.name)}${x.note ? ` <em>(${esc(x.note)})</em>` : ""}`).join(", ") : "None"}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const matchMapsUrl = M.buildMapsUrl(match.location, match.address);
    const checklist = M.normalizeCaptainChecklist(match.captainChecklist);
    const checkItems = [
      { key: "oppConfirmed",     label: "Opp Captain Confirmed" },
      { key: "lineupSent",       label: "Lineup Sent" },
      { key: "lineupsExchanged", label: "Lineups Exchanged" },
      { key: "scoresPosted",     label: "Scores Posted" }
    ];
    const checkDoneCount = checkItems.filter((item) => checklist[item.key]).length;
    const captainChecklistHtml = isCap
      ? `<div class="captain-progress-bar" aria-label="Captain pre-match progress">
          <span class="captain-progress-label">Captain Checklist (${checkDoneCount}/4)</span>
          ${checkItems
            .map(
              (item) => `<button type="button" class="progress-pill-btn ${checklist[item.key] ? "is-done" : ""}" data-cap-check="${esc(item.key)}" aria-pressed="${checklist[item.key] ? "true" : "false"}">
                <span>${checklist[item.key] ? "✓" : "○"}</span>
                <span>${esc(item.label)}</span>
              </button>`
            )
            .join("")}
        </div>`
      : "";

    return `
      <section class="card">
        <div class="section-head">
          <div>
            <h2 class="section-title">vs ${esc(match.opponent)}</h2>
            <p class="section-sub">
              ${esc(M.formatMatchDateFull(match.date))} • <strong>${esc(M.formatWarmupTime12h(match.time))}</strong> warm-up (${esc(M.formatTime12h(match.time))} match) • ${esc(match.homeAway)} • ${fmt.singlesCount}S / ${fmt.doublesCount}D
              ${
                matchMapsUrl
                  ? ` • <a class="maps-inline-link" href="${esc(matchMapsUrl)}" target="_blank" rel="noopener noreferrer">${esc(match.location || match.address)} — Directions ↗</a>`
                  : match.location ? ` • ${esc(match.location)}` : ""
              }
              ${match.ballsAssignedTo ? ` • 🎾 Balls: <strong>${esc(match.ballsAssignedTo)}</strong>` : ""}
            </p>
          </div>
          <div class="btn-row">
            <select id="lineupMatchSelect" class="select" style="width:auto;min-width:230px" aria-label="Switch Match">
              ${matches
                .map((m) => {
                  const ev = M.evaluateMatchScore(m, season);
                  const tag = ev.teamScore ? ` [${ev.teamScore}]` : "";
                  return `<option value="${esc(m.id)}" ${m.id === match.id ? "selected" : ""}>${esc(M.formatMatchDate(m.date))} — vs ${esc(m.opponent)}${esc(tag)}</option>`;
                })
                .join("")}
            </select>
            <button type="button" class="btn btn-sm" data-cal-match="${esc(match.id)}">📅 Calendar</button>
            <span id="liveTeamScoreBadge" class="badge ${matchBadgeCls}" style="font-size:0.84rem;padding:6px 11px">
              ${esc(matchEval.teamScore || (match.status === "rained_out" ? "Rained Out" : "Scheduled"))}
            </span>
          </div>
        </div>

        <div class="match-center-bar">
          <div class="segmented" role="tablist" aria-label="Match sections">
            <button type="button" class="seg-btn ${ui.matchSubTab === "availability" ? "active" : ""}" data-match-sub="availability">📋 Availability (${groupedPlayers.available.length}/${needed})</button>
            <button type="button" class="seg-btn ${ui.matchSubTab === "lineup" ? "active" : ""}" data-match-sub="lineup">🎾 Lineup (${M.isLineupVisible(match, isCap) ? `${assignedSet.size}/${needed}` : "Draft"})</button>
            <button type="button" class="seg-btn ${ui.matchSubTab === "scores" ? "active" : ""}" data-match-sub="scores">🏆 Scorecard</button>
          </div>
          ${
            isCap
              ? `<div class="btn-row">
                  <button type="button" class="btn btn-sm" data-edit-match="${esc(match.id)}">✏️ Edit Match</button>
                  <button type="button" class="btn btn-sm" data-msg-opp="${esc(match.id)}">💬 Text Opp Captain</button>
                </div>`
              : ""
          }
        </div>

        ${captainChecklistHtml}

        ${
          isCap
            ? (() => {
                const oppHist = M.getOpponentHistory(match, store.state.matches, store.state.seasons, store.state.players);
                const pastHtml = oppHist.pastMeetings.length
                  ? oppHist.pastMeetings
                      .slice(0, 2)
                      .map((pm) => {
                        const resCls = pm.result === "win" ? "badge-win" : pm.result === "loss" ? "badge-loss" : "badge-tie";
                        const chips = pm.lines
                          .map(
                            (ln) =>
                              `<span class="rematch-line-chip ${ln.outcome === "win" ? "is-win" : ln.outcome === "loss" ? "is-loss" : ""}"><strong>${esc(ln.court)}:</strong> ${esc(ln.names)}${esc(ln.oppNames)} (${esc(ln.scoreText)})</span>`
                          )
                          .join("");
                        return `<div class="rematch-meeting-box">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                            <strong>Last Meeting: ${esc(M.formatMatchDate(pm.date))} (${esc(pm.homeAway)})</strong>
                            <span class="badge ${resCls}">${esc(pm.teamScore)}</span>
                          </div>
                          ${chips ? `<div class="rematch-lines">${chips}</div>` : ""}
                        </div>`;
                      })
                      .join("")
                  : "";
                const priorNotesHtml = oppHist.priorScoutingNotes.length
                  ? `<div style="font-size:0.8rem;color:var(--ink-700)"><strong>Prior Scouting Note (${esc(M.formatMatchDate(oppHist.priorScoutingNotes[0].date))}):</strong> ${esc(oppHist.priorScoutingNotes[0].note)}</div>`
                  : "";
                return `<div class="scouting-card">
                  <div class="scouting-head">
                    <span>🔍 Captain Scouting &amp; Rematch History vs ${esc(match.opponent)} <span style="font-weight:600;color:var(--ink-500)">(Private to Captains)</span></span>
                    <button type="button" class="btn btn-sm" id="btnSaveScoutingNotes">Save Scouting Note</button>
                  </div>
                  ${pastHtml}
                  ${priorNotesHtml}
                  <input id="scoutingNotesInput" class="input" maxlength="600" placeholder="Private scouting note on ${esc(match.opponent)} (e.g., 1D poaches heavily, court glare, strong 1S)..." value="${esc(match.scoutingNotes || "")}" />
                </div>`;
              })()
            : ""
        }

        ${match.notes ? `<div class="callout" style="margin-bottom:14px">📝 <strong>Match Notes:</strong> ${esc(match.notes)}</div>` : ""}

        ${subBodyHtml}
      </section>
    `;
  }

  // ---- Tab 3: Season Standings & Player Records ----
  function renderScoresView() {
    ensureSelectedMatches();
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const players = store.state.players;
    const isCap = ui.session.isCaptainUnlocked;

    const summary = M.getSeasonScoreSummary(matches, season, players);
    const totalTeamMatches = summary.teamWins + summary.teamLosses + summary.teamTies;
    const winPct = totalTeamMatches ? Math.round((summary.teamWins / totalTeamMatches) * 100) : 0;

    if (!matches.length) {
      return `
        <section class="card">
          <h2 class="section-title">Season Standings &amp; Records</h2>
          <p class="section-sub">No matches in ${esc(season.name)} yet.${isCap ? " Add matches or import your schedule in Admin." : ""}</p>
        </section>`;
    }

    const seasonResultsHtml = matches
      .map((m) => {
        const ev = M.evaluateMatchScore(m, season);
        const bCls =
          ev.result === "loss" ? "badge-loss" : ev.result === "tie" ? "badge-tie" : ev.result === "win" ? "badge-win" : "badge-muted";
        const statusLabel =
          ev.teamScore ||
          (m.status === "rained_out" ? "Rained Out" : m.status === "completed" ? "Completed" : "Enter Score");
        return `
          <div class="match-row score-match-row" style="padding:11px 13px" data-open-match="${esc(m.id)}|scores">
            <div>
              <div style="font-weight:800;font-size:0.92rem">vs ${esc(m.opponent)}</div>
              <div style="font-size:0.78rem;color:var(--ink-500)" class="tabular">
                ${esc(M.formatMatchDate(m.date))} • ${esc(m.homeAway)}
                ${ev.courtsRecorded ? ` • Sets ${ev.setsWon}-${ev.setsLost} • Games ${ev.gamesWon}-${ev.gamesLost}` : ""}
              </div>
            </div>
            <span class="badge ${bCls} tabular">${esc(statusLabel)}</span>
          </div>`;
      })
      .join("");

    const playerRowsHtml = summary.playerRecords.length
      ? summary.playerRecords
          .map((r) => {
            const total = r.wins + r.losses;
            const pct = total ? Math.round((r.wins / total) * 100) : 0;
            const courtBreakdown = M.formatCourtBreakdown(r.byCourt);
            return `
              <tr>
                <td>
                  <div style="font-weight:700">${esc(r.name)}</div>
                  ${courtBreakdown ? `<div class="court-breakdown-sub tabular">${esc(courtBreakdown)}</div>` : ""}
                </td>
                <td class="tabular" style="font-weight:800;color:${r.wins >= r.losses ? "var(--green)" : "var(--red)"}">${r.wins}-${r.losses}</td>
                <td class="tabular">${pct}%</td>
                <td class="tabular">${r.singlesW}-${r.singlesL}</td>
                <td class="tabular">${r.doublesW}-${r.doublesL}</td>
                <td class="tabular">${r.setsW}-${r.setsL}</td>
              </tr>`;
          })
          .join("")
      : `<tr><td colspan="6" style="text-align:center;color:var(--ink-500);padding:20px">Enter court scores on any match to see individual player W-L records here.</td></tr>`;

    const doublesPairRowsHtml =
      summary.doublesPairs && summary.doublesPairs.length
        ? summary.doublesPairs
            .map((pair) => {
              const total = pair.wins + pair.losses;
              const pct = total ? Math.round((pair.wins / total) * 100) : 0;
              return `
                <tr>
                  <td><div style="font-weight:700">${esc(pair.names)}</div></td>
                  <td class="tabular" style="font-weight:800;color:${pair.wins >= pair.losses ? "var(--green)" : "var(--red)"}">${pair.wins}-${pair.losses}</td>
                  <td class="tabular">${pct}%</td>
                  <td class="tabular">${pair.setsW}-${pair.setsL}</td>
                </tr>`;
            })
            .join("")
        : `<tr><td colspan="4" style="text-align:center;color:var(--ink-500);padding:18px">Enter doubles court scores to see partner chemistry records here.</td></tr>`;

    return `
      <div class="score-kpi-grid">
        <div class="score-kpi">
          <div class="score-kpi-label">Team Record (${esc(season.name)})</div>
          <div class="score-kpi-value tabular">${summary.teamWins}-${summary.teamLosses}${summary.teamTies ? `-${summary.teamTies}` : ""}</div>
          <div class="score-kpi-sub">${totalTeamMatches ? `${winPct}% win rate` : "No scored matches yet"}</div>
        </div>
        <div class="score-kpi">
          <div class="score-kpi-label">Individual Courts</div>
          <div class="score-kpi-value tabular">${summary.courtsWon}-${summary.courtsLost}</div>
          <div class="score-kpi-sub">USTA Tiebreaker #1</div>
        </div>
        <div class="score-kpi">
          <div class="score-kpi-label">Sets Won – Lost</div>
          <div class="score-kpi-value tabular">${summary.setsWon}-${summary.setsLost}</div>
          <div class="score-kpi-sub">USTA Tiebreaker #2</div>
        </div>
        <div class="score-kpi">
          <div class="score-kpi-label">Games Won – Lost</div>
          <div class="score-kpi-value tabular">${summary.gamesWon}-${summary.gamesLost}</div>
          <div class="score-kpi-sub">USTA Tiebreaker #3</div>
        </div>
      </div>

      <div class="grid-2">
        <section class="card" style="margin-top:0">
          <div class="section-head">
            <div>
              <h2 class="section-title">Season Match Results</h2>
              <p class="section-sub">Tap any match to view or enter its scorecard.</p>
            </div>
          </div>
          <div style="display:grid;gap:8px">
            ${seasonResultsHtml}
          </div>
        </section>

        <section class="card" style="margin-top:0">
          <div class="section-head">
            <div>
              <h2 class="section-title">Player Season Records</h2>
              <p class="section-sub">Individual W-L records calculated from saved court scorecards.</p>
            </div>
          </div>
          <div class="matrix-wrap" data-scroll-key="results-players">
            <table class="matrix-table">
              <thead>
                <tr>
                  <th style="text-align:left">Player</th>
                  <th>W-L</th>
                  <th>Win %</th>
                  <th>Singles</th>
                  <th>Doubles</th>
                  <th>Sets</th>
                </tr>
              </thead>
              <tbody>
                ${playerRowsHtml}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section class="card" style="margin-top:18px">
        <div class="section-head">
          <div>
            <h2 class="section-title">Doubles Partner Chemistry</h2>
            <p class="section-sub">Combined W-L records for doubles pairings across ${esc(season.name)}.</p>
          </div>
        </div>
        <div class="matrix-wrap" data-scroll-key="results-chemistry">
          <table class="matrix-table">
            <thead>
              <tr>
                <th style="text-align:left">Doubles Pairing</th>
                <th>W-L</th>
                <th>Win %</th>
                <th>Sets</th>
              </tr>
            </thead>
            <tbody>
              ${doublesPairRowsHtml}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  // ---- Tab 3: Roster ----
  function renderRosterView() {
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const recordsById = getSeasonRecordsById(matches, season);
    const isCap = ui.session.isCaptainUnlocked;
    const meId = ui.session.currentPlayerId;
    const q = ui.rosterSearch.trim().toLowerCase();

    const hasValidPhone = (p) => Boolean(p && M.normalizePhone(p.phone));
    const missingPhonePlayers = store.state.players
      .filter((p) => p.active !== false && !hasValidPhone(p))
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
    const missingPhoneCount = missingPhonePlayers.length;

    const inactiveCount = store.state.players.filter((p) => p.active === false).length;
    if (ui.rosterFilter === "inactive" && inactiveCount === 0) {
      ui.rosterFilter = "all";
    }
    if (ui.rosterFilter === "missing_phone" && (!isCap || missingPhoneCount === 0)) {
      ui.rosterFilter = "all";
    }

    const filtered = store.state.players
      .filter((p) => {
        const isInactive = p.active === false;
        if (ui.rosterFilter === "inactive") {
          return isInactive && (!q || p.name.toLowerCase().includes(q));
        }
        if (isInactive && !q) return false;
        if (q && !p.name.toLowerCase().includes(q)) return false;
        if (ui.rosterFilter === "missing_phone") return !hasValidPhone(p);
        if (ui.rosterFilter === "singles") return p.preferredCourt === "Singles" || p.preferredCourt === "Both";
        if (ui.rosterFilter === "doubles") return p.preferredCourt === "Doubles" || p.preferredCourt === "Both";
        if (ui.rosterFilter === "captains") return p.isCaptain;
        return true;
      })
      .sort((a, b) => {
        // Pin your own card first when browsing full roster so self-editing preference is effortless
        if (!q && ui.rosterFilter === "all" && meId) {
          if (a.id === meId) return -1;
          if (b.id === meId) return 1;
        }
        return (b.isCaptain ? 1 : 0) - (a.isCaptain ? 1 : 0) || a.name.localeCompare(b.name);
      });

    const cardsHtml = filtered
      .map((p) => {
        const isMe = Boolean(meId && p.id === meId);
        const stats = M.getPlayerSeasonStats(p.id, matches, store.state.availability, season);
        const smsHref = isCap && p.phone ? MSG.buildSmsUri([p.phone], `Hey ${p.name.split(" ")[0]}! `) : "";
        const curPref = ["Singles", "Doubles", "Both"].includes(p.preferredCourt) ? p.preferredCourt : "Both";
        const selfPrefHtml = isMe
          ? `<div class="self-pref-box">
              <div class="self-pref-head">
                <span>Your Court Preference</span>
                ${ui.savedPlayerPrefId === p.id ? `<span class="saved-pill">Saved ✓</span>` : ""}
              </div>
              <div class="pref-toggle-row" role="group" aria-label="Choose your preferred court">
                <button type="button" class="pref-pill-btn ${curPref === "Singles" ? "active" : ""}" data-self-pref="${esc(p.id)}|Singles">Singles</button>
                <button type="button" class="pref-pill-btn ${curPref === "Doubles" ? "active" : ""}" data-self-pref="${esc(p.id)}|Doubles">Doubles</button>
                <button type="button" class="pref-pill-btn ${curPref === "Both" ? "active" : ""}" data-self-pref="${esc(p.id)}|Both">Both</button>
              </div>
            </div>`
          : "";
        const isInactive = p.active === false;
        const playerHasPhone = hasValidPhone(p);
        return `
          <div class="player-card ${isMe ? "is-me" : ""} ${isInactive ? "is-inactive" : ""}">
            <div class="player-card-head">
              <div>
                <div class="player-name">
                  ${esc(p.name)}
                  ${isMe ? `<span class="badge badge-ntrp" style="margin-left:5px">You</span>` : ""}
                  ${p.isCaptain ? `<span class="badge badge-captain" style="margin-left:5px">Captain</span>` : ""}
                  ${isInactive ? `<span class="badge badge-loss" style="margin-left:5px">Inactive</span>` : ""}
                  ${isCap && !isInactive && !playerHasPhone ? `<span class="badge badge-needs-score" style="margin-left:5px">⚠️ Missing Phone</span>` : ""}
                </div>
                <div style="font-size:0.8rem;color:var(--ink-500);margin-top:2px">
                  Prefers: <strong>${esc(curPref)}</strong>${p.cityState ? ` • ${esc(p.cityState)}` : ""}
                </div>
              </div>
              ${formatRecordBadgeHtml(recordsById[p.id])}
            </div>

            ${selfPrefHtml}

            ${
              isCap
                ? `<div style="font-size:0.83rem;color:var(--ink-700)">
                    <div>📱 ${
                      playerHasPhone
                        ? esc(M.formatPhoneDisplay(p.phone))
                        : '<span style="color:#B45309;font-weight:700">Missing phone number</span>'
                    }</div>
                    ${p.notes ? `<div style="color:var(--ink-500);margin-top:3px">📝 ${esc(p.notes)}</div>` : ""}
                  </div>`
                : ""
            }

            <div class="player-stats-bar tabular">
              <span>🎾 ${stats.assigned} match${stats.assigned === 1 ? "" : "es"}</span>
              <span>✅ ${stats.available} avail</span>
              <span>❌ ${stats.unavailable} out</span>
              ${
                isCap
                  ? `<span class="playoff-pill ${stats.playoffEligible ? "is-eligible" : ""}" title="USTA requires 2 played matches (max 1 default win) to qualify for playoffs">
                      ${stats.playoffEligible ? "✓ Playoff Eligible" : `Playoffs: ${stats.playoffMatches}/2`}
                    </span>`
                  : ""
              }
            </div>

            ${
              isCap
                ? `<div class="btn-row">
                    ${
                      smsHref
                        ? `<a class="btn btn-sm btn-primary" href="${esc(smsHref)}">💬 Text</a>`
                        : `<button type="button" class="btn btn-sm btn-volt" data-edit-player="${esc(p.id)}">+ Add Phone</button>`
                    }
                    <button type="button" class="btn btn-sm" data-edit-player="${esc(p.id)}">Edit</button>
                  </div>`
                : ""
            }
          </div>`;
      })
      .join("");

    const pickMePromptHtml =
      !meId && store.state.players.length > 0
        ? `<div class="unanswered-banner">
            <div>
              <div style="font-weight:800;font-size:0.9rem">Want to set your Singles / Doubles preference?</div>
              <div class="unanswered-banner-sub">Pick your name so you can update your preference right on your card.</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" id="btnRosterPickName">Pick Your Name</button>
          </div>`
        : "";

    const missingPhoneBannerHtml =
      isCap && missingPhoneCount > 0
        ? `<div class="callout callout-warn" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
            <div>
              <strong>⚠️ ${missingPhoneCount} player${missingPhoneCount === 1 ? " is" : "s are"} missing a phone number:</strong>
              ${esc(missingPhonePlayers.map((p) => p.name).join(", "))}.
              <div style="font-size:0.79rem;margin-top:2px;opacity:0.9">They won't receive group texts until a phone number is added.</div>
            </div>
            <button type="button" class="btn btn-sm" data-rfilter="${ui.rosterFilter === "missing_phone" ? "all" : "missing_phone"}">
              ${ui.rosterFilter === "missing_phone" ? "Show All Players" : `Show Missing (${missingPhoneCount})`}
            </button>
          </div>`
        : "";

    const teammateMsgEnabled = Boolean(store.state.team && store.state.team.teammateMessagingEnabled);
    const showTextTeamBtn = Boolean(teammateMsgEnabled && store.state.players.length > 1);

    return `
      <section class="card">
        <div class="section-head">
          <div>
            <h2 class="section-title">Team Roster (${store.state.players.length})</h2>
            <p class="section-sub">
              ${
                isCap
                  ? "Captain Mode active — phone numbers & editing enabled. Tap your card to set your Singles / Doubles preference."
                  : teammateMsgEnabled
                  ? "Tap your card to set Singles / Doubles preference, or tap Text Team to start a group text."
                  : "Tap your card to set whether you prefer Singles, Doubles, or Both. Phone numbers stay private to captains."
              }
            </p>
          </div>
          <div class="btn-row">
            ${showTextTeamBtn ? `<button type="button" class="btn btn-sm ${isCap ? "" : "btn-primary"}" id="btnTeammateTextTeam">💬 Text Team</button>` : ""}
            ${
              isCap
                ? `<button type="button" class="btn btn-sm btn-primary" id="btnAddPlayer">+ Add Player</button>`
                : ""
            }
          </div>
        </div>

        ${pickMePromptHtml}
        ${missingPhoneBannerHtml}

        <div class="btn-row" style="margin-bottom:14px;justify-content:space-between">
          <input id="rosterSearchInput" class="input" style="max-width:300px" type="search" placeholder="Search player name..." value="${esc(ui.rosterSearch)}" />
          <div class="segmented">
            <button type="button" class="seg-btn ${ui.rosterFilter === "all" ? "active" : ""}" data-rfilter="all">All</button>
            <button type="button" class="seg-btn ${ui.rosterFilter === "singles" ? "active" : ""}" data-rfilter="singles">Singles</button>
            <button type="button" class="seg-btn ${ui.rosterFilter === "doubles" ? "active" : ""}" data-rfilter="doubles">Doubles</button>
            <button type="button" class="seg-btn ${ui.rosterFilter === "captains" ? "active" : ""}" data-rfilter="captains">Captains</button>
            ${isCap && missingPhoneCount > 0 ? `<button type="button" class="seg-btn ${ui.rosterFilter === "missing_phone" ? "active" : ""}" data-rfilter="missing_phone">⚠️ Missing # (${missingPhoneCount})</button>` : ""}
            ${inactiveCount > 0 ? `<button type="button" class="seg-btn ${ui.rosterFilter === "inactive" ? "active" : ""}" data-rfilter="inactive">Inactive (${inactiveCount})</button>` : ""}
          </div>
        </div>

        <div class="roster-grid">
          ${cardsHtml || `<div class="callout">No players match your filter.</div>`}
        </div>
      </section>
    `;
  }

  // ---- Tab 4: Messaging Hub ----
  function renderMessagingView() {
    const isCap = ui.session.isCaptainUnlocked;
    if (!isCap) {
      return `
        <section class="card" style="text-align:center;padding:42px 20px">
          <div style="font-size:2rem;margin-bottom:8px">🔒</div>
          <h2 class="section-title">Captain Messaging Hub</h2>
          <p class="section-sub" style="max-width:480px;margin:8px auto 18px">
            Player phone numbers and opposing captain contacts are kept private to captains. Unlock Captain Mode to compose texts for the team, lineup players, and opposing captains.
          </p>
          <button type="button" class="btn btn-primary" id="btnUnlockFromMsg">Unlock Captain Mode</button>
        </section>`;
    }

    ensureSelectedMatches();
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const match = matches.find((m) => m.id === ui.msgMatchId) || null;
    const remWxForCustom = match ? requestMatchWeather(match) : null;
    const wxSummaryForCustom = remWxForCustom && remWxForCustom.status === "ok" ? remWxForCustom.summaryText : "";
    const tplData = buildActiveMsgTemplateData(match, season, wxSummaryForCustom);
    const activeSavedTpl = getSelectedSavedTemplate();

    const activeRecipients = tplData.recipients.filter((r) => !ui.msgExcludedIds.has(r.id));
    const phones = activeRecipients.map((r) => r.phone).filter(Boolean);
    const smsSubject = match
      ? `${M.formatMatchDate(match.date)} vs ${match.opponent} (${match.homeAway})`
      : (store.state.team.name || "");
    const smsHref = MSG.buildSmsUri(phones, ui.msgBody, smsSubject);

    const templatesByAudience = {
      team: [
        { id: "availability", label: "📅 Availability Check-In" },
        { id: "reminder",     label: "⏰ Match Day Reminder" },
        { id: "rain",         label: "🌧️ Weather / Rain Update" },
        { id: "custom",       label: "✏️ Custom Team Text" }
      ],
      players: [
        { id: "lineup",  label: "🎾 Official Match Lineup" },
        { id: "confirm", label: "✅ Confirm Lineup" },
        { id: "sub",     label: "🙋 Request a Sub" },
        { id: "single",  label: "👤 Direct Player Text" }
      ],
      opposing: [
        { id: "opp_confirm", label: "🤝 Pre-Match Confirmation" },
        { id: "opp_lineup",  label: "📋 Exchange Lineups" },
        { id: "opp_rain",    label: "🌧️ Weather / Rain Check" },
        { id: "opp_thanks",  label: "🏆 Post-Match Thanks" }
      ]
    };

    const savedForAudience = getSavedTemplates().filter(
      (t) => t.audience === "all" || t.audience === ui.msgAudience
    );

    const allConfirmedLineup =
      ui.msgAudience === "players" &&
      ui.msgTemplateId === "confirm" &&
      tplData.recipients.length > 0 &&
      activeRecipients.length === 0;

    return `
      <section class="card">
        <div class="section-head">
          <div>
            <h2 class="section-title">Captain Messaging Hub</h2>
            <p class="section-sub">One-click templates, saved team presets &amp; native SMS links (no paid SMS service needed).</p>
          </div>
          <div class="segmented">
            <button type="button" class="seg-btn ${ui.msgAudience === "team" ? "active" : ""}" data-msg-aud="team">👥 Whole Team</button>
            <button type="button" class="seg-btn ${ui.msgAudience === "players" ? "active" : ""}" data-msg-aud="players">🎾 Lineup &amp; Players</button>
            <button type="button" class="seg-btn ${ui.msgAudience === "opposing" ? "active" : ""}" data-msg-aud="opposing">🤝 Opposing Captain</button>
          </div>
        </div>

        <div class="form-grid" style="margin-bottom:10px">
          <div class="form-field">
            <label for="msgMatchSelect">Match Context</label>
            <select id="msgMatchSelect" class="select">
              ${matches
                .map(
                  (m) =>
                    `<option value="${esc(m.id)}" ${m.id === ui.msgMatchId ? "selected" : ""}>${esc(M.formatMatchDate(m.date))} vs ${esc(m.opponent)} (${m.homeAway})</option>`
                )
                .join("")}
            </select>
          </div>

          ${
            ui.msgAudience === "players" && ui.msgTemplateId === "single"
              ? `<div class="form-field">
                  <label for="msgSinglePlayerSelect">Recipient Player</label>
                  <select id="msgSinglePlayerSelect" class="select">
                    ${store.state.players
                      .slice()
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map(
                        (p) =>
                          `<option value="${esc(p.id)}" ${p.id === ui.msgSinglePlayerId ? "selected" : ""}>${esc(p.name)} (${p.phone ? M.formatPhoneDisplay(p.phone) : "no phone"})</option>`
                      )
                      .join("")}
                  </select>
                </div>`
              : ui.msgAudience === "opposing" && match
              ? (() => {
                  const oppPhoneNorm = M.normalizePhone(match.opposingCaptainPhone);
                  return `<div class="form-field">
                  <label>Opposing Captain Contact (${esc(match.opponent)})</label>
                  <div class="opp-contact-row">
                    <input id="oppCapNameInline" class="input" placeholder="Captain Name" value="${esc(match.opposingCaptainName || "")}" />
                    <input id="oppCapPhoneInline" class="input" type="tel" placeholder="(555) 000-0000" value="${esc(match.opposingCaptainPhone || "")}" />
                    <a id="btnCallOppCap" class="btn btn-sm btn-call-opp" href="${oppPhoneNorm ? `tel:${esc(oppPhoneNorm)}` : "#"}" ${oppPhoneNorm ? "" : "hidden"} title="Call opposing captain">📞 Call</a>
                  </div>
                </div>`;
                })()
              : `<div class="form-field">
                  <label>Selected Recipients</label>
                  <div class="callout" style="padding:9px 12px">${activeRecipients.length} recipient${activeRecipients.length === 1 ? "" : "s"} (${phones.length} with phone numbers)</div>
                </div>`
          }
        </div>

        <div class="template-pills">
          ${templatesByAudience[ui.msgAudience]
            .map(
              (t) =>
                `<button type="button" class="btn btn-sm ${ui.msgTemplateId === t.id ? "btn-primary" : ""}" data-msg-tpl="${esc(t.id)}">${t.label}</button>`
            )
            .join("")}
          ${savedForAudience
            .map(
              (t) =>
                `<button type="button" class="btn btn-sm btn-saved-tpl ${ui.msgTemplateId === `saved:${t.id}` ? "btn-primary" : ""}" data-msg-tpl="saved:${esc(t.id)}">⭐ ${esc(t.title)}</button>`
            )
            .join("")}
          <button type="button" class="btn btn-sm btn-dashed-tpl" id="btnSaveCustomTemplate" title="Save the current message as a reusable template">+ Save as Template</button>
        </div>

        ${
          activeSavedTpl
            ? `<div class="saved-tpl-bar">
                <span>⭐ Using saved template: <strong>${esc(activeSavedTpl.title)}</strong></span>
                <div class="btn-row">
                  <button type="button" class="btn btn-sm" id="btnEditCustomTemplate">✏️ Edit Template</button>
                  <button type="button" class="btn btn-sm btn-danger" id="btnDeleteCustomTemplate">Delete</button>
                </div>
              </div>`
            : ""
        }

        ${
          tplData.recipients.length
            ? `<div>
                <div style="font-size:0.8rem;font-weight:700;color:var(--ink-700)">${
                  ui.msgAudience === "team" && ui.msgTemplateId === "availability"
                    ? "Recipients (default: captains + players who haven't entered availability for this match — click to include/exclude):"
                    : ui.msgAudience === "players" && ui.msgTemplateId === "confirm"
                    ? allConfirmedLineup
                      ? "✅ Everyone in the lineup has already confirmed! Click any name below if you still want to text them:"
                      : "Recipients (default: lineup players who haven't confirmed yet — click to include/exclude):"
                    : ui.msgAudience === "opposing"
                    ? "Recipients (opposing captain + your team captains — click to include/exclude):"
                    : "Recipients (click to include/exclude):"
                }</div>
                <div class="recipient-chips">
                  ${tplData.recipients
                    .map((r) => {
                      const included = !ui.msgExcludedIds.has(r.id);
                      const hasRecipPhone = Boolean(M.normalizePhone(r.phone));
                      return `<button type="button" class="recipient-chip ${included ? "selected" : ""}" data-toggle-recip="${esc(r.id)}">
                        <span>${included ? "✓" : "+"}</span>
                        <span>${esc(r.name)}</span>
                        ${hasRecipPhone ? "" : `<span style="color:#B45309;font-weight:700">(⚠️ no phone)</span>`}
                      </button>`;
                    })
                    .join("")}
                </div>
                ${
                  (() => {
                    const missingRecips = ui.msgAudience !== "opposing"
                      ? activeRecipients.filter((r) => !M.normalizePhone(r.phone))
                      : [];
                    return missingRecips.length > 0
                      ? `<div class="callout callout-warn" style="margin-top:8px;padding:9px 12px;font-size:0.82rem">
                          ⚠️ <strong>Missing phone number:</strong> ${esc(missingRecips.map((r) => r.name).join(", "))} won't be included when opening your Messages app or copying phone numbers. Add their number on the Team tab.
                        </div>`
                      : "";
                  })()
                }
              </div>`
            : ""
        }

        ${
          ui.msgAudience === "team" && ui.msgTemplateId === "reminder" && match
            ? (() => {
                const remWx = requestMatchWeather(match);
                let wxHint = "Loading forecast...";
                if (remWx && remWx.status === "ok") wxHint = remWx.summaryText;
                else if (remWx && remWx.message) wxHint = remWx.message;
                else if (remWx) wxHint = "Forecast unavailable for this match";
                return `
                  <div class="msg-weather-opt">
                    <label for="chkMsgIncludeWeather">
                      <input type="checkbox" id="chkMsgIncludeWeather" ${ui.msgIncludeWeather ? "checked" : ""} />
                      <span>Include brief weather summary</span>
                    </label>
                    <span class="msg-weather-preview">${esc(wxHint)}</span>
                  </div>`;
              })()
            : ""
        }

        <div class="form-field full">
          <label for="msgComposerBody">Message Text (editable before sending or copying)</label>
          <textarea id="msgComposerBody" class="textarea" rows="8">${esc(ui.msgBody)}</textarea>
        </div>

        <div class="btn-row" style="margin-top:14px;justify-content:space-between">
          <div class="btn-row">
            <button type="button" class="btn btn-volt" id="btnCopyMessage">📋 Copy Message</button>
            <button type="button" class="btn" id="btnShareMessage" title="Share to WhatsApp, GroupMe, iMessage, or any app">📤 Share</button>
            <button type="button" class="btn" id="btnCopyPhones">📱 Copy Phone Numbers (${phones.length})</button>
            <a id="btnOpenSms" class="btn btn-primary" href="${esc(smsHref)}">💬 Open in Messages App</a>
          </div>
          <span style="font-size:0.8rem;color:var(--ink-500)" id="msgCharCount">${ui.msgBody.length} chars</span>
        </div>
      </section>
    `;
  }

  // ---- Tab 6: Admin ----
  function renderSyncView() {
    const season = getActiveSeason();
    const isCap = ui.session.isCaptainUnlocked;
    const fbCfg = store.getSavedFirebaseConfig();

    let previewHtml = "";
    if (ui.syncPreview) {
      if (ui.syncPreview.warnings && ui.syncPreview.warnings.length) {
        previewHtml += `<div class="callout callout-warn" style="margin-top:12px">${ui.syncPreview.warnings.map(esc).join("<br/>")}</div>`;
      }
      if (ui.syncSubTab === "schedule" && ui.syncPreview.matches && ui.syncPreview.matches.length) {
        const rows = ui.syncPreview.matches
          .map(
            (m) => `
            <tr>
              <td class="tabular">${esc(m.date || "TBD")}</td>
              <td class="tabular"><strong>${esc(M.formatWarmupTime12h(m.time))}</strong> <span style="font-size:0.75rem;color:var(--ink-500)">(${esc(M.formatTime12h(m.time))} match)</span></td>
              <td>${esc(m.homeAway)}</td>
              <td><strong>${esc(m.opponent)}</strong></td>
              <td>${esc(m.location)}</td>
              <td>${esc(m.opposingCaptainName || "")}${m.opposingCaptainPhone ? ` <span style="font-size:0.75rem;color:var(--ink-500)">(${esc(m.opposingCaptainPhone)})</span>` : ""}</td>
            </tr>`
          )
          .join("");
        const existingSeasonMatches = getSeasonMatches();
        const existingCount = existingSeasonMatches.length;
        const normM = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
        let mergeMatchUpdates = 0;
        ui.syncPreview.matches.forEach((inc) => {
          const hit = existingSeasonMatches.some(
            (ex) =>
              (inc.matchNumber && ex.matchNumber && ex.matchNumber === inc.matchNumber) ||
              (inc.date && ex.date === inc.date && normM(ex.opponent) === normM(inc.opponent)) ||
              (normM(ex.opponent) === normM(inc.opponent) && ex.homeAway === inc.homeAway)
          );
          if (hit) mergeMatchUpdates++;
        });
        const mergeMatchAdds = ui.syncPreview.matches.length - mergeMatchUpdates;
        previewHtml += `
          <div style="margin-top:14px">
            <div class="callout" style="margin-bottom:10px">
              Found <strong>${ui.syncPreview.matches.length} match${ui.syncPreview.matches.length === 1 ? "" : "es"}</strong> for <strong>${esc(season.name)}</strong> (${season.singlesCount}S / ${season.doublesCount}D).
              ${
                existingCount > 0
                  ? `<br/><strong>Merge &amp; Update (Recommended):</strong> Updates ${mergeMatchUpdates} existing &amp; adds ${mergeMatchAdds} new while keeping all availability, lineups, notes &amp; scores.`
                  : ""
              }
            </div>
            <div class="matrix-wrap" data-scroll-key="sync-schedule">
              <table class="matrix-table">
                <thead><tr><th>Date</th><th>Warm-up (Match)</th><th>Site</th><th>Opponent</th><th>Facility</th><th>Opp Captain</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
            <div class="btn-row" style="margin-top:12px">
              <button type="button" class="btn btn-primary" id="btnMergeImportSchedule">✓ Merge &amp; Update (Recommended)</button>
              <button type="button" class="btn btn-danger btn-sm" id="btnConfirmImportSchedule">Replace All (${existingCount})</button>
              <button type="button" class="btn" id="btnClearPreview">Cancel Preview</button>
            </div>
          </div>`;
      }
      if (ui.syncSubTab === "roster" && ui.syncPreview.players && ui.syncPreview.players.length) {
        const normP = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
        const existingByNorm = new Map(store.state.players.map((p) => [normP(p.name), p]));
        let mergePlayerUpdates = 0;
        const blankInFilePlayers = [];
        const rows = ui.syncPreview.players
          .map((p) => {
            const ex = existingByNorm.get(normP(p.name));
            if (ex) mergePlayerUpdates++;
            const incHasPhone = Boolean(M.normalizePhone(p.phone));
            if (!incHasPhone) blankInFilePlayers.push(p);
            const incUstaDigits = String(p.ustaNumber || "").replace(/\D/g, "");
            const exPhoneDigits = ex ? String(ex.phone || "").replace(/\D/g, "") : "";
            const exWasUstaId = Boolean(incUstaDigits && incUstaDigits.length >= 8 && exPhoneDigits === incUstaDigits);
            const exHasValidPhone = Boolean(ex && M.normalizePhone(ex.phone) && !exWasUstaId);
            let phoneCellHtml = "";
            if (incHasPhone) {
              phoneCellHtml = esc(M.formatPhoneDisplay(p.phone));
            } else if (exWasUstaId) {
              phoneCellHtml = `<span class="badge badge-needs-score">⚠️ Missing phone (clears USTA# on merge)</span>`;
            } else if (exHasValidPhone) {
              phoneCellHtml = `<span class="badge badge-muted">Blank in file (keeps ${esc(M.formatPhoneDisplay(ex.phone))})</span>`;
            } else {
              phoneCellHtml = `<span class="badge badge-needs-score">⚠️ Missing phone</span>`;
            }
            return `
            <tr>
              <td><strong>${esc(p.name)}</strong>${p.isCaptain ? ` <span class="badge badge-captain">Cap</span>` : ""}</td>
              <td>${esc(p.cityState)}</td>
              <td>${phoneCellHtml}</td>
            </tr>`;
          })
          .join("");
        const mergePlayerAdds = ui.syncPreview.players.length - mergePlayerUpdates;
        previewHtml += `
          <div style="margin-top:14px">
            <div class="callout" style="margin-bottom:10px">
              Found <strong>${ui.syncPreview.players.length} player${ui.syncPreview.players.length === 1 ? "" : "s"}</strong>.
              ${
                store.state.players.length > 0
                  ? `<br/><strong>Merge &amp; Update (Recommended):</strong> Updates ${mergePlayerUpdates} existing &amp; adds ${mergePlayerAdds} new while keeping saved phone numbers, notes, lineups &amp; availability.`
                  : ""
              }
              ${
                blankInFilePlayers.length > 0
                  ? `<br/><span style="color:#B45309;font-weight:700">⚠️ Missing phone number in file (${blankInFilePlayers.length}):</span> ${esc(blankInFilePlayers.map((p) => p.name).join(", "))} — left blank (never filled from USTA#).`
                  : ""
              }
            </div>
            <div class="matrix-wrap" data-scroll-key="sync-roster">
              <table class="matrix-table">
                <thead><tr><th>Player</th><th>City/State</th><th>Phone</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
            <div class="btn-row" style="margin-top:12px">
              <button type="button" class="btn btn-primary" id="btnMergeImportRoster">✓ Merge &amp; Update (Recommended)</button>
              <button type="button" class="btn btn-danger btn-sm" id="btnConfirmImportRoster">Replace All (${store.state.players.length})</button>
              <button type="button" class="btn" id="btnClearPreview">Cancel Preview</button>
            </div>
          </div>`;
      }
    }

    const shareUrl = getShareUrl();
    const isHostedCloud = Boolean(global.COURTSIDE_FIREBASE_CONFIG && global.COURTSIDE_FIREBASE_CONFIG.apiKey);
    const selfSmsBody = `${store.state.team.name || "My Tennis Team"} link: ${shareUrl}\nTeam ID: ${store.state.team.id || store.activeTeamId || ""}\n(Keep your Captain PIN saved privately!)`;
    const selfSmsHref = MSG.buildSmsUri([], selfSmsBody, store.state.team.name || "Tennis Team Link");

    return `
      <section class="card">
        <div class="section-head">
          <div>
            <h2 class="section-title">USTA TennisLink Import</h2>
            <p class="section-sub">Upload a TennisLink "Send to Excel" spreadsheet (.xls/.csv/.tsv) or paste copied table rows below. You can also add or edit matches and players manually from their tabs.</p>
          </div>
          <a class="btn btn-primary btn-sm" href="${esc(getUstaPageUrl())}" target="_blank" rel="noopener noreferrer">Open USTA Page ↗</a>
        </div>

        <div class="segmented" style="margin-bottom:14px">
          <button type="button" class="seg-btn ${ui.syncSubTab === "schedule" ? "active" : ""}" data-sync-sub="schedule">📅 Import Match Schedule</button>
          <button type="button" class="seg-btn ${ui.syncSubTab === "roster" ? "active" : ""}" data-sync-sub="roster">👥 Import Team Roster</button>
        </div>

        ${
          !isCap
            ? `<div class="callout callout-warn" style="margin-bottom:14px">Unlock <strong>Captain Mode</strong> in the top bar to save imported TennisLink data.</div>`
            : ""
        }

        <div class="form-grid">
          <div class="form-field full">
            <label for="tlFileInput">Option A — Upload TennisLink "Send to Excel" file (.xls, .csv, .tsv, .html)</label>
            <input id="tlFileInput" type="file" accept=".xls,.csv,.tsv,.txt,.html,.htm" class="input" />
          </div>
          <div class="form-field full">
            <label for="tlPasteArea">
              Option B — Paste copied ${ui.syncSubTab === "schedule" ? "Match Schedule table" : "Player Roster table"} from Excel or TennisLink
            </label>
            <textarea id="tlPasteArea" class="textarea" placeholder="${
              ui.syncSubTab === "schedule"
                ? "Copy your Match Schedule rows from Excel or TennisLink and paste here..."
                : "Copy your Player Roster rows from Excel or TennisLink and paste here..."
            }">${esc(ui.syncPasteText)}</textarea>
          </div>
        </div>

        <div class="btn-row" style="margin-top:12px">
          <button type="button" class="btn btn-volt" id="btnParseTennisLink">🔍 Preview Import</button>
          <button type="button" class="btn btn-sm" id="btnLoadSamplePaste">Load Sample TennisLink Data</button>
        </div>

        ${previewHtml}
      </section>

      <div class="grid-2" style="margin-top:18px">
        <section class="card" style="margin-top:0">
          <div class="section-head">
            <div>
              <h2 class="section-title">Seasons &amp; Lineup Formats</h2>
              <p class="section-sub">Winter defaults to <strong>1S / 4D</strong>; Spring, Summer &amp; Fall default to <strong>2S / 3D</strong>.</p>
            </div>
            ${isCap ? `<button type="button" class="btn btn-sm btn-primary" id="btnAddSeason">+ New Season</button>` : ""}
          </div>

          <div style="display:grid;gap:10px">
            ${store.state.seasons
              .map(
                (s) => `
                <div class="match-row" style="padding:11px 13px">
                  <div>
                    <div style="font-weight:800">${esc(s.name)} ${s.id === season.id ? '<span class="badge badge-win">Active</span>' : ""}</div>
                    <div style="font-size:0.8rem;color:var(--ink-500)">
                      ${s.singlesCount} Singles / ${s.doublesCount} Doubles (${M.getTotalSpots(s.singlesCount, s.doublesCount)} spots)
                      ${s.flight ? ` • ${esc(s.flight)}` : ""}
                    </div>
                  </div>
                  <div class="btn-row">
                    ${s.id !== season.id ? `<button type="button" class="btn btn-sm" data-switch-season="${esc(s.id)}">Switch</button>` : ""}
                    ${isCap ? `<button type="button" class="btn btn-sm" data-edit-season="${esc(s.id)}">Edit</button>` : ""}
                  </div>
                </div>`
              )
              .join("")}
          </div>
        </section>

        <section class="card" style="margin-top:0">
          <div class="section-head">
            <div>
              <h2 class="section-title">Team Settings &amp; Access</h2>
              <p class="section-sub">Share link, Captain PIN, and local backups.</p>
            </div>
          </div>

          <form id="teamSettingsForm" class="form-grid">
            <div class="form-field full">
              <label for="cfgTeamName">Team Name</label>
              <input id="cfgTeamName" class="input" value="${esc(store.state.team.name)}" ${isCap ? "" : "disabled"} />
            </div>
            <div class="form-field full">
              <label for="cfgHomeFacility">Home Facility</label>
              <input id="cfgHomeFacility" class="input" value="${esc(store.state.team.homeFacility || "")}" ${isCap ? "" : "disabled"} />
            </div>
            <div class="form-field full">
              <label for="cfgTlUrl">USTA TennisLink Page URL</label>
              <input id="cfgTlUrl" class="input" type="url" value="${esc(getUstaPageUrl())}" placeholder="https://tennislink.usta.com/..." ${isCap ? "" : "disabled"} />
            </div>
            <div class="form-field full">
              <label for="cfgTeamNotice">Pinned Team Notice on Schedule (optional, max 280 chars)</label>
              <textarea id="cfgTeamNotice" class="textarea" rows="2" maxlength="280" placeholder="e.g., Gate code 4821 — Doubles starts at 6:00 PM, Singles at 7:30 PM" ${isCap ? "" : "disabled"}>${esc(store.state.team.teamNotice || "")}</textarea>
            </div>
            <div class="form-field full">
              <label for="cfgCaptainPhone">Captain Phone for Teammate "Text Captain" Replies (optional — visible to teammates)</label>
              <input id="cfgCaptainPhone" class="input" type="tel" maxlength="30" value="${esc(store.state.team.captainContactPhone || "")}" placeholder="Leave blank to keep private, or enter (555) 123-4567" ${isCap ? "" : "disabled"} />
            </div>
            ${
              isCap
                ? `<div class="form-field full btn-row">
                    <button type="submit" class="btn btn-primary btn-sm">Save Team Info</button>
                    <button type="button" class="btn btn-sm" id="btnChangePin">🔑 Change Captain PIN</button>
                  </div>`
                : ""
            }
          </form>

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px">
            <div style="font-size:0.84rem;font-weight:800;color:var(--navy-900)">💬 Teammate Group Texting</div>
            <span class="badge ${store.state.team.teammateMessagingEnabled ? "badge-win" : "badge-muted"}">
              ${store.state.team.teammateMessagingEnabled ? "✓ Enabled (Passcode Protected)" : "Off (Captains Only)"}
            </span>
          </div>
          <p style="margin:0 0 10px;font-size:0.79rem;color:var(--ink-500)">
            Lets teammates tap <strong>Text Team</strong> (on the Team tab) or <strong>Text Lineup</strong> (when in a published lineup) after entering a 4-digit Team Passcode once. Private captain notes, emails, and opposing captain numbers always stay captain-only.
          </p>
          ${
            isCap
              ? `<div class="btn-row">
                  <button type="button" class="btn btn-sm ${store.state.team.teammateMessagingEnabled ? "" : "btn-primary"}" id="btnSetTeammatePasscode">
                    ${store.state.team.teammateMessagingEnabled ? "🔑 Change Team Passcode" : "🔓 Enable with Team Passcode"}
                  </button>
                  ${
                    store.state.team.teammateMessagingEnabled
                      ? `<button type="button" class="btn btn-sm btn-danger" id="btnDisableTeammateMsg">Turn Off</button>`
                      : ""
                  }
                </div>`
              : ""
          }

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />

          <div style="font-size:0.82rem;font-weight:700;color:var(--ink-700);margin-bottom:6px">Your Team's Private Share Link</div>
          <div class="share-url-box">
            <code>${esc(shareUrl)}</code>
            <div class="btn-row">
              <button type="button" class="btn btn-sm btn-primary" id="btnCopyShareLink2">🔗 Copy Link</button>
              <a class="btn btn-sm" href="${esc(selfSmsHref)}">📱 Text Myself</a>
            </div>
          </div>
          <p style="margin:10px 0 0;font-size:0.78rem;color:var(--ink-500)">
            Save your Captain PIN (or share it only with your co-captain)—for privacy, lost PINs cannot be recovered. Use <strong>Export JSON Backup</strong> below periodically to keep a personal copy of your season data.
          </p>
        </section>
      </div>

      <details class="card admin-advanced" ${store.firebaseError ? "open" : ""}>
        <summary>
          <span>${isHostedCloud ? "💾 Backups &amp; Sync Status" : "🔧 Advanced: Cloud Connection, Backups &amp; Reset"}</span>
          <span class="status-chip ${store.mode === "firebase" ? "chip-live" : "chip-local"}">
            ${store.mode === "firebase" ? "Cloud Live" : "Local Demo"}
          </span>
        </summary>
        <div class="admin-advanced-body">
          <p class="section-sub" style="margin:0 0 14px">
            Sync Status: <strong>${store.mode === "firebase" ? "Connected to Cloud Live (offline-cached)" : "Local Demo Mode (saved in this browser)"}</strong>
            ${store.firebaseError ? ` — <span style="color:var(--red)">${esc(store.firebaseError)}</span>` : ""}
          </p>

          <div class="btn-row" style="margin-bottom:${isHostedCloud ? "0" : "16px"}">
            <button type="button" class="btn btn-sm" id="btnExportBackup">⬇️ Export JSON Backup</button>
            <label class="btn btn-sm" style="cursor:pointer">
              ⬆️ Restore JSON Backup
              <input id="importBackupInput" type="file" accept=".json" style="display:none" />
            </label>
          </div>

          ${
            !isHostedCloud
              ? `<form id="firebaseConfigForm" class="form-grid">
                  <div class="form-field">
                    <label for="fbTeamId">Team Share ID (URL slug)</label>
                    <input id="fbTeamId" class="input" value="${esc(store.state.team.id || "my-team")}" placeholder="my-league-team" />
                  </div>
                  <div class="form-field">
                    <label for="fbProjectId">Firebase Project ID</label>
                    <input id="fbProjectId" class="input" value="${esc(fbCfg ? fbCfg.projectId : "")}" placeholder="my-tennis-team-123" />
                  </div>
                  <div class="form-field">
                    <label for="fbApiKey">apiKey</label>
                    <input id="fbApiKey" class="input" value="${esc(fbCfg ? fbCfg.apiKey : "")}" placeholder="AIza..." />
                  </div>
                  <div class="form-field">
                    <label for="fbAuthDomain">authDomain</label>
                    <input id="fbAuthDomain" class="input" value="${esc(fbCfg ? fbCfg.authDomain : "")}" placeholder="my-tennis-team-123.firebaseapp.com" />
                  </div>
                  <div class="form-field full">
                    <label for="fbAppId">appId</label>
                    <input id="fbAppId" class="input" value="${esc(fbCfg ? fbCfg.appId : "")}" placeholder="1:123456789:web:abcdef" />
                  </div>
                  <div class="form-field full btn-row">
                    <button type="submit" class="btn btn-primary btn-sm">☁️ Save &amp; Connect Firebase</button>
                    ${
                      store.mode === "firebase"
                        ? `<button type="button" class="btn btn-sm btn-danger" id="btnDisconnectFb">Switch Back to Local Demo</button>`
                        : ""
                    }
                  </div>
                </form>

                <details style="margin-top:14px">
                  <summary style="cursor:pointer;font-weight:700;font-size:0.86rem;color:var(--court-blue)">
                    How to deploy free on Firebase Spark ($0, no credit card)
                  </summary>
                  <ol style="font-size:0.84rem;color:var(--ink-700);line-height:1.65;padding-left:20px;margin:10px 0 0">
                    <li>Create a free Firebase project at <strong>console.firebase.google.com</strong> (Spark plan — no billing required).</li>
                    <li>Enable <strong>Authentication → Anonymous</strong> and <strong>Cloud Firestore</strong> (Production mode).</li>
                    <li>Register a Web App, copy the config values into <code>public/js/firebase-config.js</code> (or paste them above).</li>
                    <li>From this project folder, deploy rules and hosting with:<br/>
                      <code>npx -y firebase-tools@latest login</code><br/>
                      <code>npx -y firebase-tools@latest deploy --only firestore:rules,hosting</code>
                    </li>
                  </ol>
                </details>

                <div class="danger-zone">
                  <div>
                    <strong style="color:var(--red);font-size:0.88rem">Danger Zone</strong>
                    <div style="font-size:0.8rem;color:var(--ink-500)">Overwrites your local browser data with sample Winter &amp; Spring demo teams.</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-danger" id="btnResetDemo">Reset Demo Data</button>
                </div>`
              : ""
          }
        </div>
      </details>
    `;
  }

  // ---- Modals for Editing Matches, Players, Seasons, Availability ----
  function openAvailabilityDialog(matchId, playerId) {
    const match = store.state.matches.find((m) => m.id === matchId);
    const player = store.state.players.find((p) => p.id === playerId);
    if (!match || !player) return;
    const current = store.state.availability[`${matchId}_${playerId}`] || { status: "pending", note: "" };

    openDialog(
      `${player.name} — ${M.formatMatchDate(match.date)}`,
      `<p class="section-sub" style="margin:0 0 14px">vs ${esc(match.opponent)} (${esc(match.homeAway)}) • ${esc(M.formatTime12h(match.time))}</p>
       <form id="availForm" class="form-grid">
         <div class="form-field full">
           <label>Availability Status</label>
           <div class="btn-row">
             <label class="recipient-chip ${current.status === "available" ? "selected" : ""}">
               <input type="radio" name="availStatus" value="available" ${current.status === "available" ? "checked" : ""} /> ✓ Yes
             </label>
             <label class="recipient-chip ${current.status === "maybe" ? "selected" : ""}">
               <input type="radio" name="availStatus" value="maybe" ${current.status === "maybe" ? "checked" : ""} /> ? Maybe
             </label>
             <label class="recipient-chip ${current.status === "unavailable" ? "selected" : ""}">
               <input type="radio" name="availStatus" value="unavailable" ${current.status === "unavailable" ? "checked" : ""} /> ✕ No
             </label>
             <label class="recipient-chip ${current.status === "pending" ? "selected" : ""}">
               <input type="radio" name="availStatus" value="pending" ${current.status === "pending" ? "checked" : ""} /> — Clear
             </label>
           </div>
         </div>
         <div class="form-field full">
           <label for="availNoteInput">Optional Note (e.g., "Prefer doubles", "Can sub", "Out of town")</label>
           <input id="availNoteInput" class="input" maxlength="160" value="${esc(current.note || "")}" placeholder="Optional note for captain..." />
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <button type="button" class="btn btn-sm" id="btnSaveAndTextCap" title="Save your note and open a pre-filled text message to your captain">💬 Save &amp; Text Captain</button>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Save Availability</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        body.querySelectorAll('input[name="availStatus"]').forEach((r) => {
          r.addEventListener("change", () => {
            body.querySelectorAll(".recipient-chip").forEach((c) => c.classList.remove("selected"));
            r.closest(".recipient-chip").classList.add("selected");
          });
        });
        const saveFromForm = async () => {
          const chosen = body.querySelector('input[name="availStatus"]:checked');
          const status = chosen ? chosen.value : "available";
          const note = body.querySelector("#availNoteInput").value.trim();
          ui.pendingAnchorSelector = getEffectiveAvailViewMode() === "grid"
            ? '[data-scroll-key="avail-matrix"]'
            : `[data-match-card="${matchId}"]`;
          const ok = await runSave(() => store.setAvailability(matchId, playerId, status, note), "Could not save availability");
          return ok ? { status, note } : null;
        };
        body.querySelector("#availForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const res = await saveFromForm();
          if (!res) return;
          markMatchSaved(matchId);
          closeDialog();
          showToast(`Updated ${player.name}'s availability`);
        });
        const textCapBtn = body.querySelector("#btnSaveAndTextCap");
        if (textCapBtn) {
          textCapBtn.addEventListener("click", async () => {
            const res = await saveFromForm();
            if (!res) return;
            markMatchSaved(matchId);
            closeDialog();
            const optInCapPhone = String((store.state.team && store.state.team.captainContactPhone) || "").trim();
            const capPhones = optInCapPhone
              ? [optInCapPhone]
              : store.state.players
                  .filter((p) => p.active !== false && p.isCaptain && p.phone)
                  .map((p) => p.phone);
            const statusText =
              res.status === "available"
                ? "Available"
                : res.status === "maybe"
                ? "Maybe"
                : res.status === "unavailable"
                ? "Unavailable"
                : "Updated";
            const msgParts = [
              `Hi Captain, ${player.name} here for ${M.formatMatchDate(match.date)} vs ${match.opponent}: ${statusText}.`
            ];
            if (res.note) msgParts.push(res.note);
            const smsUrl = MSG.buildSmsUri(capPhones, msgParts.join(" "), `${M.formatMatchDate(match.date)} vs ${match.opponent}`);
            showToast(capPhones.length ? "Saved! Opening text to your captain..." : "Availability saved! Choose your captain in Messages to send.");
            global.location.href = smsUrl;
          });
        }
      }
    );
  }

  function openMatchModal(matchId) {
    const season = getActiveSeason();
    const existing = matchId ? store.state.matches.find((m) => m.id === matchId) : null;
    const m = existing || {
      id: M.uid("m"),
      seasonId: season.id,
      matchNumber: "",
      date: "",
      time: "13:00",
      opponent: "",
      homeAway: "Home",
      location: store.state.team.homeFacility || "",
      address: "",
      opposingCaptainName: "",
      opposingCaptainPhone: "",
      status: "scheduled",
      teamScore: "",
      notes: "",
      ballsAssignedTo: "",
      lineupPublished: false,
      lineup: {}
    };
    const activeNames = store.state.players
      .filter((p) => p.active !== false)
      .map((p) => p.name)
      .sort((a, b) => a.localeCompare(b));

    openDialog(
      existing ? "Edit Match" : "Add Match",
      `<form id="matchForm" class="form-grid">
         <div class="form-field">
           <label for="mDate">Date</label>
           <input id="mDate" class="input" type="date" value="${esc(m.date)}" required />
         </div>
         <div class="form-field">
           <label for="mTime">Time</label>
           <input id="mTime" class="input" type="time" value="${esc(m.time || "13:00")}" required />
         </div>
         <div class="form-field full">
           <label for="mOpp">Opponent Team Name</label>
           <input id="mOpp" class="input" value="${esc(m.opponent)}" placeholder="e.g., Oak Ridge Aces" required />
         </div>
         <div class="form-field">
           <label for="mHA">Home / Away</label>
           <select id="mHA" class="select">
             <option value="Home" ${m.homeAway === "Home" ? "selected" : ""}>Home</option>
             <option value="Away" ${m.homeAway === "Away" ? "selected" : ""}>Away</option>
           </select>
         </div>
         <div class="form-field">
           <label for="mNum">TennisLink Match # (optional)</label>
           <input id="mNum" class="input" value="${esc(m.matchNumber || "")}" placeholder="1004829" />
         </div>
         <div class="form-field full">
           <label for="mLoc">Facility / Tennis Center</label>
           <input id="mLoc" class="input" value="${esc(m.location || "")}" placeholder="e.g., Central Tennis Center" />
         </div>
         <div class="form-field full">
           <label for="mAddr">Facility Address (optional)</label>
           <input id="mAddr" class="input" value="${esc(m.address || "")}" placeholder="e.g., 123 Main St, City, ST" />
         </div>
         <div class="form-field">
           <label for="mOppCap">Opposing Captain Name</label>
           <input id="mOppCap" class="input" value="${esc(m.opposingCaptainName || "")}" placeholder="Captain name" />
         </div>
         <div class="form-field">
           <label for="mOppPhone">Opposing Captain Phone</label>
           <input id="mOppPhone" class="input" value="${esc(m.opposingCaptainPhone || "")}" placeholder="(555) 000-0000" />
         </div>
         <div class="form-field">
           <label for="mStatus">Status</label>
           <select id="mStatus" class="select">
             <option value="scheduled" ${m.status === "scheduled" ? "selected" : ""}>Scheduled</option>
             <option value="completed" ${m.status === "completed" ? "selected" : ""}>Completed</option>
             <option value="rained_out" ${m.status === "rained_out" ? "selected" : ""}>Rained Out / TBD</option>
           </select>
         </div>
         <div class="form-field">
           <label for="mScore">Team Score (optional)</label>
           <input id="mScore" class="input" value="${esc(m.teamScore || "")}" placeholder="W 4-1" />
         </div>
         <div class="form-field full">
           <label for="mBalls">Who's Bringing Match Balls? (optional)</label>
           <input id="mBalls" class="input" list="rosterPlayerNames" maxlength="80" value="${esc(m.ballsAssignedTo || "")}" placeholder="Pick a player or leave blank" />
           <datalist id="rosterPlayerNames">
             ${activeNames.map((n) => `<option value="${esc(n)}"></option>`).join("")}
           </datalist>
         </div>
         <div class="form-field full">
           <label for="mNotes">Match Notes (warm-up, court fees, courts)</label>
           <textarea id="mNotes" class="textarea" rows="3">${esc(m.notes || "")}</textarea>
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <div>${existing ? `<button type="button" class="btn btn-danger btn-sm" id="btnDelMatch">Delete Match</button>` : ""}</div>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Save Match</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const delBtn = body.querySelector("#btnDelMatch");
        if (delBtn) {
          delBtn.addEventListener("click", async () => {
            if (!global.confirm(`Delete match vs ${m.opponent}?`)) return;
            const ok = await runSave(() => store.deleteMatch(m.id), "Could not delete match");
            if (!ok) return;
            closeDialog();
            showToast("Match deleted");
          });
        }
        body.querySelector("#matchForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const ok = await runSave(
            () =>
              store.upsertMatch({
                ...m,
                date: body.querySelector("#mDate").value,
                time: body.querySelector("#mTime").value,
                opponent: body.querySelector("#mOpp").value.trim(),
                homeAway: body.querySelector("#mHA").value,
                matchNumber: body.querySelector("#mNum").value.trim(),
                location: body.querySelector("#mLoc").value.trim(),
                address: body.querySelector("#mAddr").value.trim(),
                opposingCaptainName: body.querySelector("#mOppCap").value.trim(),
                opposingCaptainPhone: body.querySelector("#mOppPhone").value.trim(),
                status: body.querySelector("#mStatus").value,
                teamScore: body.querySelector("#mScore").value.trim(),
                ballsAssignedTo: body.querySelector("#mBalls").value.trim(),
                notes: body.querySelector("#mNotes").value.trim()
              }),
            "Could not save match"
          );
          if (!ok) return;
          ui.weatherRequestedKeys.clear();
          closeDialog();
          showToast(existing ? "Match updated" : "Match added");
        });
      }
    );
  }

  function openPlayerModal(playerId) {
    const existing = playerId ? store.state.players.find((p) => p.id === playerId) : null;
    const p = existing || {
      id: M.uid("p"),
      name: "",
      ntrp: "4.0",
      ratingType: "C",
      preferredCourt: "Both",
      isCaptain: false,
      active: true,
      cityState: "",
      phone: "",
      email: "",
      notes: ""
    };

    openDialog(
      existing ? "Edit Player" : "Add Player",
      `<form id="playerForm" class="form-grid">
         <div class="form-field full">
           <label for="pName">Full Name</label>
           <input id="pName" class="input" value="${esc(p.name)}" required />
         </div>
         <div class="form-field">
           <label for="pPref">Preferred Court</label>
           <select id="pPref" class="select">
             ${["Both", "Singles", "Doubles"]
               .map((c) => `<option value="${c}" ${p.preferredCourt === c ? "selected" : ""}>${c}</option>`)
               .join("")}
           </select>
         </div>
         <div class="form-field">
           <label for="pPhone">Mobile Phone (Captain-only)</label>
           <input id="pPhone" class="input" value="${esc(p.phone || "")}" placeholder="(555) 123-4567" />
         </div>
         <div class="form-field">
           <label for="pCity">City, State</label>
           <input id="pCity" class="input" value="${esc(p.cityState || "")}" placeholder="City, ST" />
         </div>
         <div class="form-field" style="justify-content:center;gap:8px">
           <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:8px">
             <input id="pIsCap" type="checkbox" ${p.isCaptain ? "checked" : ""} /> Captain / Co-Captain
           </label>
           <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
             <input id="pActive" type="checkbox" ${p.active !== false ? "checked" : ""} /> Active this season (uncheck if injured)
           </label>
         </div>
         <div class="form-field full">
           <label for="pNotes">Captain Notes (private)</label>
           <input id="pNotes" class="input" value="${esc(p.notes || "")}" placeholder="e.g., Prefers ad side, pairs well with..." />
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <div>${existing ? `<button type="button" class="btn btn-danger btn-sm" id="btnDelPlayer">Remove Player</button>` : ""}</div>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Save Player</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const delBtn = body.querySelector("#btnDelPlayer");
        if (delBtn) {
          delBtn.addEventListener("click", async () => {
            if (!global.confirm(`Remove ${p.name} from the roster?`)) return;
            const ok = await runSave(() => store.deletePlayer(p.id), "Could not remove player");
            if (!ok) return;
            closeDialog();
            showToast("Player removed");
          });
        }
        body.querySelector("#playerForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const nextIsCaptain = body.querySelector("#pIsCap").checked;
          if (existing && existing.isCaptain && !nextIsCaptain && existing.id === ui.session.currentPlayerId) {
            if (!global.confirm("Are you sure you want to remove yourself as Captain / Co-Captain?")) return;
          }
          const ok = await runSave(
            () =>
              store.upsertPlayer({
                ...p,
                name: body.querySelector("#pName").value.trim(),
                ntrp: p.ntrp || "4.0",
                ratingType: p.ratingType || "C",
                preferredCourt: body.querySelector("#pPref").value,
                phone: body.querySelector("#pPhone").value.trim(),
                cityState: body.querySelector("#pCity").value.trim(),
                isCaptain: nextIsCaptain,
                active: body.querySelector("#pActive").checked,
                notes: body.querySelector("#pNotes").value.trim()
              }),
            "Could not save player"
          );
          if (!ok) return;
          closeDialog();
          showToast(existing ? "Player updated" : "Player added");
        });
      }
    );
  }

  function openSeasonModal(seasonId) {
    const existing = seasonId ? store.state.seasons.find((s) => s.id === seasonId) : null;
    const s = existing || {
      id: M.uid("season"),
      name: "",
      seasonType: "winter",
      singlesCount: 1,
      doublesCount: 4,
      teamNumber: "",
      flight: ""
    };

    openDialog(
      existing ? "Edit Season" : "Create New Season",
      `<form id="seasonForm" class="form-grid">
         <div class="form-field full">
           <label for="sName">Season Name</label>
           <input id="sName" class="input" value="${esc(s.name)}" placeholder="e.g., Fall 2027" required />
         </div>
         <div class="form-field full">
           <label for="sType">Season Type (auto-sets USTA format)</label>
           <select id="sType" class="select">
             ${Object.entries(M.SEASON_PRESETS)
               .map(([k, v]) => `<option value="${k}" ${s.seasonType === k ? "selected" : ""}>${esc(v.label)}</option>`)
               .join("")}
           </select>
         </div>
         <div class="form-field">
           <label for="sSingles">Singles Courts</label>
           <input id="sSingles" class="input" type="number" min="0" max="5" value="${s.singlesCount}" required />
         </div>
         <div class="form-field">
           <label for="sDoubles">Doubles Courts</label>
           <input id="sDoubles" class="input" type="number" min="0" max="5" value="${s.doublesCount}" required />
         </div>
         <div class="form-field">
           <label for="sFlight">Flight / Division</label>
           <input id="sFlight" class="input" value="${esc(s.flight || "")}" placeholder="Adult 18+ 4.0 Flight A" />
         </div>
         <div class="form-field">
           <label for="sTeamNum">TennisLink Team #</label>
           <input id="sTeamNum" class="input" value="${esc(s.teamNumber || "")}" placeholder="8042193841" />
         </div>
         <div class="form-field full">
           <label for="sTlUrl">USTA TennisLink Page URL (optional per-season override)</label>
           <input id="sTlUrl" class="input" type="url" value="${esc(s.tennisLinkUrl || "")}" placeholder="https://tennislink.usta.com/..." />
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <div>${existing && store.state.seasons.length > 1 ? `<button type="button" class="btn btn-danger btn-sm" id="btnDelSeason">Delete Season</button>` : ""}</div>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Save Season</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const delSeasonBtn = body.querySelector("#btnDelSeason");
        if (delSeasonBtn && existing) {
          delSeasonBtn.addEventListener("click", async () => {
            const seasonMatchCount = store.state.matches.filter((m) => m.seasonId === s.id).length;
            if (!global.confirm(`Delete season "${s.name}" and its ${seasonMatchCount} match${seasonMatchCount === 1 ? "" : "es"}?`)) return;
            const ok = await runSave(() => store.deleteSeason(s.id), "Could not delete season");
            if (!ok) return;
            ui.selectedMatchId = "";
            ui.scoreMatchId = "";
            ui.msgMatchId = "";
            closeDialog();
            showToast(`Deleted season "${s.name}"`);
          });
        }
        const typeSel = body.querySelector("#sType");
        const sIn = body.querySelector("#sSingles");
        const dIn = body.querySelector("#sDoubles");
        typeSel.addEventListener("change", () => {
          const preset = M.SEASON_PRESETS[typeSel.value];
          if (preset && typeSel.value !== "custom") {
            sIn.value = preset.singlesCount;
            dIn.value = preset.doublesCount;
          }
        });
        body.querySelector("#seasonForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const rawS = parseInt(sIn.value, 10);
          const rawD = parseInt(dIn.value, 10);
          const saved = {
            ...s,
            name: body.querySelector("#sName").value.trim(),
            seasonType: typeSel.value,
            singlesCount: Number.isFinite(rawS) ? rawS : 0,
            doublesCount: Number.isFinite(rawD) ? rawD : 0,
            flight: body.querySelector("#sFlight").value.trim(),
            teamNumber: body.querySelector("#sTeamNum").value.trim(),
            tennisLinkUrl: body.querySelector("#sTlUrl").value.trim()
          };
          const ok = await runSave(async () => {
            await store.upsertSeason(saved);
            if (!existing) {
              await store.updateTeam({ activeSeasonId: saved.id });
            }
          }, "Could not save season");
          if (!ok) return;
          closeDialog();
          showToast(existing ? "Season updated" : `Created ${saved.name}`);
        });
      }
    );
  }

  function openLineupSlotPicker(match, slotKey, idx) {
    const season = getActiveSeason();
    const matches = getSeasonMatches();
    const players = (store.state.players || []).filter((p) => p.active !== false);
    const fmt = M.getMatchFormat(match, season);
    const slots = M.getCourtSlots(fmt.singlesCount, fmt.doublesCount);
    const slotObj = slots.find((s) => s.key === slotKey);
    const slotTitle = slotObj
      ? (slotObj.size > 1 ? `${slotObj.label} — Player ${idx + 1}` : slotObj.label)
      : `${slotKey} — Player ${idx + 1}`;

    const assignedArr = (match.lineup && Array.isArray(match.lineup[slotKey])) ? match.lineup[slotKey] : [];
    const currentPlayerId = assignedArr[idx] || "";
    const assignedSet = M.getAssignedPlayerIds(match);
    const recordsById = getSeasonRecordsById(matches, season);
    const playerStatsMap = new Map();
    players.forEach((p) => {
      playerStatsMap.set(p.id, M.getPlayerSeasonStats(p.id, matches, store.state.availability, season));
    });
    const hasFinishedSeasonMatches = matches.some(
      (m) => m.status === "completed" || M.evaluateMatchScore(m, season).courtsRecorded > 0
    );

    const grouped = { available: [], maybe: [], pending: [], unavailable: [] };
    players.forEach((p) => {
      const av = store.state.availability[`${match.id}_${p.id}`];
      const st = (av && grouped[av.status]) ? av.status : "pending";
      grouped[st].push({ player: p, status: st, note: av && av.note ? av.note.trim() : "" });
    });

    const groupOrder = ["available", "maybe", "pending", "unavailable"];
    const groupLabels = {
      available: "✅ Available",
      maybe: "🤔 Maybe",
      pending: "— No Response",
      unavailable: "❌ Unavailable"
    };

    const groupsHtml = groupOrder
      .map((grp) => {
        const items = grouped[grp];
        if (!items.length) return "";
        // Show open players first, then already-assigned players (alphabetical within each)
        items.sort((a, b) => {
          const aAssigned = assignedSet.has(a.player.id) && a.player.id !== currentPlayerId ? 1 : 0;
          const bAssigned = assignedSet.has(b.player.id) && b.player.id !== currentPlayerId ? 1 : 0;
          if (aAssigned !== bAssigned) return aAssigned - bAssigned;
          return a.player.name.localeCompare(b.player.name);
        });

        const rowsHtml = items
          .map(({ player, note }) => {
            const isCurrent = player.id === currentPlayerId;
            const usedElsewhere = assignedSet.has(player.id) && !isCurrent;
            const otherCourt = usedElsewhere ? getPlayerCourtInMatch(match, player.id) : null;
            const otherLabel = otherCourt && otherCourt.key ? otherCourt.key : "Assigned";
            const stObj = playerStatsMap.get(player.id) || { assigned: 0, playoffMatches: 0, playoffEligible: false };
            const pref = player.preferredCourt && player.preferredCourt !== "Both" ? ` • ${player.preferredCourt}` : "";
            const playoffCue =
              hasFinishedSeasonMatches && !stObj.playoffEligible
                ? ` • ${stObj.playoffMatches}/2 playoffs`
                : "";
            const subLine = `${formatRecordText(recordsById[player.id])}${pref} • ${stObj.assigned} played${playoffCue}`;

            let rowCls = `is-open-${grp}`;
            let badgeHtml = "";
            if (isCurrent) {
              rowCls = "is-current";
              badgeHtml = `<span class="lineup-pick-badge is-current">✓ Here</span>`;
            } else if (usedElsewhere) {
              rowCls = "is-assigned";
              badgeHtml = `<span class="lineup-pick-badge is-assigned">${currentPlayerId ? `⇄ ${esc(otherLabel)}` : `On ${esc(otherLabel)}`}</span>`;
            } else if (grp === "available") {
              badgeHtml = `<span class="lineup-pick-badge is-open">Open</span>`;
            } else if (grp === "maybe") {
              badgeHtml = `<span class="lineup-pick-badge is-maybe">Maybe</span>`;
            } else if (grp === "unavailable") {
              badgeHtml = `<span class="lineup-pick-badge is-unavail">No</span>`;
            }

            return `
              <button type="button" class="lineup-pick-row ${rowCls}" data-pick-player="${esc(player.id)}">
                <div class="lineup-pick-info">
                  <div class="lineup-pick-name">${esc(player.name)}</div>
                  <div class="lineup-pick-sub">${esc(subLine)}</div>
                  ${note ? `<div class="lineup-pick-note">"${esc(note)}"</div>` : ""}
                </div>
                ${badgeHtml}
              </button>`;
          })
          .join("");

        return `
          <div class="lineup-picker-group">
            <div class="lineup-picker-group-label">${groupLabels[grp]} (${items.length})</div>
            <div class="lineup-picker-list">${rowsHtml}</div>
          </div>`;
      })
      .join("");

    const bodyHtml = `
      <div class="lineup-picker-legend">
        <div class="lineup-picker-legend-items">
          <span><span class="lineup-legend-dot is-open"></span>Open</span>
          <span><span class="lineup-legend-dot is-assigned"></span>Assigned (${currentPlayerId ? "tap to swap" : "tap to move"})</span>
        </div>
        ${currentPlayerId ? `<button type="button" class="btn btn-sm btn-danger" data-pick-player="">Clear Slot</button>` : ""}
      </div>
      ${groupsHtml || `<p class="section-sub">No active players on the roster.</p>`}
    `;

    openDialog(slotTitle, bodyHtml, (body) => {
      body.querySelectorAll("[data-pick-player]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const pickedId = btn.getAttribute("data-pick-player") || "";
          closeDialog();
          if (pickedId === currentPlayerId) return;
          const latestMatch = store.state.matches.find((m) => m.id === match.id);
          if (!latestMatch) return;
          const keepPublished = M.isLineupPublished(latestMatch);
          const res = M.applyLineupSlotChange(latestMatch.lineup, slotKey, idx, pickedId);
          const ok = await runSave(
            () => store.upsertMatch({ ...latestMatch, lineup: res.lineup, lineupPublished: keepPublished }),
            "Could not update lineup"
          );
          if (ok && res.movedFromSlotKey) {
            const movedPlayer = store.state.players.find((p) => p.id === pickedId);
            const movedName = movedPlayer ? movedPlayer.name.split(" ")[0] : "Player";
            if (res.swappedWithPlayerId) {
              const swappedPlayer = store.state.players.find((p) => p.id === res.swappedWithPlayerId);
              const swappedName = swappedPlayer ? swappedPlayer.name.split(" ")[0] : "Player";
              if (res.movedFromSlotKey === slotKey) {
                showToast(`Swapped ${movedName} and ${swappedName} on ${slotKey}`);
              } else {
                showToast(`Swapped ${movedName} (${res.movedFromSlotKey}) with ${swappedName} (${slotKey})`);
              }
            } else {
              showToast(`Moved ${movedName} from ${res.movedFromSlotKey} to ${slotKey}`);
            }
          }
        });
      });
    });
  }

  function openFormatOverrideModal(match) {
    const season = getActiveSeason();
    const cur = M.getMatchFormat(match, season);
    openDialog(
      "Match Lineup Format Override",
      `<p class="section-sub" style="margin:0 0 14px">Season default for <strong>${esc(season.name)}</strong> is <strong>${season.singlesCount}S / ${season.doublesCount}D</strong>. Override for this match only:</p>
       <form id="fmtForm" class="form-grid">
         <div class="form-field">
           <label for="fSingles">Singles Courts</label>
           <input id="fSingles" class="input" type="number" min="0" max="5" value="${cur.singlesCount}" />
         </div>
         <div class="form-field">
           <label for="fDoubles">Doubles Courts</label>
           <input id="fDoubles" class="input" type="number" min="0" max="5" value="${cur.doublesCount}" />
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <button type="button" class="btn btn-sm" id="btnUseDefault">Use Season Default</button>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Apply Format</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        body.querySelector("#btnUseDefault").addEventListener("click", async () => {
          const ok = await runSave(() => store.upsertMatch({ ...match, formatOverride: null }), "Could not update format");
          if (!ok) return;
          closeDialog();
          showToast("Reverted to season default format");
        });
        body.querySelector("#fmtForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const rawS = parseInt(body.querySelector("#fSingles").value, 10);
          const rawD = parseInt(body.querySelector("#fDoubles").value, 10);
          const singlesCount = Number.isFinite(rawS) ? rawS : 0;
          const doublesCount = Number.isFinite(rawD) ? rawD : 0;
          const ok = await runSave(
            () => store.upsertMatch({ ...match, formatOverride: { singlesCount, doublesCount } }),
            "Could not update format"
          );
          if (!ok) return;
          closeDialog();
          showToast(`Match format set to ${singlesCount}S / ${doublesCount}D`);
        });
      }
    );
  }

  function renderLoadingView() {
    return `
      <section class="card loading-card" aria-live="polite">
        <div class="loading-spinner" aria-hidden="true"></div>
        <h2 class="section-title" style="margin-top:14px">Loading your team...</h2>
        <p class="section-sub" style="margin-top:4px">Syncing roster, schedule, and availability.</p>
      </section>
    `;
  }

  function renderTeamNoticeBanner() {
    const notice = store.state && store.state.team && String(store.state.team.teamNotice || "").trim();
    if (!notice) return "";
    const isCap = ui.session.isCaptainUnlocked;
    return `
      <section class="team-notice-banner" aria-label="Pinned team notice">
        <div class="team-notice-body">
          <div class="team-notice-label">📌 Pinned Team Notice</div>
          <div>${esc(notice).replace(/\n/g, "<br/>")}</div>
        </div>
        ${isCap ? `<button type="button" class="btn btn-sm" data-edit-team-notice>✏️ Edit</button>` : ""}
      </section>
    `;
  }

  function openTeamNoticeDialog() {
    if (!ui.session.isCaptainUnlocked) {
      promptCaptainPin(() => openTeamNoticeDialog());
      return;
    }
    const cur = (store.state && store.state.team && store.state.team.teamNotice) || "";
    openDialog(
      "Pinned Team Notice",
      `<p class="section-sub" style="margin:0 0 12px">Shown right at the top of Schedule for everyone on the team (great for gate codes, rain delays, or staggered court times).</p>
       <form id="teamNoticeForm" class="form-grid">
         <div class="form-field full">
           <label for="dlgTeamNoticeInput">Notice Message (leave blank to clear)</label>
           <textarea id="dlgTeamNoticeInput" class="textarea" rows="3" maxlength="280" placeholder="e.g., Gate code 4821 — Doubles warms up at 6:00 PM, Singles starts at 7:15 PM.">${esc(cur)}</textarea>
         </div>
         <div class="form-field full btn-row" style="justify-content:space-between">
           <div>${cur ? `<button type="button" class="btn btn-sm btn-danger" id="btnClearTeamNotice">Clear Notice</button>` : ""}</div>
           <div class="btn-row">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="submit" class="btn btn-primary">Save Notice</button>
           </div>
         </div>
       </form>`,
      (body) => {
        body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
        const clrBtn = body.querySelector("#btnClearTeamNotice");
        if (clrBtn) {
          clrBtn.addEventListener("click", async () => {
            const ok = await runSave(() => store.updateTeam({ teamNotice: "" }), "Could not clear notice");
            if (!ok) return;
            closeDialog();
            showToast("Pinned notice cleared");
          });
        }
        body.querySelector("#teamNoticeForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const val = body.querySelector("#dlgTeamNoticeInput").value.trim().slice(0, 280);
          const ok = await runSave(() => store.updateTeam({ teamNotice: val }), "Could not save notice");
          if (!ok) return;
          closeDialog();
          showToast(val ? "Pinned team notice updated!" : "Pinned notice cleared");
        });
      }
    );
  }

  function renderNewTeamChecklist() {
    if (!ui.session.isCaptainUnlocked || !store.state) return "";
    if (store.activeTeamId === "demo-team") return "";
    if (isSetupChecklistDismissed()) return "";

    const hasRoster = store.state.players.length > 0;
    const hasSchedule = store.state.matches.length > 0;
    const hasShared = isTeamLinkShared();
    const allDone = hasRoster && hasSchedule && hasShared;

    // Show while setting up a new or empty team, or right after creation
    if (!ui.justCreatedTeam && hasRoster && hasSchedule) return "";

    const doneCount = (hasRoster ? 1 : 0) + (hasSchedule ? 1 : 0) + (hasShared ? 1 : 0);
    const shareUrl = getShareUrl();
    const selfSmsBody = `${store.state.team.name || "My Tennis Team"} link: ${shareUrl}\nTeam ID: ${store.state.team.id || store.activeTeamId || ""}\n(Keep your Captain PIN saved privately!)`;
    const selfSmsHref = MSG.buildSmsUri([], selfSmsBody, store.state.team.name || "Tennis Team Link");

    return `
      <section class="setup-checklist-card" aria-label="New team setup checklist">
        <div class="setup-checklist-head">
          <div>
            <div style="font-weight:800;font-size:1rem">
              ${allDone ? "🎉 All set! Your team is ready for match day." : `🚀 Quick Team Setup (${doneCount}/3 complete)`}
            </div>
            <div style="font-size:0.84rem;opacity:0.9;margin-top:2px">
              ${allDone ? "You can hide this checklist whenever you're ready." : "Finish these 3 quick steps and your whole team can start marking availability."}
            </div>
          </div>
          <button type="button" class="icon-btn" id="btnDismissSetupChecklist" title="Hide checklist" aria-label="Hide checklist">✕</button>
        </div>

        <div class="setup-steps-list">
          <div class="setup-step-row ${hasRoster ? "is-done" : ""}">
            <div class="setup-step-left">
              <span class="setup-step-check">${hasRoster ? "✓" : "1"}</span>
              <div>
                <div class="setup-step-title">Add or import your roster${hasRoster ? ` (${store.state.players.length} players)` : ""}</div>
                <div style="font-size:0.78rem;color:var(--ink-500)">Upload your TennisLink Player Roster Excel file or add players manually.</div>
              </div>
            </div>
            ${
              !hasRoster
                ? `<div class="btn-row">
                    <button type="button" class="btn btn-sm btn-primary" data-goto-sync="roster">Import Roster</button>
                    <button type="button" class="btn btn-sm" id="btnChecklistAddPlayer">+ Add Player</button>
                  </div>`
                : `<span class="badge badge-win">Done</span>`
            }
          </div>

          <div class="setup-step-row ${hasSchedule ? "is-done" : ""}">
            <div class="setup-step-left">
              <span class="setup-step-check">${hasSchedule ? "✓" : "2"}</span>
              <div>
                <div class="setup-step-title">Add or import your schedule${hasSchedule ? ` (${store.state.matches.length} matches)` : ""}</div>
                <div style="font-size:0.78rem;color:var(--ink-500)">Upload your TennisLink Match Schedule / Team Summary or add matches.</div>
              </div>
            </div>
            ${
              !hasSchedule
                ? `<div class="btn-row">
                    <button type="button" class="btn btn-sm btn-primary" data-goto-sync="schedule">Import Schedule</button>
                    <button type="button" class="btn btn-sm" id="btnChecklistAddMatch">+ Add Match</button>
                  </div>`
                : `<span class="badge badge-win">Done</span>`
            }
          </div>

          <div class="setup-step-row ${hasShared ? "is-done" : ""}">
            <div class="setup-step-left">
              <span class="setup-step-check">${hasShared ? "✓" : "3"}</span>
              <div>
                <div class="setup-step-title">Save &amp; share your private team link</div>
                <div style="font-size:0.78rem;color:var(--ink-500)">Save your Captain PIN privately, then text this link to your teammates.</div>
              </div>
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-volt btn-sm" id="btnChecklistCopyLink">🔗 Copy Link</button>
              <button type="button" class="btn btn-sm" id="btnChecklistShareLink">📤 Share</button>
              <a class="btn btn-sm btn-primary" id="btnChecklistTextSelf" href="${esc(selfSmsHref)}">📱 Text Myself</a>
            </div>
          </div>
        </div>

        <div class="share-url-box" style="margin-top:10px">
          <code>${esc(shareUrl)}</code>
        </div>
      </section>
    `;
  }

  function renderDemoTourBanner() {
    if (store.activeTeamId !== "demo-team" || ui.dismissedDemoTour) return "";
    return `
      <section class="demo-comm-banner" aria-label="Sample team communication highlights">
        <div class="demo-comm-top">
          <div>
            <span class="badge badge-captain">Sample Team Preview</span>
            <strong style="margin-left:6px;color:var(--navy-900)">Built for Effortless Team &amp; Captain Communication</strong>
          </div>
          <button type="button" class="icon-btn" id="btnDismissDemoTour" aria-label="Dismiss sample banner" title="Hide this banner">✕</button>
        </div>
        <p class="demo-comm-sub">
          You're signed in as <strong>Alex Rivera (Captain)</strong> with Captain Mode unlocked so you can try every messaging tool—zero paid SMS service needed:
        </p>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-primary" data-demo-jump="team|reminder">💬 Match Day &amp; Weather Text</button>
          <button type="button" class="btn btn-sm" data-demo-jump="team|availability">📣 Nudge Non-Responders</button>
          <button type="button" class="btn btn-sm" data-demo-jump="players|lineup">🎾 Text Lineup / Subs</button>
          <button type="button" class="btn btn-sm" data-demo-jump="opposing|opp_confirm">🤝 Text Opposing Captain</button>
          ${store.canUseCloud() ? `<button type="button" class="btn btn-sm btn-volt" id="btnDemoCreateReal">+ Create Your Real Team</button>` : ""}
        </div>
      </section>
    `;
  }

  // ---- Main Render & Event Wiring ----
  function renderMain() {
    const main = document.getElementById("mainContent");
    const seasonId = (store.state && store.state.team && store.state.team.activeSeasonId) || "";
    const availModeKey = ui.activeTab === "schedule" && store.state ? getEffectiveAvailViewMode() : "";
    const nextContextKey = [
      ui.isLoading ? "loading" : (store.viewState || "ready"),
      store.activeTeamId || "",
      seasonId,
      ui.activeTab,
      ui.activeTab === "lineup" ? ui.matchSubTab : "",
      ui.activeTab === "schedule" ? `${availModeKey}:${ui.scheduleFilter}` : ""
    ].join("|");
    const preserveScroll = Boolean(
      !ui.isLoading &&
      ui.lastRenderContextKey &&
      ui.lastRenderContextKey === nextContextKey &&
      main &&
      main.children &&
      main.children.length > 0
    );
    ui.lastRenderContextKey = nextContextKey;

    const innerScrolls = new Map();
    let prevWinX = 0;
    let prevWinY = 0;
    let anchorSelector = "";
    let anchorPrevTop = 0;

    if (preserveScroll) {
      prevWinX = global.scrollX || global.pageXOffset || 0;
      prevWinY = global.scrollY || global.pageYOffset || 0;
      if (typeof main.querySelectorAll === "function") {
        main.querySelectorAll("[data-scroll-key]").forEach((el) => {
          const k = el.getAttribute("data-scroll-key");
          if (!k) return;
          const pos = { left: el.scrollLeft || 0, top: el.scrollTop || 0 };
          innerScrolls.set(k, pos);
          ui.savedScrollByKey[k] = pos;
        });
      }
      if (typeof main.querySelector === "function") {
        let anchorEl = null;
        if (ui.pendingAnchorSelector) {
          try {
            anchorEl = main.querySelector(ui.pendingAnchorSelector);
            if (anchorEl) anchorSelector = ui.pendingAnchorSelector;
          } catch (_) {}
        }
        if (!anchorEl) {
          const matrixEl = main.querySelector('[data-scroll-key="avail-matrix"]');
          if (matrixEl) {
            anchorEl = matrixEl;
            anchorSelector = '[data-scroll-key="avail-matrix"]';
          }
        }
        if (!anchorEl && typeof main.querySelectorAll === "function") {
          const vh = global.innerHeight || 800;
          const cards = main.querySelectorAll("[data-match-card]");
          for (let i = 0; i < cards.length; i++) {
            const c = cards[i];
            if (typeof c.getBoundingClientRect !== "function") continue;
            const r = c.getBoundingClientRect();
            if (r.bottom > 64 && r.top < vh) {
              const cid = c.getAttribute("data-match-card");
              if (cid) {
                anchorEl = c;
                anchorSelector = `[data-match-card="${cid}"]`;
                break;
              }
            }
          }
        }
        if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
          anchorPrevTop = anchorEl.getBoundingClientRect().top;
        } else {
          anchorSelector = "";
        }
      }
    }
    ui.pendingAnchorSelector = "";

    const restoreSavedScrolls = () => {
      if (!preserveScroll) return;
      if (typeof main.querySelectorAll === "function") {
        main.querySelectorAll("[data-scroll-key]").forEach((el) => {
          const k = el.getAttribute("data-scroll-key");
          const saved = innerScrolls.get(k) || ui.savedScrollByKey[k];
          if (!saved) return;
          if (saved.left) el.scrollLeft = saved.left;
          if (saved.top) el.scrollTop = saved.top;
        });
      }
      const curWinX = global.scrollX || global.pageXOffset || 0;
      const curWinY = global.scrollY || global.pageYOffset || 0;
      if (curWinX !== prevWinX || curWinY !== prevWinY) {
        instantScrollWindowTo(prevWinX, prevWinY);
      }
      if (anchorSelector && typeof main.querySelector === "function") {
        let nextAnchor = null;
        try {
          nextAnchor = main.querySelector(anchorSelector);
        } catch (_) {}
        if (nextAnchor && typeof nextAnchor.getBoundingClientRect === "function") {
          const nextTop = nextAnchor.getBoundingClientRect().top;
          const deltaY = nextTop - anchorPrevTop;
          if (Math.abs(deltaY) > 1) {
            const baseWinY = global.scrollY || global.pageYOffset || 0;
            instantScrollWindowTo(prevWinX, Math.max(0, Math.round(baseWinY + deltaY)));
          }
        }
      }
    };

    if (ui.isLoading) {
      main.innerHTML = renderLoadingView();
      return;
    }
    if (store.viewState === "landing") {
      main.innerHTML = renderLandingView();
      bindMainEvents(main);
      restoreSavedScrolls();
      return;
    }
    if (store.viewState === "connection_error") {
      main.innerHTML = renderConnectionErrorView();
      bindMainEvents(main);
      restoreSavedScrolls();
      return;
    }
    if (store.viewState === "not_found" || !store.state) {
      main.innerHTML = renderNotFoundView();
      bindMainEvents(main);
      restoreSavedScrolls();
      return;
    }
    if (shouldShowWelcomeScreen()) {
      main.innerHTML = renderWelcomeView();
      bindMainEvents(main);
      restoreSavedScrolls();
      return;
    }
    let viewHtml = "";
    if (ui.activeTab === "schedule") viewHtml = renderScheduleView();
    else if (ui.activeTab === "lineup") viewHtml = renderLineupView();
    else if (ui.activeTab === "scores") viewHtml = renderScoresView();
    else if (ui.activeTab === "roster") viewHtml = renderRosterView();
    else if (ui.activeTab === "messaging") viewHtml = renderMessagingView();
    else if (ui.activeTab === "sync") viewHtml = renderSyncView();
    main.innerHTML = renderDemoTourBanner() + renderNewTeamChecklist() + viewHtml;
    bindMainEvents(main);
    restoreSavedScrolls();
  }

  function bindMainEvents(root) {
    // Sample Team Communication Tour Banner shortcuts
    const dismissDemoBtn = root.querySelector("#btnDismissDemoTour");
    if (dismissDemoBtn) {
      dismissDemoBtn.addEventListener("click", () => {
        ui.dismissedDemoTour = true;
        renderMain();
      });
    }

    const demoCreateReal = root.querySelector("#btnDemoCreateReal");
    if (demoCreateReal) {
      demoCreateReal.addEventListener("click", () => openCreateTeamDialog());
    }

    root.querySelectorAll("[data-demo-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [aud, tpl] = btn.getAttribute("data-demo-jump").split("|");
        const upcoming = getUpcomingMatches();
        ui.msgMatchId = (upcoming[0] || getSeasonMatches()[0] || {}).id || "";
        ui.msgAudience = aud || "team";
        ui.msgTemplateId = tpl || "reminder";
        ui.activeTab = "messaging";
        refreshMsgDraft();
        renderAll();
        scrollToTop();
      });
    });

    // Interactive 3-step New Team Setup Checklist events
    const dismissSetupBtn = root.querySelector("#btnDismissSetupChecklist");
    if (dismissSetupBtn) {
      dismissSetupBtn.addEventListener("click", () => {
        dismissSetupChecklist();
        ui.justCreatedTeam = false;
        renderMain();
      });
    }
    const chkAddPlayer = root.querySelector("#btnChecklistAddPlayer");
    if (chkAddPlayer) chkAddPlayer.addEventListener("click", () => openPlayerModal(null));
    const chkAddMatch = root.querySelector("#btnChecklistAddMatch");
    if (chkAddMatch) chkAddMatch.addEventListener("click", () => openMatchModal(null));
    const chkCopyLink = root.querySelector("#btnChecklistCopyLink");
    if (chkCopyLink) {
      chkCopyLink.addEventListener("click", async () => {
        await MSG.copyToClipboard(getShareUrl());
        markTeamLinkShared();
        showToast("Shareable team link copied!");
        renderMain();
      });
    }
    const chkShareLink = root.querySelector("#btnChecklistShareLink");
    if (chkShareLink) {
      chkShareLink.addEventListener("click", async () => {
        const url = getShareUrl();
        const title = store.state.team.name || "CourtSide Team";
        const text = `Join ${title} on CourtSide to see our schedule and mark availability: ${url}`;
        if (global.navigator && typeof global.navigator.share === "function") {
          try {
            await global.navigator.share({ title, text, url });
            markTeamLinkShared();
            renderMain();
            return;
          } catch (err) {
            if (err && err.name === "AbortError") return;
          }
        }
        await MSG.copyToClipboard(url);
        markTeamLinkShared();
        showToast("Team link copied — paste it into WhatsApp, GroupMe, or Texts!");
        renderMain();
      });
    }
    const chkTextSelf = root.querySelector("#btnChecklistTextSelf");
    if (chkTextSelf) {
      chkTextSelf.addEventListener("click", () => {
        markTeamLinkShared();
        setTimeout(() => renderMain(), 250);
      });
    }

    // Pinned Team Notice triggers
    const openNoticeBtn = root.querySelector("#btnOpenTeamNotice");
    if (openNoticeBtn) openNoticeBtn.addEventListener("click", openTeamNoticeDialog);
    root.querySelectorAll("[data-edit-team-notice]").forEach((btn) => {
      btn.addEventListener("click", openTeamNoticeDialog);
    });

    // 1-tap "Mark Remaining Upcoming Matches as Yes"
    const markRemYesBtn = root.querySelector("#btnMarkRemainingYes");
    if (markRemYesBtn) {
      markRemYesBtn.addEventListener("click", async () => {
        const meId = ui.session.currentPlayerId;
        if (!meId) return;
        const upcoming = getSeasonMatches().filter((m) => !M.isMatchPast(m));
        const unanswered = upcoming.filter((m) => {
          const av = store.state.availability[`${m.id}_${meId}`];
          return !av || !av.status || av.status === "pending";
        });
        if (!unanswered.length) return;
        markRemYesBtn.disabled = true;
        markRemYesBtn.textContent = "Saving...";
        let savedCount = 0;
        for (const m of unanswered) {
          const ok = await runSave(
            () => store.setAvailability(m.id, meId, "available"),
            "Could not save availability"
          );
          if (!ok) break;
          markMatchSaved(m.id);
          savedCount++;
        }
        if (savedCount > 0) {
          store.logAnalyticsEvent("availability_updated", { status: "available", source: "bulk_remaining_yes" });
          showToast(`Marked ${savedCount} upcoming match${savedCount === 1 ? "" : "es"} as Yes!`);
        }
        renderMain();
      });
    }

    // Landing Page & Not Found events
    const createTeamBtn = root.querySelector("#btnLandingCreateTeam") || root.querySelector("#btnNotFoundCreate");
    if (createTeamBtn) {
      createTeamBtn.addEventListener("click", () => openCreateTeamDialog());
    }

    const demoBtn = root.querySelector("#btnLandingDemo");
    if (demoBtn) {
      demoBtn.addEventListener("click", async () => {
        resetTeamUiState();
        ui.isLoading = true;
        renderAll();
        try {
          await store.openLocalDemo();
          store.logAnalyticsEvent("demo_opened");
          syncSessionFromStore();
          ui.justCreatedTeam = false;
          ui.skippedWelcome = true;
          ui.activeTab = "schedule";
          refreshMsgDraft();
        } catch (err) {
          console.error("Failed to open sample team:", err);
          showToast(`Could not load sample team: ${err && err.message ? err.message : err}`);
        } finally {
          ui.isLoading = false;
          renderAll();
        }
        showToast("Sample Team loaded in Captain Mode — try the 💬 Texts tab!");
      });
    }

    const retryBtn = root.querySelector("#btnRetryConnect");
    if (retryBtn) {
      retryBtn.addEventListener("click", async () => {
        const tid = store.missingTeamId || store.activeTeamId;
        if (!tid) return;
        ui.isLoading = true;
        renderAll();
        const ok = await store.openTeamById(tid, { updateUrl: true });
        syncSessionFromStore();
        ui.isLoading = false;
        if (ok) {
          ui.activeTab = "schedule";
          refreshMsgDraft();
        }
        renderAll();
      });
    }

    const notFoundHome = root.querySelector("#btnNotFoundHome");
    if (notFoundHome) {
      notFoundHome.addEventListener("click", () => {
        resetTeamUiState();
        store.openLanding();
        renderAll();
      });
    }

    const openTeamForm = root.querySelector("#openTeamForm");
    if (openTeamForm) {
      openTeamForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const raw = root.querySelector("#openTeamInput").value;
        const tid = store.extractTeamIdFromInput(raw);
        if (!tid) {
          showToast("Enter a valid Team Link or Team ID.");
          return;
        }
        resetTeamUiState();
        ui.isLoading = true;
        ui.justCreatedTeam = false;
        renderAll();
        const ok = await store.openTeamById(tid, { updateUrl: true });
        syncSessionFromStore();
        ui.isLoading = false;
        if (ok) {
          ui.activeTab = "schedule";
          refreshMsgDraft();
        }
        renderAll();
      });
    }

    root.querySelectorAll("[data-open-recent-team]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = btn.getAttribute("data-open-recent-team");
        resetTeamUiState();
        ui.isLoading = true;
        ui.justCreatedTeam = false;
        renderAll();
        const ok = await store.openTeamById(tid, { updateUrl: true });
        syncSessionFromStore();
        ui.isLoading = false;
        if (ok) {
          ui.activeTab = "schedule";
          refreshMsgDraft();
        }
        renderAll();
      });
    });

    root.querySelectorAll("[data-forget-recent-team]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.getAttribute("data-forget-recent-team");
        store.forgetRecentTeam(tid);
        renderAll();
      });
    });

    // First-visit full-screen Welcome "Tap Your Name" buttons
    root.querySelectorAll("[data-welcome-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-welcome-pick");
        ui.session.currentPlayerId = pid;
        ui.skippedWelcome = false;
        store.saveSession(ui.session);
        const chosen = store.state.players.find((p) => p.id === pid);
        showToast(chosen ? `Welcome, ${chosen.name.split(" ")[0]}!` : "Welcome!");
        renderAll();
      });
    });

    const welcomeSkip = root.querySelector("#btnWelcomeSkip");
    if (welcomeSkip) {
      welcomeSkip.addEventListener("click", () => {
        ui.skippedWelcome = true;
        renderAll();
      });
    }

    const welcomeCap = root.querySelector("#btnWelcomeCaptain");
    if (welcomeCap) {
      welcomeCap.addEventListener("click", () => promptCaptainPin());
    }

    const heroPickName = root.querySelector("#btnHeroPickName");
    if (heroPickName) {
      heroPickName.addEventListener("click", () => openPlayerPickerDialog());
    }

    // Upcoming | Past filter inside unified My Schedule
    root.querySelectorAll("[data-sched-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.scheduleFilter = btn.getAttribute("data-sched-filter");
        renderMain();
      });
    });

    // Calendar (.ics) export for single match or all upcoming matches
    root.querySelectorAll("[data-cal-match]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const m = store.state.matches.find((x) => x.id === btn.getAttribute("data-cal-match"));
        if (!m) return;
        const safeOpp = String(m.opponent || "match").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30);
        M.downloadIcsFile([m], store.state.team.name, `usta-${m.date || "match"}-${safeOpp}.ics`);
        showToast("Calendar invite downloaded — open it to save to your calendar!");
      });
    });

    const calAllBtn = root.querySelector("#btnCalAllUpcoming");
    if (calAllBtn) {
      calAllBtn.addEventListener("click", () => {
        const upcoming = getSeasonMatches().filter((m) => !M.isMatchPast(m));
        if (!upcoming.length) return;
        const season = getActiveSeason();
        const safeName = String((season && season.name) || "season").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        M.downloadIcsFile(upcoming, store.state.team.name, `usta-${safeName}-schedule.ics`);
        showToast(`Downloaded ${upcoming.length} matches for your calendar!`);
      });
    }

    // Inline season switcher on Schedule
    const inlineSeasonSel = root.querySelector("#inlineSeasonSelect");
    if (inlineSeasonSel) {
      inlineSeasonSel.addEventListener("change", async (e) => {
        await store.updateTeam({ activeSeasonId: e.target.value });
        ui.selectedMatchId = "";
        ui.scoreMatchId = "";
        ui.msgMatchId = "";
        if (ui.activeTab === "messaging") refreshMsgDraft();
        showToast(`Switched to ${getActiveSeason().name}`);
      });
    }

    // Availability view toggle (My Schedule | Team Grid)
    root.querySelectorAll("[data-avail-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.availViewMode = btn.getAttribute("data-avail-mode");
        renderMain();
      });
    });

    // Prevent clicking action buttons inside clickable match rows from double-firing
    root.querySelectorAll("[data-stop-row-click]").forEach((el) => {
      el.addEventListener("click", (e) => e.stopPropagation());
    });

    // Unified Match Center navigation (data-open-match="matchId|subTab")
    root.querySelectorAll("[data-open-match]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const [matchId, subTab] = el.getAttribute("data-open-match").split("|");
        ui.selectedMatchId = matchId;
        ui.scoreMatchId = matchId;
        ui.matchSubTab = subTab || "lineup";
        ui.scorecardDirty = false;
        ui.activeTab = "lineup";
        renderAll();
        scrollToTop();
      });
    });

    // Match Center internal sub-tabs (Availability | Lineup | Scorecard)
    root.querySelectorAll("[data-match-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.matchSubTab = btn.getAttribute("data-match-sub");
        ui.scorecardDirty = false;
        renderMain();
      });
    });

    // Captain Pre-Match Progress Checklist toggles
    root.querySelectorAll("[data-cap-check]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) return;
        const key = btn.getAttribute("data-cap-check");
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match || !M.CAPTAIN_CHECKLIST_KEYS.includes(key)) return;
        const nextCl = M.normalizeCaptainChecklist(match.captainChecklist);
        nextCl[key] = !nextCl[key];
        await runSave(() => store.upsertMatch({ ...match, captainChecklist: nextCl }), "Could not update checklist");
      });
    });

    // Quick copy lineup from schedule/hero
    root.querySelectorAll("[data-quick-copy-lineup]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const match = store.state.matches.find((m) => m.id === btn.getAttribute("data-quick-copy-lineup"));
        if (!match) return;
        const txt = MSG.formatLineupText(match, getActiveSeason(), store.state.players, store.state.team.name);
        await MSG.copyToClipboard(txt);
        showToast("Lineup copied to clipboard!");
      });
    });

    // Quick jump to Opposing Captain text
    root.querySelectorAll("[data-msg-opp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.msgMatchId = btn.getAttribute("data-msg-opp");
        ui.msgAudience = "opposing";
        ui.msgTemplateId = "opp_confirm";
        ui.activeTab = "messaging";
        refreshMsgDraft();
        renderAll();
        scrollToTop();
      });
    });

    // 1-Tap Lineup Confirmation ("I'm In — Confirmed")
    root.querySelectorAll("[data-confirm-spot]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const [matchId, playerId] = btn.getAttribute("data-confirm-spot").split("|");
        const cur = store.state.availability[`${matchId}_${playerId}`] || {};
        const nextConfirmed = !Boolean(cur.confirmed);
        const nextStatus = nextConfirmed ? "available" : (cur.status || "available");
        ui.pendingAnchorSelector = "[data-hero-match]";
        const ok = await runSave(
          () => store.setAvailability(matchId, playerId, nextStatus, cur.note, { confirmed: nextConfirmed }),
          "Could not save confirmation"
        );
        if (!ok) return;
        store.logAnalyticsEvent("lineup_confirmed", { confirmed: nextConfirmed });
        showToast(nextConfirmed ? "Confirmed! Your captain can see you're in." : "Confirmation cleared");
      });
    });

    // Hero instant availability buttons
    root.querySelectorAll("[data-hero-avail]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const status = btn.getAttribute("data-hero-avail");
        const matchId = btn.getAttribute("data-match-id");
        if (!ui.session.currentPlayerId) return;
        ui.pendingAnchorSelector = "[data-hero-match]";
        const ok = await runSave(
          () => store.setAvailability(matchId, ui.session.currentPlayerId, status),
          "Could not save availability"
        );
        if (!ok) return;
        markMatchSaved(matchId);
        store.logAnalyticsEvent("availability_updated", { status, source: "hero" });
        const lbl = status === "available" ? "Yes" : status === "maybe" ? "Maybe" : "No";
        showToast(`Saved: ${lbl}`);
      });
    });

    // Personal "My Schedule" card 1-tap buttons
    root.querySelectorAll("[data-my-avail]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [matchId, status] = btn.getAttribute("data-my-avail").split("|");
        if (!ui.session.currentPlayerId) return;
        ui.pendingAnchorSelector = `[data-match-card="${matchId}"]`;
        const ok = await runSave(
          () => store.setAvailability(matchId, ui.session.currentPlayerId, status),
          "Could not save availability"
        );
        if (!ok) return;
        markMatchSaved(matchId);
        store.logAnalyticsEvent("availability_updated", { status, source: "my_cards" });
      });
    });

    // Match Center Availability tab 1-tap buttons
    root.querySelectorAll("[data-match-avail]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [matchId, playerId, status] = btn.getAttribute("data-match-avail").split("|");
        if (!ui.session.isCaptainUnlocked && !ui.session.currentPlayerId) {
          ui.session.currentPlayerId = playerId;
          await store.saveSession(ui.session);
        }
        ui.pendingAnchorSelector = ".match-avail-grid";
        const ok = await runSave(
          () => store.setAvailability(matchId, playerId, status),
          "Could not save availability"
        );
        if (!ok) return;
        store.logAnalyticsEvent("availability_updated", { status, source: "match_center" });
      });
    });

    // 1-tap cycling in Team Grid matrix
    root.querySelectorAll("[data-cell-cycle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [matchId, playerId] = btn.getAttribute("data-cell-cycle").split("|");
        if (!ui.session.isCaptainUnlocked && ui.session.currentPlayerId && ui.session.currentPlayerId !== playerId) {
          showToast("Tip: Pick your name in the top bar (or unlock Captain Mode to edit others).");
          return;
        }
        if (!ui.session.isCaptainUnlocked && !ui.session.currentPlayerId) {
          ui.session.currentPlayerId = playerId;
          await store.saveSession(ui.session);
        }
        const cur = store.state.availability[`${matchId}_${playerId}`];
        const nextStatus = nextAvailabilityStatus(cur ? cur.status : "pending");
        ui.pendingAnchorSelector = '[data-scroll-key="avail-matrix"]';
        const ok = await runSave(
          () => store.setAvailability(matchId, playerId, nextStatus),
          "Could not save availability"
        );
        if (!ok) return;
        store.logAnalyticsEvent("availability_updated", { status: nextStatus, source: "grid_1tap" });
      });
    });

    // Optional note dialog button (📝)
    root.querySelectorAll("[data-note-avail]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [matchId, playerId] = btn.getAttribute("data-note-avail").split("|");
        if (!ui.session.isCaptainUnlocked && ui.session.currentPlayerId && ui.session.currentPlayerId !== playerId) {
          showToast("Tip: Pick your name in the top bar (or unlock Captain Mode to edit others).");
          return;
        }
        if (!ui.session.isCaptainUnlocked && !ui.session.currentPlayerId) {
          ui.session.currentPlayerId = playerId;
          store.saveSession(ui.session);
        }
        openAvailabilityDialog(matchId, playerId);
      });
    });

    // Send availability reminder shortcut
    const availRem = root.querySelector("#btnSendAvailReminder");
    if (availRem) {
      availRem.addEventListener("click", () => {
        const upcoming = getUpcomingMatches();
        ui.msgMatchId = (upcoming[0] || getSeasonMatches()[0] || {}).id || "";
        ui.msgAudience = "team";
        ui.msgTemplateId = "availability";
        ui.activeTab = "messaging";
        refreshMsgDraft();
        renderAll();
        scrollToTop();
      });
    }

    // Copy shareable link
    const copyLinkHandler = async () => {
      await MSG.copyToClipboard(getShareUrl());
      markTeamLinkShared();
      showToast("Shareable team link copied!");
    };
    const cl1 = root.querySelector("#btnCopyShareLink");
    const cl2 = root.querySelector("#btnCopyShareLink2");
    if (cl1) cl1.addEventListener("click", copyLinkHandler);
    if (cl2) cl2.addEventListener("click", copyLinkHandler);

    // Add / edit match
    const addMatch = root.querySelector("#btnAddMatch");
    if (addMatch) addMatch.addEventListener("click", () => openMatchModal(null));
    root.querySelectorAll("[data-edit-match]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        openMatchModal(b.getAttribute("data-edit-match"));
      });
    });

    // Jump to Sync sub-tab
    root.querySelectorAll("[data-goto-sync]").forEach((b) => {
      b.addEventListener("click", () => {
        ui.syncSubTab = b.getAttribute("data-goto-sync");
        ui.syncPreview = null;
        ui.activeTab = "sync";
        renderAll();
        scrollToTop();
      });
    });

    // ---- Match Center events ----
    const lineupSel = root.querySelector("#lineupMatchSelect");
    if (lineupSel) {
      lineupSel.addEventListener("change", () => {
        ui.selectedMatchId = lineupSel.value;
        ui.scoreMatchId = lineupSel.value;
        ui.scorecardDirty = false;
        renderMain();
      });
    }

    root.querySelectorAll("[data-lineup-slot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [slotKey, idxStr] = btn.getAttribute("data-lineup-slot").split("|");
        const idx = parseInt(idxStr, 10);
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        openLineupSlotPicker(match, slotKey, idx);
      });
    });

    root.querySelectorAll("[data-toggle-default-line]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const slotKey = btn.getAttribute("data-toggle-default-line");
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const keepPublished = M.isLineupPublished(match);
        const nextLineup = JSON.parse(JSON.stringify(match.lineup || {}));
        if (M.isCourtDefaulted(match, slotKey)) {
          delete nextLineup[slotKey];
          const ok = await runSave(
            () => store.upsertMatch({ ...match, lineup: nextLineup, lineupPublished: keepPublished }),
            "Could not update lineup"
          );
          if (ok) showToast(`${slotKey} restored from Default`);
        } else {
          nextLineup[slotKey] = [M.DEFAULT_LINE_MARKER];
          const ok = await runSave(
            () => store.upsertMatch({ ...match, lineup: nextLineup, lineupPublished: keepPublished }),
            "Could not update lineup"
          );
          if (ok) showToast(`${slotKey} set to DEFAULT`);
        }
      });
    });

    const fmtBtn = root.querySelector("#btnFormatOverride");
    if (fmtBtn) {
      fmtBtn.addEventListener("click", () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (match) openFormatOverrideModal(match);
      });
    }

    const togglePublishBtn = root.querySelector("#btnTogglePublishLineup");
    if (togglePublishBtn) {
      togglePublishBtn.addEventListener("click", async () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const currentlyPublished = M.isLineupPublished(match);
        const nextPublished = !currentlyPublished;
        if (nextPublished && !M.hasAnyLineupAssignment(match)) {
          showToast("Assign at least one court (or Auto-Fill) before publishing the lineup.");
          return;
        }
        const ok = await runSave(
          () => store.upsertMatch({ ...match, lineupPublished: nextPublished }),
          "Could not update lineup visibility"
        );
        if (!ok) return;
        store.logAnalyticsEvent("lineup_published", { published: nextPublished });
        showToast(nextPublished ? "Lineup published! Teammates can now view & confirm courts." : "Switched to Draft — lineup hidden from teammates.");
      });
    }

    const pubAndTextBtn = root.querySelector("#btnPublishAndTextLineup");
    if (pubAndTextBtn) {
      pubAndTextBtn.addEventListener("click", async () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        if (!M.hasAnyLineupAssignment(match)) {
          showToast("Assign at least one court (or Auto-Fill) before publishing the lineup.");
          return;
        }
        const ok = await runSave(
          () => store.upsertMatch({ ...match, lineupPublished: true }),
          "Could not publish lineup"
        );
        if (!ok) return;
        store.logAnalyticsEvent("lineup_published", { published: true, via_text: true });
        ui.msgMatchId = match.id;
        ui.msgAudience = "players";
        ui.msgTemplateId = "lineup";
        ui.activeTab = "messaging";
        refreshMsgDraft();
        renderAll();
        scrollToTop();
        showToast("Lineup published — review and send your lineup text!");
      });
    }

    const scoutingInput = root.querySelector("#scoutingNotesInput");
    const saveScoutingBtn = root.querySelector("#btnSaveScoutingNotes");
    if (scoutingInput) {
      const saveScouting = async (showSavedToast) => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const val = scoutingInput.value.trim().slice(0, 600);
        if (val === (match.scoutingNotes || "")) {
          if (showSavedToast) showToast("Scouting note saved");
          return;
        }
        const ok = await runSave(
          () => store.upsertMatch({ ...match, scoutingNotes: val }),
          "Could not save scouting note"
        );
        if (ok && showSavedToast) showToast(val ? "Scouting note saved (private to captains)" : "Scouting note cleared");
      };
      if (saveScoutingBtn) {
        saveScoutingBtn.addEventListener("click", () => saveScouting(true));
      }
      scoutingInput.addEventListener("blur", () => saveScouting(false));
    }

    const autoFillModeSel = root.querySelector("#autoFillModeSelect");
    if (autoFillModeSel) {
      autoFillModeSel.addEventListener("change", () => {
        ui.autoFillMode = autoFillModeSel.value === "strongest" ? "strongest" : "fair";
      });
    }

    const autoFillBtn = root.querySelector("#btnAutoFill");
    if (autoFillBtn) {
      autoFillBtn.addEventListener("click", async () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const season = getActiveSeason();
        const seasonMatches = getSeasonMatches();
        const res = M.buildSmartAutoFillLineup({
          match,
          season,
          seasonMatches,
          players: store.state.players,
          availabilityMap: store.state.availability,
          mode: ui.autoFillMode
        });
        if (res.filledSpots === 0) {
          showToast("No open courts or no unassigned available players left to fill.");
          return;
        }
        const keepPublished = M.isLineupPublished(match);
        const ok = await runSave(
          () => store.upsertMatch({ ...match, lineup: res.lineup, lineupPublished: keepPublished }),
          "Could not auto-fill lineup"
        );
        if (!ok) return;
        store.logAnalyticsEvent("auto_fill_used", { mode: ui.autoFillMode, filled_spots: res.filledSpots });
        const modeLabel = ui.autoFillMode === "strongest" ? "Strongest Lineup" : "Fair Rotation";
        const warnNote = res.warnings.length ? ` (Note: ${res.warnings[0]})` : "";
        showToast(`Auto-filled ${res.filledSpots} spot${res.filledSpots === 1 ? "" : "s"} (${modeLabel})!${warnNote}`);
      });
    }

    const clearLineupBtn = root.querySelector("#btnClearLineup");
    if (clearLineupBtn) {
      clearLineupBtn.addEventListener("click", async () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const assignedCount = M.getAssignedPlayerIds(match).size;
        const defaultedCount = Object.keys(match.lineup || {}).filter((k) => M.isCourtDefaulted(match, k)).length;
        if (assignedCount === 0 && defaultedCount === 0) {
          showToast("Lineup is already empty");
          return;
        }
        if (!global.confirm(`Clear the entire lineup for vs ${match.opponent}?`)) return;
        const ok = await runSave(
          () => store.upsertMatch({ ...match, lineup: {}, lineupPublished: false }),
          "Could not clear lineup"
        );
        if (ok) showToast("Lineup cleared");
      });
    }

    const unlockLineup = root.querySelector("#btnUnlockFromLineup");
    if (unlockLineup) unlockLineup.addEventListener("click", () => promptCaptainPin());
    const unlockMsg = root.querySelector("#btnUnlockFromMsg");
    if (unlockMsg) unlockMsg.addEventListener("click", () => promptCaptainPin(() => { refreshMsgDraft(); renderAll(); }));

    const bindOpt = (id, key) => {
      const el = root.querySelector(id);
      if (el) {
        el.addEventListener("change", () => {
          ui.lineupOpts[key] = el.checked;
          renderMain();
        });
      }
    };
    bindOpt("#chkOptNotes", "includeNotes");
    bindOpt("#chkOptOpp", "forOpposingCaptain");

    const copyLineupMain = root.querySelector("#btnCopyLineupMain");
    if (copyLineupMain) {
      copyLineupMain.addEventListener("click", async () => {
        const txt = root.querySelector("#lineupCopyPreview").textContent;
        await MSG.copyToClipboard(txt);
        store.logAnalyticsEvent("lineup_copied", { for_opposing_captain: Boolean(ui.lineupOpts.forOpposingCaptain) });
        showToast("Lineup copied! Ready to paste into any group text.");
      });
    }

    const textLineupBtn = root.querySelector("#btnTextLineup");
    if (textLineupBtn) {
      textLineupBtn.addEventListener("click", () => {
        ui.msgMatchId = ui.selectedMatchId;
        ui.msgAudience = ui.lineupOpts.forOpposingCaptain ? "opposing" : "players";
        ui.msgTemplateId = ui.lineupOpts.forOpposingCaptain ? "opp_lineup" : "lineup";
        ui.activeTab = "messaging";
        refreshMsgDraft();
        renderAll();
        scrollToTop();
      });
    }

    const teammateTextLineupBtn = root.querySelector("#btnTeammateTextLineup");
    if (teammateTextLineupBtn) {
      teammateTextLineupBtn.addEventListener("click", () => {
        const match = store.state.matches.find((m) => m.id === ui.selectedMatchId) || null;
        if (!match) return;
        openTeammateMessageDialog({ mode: "lineup", match });
      });
    }

    // ---- Roster events ----
    const teammateTextTeamBtn = root.querySelector("#btnTeammateTextTeam");
    if (teammateTextTeamBtn) {
      teammateTextTeamBtn.addEventListener("click", () => {
        openTeammateMessageDialog({ mode: "team", match: null });
      });
    }
    const rosterPickNameBtn = root.querySelector("#btnRosterPickName");
    if (rosterPickNameBtn) {
      rosterPickNameBtn.addEventListener("click", () => openPlayerPickerDialog());
    }

    root.querySelectorAll("[data-self-pref]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [playerId, pref] = btn.getAttribute("data-self-pref").split("|");
        if (!playerId || !["Singles", "Doubles", "Both"].includes(pref)) return;
        const player = store.state.players.find((p) => p.id === playerId);
        if (!player || player.preferredCourt === pref) return;
        const ok = await runSave(
          () => store.updatePlayerPreference(playerId, pref),
          "Could not save court preference"
        );
        if (!ok) return;
        ui.savedPlayerPrefId = playerId;
        if (ui.savedPlayerPrefTimer) clearTimeout(ui.savedPlayerPrefTimer);
        ui.savedPlayerPrefTimer = setTimeout(() => {
          ui.savedPlayerPrefId = "";
          if (ui.activeTab === "roster") renderMain();
        }, 2500);
        renderMain();
        showToast(`Court preference saved: ${pref}`);
      });
    });
    const rSearch = root.querySelector("#rosterSearchInput");
    if (rSearch) {
      rSearch.addEventListener("input", () => {
        ui.rosterSearch = rSearch.value;
        const pos = rSearch.selectionStart;
        renderMain();
        const next = document.getElementById("rosterSearchInput");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }

    root.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.rosterFilter = btn.getAttribute("data-rfilter");
        renderMain();
      });
    });

    const addPlayerBtn = root.querySelector("#btnAddPlayer");
    if (addPlayerBtn) addPlayerBtn.addEventListener("click", () => openPlayerModal(null));
    root.querySelectorAll("[data-edit-player]").forEach((btn) => {
      btn.addEventListener("click", () => openPlayerModal(btn.getAttribute("data-edit-player")));
    });

    // ---- Messaging Hub events ----
    root.querySelectorAll("[data-msg-aud]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.msgAudience = btn.getAttribute("data-msg-aud");
        const defaults = { team: "availability", players: "lineup", opposing: "opp_confirm" };
        ui.msgTemplateId = defaults[ui.msgAudience];
        refreshMsgDraft();
        renderMain();
      });
    });

    root.querySelectorAll("[data-msg-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.msgTemplateId = btn.getAttribute("data-msg-tpl");
        refreshMsgDraft();
        renderMain();
      });
    });

    const saveCustomTplBtn = root.querySelector("#btnSaveCustomTemplate");
    if (saveCustomTplBtn) {
      saveCustomTplBtn.addEventListener("click", () => openSaveTemplateDialog(null));
    }

    const editCustomTplBtn = root.querySelector("#btnEditCustomTemplate");
    if (editCustomTplBtn) {
      editCustomTplBtn.addEventListener("click", () => {
        const cur = getSelectedSavedTemplate();
        if (cur) openSaveTemplateDialog(cur);
      });
    }

    const delCustomTplBtn = root.querySelector("#btnDeleteCustomTemplate");
    if (delCustomTplBtn) {
      delCustomTplBtn.addEventListener("click", async () => {
        const cur = getSelectedSavedTemplate();
        if (!cur) return;
        if (!global.confirm(`Delete saved template "${cur.title}"?`)) return;
        const ok = await runSave(() => store.deleteMessageTemplate(cur.id), "Could not delete template");
        if (!ok) return;
        const defaults = { team: "availability", players: "lineup", opposing: "opp_confirm" };
        ui.msgTemplateId = defaults[ui.msgAudience] || "availability";
        refreshMsgDraft();
        renderMain();
        showToast("Template deleted");
      });
    }

    const msgMatchSel = root.querySelector("#msgMatchSelect");
    if (msgMatchSel) {
      msgMatchSel.addEventListener("change", () => {
        ui.msgMatchId = msgMatchSel.value;
        refreshMsgDraft();
        renderMain();
      });
    }

    const msgSingleSel = root.querySelector("#msgSinglePlayerSelect");
    if (msgSingleSel) {
      msgSingleSel.addEventListener("change", () => {
        ui.msgSinglePlayerId = msgSingleSel.value;
        refreshMsgDraft();
        renderMain();
      });
    }

    const oppNameIn = root.querySelector("#oppCapNameInline");
    const oppPhoneIn = root.querySelector("#oppCapPhoneInline");
    const callOppBtn = root.querySelector("#btnCallOppCap");
    if (oppNameIn && oppPhoneIn) {
      const syncCallOppLink = () => {
        if (!callOppBtn) return;
        const norm = M.normalizePhone(oppPhoneIn.value);
        if (norm) {
          callOppBtn.href = `tel:${norm}`;
          callOppBtn.hidden = false;
        } else {
          callOppBtn.href = "#";
          callOppBtn.hidden = true;
        }
      };
      oppPhoneIn.addEventListener("input", syncCallOppLink);
      const saveOppInline = async () => {
        const match = store.state.matches.find((m) => m.id === ui.msgMatchId);
        if (!match) return;
        const nextName = oppNameIn.value.trim();
        const nextPhone = oppPhoneIn.value.trim();
        if (nextName === (match.opposingCaptainName || "") && nextPhone === (match.opposingCaptainPhone || "")) return;
        await runSave(
          () =>
            store.upsertMatch({
              ...match,
              opposingCaptainName: nextName,
              opposingCaptainPhone: nextPhone
            }),
          "Could not save opposing captain contact"
        );
      };
      oppNameIn.addEventListener("blur", saveOppInline);
      oppPhoneIn.addEventListener("blur", saveOppInline);
    }

    root.querySelectorAll("[data-toggle-recip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-toggle-recip");
        if (ui.msgExcludedIds.has(id)) ui.msgExcludedIds.delete(id);
        else ui.msgExcludedIds.add(id);
        renderMain();
      });
    });

    const chkWeather = root.querySelector("#chkMsgIncludeWeather");
    if (chkWeather) {
      chkWeather.addEventListener("change", () => {
        ui.msgIncludeWeather = chkWeather.checked;
        refreshMsgDraft();
        renderMain();
      });
    }

    const msgArea = root.querySelector("#msgComposerBody");
    if (msgArea) {
      msgArea.addEventListener("input", () => {
        ui.msgBody = msgArea.value;
        ui.msgUserEdited = true;
        const cc = root.querySelector("#msgCharCount");
        if (cc) cc.textContent = `${ui.msgBody.length} chars`;
        const openSms = root.querySelector("#btnOpenSms");
        if (openSms) {
          const season = getActiveSeason();
          const match = getSeasonMatches().find((m) => m.id === ui.msgMatchId) || null;
          const tplData = buildActiveMsgTemplateData(match, season, "");
          const phones = tplData.recipients
            .filter((r) => !ui.msgExcludedIds.has(r.id))
            .map((r) => r.phone)
            .filter(Boolean);
          const smsSubject = match
            ? `${M.formatMatchDate(match.date)} vs ${match.opponent} (${match.homeAway})`
            : (store.state.team.name || "");
          openSms.setAttribute("href", MSG.buildSmsUri(phones, ui.msgBody, smsSubject));
        }
      });
    }

    const copyMsgBtn = root.querySelector("#btnCopyMessage");
    if (copyMsgBtn) {
      copyMsgBtn.addEventListener("click", async () => {
        await MSG.copyToClipboard(ui.msgBody);
        store.logAnalyticsEvent("message_copied", { audience: ui.msgAudience, template_id: ui.msgTemplateId });
        showToast("Message copied to clipboard!");
      });
    }

    const shareMsgBtn = root.querySelector("#btnShareMessage");
    if (shareMsgBtn) {
      shareMsgBtn.addEventListener("click", async () => {
        const match = getSeasonMatches().find((m) => m.id === ui.msgMatchId) || null;
        const title = match
          ? `${M.formatMatchDate(match.date)} vs ${match.opponent}`
          : (store.state.team.name || "Team Message");
        store.logAnalyticsEvent("message_shared", { audience: ui.msgAudience, template_id: ui.msgTemplateId });
        if (global.navigator && typeof global.navigator.share === "function") {
          try {
            await global.navigator.share({ title, text: ui.msgBody });
            return;
          } catch (err) {
            if (err && err.name === "AbortError") return;
          }
        }
        await MSG.copyToClipboard(ui.msgBody);
        showToast("Message copied! Paste into WhatsApp, GroupMe, or any app.");
      });
    }

    const openSmsBtn = root.querySelector("#btnOpenSms");
    if (openSmsBtn) {
      openSmsBtn.addEventListener("click", () => {
        store.logAnalyticsEvent("sms_opened", { audience: ui.msgAudience, template_id: ui.msgTemplateId });
      });
    }

    const copyPhonesBtn = root.querySelector("#btnCopyPhones");
    if (copyPhonesBtn) {
      copyPhonesBtn.addEventListener("click", async () => {
        const season = getActiveSeason();
        const match = getSeasonMatches().find((m) => m.id === ui.msgMatchId) || null;
        const tplData = buildActiveMsgTemplateData(match, season, "");
        const phones = tplData.recipients
          .filter((r) => !ui.msgExcludedIds.has(r.id))
          .map((r) => M.formatPhoneDisplay(r.phone))
          .filter(Boolean);
        if (!phones.length) {
          showToast("No phone numbers found for selected recipients.");
          return;
        }
        await MSG.copyToClipboard(phones.join(", "));
        showToast(`Copied ${phones.length} phone number${phones.length === 1 ? "" : "s"}!`);
      });
    }

    // ---- Admin events ----
    root.querySelectorAll("[data-sync-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.syncSubTab = btn.getAttribute("data-sync-sub");
        ui.syncPasteText = "";
        ui.syncPreview = null;
        renderMain();
      });
    });

    const tlFile = root.querySelector("#tlFileInput");
    if (tlFile) {
      tlFile.addEventListener("change", () => {
        const file = tlFile.files && tlFile.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          ui.syncPasteText = String(reader.result || "");
          runTennisLinkPreview();
        };
        reader.readAsText(file);
      });
    }

    const tlPaste = root.querySelector("#tlPasteArea");
    if (tlPaste) {
      tlPaste.addEventListener("input", () => {
        ui.syncPasteText = tlPaste.value;
      });
    }

    const runTennisLinkPreview = () => {
      const season = getActiveSeason();
      if (ui.syncSubTab === "schedule") {
        ui.syncPreview = TL.parseTennisLinkSchedule(ui.syncPasteText, store.state.team.name, season.id);
      } else {
        ui.syncPreview = TL.parseTennisLinkRoster(ui.syncPasteText);
      }
      renderMain();
    };

    const parseBtn = root.querySelector("#btnParseTennisLink");
    if (parseBtn) parseBtn.addEventListener("click", runTennisLinkPreview);

    const sampleBtn = root.querySelector("#btnLoadSamplePaste");
    if (sampleBtn) {
      sampleBtn.addEventListener("click", () => {
        ui.syncPasteText = ui.syncSubTab === "schedule" ? TL.SAMPLE_SCHEDULE_PASTE : TL.SAMPLE_ROSTER_PASTE;
        runTennisLinkPreview();
      });
    }

    const clearPrev = root.querySelector("#btnClearPreview");
    if (clearPrev) {
      clearPrev.addEventListener("click", () => {
        ui.syncPreview = null;
        renderMain();
      });
    }

    const mergeSched = root.querySelector("#btnMergeImportSchedule");
    if (mergeSched) {
      mergeSched.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) {
          promptCaptainPin();
          return;
        }
        const season = getActiveSeason();
        const incoming = (ui.syncPreview && ui.syncPreview.matches) || [];
        if (!incoming.length) return;
        let res;
        const ok = await runSave(async () => {
          res = await store.mergeSeasonMatches(season.id, incoming);
        }, "Could not merge schedule");
        if (!ok) return;
        store.logAnalyticsEvent("tennislink_import", { import_type: "schedule_merge", item_count: incoming.length });
        ui.syncPreview = null;
        ui.syncPasteText = "";
        showToast(`Merged schedule: ${res.updated} updated, ${res.added} added!`);
        renderAll();
      });
    }

    const confirmSched = root.querySelector("#btnConfirmImportSchedule");
    if (confirmSched) {
      confirmSched.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) {
          promptCaptainPin();
          return;
        }
        const season = getActiveSeason();
        const incoming = (ui.syncPreview && ui.syncPreview.matches) || [];
        if (!incoming.length) return;
        if (!global.confirm(`Replace ALL existing matches in ${season.name}? This clears existing availability, lineups, and scores for this season.`)) return;
        const ok = await runSave(() => store.replaceSeasonMatches(season.id, incoming), "Could not replace schedule");
        if (!ok) return;
        store.logAnalyticsEvent("tennislink_import", { import_type: "schedule", item_count: incoming.length });
        ui.selectedMatchId = "";
        ui.scoreMatchId = "";
        ui.msgMatchId = "";
        ui.syncPreview = null;
        ui.syncPasteText = "";
        showToast(`${season.name} schedule replaced with ${incoming.length} match${incoming.length === 1 ? "" : "es"}!`);
        renderAll();
      });
    }

    const mergeRoster = root.querySelector("#btnMergeImportRoster");
    if (mergeRoster) {
      mergeRoster.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) {
          promptCaptainPin();
          return;
        }
        const incoming = (ui.syncPreview && ui.syncPreview.players) || [];
        if (!incoming.length) return;
        let res;
        const ok = await runSave(async () => {
          res = await store.mergePlayers(incoming);
        }, "Could not merge roster");
        if (!ok) return;
        store.logAnalyticsEvent("tennislink_import", { import_type: "roster_merge", item_count: incoming.length });
        ui.syncPreview = null;
        ui.syncPasteText = "";
        showToast(`Merged roster: ${res.updated} updated, ${res.added} added!`);
        renderAll();
      });
    }

    const confirmRoster = root.querySelector("#btnConfirmImportRoster");
    if (confirmRoster) {
      confirmRoster.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) {
          promptCaptainPin();
          return;
        }
        const incoming = (ui.syncPreview && ui.syncPreview.players) || [];
        if (!incoming.length) return;
        if (!global.confirm("Replace your ENTIRE roster? This clears existing player notes, availability, and lineup assignments.")) return;
        const ok = await runSave(() => store.replacePlayers(incoming), "Could not replace roster");
        if (!ok) return;
        store.logAnalyticsEvent("tennislink_import", { import_type: "roster", item_count: incoming.length });
        ui.session.currentPlayerId = "";
        await store.saveSession(ui.session);
        ui.msgSinglePlayerId = "";
        ui.msgExcludedIds.clear();
        ui.syncPreview = null;
        ui.syncPasteText = "";
        showToast(`Roster replaced with ${incoming.length} player${incoming.length === 1 ? "" : "s"}!`);
        renderAll();
      });
    }

    const addSeasonBtn = root.querySelector("#btnAddSeason");
    if (addSeasonBtn) addSeasonBtn.addEventListener("click", () => openSeasonModal(null));
    root.querySelectorAll("[data-edit-season]").forEach((btn) => {
      btn.addEventListener("click", () => openSeasonModal(btn.getAttribute("data-edit-season")));
    });
    root.querySelectorAll("[data-switch-season]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await runSave(
          () => store.updateTeam({ activeSeasonId: btn.getAttribute("data-switch-season") }),
          "Could not switch season"
        );
        if (!ok) return;
        ui.selectedMatchId = "";
        ui.scoreMatchId = "";
        ui.msgMatchId = "";
        showToast("Switched season");
      });
    });

    const teamForm = root.querySelector("#teamSettingsForm");
    if (teamForm) {
      teamForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!ui.session.isCaptainUnlocked) return;
        const tlUrlInput = root.querySelector("#cfgTlUrl");
        const noticeInput = root.querySelector("#cfgTeamNotice");
        const capPhoneInput = root.querySelector("#cfgCaptainPhone");
        const nextUrl = tlUrlInput ? tlUrlInput.value.trim() : (store.state.team.tennisLinkUrl || "");
        const nextNotice = noticeInput ? noticeInput.value.trim().slice(0, 280) : (store.state.team.teamNotice || "");
        const nextCapPhone = capPhoneInput ? capPhoneInput.value.trim().slice(0, 30) : (store.state.team.captainContactPhone || "");
        const ok = await runSave(async () => {
          await store.updateTeam({
            name: root.querySelector("#cfgTeamName").value.trim() || "USTA Team",
            homeFacility: root.querySelector("#cfgHomeFacility").value.trim(),
            tennisLinkUrl: nextUrl,
            teamNotice: nextNotice,
            captainContactPhone: nextCapPhone
          });
          // Clear any stale/placeholder per-season override on the active season so the saved Team URL takes effect immediately
          const activeSeason = getActiveSeason();
          if (activeSeason && activeSeason.tennisLinkUrl && activeSeason.tennisLinkUrl !== nextUrl) {
            await store.upsertSeason({ ...activeSeason, tennisLinkUrl: "" });
          }
        }, "Could not save team settings");
        if (ok) showToast("Team settings saved");
      });
    }

    const chPin = root.querySelector("#btnChangePin");
    if (chPin) {
      chPin.addEventListener("click", () => {
        openDialog(
          "Change Captain PIN",
          `<form id="newPinForm" class="form-grid">
             <div class="form-field full">
               <label for="newPinIn">New Captain PIN (4+ characters)</label>
               <input id="newPinIn" class="input" type="password" minlength="4" required />
             </div>
             <div id="newPinErr" class="form-field full" style="color:var(--red);font-size:0.84rem;font-weight:700;display:none"></div>
             <div class="form-field full btn-row" style="justify-content:flex-end">
               <button type="button" class="btn" data-close-dlg>Cancel</button>
               <button type="submit" class="btn btn-primary" id="newPinSubmitBtn">Update PIN</button>
             </div>
           </form>`,
          (body) => {
            body.querySelector("[data-close-dlg]").addEventListener("click", closeDialog);
            body.querySelector("#newPinForm").addEventListener("submit", async (e) => {
              e.preventDefault();
              const errEl = body.querySelector("#newPinErr");
              const submitBtn = body.querySelector("#newPinSubmitBtn");
              errEl.style.display = "none";
              submitBtn.disabled = true;
              submitBtn.textContent = "Saving...";
              try {
                await store.setCaptainPin(body.querySelector("#newPinIn").value);
                closeDialog();
                showToast(store.mode === "firebase" ? "Captain PIN updated & synced to all devices!" : "Captain PIN updated");
              } catch (err) {
                errEl.textContent = `Could not save Captain PIN: ${err && err.message ? err.message : err}`;
                errEl.style.display = "block";
                submitBtn.disabled = false;
                submitBtn.textContent = "Update PIN";
              }
            });
          }
        );
      });
    }

    const setMemberPinBtn = root.querySelector("#btnSetTeammatePasscode");
    if (setMemberPinBtn) {
      setMemberPinBtn.addEventListener("click", () => {
        const isAlreadyOn = Boolean(store.state.team && store.state.team.teammateMessagingEnabled);
        openDialog(
          isAlreadyOn ? "Change Team Texting Passcode" : "Enable Teammate Group Texting",
          `<p class="section-sub" style="margin:0 0 12px">Choose a simple 4+ digit Team Passcode (different from your Captain PIN) to share with your teammates. They only enter it once on their phone.</p>
           <form id="setMemberPinForm" class="form-grid">
             <div class="form-field full">
               <label for="memberPassIn">Team Texting Passcode (4+ characters)</label>
               <input id="memberPassIn" class="input" type="text" inputmode="numeric" minlength="4" maxlength="20" autocomplete="off" placeholder="e.g., 4040" required />
             </div>
             <div id="memberPassErr" class="form-field full" style="color:var(--red);font-size:0.84rem;font-weight:700;display:none"></div>
             <div class="form-field full btn-row" style="justify-content:flex-end">
               <button type="button" class="btn" data-close-dlg>Cancel</button>
               <button type="submit" class="btn btn-primary" id="memberPassSubmitBtn">${isAlreadyOn ? "Update Passcode" : "Enable & Save Passcode"}</button>
             </div>
           </form>`,
          (body) => {
            const input = body.querySelector("#memberPassIn");
            const errEl = body.querySelector("#memberPassErr");
            const submitBtn = body.querySelector("#memberPassSubmitBtn");
            setTimeout(() => input && input.focus(), 40);
            const closeBtn = body.querySelector("[data-close-dlg]");
            if (closeBtn) closeBtn.addEventListener("click", closeDialog);
            body.querySelector("#setMemberPinForm").addEventListener("submit", async (e) => {
              e.preventDefault();
              const codeVal = input.value.trim();
              if (codeVal.length < 4) {
                errEl.textContent = "Passcode must be at least 4 characters.";
                errEl.style.display = "block";
                return;
              }
              errEl.style.display = "none";
              submitBtn.disabled = true;
              submitBtn.textContent = "Syncing...";
              try {
                await store.setTeammatePasscode(codeVal);
                store.logAnalyticsEvent("teammate_messaging_configured", { enabled: true });
                const shareWithCode = `${store.state.team.name || "Our Team"} app link:\n${getShareUrl()}\n\nTeam Texting Passcode: ${codeVal}`;
                openDialog(
                  "Teammate Texting Enabled!",
                  `<p class="section-sub" style="margin:0 0 12px">Your teammates can now tap <strong>Text Team</strong> or <strong>Text Lineup</strong> (when in a published lineup) using passcode <strong>${esc(codeVal)}</strong>.</p>
                   <div class="btn-row" style="justify-content:flex-end">
                     <button type="button" class="btn" data-close-dlg>Done</button>
                     <button type="button" class="btn btn-primary" id="btnCopyLinkAndCode">📋 Copy Link + Passcode</button>
                   </div>`,
                  (b2) => {
                    const c2 = b2.querySelector("[data-close-dlg]");
                    if (c2) c2.addEventListener("click", closeDialog);
                    const cpBtn = b2.querySelector("#btnCopyLinkAndCode");
                    if (cpBtn) {
                      cpBtn.addEventListener("click", async () => {
                        await MSG.copyToClipboard(shareWithCode);
                        showToast("Copied team link + passcode!");
                        closeDialog();
                      });
                    }
                  }
                );
              } catch (err) {
                errEl.textContent = `Could not enable teammate texting: ${err && err.message ? err.message : err}`;
                errEl.style.display = "block";
                submitBtn.disabled = false;
                submitBtn.textContent = isAlreadyOn ? "Update Passcode" : "Enable & Save Passcode";
              }
            });
          }
        );
      });
    }

    const disableMemberMsgBtn = root.querySelector("#btnDisableTeammateMsg");
    if (disableMemberMsgBtn) {
      disableMemberMsgBtn.addEventListener("click", async () => {
        if (!global.confirm("Turn off teammate group texting? Teammates will no longer be able to launch group texts from the app.")) return;
        const ok = await runSave(() => store.disableTeammateMessaging(), "Could not disable teammate texting");
        if (ok) {
          store.logAnalyticsEvent("teammate_messaging_configured", { enabled: false });
          showToast("Teammate group texting turned off");
        }
      });
    }

    const expBtn = root.querySelector("#btnExportBackup");
    if (expBtn) {
      expBtn.addEventListener("click", () => {
        const blob = new Blob([store.exportJson()], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `courtside-usta-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast("Backup JSON downloaded");
      });
    }

    const impIn = root.querySelector("#importBackupInput");
    if (impIn) {
      impIn.addEventListener("change", () => {
        const file = impIn.files && impIn.files[0];
        if (!file) return;
        if (store.mode === "firebase" && !ui.session.isCaptainUnlocked) {
          impIn.value = "";
          showToast("Unlock Captain Mode first to restore a cloud backup.");
          promptCaptainPin();
          return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            await store.importJson(String(reader.result || ""));
            showToast(store.mode === "firebase" ? "Backup restored & synced to cloud!" : "Backup restored!");
          } catch (err) {
            showToast(`Restore failed: ${err.message}`);
          } finally {
            impIn.value = "";
          }
        };
        reader.readAsText(file);
      });
    }

    const resetBtn = root.querySelector("#btnResetDemo");
    if (resetBtn) {
      resetBtn.addEventListener("click", async () => {
        if (!global.confirm("Reset local demo data back to the sample Winter & Spring seasons?")) return;
        await store.resetDemoData();
        showToast("Demo data restored");
      });
    }

    const fbForm = root.querySelector("#firebaseConfigForm");
    if (fbForm) {
      fbForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const cfg = {
          apiKey: root.querySelector("#fbApiKey").value.trim(),
          authDomain: root.querySelector("#fbAuthDomain").value.trim(),
          projectId: root.querySelector("#fbProjectId").value.trim(),
          appId: root.querySelector("#fbAppId").value.trim()
        };
        const teamId = store.cleanTeamId(root.querySelector("#fbTeamId").value.trim()) || store.getDefaultTeamId() || "my-usta-team";
        if (!cfg.apiKey || !cfg.projectId) {
          showToast("Please enter at least your Firebase apiKey and projectId.");
          return;
        }
        store.saveFirebaseConfig(cfg);
        store.activeTeamId = teamId;
        ui.session.teamCode = teamId;
        store.saveSession(ui.session);
        try {
          await store.connectFirebase(cfg, teamId, { allowCreate: true });
          syncSessionFromStore();
          showToast("Connected to Firebase Firestore Live!");
        } catch (err) {
          showToast(`Firebase connection error: ${err.message}`);
        }
      });
    }

    const discFb = root.querySelector("#btnDisconnectFb");
    if (discFb) {
      discFb.addEventListener("click", () => {
        store.saveFirebaseConfig(null);
        store.disconnectFirebase();
        showToast("Switched back to Local Demo Mode");
      });
    }

    // ---- Match Scorecard events (inside Match Center) ----
    const collectScorecardFromDom = () => {
      const scores = {};
      root.querySelectorAll("[data-score-court]").forEach((row) => {
        const key = row.getAttribute("data-score-court");
        const val = (f) => {
          const el = row.querySelector(`[data-score-field="${f}"]`);
          return el ? el.value.trim() : "";
        };
        const entry = {
          opponents: val("opponents").slice(0, 80),
          s1Us: val("s1Us").replace(/[^\d]/g, "").slice(0, 2),
          s1Them: val("s1Them").replace(/[^\d]/g, "").slice(0, 2),
          s2Us: val("s2Us").replace(/[^\d]/g, "").slice(0, 2),
          s2Them: val("s2Them").replace(/[^\d]/g, "").slice(0, 2),
          s3Us: val("s3Us").replace(/[^\d]/g, "").slice(0, 2),
          s3Them: val("s3Them").replace(/[^\d]/g, "").slice(0, 2),
          outcome: val("outcome") || "auto"
        };
        const hasAny =
          entry.opponents ||
          entry.s1Us ||
          entry.s1Them ||
          entry.s2Us ||
          entry.s2Them ||
          entry.s3Us ||
          entry.s3Them ||
          entry.outcome !== "auto";
        if (hasAny) scores[key] = entry;
      });
      return scores;
    };

    const updateLiveScorePreview = () => {
      const season = getActiveSeason();
      const match = getSeasonMatches().find((m) => m.id === ui.selectedMatchId);
      if (!match) return;
      const draftScores = collectScorecardFromDom();
      const ev = M.evaluateMatchScore({ ...match, courtScores: draftScores, teamScore: "" }, season);

      root.querySelectorAll("[data-score-court]").forEach((row) => {
        const key = row.getAttribute("data-score-court");
        const cEv = ev.perCourt[key] || { outcome: "", outcomeLabel: "" };
        row.classList.toggle("is-win", cEv.outcome === "win");
        row.classList.toggle("is-loss", cEv.outcome === "loss");
        const pillWrap = row.querySelector(`[data-court-pill="${key}"]`);
        if (pillWrap) {
          const cls = cEv.outcome === "win" ? "badge-win" : cEv.outcome === "loss" ? "badge-loss" : "badge-muted";
          pillWrap.innerHTML = `<span class="badge ${cls}">${esc(cEv.outcomeLabel || "—")}</span>`;
        }
      });

      const badge = root.querySelector("#liveTeamScoreBadge");
      const badgeBottom = root.querySelector("#liveTeamScoreBadgeBottom");
      const bCls =
        ev.result === "loss" ? "badge-loss" : ev.result === "tie" ? "badge-tie" : ev.result === "win" ? "badge-win" : "badge-muted";
      const badgeText = ev.teamScore || (match.status === "rained_out" ? "Rained Out" : "Scheduled");
      if (badge) {
        badge.className = `badge ${bCls}`;
        badge.textContent = badgeText;
      }
      if (badgeBottom) {
        badgeBottom.className = `badge ${bCls}`;
        badgeBottom.textContent = badgeText;
      }
    };

    const markScorecardDirty = () => {
      ui.scorecardDirty = true;
      const dirtyEl = root.querySelector("#scorecardDirtyBadge");
      if (dirtyEl) {
        dirtyEl.className = "score-dirty-pill is-dirty";
        dirtyEl.textContent = "● Unsaved score changes";
      }
    };

    const scoreFieldOrder = ["s1Us", "s1Them", "s2Us", "s2Them", "s3Us", "s3Them"];
    const scContainer = root.querySelector("#scorecardCourtsContainer");
    if (scContainer) {
      scContainer.addEventListener("input", (e) => {
        const target = e.target;
        if (target && target.classList && target.classList.contains("score-num")) {
          const clean = target.value.replace(/[^\d]/g, "").slice(0, 2);
          if (target.value !== clean) target.value = clean;
          const field = target.getAttribute("data-score-field");
          const idx = scoreFieldOrder.indexOf(field);
          if (idx >= 0 && idx < scoreFieldOrder.length - 1) {
            const isSet3 = field === "s3Us" || field === "s3Them";
            const shouldAdvance = isSet3
              ? clean.length === 2 || (clean.length === 1 && /^[03-9]$/.test(clean))
              : clean.length === 2 || (clean.length === 1 && /^[0-7]$/.test(clean));
            if (shouldAdvance) {
              const row = target.closest("[data-score-court]");
              const nextEl = row && row.querySelector(`[data-score-field="${scoreFieldOrder[idx + 1]}"]`);
              if (nextEl) {
                nextEl.focus();
                if (typeof nextEl.select === "function") nextEl.select();
              }
            }
          }
        }
        markScorecardDirty();
        updateLiveScorePreview();
      });
      scContainer.addEventListener("keydown", (e) => {
        const target = e.target;
        if (e.key === "Backspace" && target && target.classList && target.classList.contains("score-num") && !target.value) {
          const field = target.getAttribute("data-score-field");
          const idx = scoreFieldOrder.indexOf(field);
          if (idx > 0) {
            const row = target.closest("[data-score-court]");
            const prevEl = row && row.querySelector(`[data-score-field="${scoreFieldOrder[idx - 1]}"]`);
            if (prevEl) prevEl.focus();
          }
        }
      });
      scContainer.addEventListener("change", () => {
        markScorecardDirty();
        updateLiveScorePreview();
      });
    }

    const scoreStatusSel = root.querySelector("#scoreMatchStatus");
    if (scoreStatusSel) {
      scoreStatusSel.addEventListener("change", markScorecardDirty);
    }

    const saveScorecardHandler = async () => {
      const season = getActiveSeason();
      const match = getSeasonMatches().find((m) => m.id === ui.selectedMatchId);
      if (!match) return;
      const courtScores = collectScorecardFromDom();
      const ev = M.evaluateMatchScore({ ...match, courtScores, teamScore: "" }, season);
      const statusEl = root.querySelector("#scoreMatchStatus");
      let nextStatus = statusEl ? statusEl.value : match.status;
      if (ev.courtsRecorded > 0 && nextStatus === "scheduled") {
        nextStatus = "completed";
      }
      if (document.activeElement && typeof document.activeElement.blur === "function") {
        document.activeElement.blur();
      }
      ui.scorecardDirty = false;
      try {
        await store.saveMatchScores(match.id, {
          courtScores,
          teamScore: ev.teamScore || "",
          status: nextStatus
        });
        store.logAnalyticsEvent("scorecard_saved", { match_status: nextStatus });
        showToast(ev.teamScore ? `Scorecard saved (${ev.teamScore})!` : "Scorecard saved!");
      } catch (err) {
        ui.scorecardDirty = true;
        store.logAnalyticsEvent("app_error", { context: "save_scorecard", error_code: String((err && err.code) || "unknown").slice(0, 40) });
        showToast(`Could not save scorecard: ${err.message || err}`);
      }
    };

    const saveScoreBtn = root.querySelector("#btnSaveScorecard");
    const saveScoreBtnBottom = root.querySelector("#btnSaveScorecardBottom");
    if (saveScoreBtn) saveScoreBtn.addEventListener("click", saveScorecardHandler);
    if (saveScoreBtnBottom) saveScoreBtnBottom.addEventListener("click", saveScorecardHandler);

    const clearScoreBtn = root.querySelector("#btnClearScorecard");
    if (clearScoreBtn) {
      clearScoreBtn.addEventListener("click", async () => {
        if (!ui.session.isCaptainUnlocked) return;
        const match = getSeasonMatches().find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        if (!global.confirm(`Clear all entered court scores for vs ${match.opponent}?`)) return;
        ui.scorecardDirty = false;
        try {
          await store.saveMatchScores(match.id, {
            courtScores: {},
            teamScore: "",
            status: match.status === "completed" ? "scheduled" : match.status
          });
          showToast("Match scores cleared");
        } catch (err) {
          ui.scorecardDirty = true;
          showToast(`Could not clear scores: ${err.message || err}`);
        }
      });
    }

    const copyScoreBtn = root.querySelector("#btnCopyScorecard");
    if (copyScoreBtn) {
      copyScoreBtn.addEventListener("click", async () => {
        const season = getActiveSeason();
        const match = getSeasonMatches().find((m) => m.id === ui.selectedMatchId);
        if (!match) return;
        const draftScores = collectScorecardFromDom();
        const txt = M.formatScorecardText(
          { ...match, courtScores: draftScores },
          season,
          store.state.players,
          store.state.team.name
        );
        await MSG.copyToClipboard(txt);
        showToast("Scorecard copied to clipboard!");
      });
    }
  }

  function isUserActivelyEditing() {
    if (ui.activeTab === "lineup" && ui.matchSubTab === "scores" && ui.scorecardDirty) {
      return true;
    }
    const active = document.activeElement;
    if (!active) return false;
    const protectedIds = new Set([
      "msgComposerBody",
      "scoutingNotesInput",
      "oppCapNameInline",
      "oppCapPhoneInline",
      "tlPasteArea",
      "cfgTeamName",
      "cfgHomeFacility",
      "cfgTlUrl",
      "cfgTeamNotice",
      "cfgCaptainPhone"
    ]);
    if (active.id && protectedIds.has(active.id)) return true;
    if (active.classList && (active.classList.contains("score-num") || active.classList.contains("score-opp-input"))) {
      return true;
    }
    return false;
  }

  function renderAll() {
    ui.pendingStoreRender = false;
    renderHeader();
    renderMain();
  }

  function bindGlobalControls() {
    const mainEl = document.getElementById("mainContent");
    if (mainEl && typeof mainEl.addEventListener === "function") {
      mainEl.addEventListener("focusout", () => {
        setTimeout(() => {
          if (ui.pendingStoreRender && !ui.isLoading && !isUserActivelyEditing() && !isUserActivelyScrollingMain()) {
            ui.pendingStoreRender = false;
            renderMain();
          }
        }, 80);
      });

      mainEl.addEventListener(
        "touchstart",
        () => {
          ui.isTouchingMain = true;
        },
        { passive: true }
      );
      const handleTouchFinish = () => {
        ui.isTouchingMain = false;
        if (ui.pendingStoreRender) schedulePendingStoreRender(120);
      };
      mainEl.addEventListener("touchend", handleTouchFinish, { passive: true });
      mainEl.addEventListener("touchcancel", handleTouchFinish, { passive: true });

      mainEl.addEventListener(
        "scroll",
        (e) => {
          const t = e && e.target;
          if (t && t !== document && t !== global && typeof t.getAttribute === "function") {
            const sk = t.getAttribute("data-scroll-key");
            if (sk) {
              ui.savedScrollByKey[sk] = { left: t.scrollLeft || 0, top: t.scrollTop || 0 };
            }
            ui.scrollCooldownUntil = Date.now() + 260;
            if (ui.pendingStoreRender) schedulePendingStoreRender(280);
          }
        },
        { capture: true, passive: true }
      );
    }

    if (typeof global.addEventListener === "function") {
      global.addEventListener(
        "scroll",
        () => {
          ui.scrollCooldownUntil = Date.now() + 200;
          if (ui.pendingStoreRender) schedulePendingStoreRender(220);
        },
        { passive: true }
      );
    }

    document.getElementById("dialogCloseBtn").addEventListener("click", closeDialog);

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prevTab = ui.activeTab;
        ui.activeTab = btn.getAttribute("data-tab");
        ui.scorecardDirty = false;
        store.logAnalyticsEvent("tab_view", { tab_name: ui.activeTab });
        if (ui.activeTab === "messaging" && (prevTab !== "messaging" || !ui.msgBody)) {
          refreshMsgDraft();
        }
        renderAll();
        scrollToTop();
      });
    });

    const idBtn = document.getElementById("playerIdentityBtn");
    if (idBtn) {
      idBtn.addEventListener("click", () => openPlayerPickerDialog());
    }

    const headerSwitchBtn = document.getElementById("headerSwitchTeamBtn");
    if (headerSwitchBtn) {
      headerSwitchBtn.addEventListener("click", () => openSwitchTeamDialog());
    }

    const handleCaptainToggle = () => {
      if (ui.session.isCaptainUnlocked) {
        openDialog(
          "Lock Captain Mode?",
          `<p style="margin:0 0 16px;color:var(--ink-700)">Are you sure you want to exit Captain Mode? You will need to enter your Captain PIN to unlock it again.</p>
           <div class="btn-row" style="justify-content:flex-end">
             <button type="button" class="btn" data-close-dlg>Cancel</button>
             <button type="button" class="btn btn-danger" id="btnConfirmLockCaptain">Yes, Lock Captain Mode</button>
           </div>`,
          (body) => {
            const closeBtn = body.querySelector("[data-close-dlg]");
            if (closeBtn) closeBtn.addEventListener("click", closeDialog);
            const confirmBtn = body.querySelector("#btnConfirmLockCaptain");
            if (confirmBtn) {
              confirmBtn.addEventListener("click", () => {
                ui.session.isCaptainUnlocked = false;
                store.saveSession(ui.session);
                closeDialog();
                showToast("Captain Mode locked");
                renderAll();
              });
            }
          }
        );
      } else {
        promptCaptainPin(() => {
          if (ui.activeTab === "messaging") {
            refreshMsgDraft();
            renderAll();
          }
        });
      }
    };

    const capBtn = document.getElementById("captainModeBtn");
    if (capBtn) capBtn.addEventListener("click", handleCaptainToggle);

    const footerCapBtn = document.getElementById("footerCaptainBtn");
    if (footerCapBtn) footerCapBtn.addEventListener("click", handleCaptainToggle);

    const switchTeamBtn = document.getElementById("btnSwitchTeam");
    if (switchTeamBtn) {
      switchTeamBtn.addEventListener("click", () => {
        resetTeamUiState();
        ui.justCreatedTeam = false;
        store.openLanding();
        renderAll();
      });
    }

    const homeHelpBtn = document.getElementById("btnHomeScreenHelp");
    const homeHelpSep = document.getElementById("footerHomeScreenSep");
    const isStandaloneApp = Boolean(
      (global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) ||
      (global.navigator && global.navigator.standalone === true)
    );
    if (isStandaloneApp) {
      if (homeHelpBtn) homeHelpBtn.hidden = true;
      if (homeHelpSep) homeHelpSep.hidden = true;
    } else if (homeHelpBtn) {
      homeHelpBtn.addEventListener("click", () => openHomeScreenHelpDialog());
    }

    const textSizeBtn = document.getElementById("btnTextSizeToggle");
    if (textSizeBtn) {
      textSizeBtn.addEventListener("click", () => {
        ui.largeText = !ui.largeText;
        savedPrefs.largeText = ui.largeText;
        saveUserPrefs(savedPrefs);
        applyTextSizePref();
        showToast(ui.largeText ? "Larger text enabled" : "Normal text size restored");
      });
    }

    global.addEventListener("online", updateOfflineBanner);
    global.addEventListener("offline", updateOfflineBanner);
    applyTextSizePref();
    updateOfflineBanner();
  }

  async function boot() {
    bindGlobalControls();
    renderAll();
    store.subscribe(() => {
      if (ui.isLoading) return;
      renderHeader();
      if (!ui.directUserAction && (isUserActivelyEditing() || isUserActivelyScrollingMain())) {
        ui.pendingStoreRender = true;
        schedulePendingStoreRender(180);
        return;
      }
      ui.pendingStoreRender = false;
      renderMain();
    });
    await store.init().catch((err) => {
      console.error("App init error:", err);
    });
    syncSessionFromStore();
    ui.isLoading = false;
    refreshMsgDraft();
    renderAll();
  }

  document.addEventListener("DOMContentLoaded", boot);
})(window);

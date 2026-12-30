(function (global) {
  "use strict";

  const LEGACY_DATA_KEY = "courtside_usta_state_v1";
  const LEGACY_SESSION_KEY = "courtside_usta_session_v1";
  const DATA_KEY_PREFIX = "courtside_usta_state_v2:";
  const SESSION_KEY_PREFIX = "courtside_usta_session_v2:";
  const RECENT_TEAMS_KEY = "courtside_usta_recent_teams_v1";
  const LAST_TEAM_KEY = "courtside_usta_last_team_v1";
  const LOCAL_FB_CFG_KEY = "courtside_usta_firebase_cfg_v1";
  const FIREBASE_SDK_VER = "11.6.0";

  class CourtSideStore {
    constructor() {
      this.mode = "local"; // "local" | "firebase"
      this.viewState = "team"; // "team" | "landing" | "not_found"
      this.activeTeamId = "";
      this.missingTeamId = "";
      this.notFoundDiag = "";
      this.state = null;
      this.listeners = new Set();
      this.fb = null; // { app, auth, db, teamId, unsubs: [] }
      this._fbRuntime = null;
      this.firebaseError = null;
      this._memberSyncPromise = Promise.resolve();
      this._globalAnalytics = null;
      this._globalLogEventFn = null;
      this._analyticsInitStarted = false;
      this._analyticsQueue = [];
    }

    _cleanCourtCount(val, fallback) {
      if (val === "" || val === null || val === undefined) return fallback;
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 && n <= 6 ? Math.round(n) : fallback;
    }

    initAnalytics() {
      if (this._analyticsInitStarted || !this.canUseCloud()) return;
      const fbCfg = this.getSavedFirebaseConfig();
      if (!fbCfg || !fbCfg.measurementId) return;
      this._analyticsInitStarted = true;
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
      Promise.all([import(`${base}/firebase-app.js`), import(`${base}/firebase-analytics.js`)])
        .then(async ([appMod, anMod]) => {
          const app = appMod.getApps().length ? appMod.getApps()[0] : appMod.initializeApp(fbCfg);
          const supported = typeof anMod.isSupported === "function" ? await anMod.isSupported() : true;
          if (!supported) return;
          this._globalAnalytics = anMod.getAnalytics(app);
          this._globalLogEventFn = anMod.logEvent;
          if (this.fb && this.fb.app === app) {
            this.fb.analytics = this._globalAnalytics;
            this.fb.logEventFn = this._globalLogEventFn;
          }
          const queued = this._analyticsQueue.splice(0, this._analyticsQueue.length);
          queued.forEach((item) => {
            try {
              this._globalLogEventFn(this._globalAnalytics, item.eventName, item.params || {});
            } catch (_) {}
          });
        })
        .catch((err) => {
          console.warn("Firebase Analytics unavailable (e.g. ad blocker):", err && err.message ? err.message : err);
        });
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    notify() {
      this.listeners.forEach((fn) => {
        try {
          fn(this.state, this.mode);
        } catch (err) {
          console.error("Store listener error:", err);
        }
      });
    }

    cleanTeamId(raw) {
      return String(raw || "")
        .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
        .replace(/[\u2010-\u2015\u2212]/g, "-")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    }

    extractTeamIdFromInput(input) {
      const trimmed = String(input || "").trim();
      if (!trimmed) return "";
      const m = trimmed.match(/[?&]team=([^&#\s]+)/i);
      if (m && m[1]) {
        try {
          return this.cleanTeamId(decodeURIComponent(m[1]));
        } catch (_) {
          return this.cleanTeamId(m[1]);
        }
      }
      try {
        if (/^https?:\/\//i.test(trimmed)) {
          const url = new URL(trimmed);
          const t = url.searchParams.get("team");
          if (t) return this.cleanTeamId(t);
        }
      } catch (_) {}
      return this.cleanTeamId(trimmed);
    }

    getDefaultTeamId() {
      const cfg = this.getSavedFirebaseConfig();
      if (cfg && cfg.defaultTeamId) return this.cleanTeamId(cfg.defaultTeamId);
      return "";
    }

    canUseCloud() {
      const fbCfg = this.getSavedFirebaseConfig();
      return Boolean(fbCfg && /^https?:$/i.test(global.location.protocol));
    }

    _dataKey(teamId) {
      return `${DATA_KEY_PREFIX}${this.cleanTeamId(teamId) || "demo-team"}`;
    }

    _sessionKey(teamId) {
      return `${SESSION_KEY_PREFIX}${this.cleanTeamId(teamId) || "demo-team"}`;
    }

    getLastTeamId() {
      try {
        return this.cleanTeamId(localStorage.getItem(LAST_TEAM_KEY) || "");
      } catch (_) {
        return "";
      }
    }

    setLastTeamId(teamId) {
      const clean = this.cleanTeamId(teamId);
      try {
        if (clean) localStorage.setItem(LAST_TEAM_KEY, clean);
        else localStorage.removeItem(LAST_TEAM_KEY);
      } catch (_) {}
    }

    getRecentTeams() {
      try {
        const raw = localStorage.getItem(RECENT_TEAMS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((x) => x && x.id) : [];
      } catch (_) {
        return [];
      }
    }

    rememberTeam(teamId, teamName) {
      const id = this.cleanTeamId(teamId);
      if (!id || id === "demo-team") return;
      const name = String(teamName || id).trim().slice(0, 80);
      const list = this.getRecentTeams().filter((x) => x.id !== id);
      list.unshift({ id, name, lastOpenedAt: Date.now() });
      try {
        localStorage.setItem(RECENT_TEAMS_KEY, JSON.stringify(list.slice(0, 12)));
      } catch (_) {}
      this.setLastTeamId(id);
    }

    forgetRecentTeam(teamId) {
      const id = this.cleanTeamId(teamId);
      const list = this.getRecentTeams().filter((x) => x.id !== id);
      try {
        localStorage.setItem(RECENT_TEAMS_KEY, JSON.stringify(list));
      } catch (_) {}
      if (this.getLastTeamId() === id) {
        this.setLastTeamId(list[0] ? list[0].id : "");
      }
    }

    migrateLegacyStorage() {
      try {
        const legacySessRaw = localStorage.getItem(LEGACY_SESSION_KEY);
        const legacyDataRaw = localStorage.getItem(LEGACY_DATA_KEY);
        if (!legacySessRaw && !legacyDataRaw) return;

        let legacySess = null;
        let legacyData = null;
        try { if (legacySessRaw) legacySess = JSON.parse(legacySessRaw); } catch (_) {}
        try { if (legacyDataRaw) legacyData = JSON.parse(legacyDataRaw); } catch (_) {}

        const fbCfg = this.getSavedFirebaseConfig();
        const inferredId = this.cleanTeamId(
          (legacySess && legacySess.teamCode) ||
          (legacyData && legacyData.team && legacyData.team.id) ||
          (fbCfg && fbCfg.projectId) ||
          ""
        );

        if (inferredId && inferredId !== "demo-team") {
          if (legacySess && !localStorage.getItem(this._sessionKey(inferredId))) {
            localStorage.setItem(this._sessionKey(inferredId), JSON.stringify({ ...legacySess, teamCode: inferredId }));
          }
          if (legacyData && !localStorage.getItem(this._dataKey(inferredId))) {
            localStorage.setItem(this._dataKey(inferredId), JSON.stringify(legacyData));
          }
          if (!this.getLastTeamId()) {
            this.rememberTeam(inferredId, (legacyData && legacyData.team && legacyData.team.name) || inferredId);
          }
        }
        localStorage.removeItem(LEGACY_SESSION_KEY);
        localStorage.removeItem(LEGACY_DATA_KEY);
      } catch (_) {}
    }

    getSession(teamId) {
      const id = this.cleanTeamId(teamId || this.activeTeamId || this.getDefaultTeamId() || "demo-team");
      try {
        const raw = localStorage.getItem(this._sessionKey(id));
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            currentPlayerId: parsed.currentPlayerId || "",
            isCaptainUnlocked: Boolean(parsed.isCaptainUnlocked),
            isTeammateMessagingUnlocked: Boolean(parsed.isTeammateMessagingUnlocked),
            memberPinHash: String(parsed.memberPinHash || ""),
            teamCode: id
          };
        }
      } catch (_) {}
      return {
        currentPlayerId: "",
        isCaptainUnlocked: false,
        isTeammateMessagingUnlocked: false,
        memberPinHash: "",
        teamCode: id
      };
    }

    saveSession(session) {
      const id = this.cleanTeamId((session && session.teamCode) || this.activeTeamId || this.getDefaultTeamId() || "demo-team");
      const cleanSession = {
        currentPlayerId: String((session && session.currentPlayerId) || ""),
        isCaptainUnlocked: Boolean(session && session.isCaptainUnlocked),
        isTeammateMessagingUnlocked: Boolean(session && session.isTeammateMessagingUnlocked),
        memberPinHash: String((session && session.memberPinHash) || ""),
        teamCode: id
      };
      try {
        localStorage.setItem(this._sessionKey(id), JSON.stringify(cleanSession));
      } catch (_) {}
      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser && this.fb.teamId === id) {
        const uid = this.fb.auth.currentUser.uid;
        const p = this._fbSetDoc(["teams", this.fb.teamId, "members", uid], {
          uid,
          playerId: cleanSession.currentPlayerId.slice(0, 64),
          joinedAt: this.fb.serverTimestamp()
        }).catch((err) => {
          console.warn("Could not sync member playerId:", err && err.message ? err.message : err);
        });
        this._memberSyncPromise = p;
        return p;
      }
      this._memberSyncPromise = Promise.resolve();
      return this._memberSyncPromise;
    }

    getSavedFirebaseConfig() {
      if (global.COURTSIDE_FIREBASE_CONFIG && global.COURTSIDE_FIREBASE_CONFIG.apiKey && global.COURTSIDE_FIREBASE_CONFIG.projectId) {
        return global.COURTSIDE_FIREBASE_CONFIG;
      }
      try {
        const raw = localStorage.getItem(LOCAL_FB_CFG_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.apiKey && parsed.projectId) return parsed;
        }
      } catch (_) {}
      return null;
    }

    saveFirebaseConfig(cfg) {
      if (!cfg) {
        localStorage.removeItem(LOCAL_FB_CFG_KEY);
        return;
      }
      localStorage.setItem(LOCAL_FB_CFG_KEY, JSON.stringify(cfg));
    }

    hasLocalCache(teamId) {
      const id = this.cleanTeamId(teamId || this.activeTeamId || "demo-team");
      try {
        const raw = localStorage.getItem(this._dataKey(id));
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        return Boolean(parsed && parsed.team && Array.isArray(parsed.seasons));
      } catch (_) {
        return false;
      }
    }

    createEmptyState(teamId) {
      return {
        team: {
          id: teamId || "my-usta-team",
          name: "CourtSide",
          homeFacility: "",
          activeSeasonId: "",
          tennisLinkUrl: global.CourtSideModels.DEFAULT_USTA_URL,
          teamNotice: "",
          captainContactPhone: "",
          captainPinHash: null,
          defaultPinHint: ""
        },
        seasons: [],
        players: [],
        matches: [],
        availability: {},
        messageTemplates: []
      };
    }

    async init() {
      this.migrateLegacyStorage();
      this.initAnalytics();
      const defaultTeamId = this.getDefaultTeamId();
      const urlParams = new URLSearchParams(global.location.search);
      const forceHome = urlParams.get("home") === "1";
      const urlTeam = this.cleanTeamId(urlParams.get("team") || "");
      const canTryFirebase = this.canUseCloud();

      if (canTryFirebase && forceHome) {
        this.disconnectFirebase();
        this.activeTeamId = "";
        this.missingTeamId = "";
        this.state = null;
        this.viewState = "landing";
        this.logAnalyticsEvent("landing_viewed", { reason: "home_param" });
        this.notify();
        return null;
      }

      const targetTeamId = urlTeam || defaultTeamId || (canTryFirebase ? this.getLastTeamId() : "demo-team");

      if (canTryFirebase && !targetTeamId) {
        this.disconnectFirebase();
        this.activeTeamId = "";
        this.missingTeamId = "";
        this.state = null;
        this.viewState = "landing";
        this.logAnalyticsEvent("landing_viewed", { reason: "first_visit" });
        this.notify();
        return null;
      }

      if (canTryFirebase) {
        await this.openTeamById(targetTeamId, { updateUrl: Boolean(urlTeam) });
        return this.state;
      }

      // Offline / file:// without Firebase config: Local Demo Mode
      this.activeTeamId = "demo-team";
      this.viewState = "team";
      await this.loadLocalState("demo-team");
      this.notify();
      return this.state;
    }

    openLanding() {
      this.disconnectFirebase();
      this.activeTeamId = "";
      this.missingTeamId = "";
      this.notFoundDiag = "";
      this.state = null;
      this.viewState = "landing";
      try {
        const url = new URL(global.location.href);
        url.searchParams.delete("team");
        url.searchParams.set("home", "1");
        global.history.replaceState({}, "", url.toString());
      } catch (_) {}
      this.notify();
    }

    async openLocalDemo() {
      this.disconnectFirebase();
      this.activeTeamId = "demo-team";
      this.missingTeamId = "";
      this.mode = "local";
      this.viewState = "team";
      // Always seed fresh relative dates so the sample team shows live weather, notes, and messaging
      const demo = global.CourtSideModels.createDemoData();
      demo.team.id = "demo-team";
      demo.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
      this.state = demo;
      this.persistLocal();
      // Unlock Captain Mode as Alex Rivera so visitors immediately experience the Texts Hub & Captain tools
      this.saveSession({ currentPlayerId: "p_01", isCaptainUnlocked: true, teamCode: "demo-team" });
      try {
        const url = new URL(global.location.href);
        url.searchParams.delete("home");
        url.searchParams.delete("team");
        global.history.replaceState({}, "", url.toString());
      } catch (_) {}
      this.notify();
      return this.state;
    }

    async openTeamById(teamId, options) {
      const opts = options || {};
      const cleanId = this.cleanTeamId(teamId);
      if (!cleanId) {
        this.openLanding();
        return false;
      }

      const fbCfg = this.getSavedFirebaseConfig();
      const canTryFirebase = this.canUseCloud();
      this.activeTeamId = cleanId;
      this.missingTeamId = "";

      const hadCache = this.hasLocalCache(cleanId);
      if (hadCache) {
        await this.loadLocalState(cleanId);
      } else if (canTryFirebase) {
        this.state = this.createEmptyState(cleanId);
      } else {
        await this.loadLocalState(cleanId);
      }

      if (canTryFirebase) {
        try {
          const found = await this.connectFirebase(fbCfg, cleanId, { allowCreate: Boolean(opts.allowCreate) });
          if (!found) {
            this.viewState = "not_found";
            this.missingTeamId = cleanId;
            this.state = null;
            this.notify();
            return false;
          }
          this.viewState = "team";
          if (opts.updateUrl !== false) {
            try {
              const url = new URL(global.location.href);
              url.searchParams.delete("home");
              url.searchParams.set("team", cleanId);
              global.history.replaceState({}, "", url.toString());
            } catch (_) {}
          }
          this.notify();
          return true;
        } catch (err) {
          console.warn("Firebase connection failed:", err);
          this.firebaseError = err && err.message ? err.message : String(err);
          this.mode = "local";
          if (!hadCache) {
            this.viewState = "connection_error";
            this.missingTeamId = cleanId;
            this.state = null;
            this.notify();
            return false;
          }
        }
      }

      this.viewState = "team";
      this.notify();
      return true;
    }

    async loadLocalState(teamId) {
      const id = this.cleanTeamId(teamId || this.activeTeamId || "demo-team");
      let loaded = null;
      try {
        const raw = localStorage.getItem(this._dataKey(id));
        if (raw) loaded = JSON.parse(raw);
      } catch (_) {}

      if (!loaded || !loaded.team || !Array.isArray(loaded.seasons)) {
        loaded = global.CourtSideModels.createDemoData();
        loaded.team.id = id;
      }
      if (!loaded.team.captainPinHash) {
        loaded.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
      }
      const defaultUstaUrl = global.CourtSideModels.DEFAULT_USTA_URL;
      if (!loaded.team.tennisLinkUrl) {
        loaded.team.tennisLinkUrl = defaultUstaUrl;
      }
      if (!Array.isArray(loaded.messageTemplates)) {
        loaded.messageTemplates = [];
      }
      this.state = loaded;
      this.persistLocal();
    }

    persistLocal() {
      if (!this.state || !this.state.team) return;
      const id = this.cleanTeamId(this.activeTeamId || this.state.team.id || "demo-team");
      try {
        localStorage.setItem(this._dataKey(id), JSON.stringify(this.state));
      } catch (err) {
        console.warn("localStorage save failed:", err);
      }
    }

    async resetDemoData() {
      const demo = global.CourtSideModels.createDemoData();
      demo.team.id = this.activeTeamId || "demo-team";
      demo.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
      this.state = demo;
      this.persistLocal();
      this.notify();
    }

    exportJson() {
      return JSON.stringify(this.state, null, 2);
    }

    async importJson(jsonString) {
      const parsed = JSON.parse(jsonString);
      if (!parsed || !parsed.team || !Array.isArray(parsed.players) || !Array.isArray(parsed.matches)) {
        throw new Error("Invalid backup file format.");
      }
      if (!parsed.team.captainPinHash) {
        parsed.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
      }
      const prevState = this.state;
      this.state = {
        ...parsed,
        team: {
          ...parsed.team,
          id: (this.fb && this.fb.teamId) || parsed.team.id || this.getDefaultTeamId(),
          ownerUid: (prevState && prevState.team && prevState.team.ownerUid) || parsed.team.ownerUid,
          captainUids: (prevState && prevState.team && prevState.team.captainUids) || parsed.team.captainUids,
          pinSynced: (prevState && prevState.team && prevState.team.pinSynced) || parsed.team.pinSynced
        }
      };

      if (this.mode === "firebase" && this.fb) {
        try {
          await this._fbPushEntireLocalStateToCloud();
        } catch (err) {
          this.state = prevState;
          this.persistLocal();
          this.notify();
          throw new Error(`Cloud restore failed (make sure Captain Mode is unlocked): ${err && err.message ? err.message : err}`);
        }
      }

      this.persistLocal();
      this.notify();
    }

    // ---- Mutations (work seamlessly in Local Mode + sync to Firestore in Cloud Mode) ----

    async updateTeam(patch) {
      const prevTeam = { ...this.state.team };
      this.state.team = { ...this.state.team, ...patch };
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        try {
          await this._fbWriteTeam();
        } catch (err) {
          this.state.team = prevTeam;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async setCaptainPin(newPin) {
      const oldHash = this.state.team.captainPinHash || "";
      const hash = await global.CourtSideModels.hashPin(newPin);
      const wasSynced = Boolean(this.state.team.pinSynced);
      const prevTeam = { ...this.state.team };

      this.state.team.captainPinHash = hash;
      this.state.team.defaultPinHint = "";
      this.state.team.pinSynced = true;

      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        const uid = this.fb.auth.currentUser.uid;
        try {
          if (!wasSynced) {
            const existingCaps = Array.isArray(this.state.team.captainUids)
              ? this.state.team.captainUids.slice()
              : [];
            if (!existingCaps.includes(uid) && existingCaps.length < 10) {
              existingCaps.push(uid);
              this.state.team.captainUids = existingCaps;
            }
            // One-time initialization: flip pinSynced=true & add current captain UID first (strictly 4 fields)
            const teamRef = this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId);
            await this.fb.fsMod.updateDoc(teamRef, {
              captainUids: existingCaps,
              defaultPinHint: "",
              pinSynced: true,
              updatedAt: this.fb.serverTimestamp()
            });
          }

          await this._fbSetDoc(["teams", this.fb.teamId, "captain_pins", hash], {
            active: true,
            updatedAt: this.fb.serverTimestamp()
          });

          await this._fbSetDoc(["teams", this.fb.teamId, "captain_devices", uid], {
            uid,
            pinHash: hash,
            grantedAt: this.fb.serverTimestamp()
          }).catch(() => {});

          if (oldHash && oldHash !== hash) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "captain_pins", oldHash]).catch(() => {});
          }

          if (wasSynced) {
            await this._fbWriteTeam();
          }
          this._fbAttachCaptainContactListeners();
        } catch (err) {
          // Roll back local state if Firestore write failed so UI stays truthful
          this.state.team = prevTeam;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }

      this.persistLocal();
      this.notify();
    }

    async verifyCaptainPin(pin) {
      const hash = await global.CourtSideModels.hashPin(pin);
      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        try {
          const pinRef = this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "captain_pins", hash);
          const pinSnap = await this.fb.fsMod.getDoc(pinRef);
          if (pinSnap.exists() && pinSnap.data().active === true) {
            const uid = this.fb.auth.currentUser.uid;
            await this.fb.fsMod.setDoc(
              this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "captain_devices", uid),
              { uid, pinHash: hash, grantedAt: this.fb.serverTimestamp() }
            );
            this.state.team.captainPinHash = hash;
            this.state.team.defaultPinHint = "";
            this.persistLocal();
            this._fbAttachCaptainContactListeners();
            return true;
          }
          if (this.state.team.pinSynced) {
            return false;
          }
        } catch (err) {
          console.warn("Firestore PIN check failed:", err);
          if (this.state.team.pinSynced) return false;
        }
      }
      return hash === this.state.team.captainPinHash;
    }

    async setTeammatePasscode(newPasscode) {
      const cleanCode = String(newPasscode || "").trim();
      if (cleanCode.length < 4) {
        throw new Error("Team Passcode must be at least 4 characters.");
      }
      const oldHash = this.state.team.memberPinHash || "";
      const hash = await global.CourtSideModels.hashPin(`member:${cleanCode}`);
      const prevTeam = { ...this.state.team };

      this.state.team.teammateMessagingEnabled = true;
      this.state.team.memberPinHash = hash;

      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        try {
          await this._fbSetDoc(["teams", this.fb.teamId, "member_pins", hash], {
            active: true,
            updatedAt: this.fb.serverTimestamp()
          });
          if (oldHash && oldHash !== hash) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "member_pins", oldHash]).catch(() => {});
          }
          await this._fbWriteTeam();
          // Backfill player_phones so all existing roster numbers are immediately available to verified teammates
          for (const p of this.state.players || []) {
            await this._fbSetDoc(["teams", this.fb.teamId, "player_phones", p.id], {
              phone: String(p.phone || "").slice(0, 30),
              updatedAt: this.fb.serverTimestamp()
            });
          }
        } catch (err) {
          this.state.team = prevTeam;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }

      this.persistLocal();
      this.notify();
    }

    async disableTeammateMessaging() {
      const oldHash = this.state.team.memberPinHash || "";
      const prevTeam = { ...this.state.team };

      this.state.team.teammateMessagingEnabled = false;
      this.state.team.memberPinHash = "";

      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        try {
          await this._fbWriteTeam();
          if (oldHash) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "member_pins", oldHash]).catch(() => {});
          }
        } catch (err) {
          this.state.team = prevTeam;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }

      this.persistLocal();
      this.notify();
    }

    async verifyTeammatePasscode(passcode) {
      const cleanCode = String(passcode || "").trim();
      if (!cleanCode) return false;
      const hash = await global.CourtSideModels.hashPin(`member:${cleanCode}`);
      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        try {
          const pinRef = this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "member_pins", hash);
          const pinSnap = await this.fb.fsMod.getDoc(pinRef);
          if (pinSnap.exists() && pinSnap.data().active === true) {
            const uid = this.fb.auth.currentUser.uid;
            await this.fb.fsMod.setDoc(
              this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "member_devices", uid),
              { uid, pinHash: hash, grantedAt: this.fb.serverTimestamp() }
            );
            const curSession = this.getSession(this.fb.teamId);
            curSession.isTeammateMessagingUnlocked = true;
            curSession.memberPinHash = hash;
            await this.saveSession(curSession);
            await this._fbAttachTeammatePhoneListener({ waitForInitial: true });
            return true;
          }
          return false;
        } catch (err) {
          console.warn("Firestore member passcode check failed:", err);
          return false;
        }
      }
      if (!this.state.team.memberPinHash) return true;
      return hash === this.state.team.memberPinHash;
    }

    async upsertSeason(season) {
      const prevSeasons = this.state.seasons.slice();
      const idx = this.state.seasons.findIndex((s) => s.id === season.id);
      const isNew = idx < 0;
      const cleanSingles = this._cleanCourtCount(season.singlesCount, 2);
      const cleanDoubles = this._cleanCourtCount(season.doublesCount, 3);
      const normalized = {
        ...(idx >= 0 ? this.state.seasons[idx] : {}),
        ...season,
        singlesCount: cleanSingles,
        doublesCount: cleanDoubles
      };
      if (idx >= 0) {
        this.state.seasons[idx] = normalized;
      } else {
        this.state.seasons.push(normalized);
      }
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        try {
          const payload = {
            name: normalized.name,
            seasonType: normalized.seasonType || "spring",
            singlesCount: cleanSingles,
            doublesCount: cleanDoubles,
            teamNumber: normalized.teamNumber || "",
            flight: normalized.flight || "",
            tennisLinkUrl: normalized.tennisLinkUrl || "",
            updatedAt: this.fb.serverTimestamp()
          };
          if (isNew || !normalized.createdAt) {
            payload.createdAt = this.fb.serverTimestamp();
          }
          await this._fbSetDoc(["teams", this.fb.teamId, "seasons", normalized.id], payload);
        } catch (err) {
          this.state.seasons = prevSeasons;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async deleteSeason(seasonId) {
      if (this.state.seasons.length <= 1) {
        throw new Error("You must keep at least one season.");
      }
      const prevSeasons = this.state.seasons.slice();
      const prevMatches = this.state.matches.slice();
      const prevAvail = { ...this.state.availability };
      const prevTeam = { ...this.state.team };

      const removedMatchIds = this.state.matches
        .filter((m) => m.seasonId === seasonId)
        .map((m) => m.id);
      const removedMatchSet = new Set(removedMatchIds);
      const removedAvailKeys = [];

      this.state.seasons = this.state.seasons.filter((s) => s.id !== seasonId);
      this.state.matches = this.state.matches.filter((m) => m.seasonId !== seasonId);
      Object.keys(this.state.availability).forEach((k) => {
        const av = this.state.availability[k];
        if ((av && removedMatchSet.has(av.matchId)) || removedMatchIds.some((id) => k.startsWith(`${id}_`))) {
          delete this.state.availability[k];
          removedAvailKeys.push(k);
        }
      });

      let switchedActive = false;
      if (this.state.team.activeSeasonId === seasonId && this.state.seasons[0]) {
        this.state.team = { ...this.state.team, activeSeasonId: this.state.seasons[0].id };
        switchedActive = true;
      }

      this.persistLocal();
      this.notify();

      if (this.mode === "firebase") {
        try {
          if (switchedActive) {
            await this._fbWriteTeam();
          }
          for (const mid of removedMatchIds) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "matches", mid]);
            await this._fbDeleteDoc(["teams", this.fb.teamId, "match_contacts", mid]);
          }
          for (const key of removedAvailKeys) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "availability", key]);
          }
          await this._fbDeleteDoc(["teams", this.fb.teamId, "seasons", seasonId]);
        } catch (err) {
          this.state.seasons = prevSeasons;
          this.state.matches = prevMatches;
          this.state.availability = prevAvail;
          this.state.team = prevTeam;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async upsertPlayer(player) {
      const prevPlayers = this.state.players.slice();
      const idx = this.state.players.findIndex((p) => p.id === player.id);
      if (idx >= 0) {
        this.state.players[idx] = { ...this.state.players[idx], ...player };
      } else {
        this.state.players.push(player);
      }
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        try {
          await this._fbWritePlayer(this.state.players.find((p) => p.id === player.id));
        } catch (err) {
          this.state.players = prevPlayers;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async updatePlayerPreference(playerId, preferredCourt) {
      const validPref = ["Both", "Singles", "Doubles"].includes(preferredCourt) ? preferredCourt : "Both";
      const idx = this.state.players.findIndex((p) => p.id === playerId);
      if (idx < 0) return;
      const prevPlayer = { ...this.state.players[idx] };
      this.state.players[idx] = { ...prevPlayer, preferredCourt: validPref };
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase" && this.fb) {
        try {
          if (this._memberSyncPromise) {
            await this._memberSyncPromise;
          }
          const ref = this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "players", playerId);
          await this.fb.fsMod.updateDoc(ref, {
            preferredCourt: validPref,
            updatedAt: this.fb.serverTimestamp()
          });
        } catch (err) {
          const curIdx = this.state.players.findIndex((p) => p.id === playerId);
          if (curIdx >= 0) this.state.players[curIdx] = prevPlayer;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async deletePlayer(playerId) {
      const prevPlayers = this.state.players.slice();
      const prevMatches = JSON.parse(JSON.stringify(this.state.matches));
      const prevAvail = { ...this.state.availability };
      const modifiedMatches = [];
      const removedAvailKeys = [];

      this.state.players = this.state.players.filter((p) => p.id !== playerId);
      // Clean from lineups & availability locally AND in Firestore
      this.state.matches.forEach((m) => {
        if (!m.lineup) return;
        let changed = false;
        Object.keys(m.lineup).forEach((slot) => {
          if (Array.isArray(m.lineup[slot])) {
            m.lineup[slot] = m.lineup[slot].map((pid) => {
              if (pid === playerId) {
                changed = true;
                return "";
              }
              return pid;
            });
          }
        });
        if (changed) modifiedMatches.push(m);
      });
      Object.keys(this.state.availability).forEach((k) => {
        const av = this.state.availability[k];
        if (k.endsWith(`_${playerId}`) || (av && av.playerId === playerId)) {
          delete this.state.availability[k];
          removedAvailKeys.push(k);
        }
      });
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        try {
          for (const m of modifiedMatches) {
            await this._fbWriteMatch(m);
          }
          for (const key of removedAvailKeys) {
            await this._fbDeleteDoc(["teams", this.fb.teamId, "availability", key]);
          }
          await this._fbDeleteDoc(["teams", this.fb.teamId, "players", playerId]);
          await this._fbDeleteDoc(["teams", this.fb.teamId, "player_contacts", playerId]);
          await this._fbDeleteDoc(["teams", this.fb.teamId, "player_phones", playerId]).catch(() => {});
        } catch (err) {
          this.state.players = prevPlayers;
          this.state.matches = prevMatches;
          this.state.availability = prevAvail;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async replacePlayers(incomingPlayers) {
      const oldPlayerIds = this.state.players.map((p) => p.id);
      const oldIdSet = new Set(oldPlayerIds);
      const removedAvailKeys = [];
      const modifiedMatches = [];

      this.state.players = (incomingPlayers || []).map((inc) => {
        const copy = { ...inc };
        delete copy.ustaNumber;
        return copy;
      });

      // Clear removed players from all match lineups
      this.state.matches.forEach((m) => {
        if (!m.lineup) return;
        let changed = false;
        Object.keys(m.lineup).forEach((slot) => {
          if (Array.isArray(m.lineup[slot])) {
            const next = m.lineup[slot].map((pid) => {
              if (pid && oldIdSet.has(pid)) {
                changed = true;
                return "";
              }
              return pid;
            });
            m.lineup[slot] = next;
          }
        });
        if (changed) modifiedMatches.push(m);
      });

      // Clear availability entries for removed players
      Object.keys(this.state.availability).forEach((k) => {
        const av = this.state.availability[k];
        if (av && oldIdSet.has(av.playerId)) {
          delete this.state.availability[k];
          removedAvailKeys.push(k);
        }
      });

      this.persistLocal();
      this.notify();

      if (this.mode === "firebase") {
        for (const oldId of oldPlayerIds) {
          await this._fbDeleteDoc(["teams", this.fb.teamId, "players", oldId]);
          await this._fbDeleteDoc(["teams", this.fb.teamId, "player_contacts", oldId]);
          await this._fbDeleteDoc(["teams", this.fb.teamId, "player_phones", oldId]).catch(() => {});
        }
        for (const key of removedAvailKeys) {
          await this._fbDeleteDoc(["teams", this.fb.teamId, "availability", key]);
        }
        for (const m of modifiedMatches) {
          await this._fbWriteMatch(m);
        }
        for (const p of this.state.players) {
          await this._fbWritePlayer(p);
        }
      }
    }

    async mergePlayers(incomingPlayers) {
      const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
      const existingByName = new Map(this.state.players.map((p) => [norm(p.name), p]));
      const touched = [];
      let added = 0;
      let updated = 0;

      (incomingPlayers || []).forEach((inc) => {
        const key = norm(inc.name);
        if (!key) return;
        const incUstaDigits = String(inc.ustaNumber || "").replace(/\D/g, "");
        const ex = existingByName.get(key);
        if (ex) {
          const exPhoneDigits = String(ex.phone || "").replace(/\D/g, "");
          const exPhoneWasUstaId = Boolean(
            incUstaDigits && incUstaDigits.length >= 8 && exPhoneDigits === incUstaDigits
          );
          const preservedPhone = exPhoneWasUstaId ? "" : (ex.phone || "");
          const merged = {
            ...ex,
            name: inc.name || ex.name,
            ntrp: inc.ntrp || ex.ntrp || "4.0",
            ratingType: inc.ratingType || ex.ratingType || "C",
            isCaptain: Boolean(ex.isCaptain || inc.isCaptain),
            active: true,
            cityState: inc.cityState || ex.cityState || "",
            phone: inc.phone || preservedPhone,
            email: inc.email || ex.email || ""
          };
          delete merged.ustaNumber;
          const idx = this.state.players.findIndex((p) => p.id === ex.id);
          if (idx >= 0) this.state.players[idx] = merged;
          touched.push(merged);
          updated += 1;
        } else {
          const created = { ...inc, active: true };
          delete created.ustaNumber;
          this.state.players.push(created);
          existingByName.set(key, created);
          touched.push(created);
          added += 1;
        }
      });

      this.persistLocal();
      this.notify();

      if (this.mode === "firebase") {
        for (const p of touched) {
          await this._fbWritePlayer(p);
        }
      }
      return { added, updated, total: this.state.players.length };
    }

    async upsertMatch(match) {
      const prevMatches = this.state.matches.slice();
      const idx = this.state.matches.findIndex((m) => m.id === match.id);
      if (idx >= 0) {
        this.state.matches[idx] = { ...this.state.matches[idx], ...match };
      } else {
        this.state.matches.push(match);
      }
      this.state.matches.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        try {
          await this._fbWriteMatch(this.state.matches.find((m) => m.id === match.id));
        } catch (err) {
          this.state.matches = prevMatches;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async saveMatchScores(matchId, patch) {
      const idx = this.state.matches.findIndex((m) => m.id === matchId);
      if (idx < 0) return;
      const prevMatch = this.state.matches[idx];
      const validStatus = ["scheduled", "completed", "rained_out"].includes(patch.status)
        ? patch.status
        : prevMatch.status || "scheduled";
      const cleanTeamScore = String(patch.teamScore || "").slice(0, 30);
      const cleanCourtScores = patch.courtScores && typeof patch.courtScores === "object" ? patch.courtScores : {};

      this.state.matches[idx] = {
        ...prevMatch,
        courtScores: cleanCourtScores,
        teamScore: cleanTeamScore,
        status: validStatus
      };
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase" && this.fb) {
        try {
          const ref = this.fb.fsMod.doc(this.fb.db, "teams", this.fb.teamId, "matches", matchId);
          await this.fb.fsMod.updateDoc(ref, {
            courtScores: cleanCourtScores,
            teamScore: cleanTeamScore,
            status: validStatus,
            updatedAt: this.fb.serverTimestamp()
          });
        } catch (err) {
          const curIdx = this.state.matches.findIndex((m) => m.id === matchId);
          if (curIdx >= 0) this.state.matches[curIdx] = prevMatch;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async deleteMatch(matchId) {
      this.state.matches = this.state.matches.filter((m) => m.id !== matchId);
      Object.keys(this.state.availability).forEach((k) => {
        if (k.startsWith(`${matchId}_`)) delete this.state.availability[k];
      });
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        await this._fbDeleteDoc(["teams", this.fb.teamId, "matches", matchId]);
        await this._fbDeleteDoc(["teams", this.fb.teamId, "match_contacts", matchId]);
      }
    }

    async replaceSeasonMatches(seasonId, incomingMatches) {
      const oldMatches = this.state.matches.filter((m) => m.seasonId === seasonId);
      const oldMatchIds = oldMatches.map((m) => m.id);
      const oldIdSet = new Set(oldMatchIds);
      const removedAvailKeys = [];

      const normalizedIncoming = (incomingMatches || []).map((m) => ({
        ...m,
        seasonId
      }));

      this.state.matches = this.state.matches
        .filter((m) => m.seasonId !== seasonId)
        .concat(normalizedIncoming)
        .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));

      Object.keys(this.state.availability).forEach((k) => {
        const av = this.state.availability[k];
        if ((av && oldIdSet.has(av.matchId)) || oldMatchIds.some((id) => k.startsWith(`${id}_`))) {
          delete this.state.availability[k];
          removedAvailKeys.push(k);
        }
      });

      this.persistLocal();
      this.notify();

      if (this.mode === "firebase") {
        for (const oldId of oldMatchIds) {
          await this._fbDeleteDoc(["teams", this.fb.teamId, "matches", oldId]);
          await this._fbDeleteDoc(["teams", this.fb.teamId, "match_contacts", oldId]);
        }
        for (const key of removedAvailKeys) {
          await this._fbDeleteDoc(["teams", this.fb.teamId, "availability", key]);
        }
        for (const m of normalizedIncoming) {
          await this._fbWriteMatch(m);
        }
      }
    }

    async mergeSeasonMatches(seasonId, incomingMatches) {
      const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
      const seasonExisting = this.state.matches.filter((m) => m.seasonId === seasonId);
      const matchedIds = new Set();
      const touched = [];
      let added = 0;
      let updated = 0;

      const findExisting = (inc) => {
        if (inc.matchNumber) {
          const byNum = seasonExisting.find((m) => !matchedIds.has(m.id) && m.matchNumber && m.matchNumber === inc.matchNumber);
          if (byNum) return byNum;
        }
        if (inc.date && inc.opponent) {
          const byDateOpp = seasonExisting.find(
            (m) => !matchedIds.has(m.id) && m.date === inc.date && norm(m.opponent) === norm(inc.opponent)
          );
          if (byDateOpp) return byDateOpp;
        }
        if (inc.opponent) {
          const candidates = seasonExisting.filter(
            (m) => !matchedIds.has(m.id) && norm(m.opponent) === norm(inc.opponent) && m.homeAway === inc.homeAway
          );
          if (candidates.length === 1) return candidates[0];
        }
        return null;
      };

      (incomingMatches || []).forEach((inc) => {
        const ex = findExisting(inc);
        if (ex) {
          matchedIds.add(ex.id);
          const merged = {
            ...ex,
            seasonId,
            matchNumber: inc.matchNumber || ex.matchNumber || "",
            date: inc.date || ex.date || "",
            time: inc.time || ex.time || "13:00",
            opponent: inc.opponent || ex.opponent,
            homeAway: inc.homeAway || ex.homeAway || "Home",
            location: inc.location || ex.location || "",
            address: ex.address || inc.address || "",
            opposingCaptainName: inc.opposingCaptainName || ex.opposingCaptainName || "",
            opposingCaptainPhone: inc.opposingCaptainPhone || ex.opposingCaptainPhone || "",
            scoutingNotes: ex.scoutingNotes || inc.scoutingNotes || "",
            teamScore: ex.teamScore || inc.teamScore || "",
            status: ex.status === "completed" ? "completed" : (inc.status || ex.status || "scheduled")
          };
          const idx = this.state.matches.findIndex((m) => m.id === ex.id);
          if (idx >= 0) this.state.matches[idx] = merged;
          touched.push(merged);
          updated += 1;
        } else {
          const created = { ...inc, seasonId };
          this.state.matches.push(created);
          touched.push(created);
          added += 1;
        }
      });

      this.state.matches.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase") {
        for (const m of touched) {
          await this._fbWriteMatch(m);
        }
      }
      return { added, updated, total: this.state.matches.filter((m) => m.seasonId === seasonId).length };
    }

    async setAvailability(matchId, playerId, status, note, extra) {
      const key = `${matchId}_${playerId}`;
      const hadExisting = Object.prototype.hasOwnProperty.call(this.state.availability, key);
      const prevEntry = hadExisting ? { ...this.state.availability[key] } : null;
      const existing = prevEntry || {};
      const nextConfirmed =
        extra && typeof extra.confirmed === "boolean"
          ? extra.confirmed
          : status === "unavailable"
          ? false
          : Boolean(existing.confirmed);

      const entry = {
        matchId,
        playerId,
        status,
        note: typeof note === "string" ? note : (existing.note || ""),
        confirmed: nextConfirmed,
        updatedAt: new Date().toISOString()
      };
      this.state.availability[key] = entry;
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase" && this.fb) {
        try {
          if (this._memberSyncPromise) {
            await this._memberSyncPromise;
          }
          await this._fbSetDoc(["teams", this.fb.teamId, "availability", key], {
            matchId,
            playerId,
            status,
            note: entry.note.slice(0, 200),
            confirmed: Boolean(entry.confirmed),
            updatedByUid: this.fb.auth.currentUser ? this.fb.auth.currentUser.uid : "",
            updatedAt: this.fb.serverTimestamp()
          });
        } catch (err) {
          if (hadExisting) {
            this.state.availability[key] = prevEntry;
          } else {
            delete this.state.availability[key];
          }
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    // ---- Firebase Spark Modular SDK Integration (with IndexedDB persistentLocalCache) ----

    async _ensureFirebaseRuntime(config) {
      if (this._fbRuntime && this._fbRuntime.projectId === config.projectId) {
        const { auth, authMod } = this._fbRuntime;
        if (typeof auth.authStateReady === "function") await auth.authStateReady();
        if (!auth.currentUser) await authMod.signInAnonymously(auth);
        return this._fbRuntime;
      }

      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-firestore.js`)
      ]);

      const app = appMod.getApps().length ? appMod.getApps()[0] : appMod.initializeApp(config);
      const auth = authMod.getAuth(app);

      // On iOS/Safari/WebKit, avoid persistentLocalCache IndexedDB lock & false-negative bugs and fetch streams issues.
      const ua = (global.navigator && global.navigator.userAgent) || "";
      const isAppleWebKit = /iPhone|iPad|iPod/i.test(ua) || (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Android/i.test(ua));
      let db;
      try {
        if (isAppleWebKit && typeof fsMod.initializeFirestore === "function") {
          const fsOpts = {
            experimentalAutoDetectLongPolling: true,
            useFetchStreams: false
          };
          if (typeof fsMod.memoryLocalCache === "function") {
            fsOpts.localCache = fsMod.memoryLocalCache();
          }
          db = fsMod.initializeFirestore(app, fsOpts);
        } else if (typeof fsMod.initializeFirestore === "function" && typeof fsMod.persistentLocalCache === "function") {
          const cacheCfg =
            typeof fsMod.persistentMultipleTabManager === "function"
              ? fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() })
              : fsMod.persistentLocalCache();
          db = fsMod.initializeFirestore(app, {
            localCache: cacheCfg,
            experimentalAutoDetectLongPolling: true
          });
        } else if (typeof fsMod.initializeFirestore === "function") {
          db = fsMod.initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
        } else {
          db = fsMod.getFirestore(app);
        }
      } catch (cacheErr) {
        console.warn("Using default Firestore cache:", cacheErr && cacheErr.message ? cacheErr.message : cacheErr);
        try {
          db = typeof fsMod.initializeFirestore === "function"
            ? fsMod.initializeFirestore(app, { experimentalAutoDetectLongPolling: true, useFetchStreams: false })
            : fsMod.getFirestore(app);
        } catch (_) {
          db = fsMod.getFirestore(app);
        }
      }

      if (typeof auth.authStateReady === "function") {
        await auth.authStateReady();
      }
      if (!auth.currentUser) {
        await authMod.signInAnonymously(auth);
      }
      if (auth.currentUser && typeof auth.currentUser.getIdToken === "function") {
        await auth.currentUser.getIdToken().catch(() => {});
      }

      this._fbRuntime = { projectId: config.projectId, app, auth, db, appMod, authMod, fsMod, base };
      return this._fbRuntime;
    }

    async createNewTeam({ teamName, homeFacility, seasonName, seasonType, singlesCount, doublesCount, flight, tennisLinkUrl, captainPin }) {
      const fbCfg = this.getSavedFirebaseConfig();
      if (!fbCfg || !this.canUseCloud()) {
        throw new Error("Cloud hosting is not configured in this environment.");
      }
      const cleanName = String(teamName || "").trim().slice(0, 80);
      if (!cleanName) throw new Error("Please enter your team name.");
      const cleanPin = String(captainPin || "").trim();
      if (cleanPin.length < 4) throw new Error("Captain PIN must be at least 4 characters.");

      const rt = await this._ensureFirebaseRuntime(fbCfg);
      const { db, fsMod, auth } = rt;
      const curUid = auth.currentUser.uid;
      const M = global.CourtSideModels;

      // Pick a unique, unguessable team slug
      let teamId = "";
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = M.generateTeamSlug(cleanName);
        const snap = await fsMod.getDoc(fsMod.doc(db, "teams", candidate));
        if (!snap.exists()) {
          teamId = candidate;
          break;
        }
      }
      if (!teamId) throw new Error("Could not allocate a unique team link — please try again.");

      const pinHash = await M.hashPin(cleanPin);
      const seasonId = M.uid("season");
      const cleanUrl = String(tennisLinkUrl || "").trim();
      const validUrl = /^https?:\/\//i.test(cleanUrl) ? cleanUrl.slice(0, 300) : "";

      const seasonObj = {
        id: seasonId,
        name: String(seasonName || "Spring 2027").trim().slice(0, 80),
        seasonType: ["winter", "spring", "summer", "fall", "custom"].includes(seasonType) ? seasonType : "spring",
        singlesCount: this._cleanCourtCount(singlesCount, 2),
        doublesCount: this._cleanCourtCount(doublesCount, 3),
        teamNumber: "",
        flight: String(flight || "").trim().slice(0, 100),
        tennisLinkUrl: validUrl
      };

      const teamRef = fsMod.doc(db, "teams", teamId);
      await fsMod.setDoc(teamRef, {
        name: cleanName,
        homeFacility: String(homeFacility || "").trim().slice(0, 120),
        activeSeasonId: seasonId,
        tennisLinkUrl: validUrl,
        teamNotice: "",
        captainContactPhone: "",
        ownerUid: curUid,
        captainUids: [curUid],
        defaultPinHint: "",
        pinSynced: true,
        updatedAt: fsMod.serverTimestamp()
      });

      await Promise.all([
        fsMod.setDoc(fsMod.doc(db, "teams", teamId, "captain_pins", pinHash), {
          active: true,
          updatedAt: fsMod.serverTimestamp()
        }),
        fsMod.setDoc(fsMod.doc(db, "teams", teamId, "captain_devices", curUid), {
          uid: curUid,
          pinHash,
          grantedAt: fsMod.serverTimestamp()
        }),
        fsMod.setDoc(fsMod.doc(db, "teams", teamId, "members", curUid), {
          uid: curUid,
          playerId: "",
          joinedAt: fsMod.serverTimestamp()
        }),
        fsMod.setDoc(fsMod.doc(db, "teams", teamId, "seasons", seasonId), {
          name: seasonObj.name,
          seasonType: seasonObj.seasonType,
          singlesCount: seasonObj.singlesCount,
          doublesCount: seasonObj.doublesCount,
          teamNumber: seasonObj.teamNumber,
          flight: seasonObj.flight,
          tennisLinkUrl: seasonObj.tennisLinkUrl,
          createdAt: fsMod.serverTimestamp()
        })
      ]);

      // Pre-save captain session for this new team before connecting
      this.activeTeamId = teamId;
      this.saveSession({ currentPlayerId: "", isCaptainUnlocked: true, teamCode: teamId });
      this.rememberTeam(teamId, cleanName);

      // Connect live listeners to the brand-new team
      await this.openTeamById(teamId, { updateUrl: true });
      this.logAnalyticsEvent("team_created", { season_type: seasonObj.seasonType });
      return { teamId };
    }

    async connectFirebase(config, teamId, options) {
      const opts = options || {};
      const rt = await this._ensureFirebaseRuntime(config);
      const { app, auth, db, fsMod, base } = rt;

      const cleanTeamId = this.cleanTeamId(teamId) || "my-usta-team";
      this.disconnectFirebase();

      this.fb = {
        app,
        auth,
        db,
        fsMod,
        analytics: null,
        logEventFn: null,
        teamId: cleanTeamId,
        serverTimestamp: fsMod.serverTimestamp,
        unsubs: []
      };

      // Initialize Firebase Analytics non-blockingly when measurementId is configured
      this.initAnalytics();
      if (this._globalAnalytics && this._globalLogEventFn) {
        this.fb.analytics = this._globalAnalytics;
        this.fb.logEventFn = this._globalLogEventFn;
      }

      const teamRef = fsMod.doc(db, "teams", cleanTeamId);
      let teamSnap;
      this.notFoundDiag = "";
      try {
        teamSnap = typeof fsMod.getDocFromServer === "function"
          ? await fsMod.getDocFromServer(teamRef)
          : await fsMod.getDoc(teamRef);
      } catch (firstErr) {
        console.warn("Initial team lookup failed, retrying with fresh auth token:", firstErr && firstErr.message ? firstErr.message : firstErr);
        if (auth.currentUser && typeof auth.currentUser.getIdToken === "function") {
          await auth.currentUser.getIdToken(true).catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 800));
        teamSnap = await fsMod.getDoc(teamRef);
      }

      // Guard against WebKit/SDK false-negative exists() === false by double-checking via Firestore REST API
      let activeDb = db;
      let activeTeamRef = teamRef;
      if (!teamSnap.exists() && !opts.allowCreate && typeof global.fetch === "function") {
        let restStatus = "skip";
        try {
          const idToken = auth.currentUser && typeof auth.currentUser.getIdToken === "function"
            ? await auth.currentUser.getIdToken(true)
            : "";
          if (idToken) {
            const restUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/databases/(default)/documents/teams/${encodeURIComponent(cleanTeamId)}`;
            const restRes = await global.fetch(restUrl, {
              headers: { Authorization: `Bearer ${idToken}` }
            });
            restStatus = String(restRes.status);
            if (restRes.status === 200) {
              // Document DOES exist on server! Re-initialize clean memory+long-polling Firestore fallback.
              const fbAppName = "courtside-lp-fallback";
              const existingApps = typeof rt.appMod?.getApps === "function" ? rt.appMod.getApps() : [];
              let lpApp = existingApps.find((a) => a.name === fbAppName);
              if (!lpApp && rt.appMod && typeof rt.appMod.initializeApp === "function") {
                lpApp = rt.appMod.initializeApp(config, fbAppName);
              }
              if (lpApp) {
                const lpAuth = rt.authMod.getAuth(lpApp);
                if (!lpAuth.currentUser) await rt.authMod.signInAnonymously(lpAuth);
                const lpOpts = { experimentalForceLongPolling: true, useFetchStreams: false };
                if (typeof fsMod.memoryLocalCache === "function") lpOpts.localCache = fsMod.memoryLocalCache();
                try {
                  activeDb = fsMod.initializeFirestore(lpApp, lpOpts);
                } catch (_) {
                  activeDb = fsMod.getFirestore(lpApp);
                }
                this.fb.db = activeDb;
                this.fb.auth = lpAuth;
                activeTeamRef = fsMod.doc(activeDb, "teams", cleanTeamId);
                teamSnap = await fsMod.getDoc(activeTeamRef);
              }
              if (!teamSnap.exists()) {
                throw new Error(`Team "${cleanTeamId}" exists on server (HTTP 200), but Firestore real-time channel returned empty. Please open in Safari/Chrome or switch off VPN.`);
              }
            } else if (restRes.status !== 404) {
              throw new Error(`Cloud verification failed (HTTP ${restRes.status}) for "${cleanTeamId}".`);
            }
          }
        } catch (restErr) {
          if (restStatus !== "404") throw restErr;
        }
        this.notFoundDiag = `v35 • id="${cleanTeamId}" (len=${cleanTeamId.length}) • check=${restStatus}`;
      }

      const curUid = this.fb.auth.currentUser.uid;

      if (!teamSnap.exists()) {
        if (!opts.allowCreate) {
          this.disconnectFirebase();
          return false;
        }
        // Explicit bootstrap when connecting a brand-new self-hosted team
        if (!this.state || !this.state.seasons || !this.state.seasons.length) {
          this.state = global.CourtSideModels.createDemoData();
          this.state.team.id = cleanTeamId;
          this.state.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
        }
        await this._fbPushEntireLocalStateToCloud();
      } else {
        const cloudTeam = teamSnap.data();
        this.state.team = {
          ...this.state.team,
          defaultPinHint: "",
          ...cloudTeam,
          id: cleanTeamId
        };
        this.rememberTeam(cleanTeamId, this.state.team.name || cleanTeamId);
        // One-time migration: if owner/captain already customized PIN locally before PIN sync existed, push it to cloud
        const isExistingCap =
          cloudTeam.ownerUid === curUid ||
          (Array.isArray(cloudTeam.captainUids) && cloudTeam.captainUids.includes(curUid));
        if (isExistingCap && !cloudTeam.pinSynced && this.state.team.captainPinHash) {
          try {
            await this._fbSetDoc(["teams", cleanTeamId, "captain_pins", this.state.team.captainPinHash], {
              active: true,
              updatedAt: fsMod.serverTimestamp()
            });
            this.state.team.pinSynced = true;
            this.state.team.defaultPinHint = "";
            await this._fbWriteTeam();
          } catch (err) {
            console.warn("Could not migrate Captain PIN to cloud:", err);
          }
        }
      }

      // Live listener on team document so PIN hint, team name, and active season sync across devices
      const teamUnsub = fsMod.onSnapshot(activeTeamRef, (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        this.state.team = { ...this.state.team, defaultPinHint: "", ...data, id: cleanTeamId };
        if (data.teammateMessagingEnabled !== true) {
          this._fbDetachTeammatePhoneListener();
        }
        this.rememberTeam(cleanTeamId, this.state.team.name || cleanTeamId);
        this.persistLocal();
        this.notify();
      }, (err) => {
        console.warn("Firestore listener (team):", err.message);
      });
      this.fb.unsubs.push(teamUnsub);

      // Register member doc so Firestore rules recognize team membership
      const memberRef = fsMod.doc(activeDb, "teams", cleanTeamId, "members", curUid);
      const session = this.getSession(cleanTeamId);
      await fsMod.setDoc(memberRef, {
        uid: curUid,
        playerId: session.currentPlayerId || "",
        joinedAt: fsMod.serverTimestamp()
      }, { merge: true });

      // Ensure co-captain / second-device captain_devices registration stays active if unlocked
      const isDirectCapUid = Boolean(
        this.state.team &&
        (this.state.team.ownerUid === curUid ||
          (Array.isArray(this.state.team.captainUids) && this.state.team.captainUids.includes(curUid)))
      );
      if (session.isCaptainUnlocked && !isDirectCapUid) {
        const savedPinHash = (this.state.team && this.state.team.captainPinHash) || "";
        if (savedPinHash) {
          try {
            const pinRef = fsMod.doc(activeDb, "teams", cleanTeamId, "captain_pins", savedPinHash);
            const pinSnap = await fsMod.getDoc(pinRef);
            if (pinSnap.exists() && pinSnap.data().active === true) {
              await fsMod.setDoc(
                fsMod.doc(activeDb, "teams", cleanTeamId, "captain_devices", curUid),
                { uid: curUid, pinHash: savedPinHash, grantedAt: fsMod.serverTimestamp() }
              );
            } else if (this.state.team && this.state.team.pinSynced) {
              session.isCaptainUnlocked = false;
              this.saveSession(session);
            }
          } catch (capSyncErr) {
            console.warn("Could not refresh co-captain device grant:", capSyncErr);
          }
        }
      }

      // Ensure verified teammate device stays synced with member_devices when teammate messaging is enabled
      let shouldAttachTeammatePhones = false;
      if (this.state.team && this.state.team.teammateMessagingEnabled === true && session.isTeammateMessagingUnlocked && !session.isCaptainUnlocked) {
        const savedMemberHash = session.memberPinHash || "";
        if (savedMemberHash) {
          try {
            const mPinRef = fsMod.doc(activeDb, "teams", cleanTeamId, "member_pins", savedMemberHash);
            const mPinSnap = await fsMod.getDoc(mPinRef);
            if (mPinSnap.exists() && mPinSnap.data().active === true) {
              await fsMod.setDoc(
                fsMod.doc(activeDb, "teams", cleanTeamId, "member_devices", curUid),
                { uid: curUid, pinHash: savedMemberHash, grantedAt: fsMod.serverTimestamp() }
              );
              shouldAttachTeammatePhones = true;
            } else {
              session.isTeammateMessagingUnlocked = false;
              session.memberPinHash = "";
              this.saveSession(session);
            }
          } catch (memSyncErr) {
            console.warn("Could not refresh teammate messaging grant:", memSyncErr);
          }
        }
      } else if (session.isTeammateMessagingUnlocked && (!this.state.team || this.state.team.teammateMessagingEnabled !== true)) {
        session.isTeammateMessagingUnlocked = false;
        session.memberPinHash = "";
        this.saveSession(session);
      }
      const initialPromises = [];
      const attach = (colName, handler) => {
        let settled = false;
        let resolveInit;
        const initPromise = new Promise((res) => { resolveInit = res; });
        initialPromises.push(initPromise);
        const done = () => {
          if (!settled) {
            settled = true;
            resolveInit();
          }
        };

        const q = fsMod.collection(activeDb, "teams", cleanTeamId, colName);
        const unsub = fsMod.onSnapshot(q, (snap) => {
          handler(snap);
          done();
        }, (err) => {
          console.warn(`Firestore listener (${colName}):`, err.message);
          done();
        });
        this.fb.unsubs.push(unsub);
      };
      this.fb.attach = attach;
      this.fb.captainContactUnsubs = [];

      attach("seasons", (snap) => {
        const items = [];
        snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
        if (items.length) {
          this.state.seasons = items;
          this.persistLocal();
          this.notify();
        }
      });

      attach("players", (snap) => {
        const contactById = new Map(this.state.players.map((p) => [p.id, { phone: p.phone, email: p.email, notes: p.notes }]));
        const items = [];
        snap.forEach((d) => {
          const prev = contactById.get(d.id) || {};
          items.push({ id: d.id, phone: prev.phone || "", email: prev.email || "", notes: prev.notes || "", ...d.data() });
        });
        this.state.players = items;
        this.persistLocal();
        this.notify();
      });

      attach("matches", (snap) => {
        const contactById = new Map(
          this.state.matches.map((m) => [
            m.id,
            { opposingCaptainPhone: m.opposingCaptainPhone, scoutingNotes: m.scoutingNotes }
          ])
        );
        const items = [];
        snap.forEach((d) => {
          const prev = contactById.get(d.id) || {};
          items.push({
            id: d.id,
            opposingCaptainPhone: prev.opposingCaptainPhone || "",
            scoutingNotes: prev.scoutingNotes || "",
            ...d.data()
          });
        });
        items.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
        this.state.matches = items;
        this.persistLocal();
        this.notify();
      });

      let availInitialLoaded = false;
      attach("availability", (snap) => {
        const next = {};
        snap.forEach((d) => {
          next[d.id] = { ...d.data() };
        });
        const prev = this.state.availability || {};
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        let changed = !availInitialLoaded || prevKeys.length !== nextKeys.length;
        if (!changed) {
          for (let i = 0; i < nextKeys.length; i++) {
            const k = nextKeys[i];
            const a = prev[k];
            const b = next[k];
            if (
              !a ||
              !b ||
              (a.status || "pending") !== (b.status || "pending") ||
              String(a.note || "") !== String(b.note || "") ||
              Boolean(a.confirmed) !== Boolean(b.confirmed) ||
              String(a.matchId || "") !== String(b.matchId || "") ||
              String(a.playerId || "") !== String(b.playerId || "")
            ) {
              changed = true;
              break;
            }
          }
        }
        availInitialLoaded = true;
        this.state.availability = next;
        this.persistLocal();
        if (changed) {
          this.notify();
        }
      });

      this._fbAttachCaptainContactListeners();
      if (shouldAttachTeammatePhones) {
        initialPromises.push(this._fbAttachTeammatePhoneListener({ waitForInitial: true }));
      }

      // Wait for initial collection snapshots (capped at 6s so slow networks never hang)
      await Promise.race([
        Promise.all(initialPromises),
        new Promise((res) => setTimeout(res, 6000))
      ]);

      this.mode = "firebase";
      this.firebaseError = null;
      this.persistLocal();
      this.notify();
      return true;
    }

    _fbDetachTeammatePhoneListener() {
      if (this.fb && typeof this.fb.teammatePhoneUnsub === "function") {
        try { this.fb.teammatePhoneUnsub(); } catch (_) {}
        this.fb.teammatePhoneUnsub = null;
      }
    }

    _fbAttachTeammatePhoneListener(options) {
      const opts = options || {};
      if (!this.fb) return Promise.resolve();
      this._fbDetachTeammatePhoneListener();
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const q = this.fb.fsMod.collection(this.fb.db, "teams", this.fb.teamId, "player_phones");
        const unsub = this.fb.fsMod.onSnapshot(
          q,
          (snap) => {
            const phones = new Map();
            snap.forEach((d) => {
              const data = d.data();
              phones.set(d.id, String((data && data.phone) || ""));
            });
            this.state.players = this.state.players.map((p) => {
              if (!phones.has(p.id)) return p;
              return { ...p, phone: phones.get(p.id) || "" };
            });
            this.persistLocal();
            this.notify();
            done();
          },
          (err) => {
            console.warn("Firestore listener (player_phones):", err.message);
            done();
          }
        );
        this.fb.teammatePhoneUnsub = unsub;
        this.fb.unsubs.push(unsub);
        if (opts.waitForInitial) {
          setTimeout(done, 4000);
        } else {
          done();
        }
      });
    }

    _fbAttachCaptainContactListeners() {
      if (!this.fb) return;
      if (Array.isArray(this.fb.captainContactUnsubs)) {
        this.fb.captainContactUnsubs.forEach((u) => { try { u(); } catch (_) {} });
      }
      this.fb.captainContactUnsubs = [];
      const attachCap = (colName, handler) => {
        const q = this.fb.fsMod.collection(this.fb.db, "teams", this.fb.teamId, colName);
        const unsub = this.fb.fsMod.onSnapshot(q, handler, (err) => {
          console.warn(`Firestore listener (${colName}):`, err.message);
        });
        this.fb.captainContactUnsubs.push(unsub);
        this.fb.unsubs.push(unsub);
      };
      attachCap("player_contacts", (snap) => {
        const contacts = new Map();
        snap.forEach((d) => contacts.set(d.id, d.data()));
        this.state.players = this.state.players.map((p) => {
          const c = contacts.get(p.id);
          return c ? { ...p, phone: c.phone || "", email: c.email || "", notes: c.notes || "" } : p;
        });
        this.persistLocal();
        this.notify();
      });
      attachCap("match_contacts", (snap) => {
        const contacts = new Map();
        snap.forEach((d) => contacts.set(d.id, d.data()));
        this.state.matches = this.state.matches.map((m) => {
          const c = contacts.get(m.id);
          return c
            ? {
                ...m,
                opposingCaptainPhone: c.opposingCaptainPhone || "",
                scoutingNotes: c.scoutingNotes || ""
              }
            : m;
        });
        this.persistLocal();
        this.notify();
      });
      attachCap("message_templates", (snap) => {
        const items = [];
        snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
        items.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
        this.state.messageTemplates = items;
        this.persistLocal();
        this.notify();
      });
    }

    async upsertMessageTemplate(tpl) {
      if (!this.state) return;
      if (!Array.isArray(this.state.messageTemplates)) this.state.messageTemplates = [];
      const clean = {
        id: tpl.id || global.CourtSideModels.uid("tpl"),
        title: String(tpl.title || "").trim().slice(0, 60),
        audience: ["team", "players", "opposing", "all"].includes(tpl.audience) ? tpl.audience : "all",
        body: String(tpl.body || "").trim().slice(0, 1500),
        updatedAt: new Date().toISOString()
      };
      if (!clean.title || !clean.body) {
        throw new Error("Template needs both a title and message text.");
      }
      const prev = this.state.messageTemplates.slice();
      const idx = this.state.messageTemplates.findIndex((t) => t.id === clean.id);
      if (idx >= 0) this.state.messageTemplates[idx] = clean;
      else this.state.messageTemplates.push(clean);
      this.state.messageTemplates.sort((a, b) => a.title.localeCompare(b.title));
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase" && this.fb) {
        try {
          await this._fbWriteMessageTemplate(clean);
        } catch (err) {
          this.state.messageTemplates = prev;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
      return clean;
    }

    async deleteMessageTemplate(tplId) {
      if (!this.state || !Array.isArray(this.state.messageTemplates)) return;
      const prev = this.state.messageTemplates.slice();
      this.state.messageTemplates = this.state.messageTemplates.filter((t) => t.id !== tplId);
      this.persistLocal();
      this.notify();

      if (this.mode === "firebase" && this.fb) {
        try {
          await this._fbDeleteDoc(["teams", this.fb.teamId, "message_templates", tplId]);
        } catch (err) {
          this.state.messageTemplates = prev;
          this.persistLocal();
          this.notify();
          throw err;
        }
      }
    }

    async _fbWriteMessageTemplate(t) {
      if (!t) return;
      await this._fbSetDoc(["teams", this.fb.teamId, "message_templates", t.id], {
        title: String(t.title || "").slice(0, 60),
        audience: ["team", "players", "opposing", "all"].includes(t.audience) ? t.audience : "all",
        body: String(t.body || "").slice(0, 1500),
        updatedAt: this.fb.serverTimestamp()
      });
    }

    logAnalyticsEvent(eventName, params) {
      try {
        const an = (this.fb && this.fb.analytics) || this._globalAnalytics;
        const fn = (this.fb && this.fb.logEventFn) || this._globalLogEventFn;
        if (an && typeof fn === "function") {
          fn(an, eventName, params || {});
        } else if (this.canUseCloud() && this._analyticsQueue.length < 25) {
          this._analyticsQueue.push({ eventName, params: params || {} });
          this.initAnalytics();
        }
      } catch (_) {}
    }

    disconnectFirebase() {
      if (this.fb && Array.isArray(this.fb.unsubs)) {
        this.fb.unsubs.forEach((u) => { try { u(); } catch (_) {} });
      }
      this.fb = null;
      this.mode = "local";
      this.notify();
    }

    async _fbSetDoc(pathSegments, data) {
      if (!this.fb) return;
      const ref = this.fb.fsMod.doc(this.fb.db, ...pathSegments);
      await this.fb.fsMod.setDoc(ref, data, { merge: true });
    }

    async _fbDeleteDoc(pathSegments) {
      if (!this.fb) return;
      const ref = this.fb.fsMod.doc(this.fb.db, ...pathSegments);
      await this.fb.fsMod.deleteDoc(ref);
    }

    async _fbWriteTeam() {
      const uid = this.fb.auth.currentUser ? this.fb.auth.currentUser.uid : "";
      await this._fbSetDoc(["teams", this.fb.teamId], {
        name: String(this.state.team.name || "USTA Team").slice(0, 80),
        homeFacility: String(this.state.team.homeFacility || "").slice(0, 120),
        activeSeasonId: String(this.state.team.activeSeasonId || "").slice(0, 64),
        tennisLinkUrl: String(this.state.team.tennisLinkUrl || "").slice(0, 300),
        teamNotice: String(this.state.team.teamNotice || "").trim().slice(0, 280),
        captainContactPhone: String(this.state.team.captainContactPhone || "").trim().slice(0, 30),
        ownerUid: this.state.team.ownerUid || uid,
        captainUids: Array.isArray(this.state.team.captainUids) && this.state.team.captainUids.length
          ? this.state.team.captainUids
          : [uid],
        defaultPinHint: String(this.state.team.defaultPinHint || "").slice(0, 12),
        pinSynced: Boolean(this.state.team.pinSynced),
        teammateMessagingEnabled: Boolean(this.state.team.teammateMessagingEnabled),
        updatedAt: this.fb.serverTimestamp()
      });
    }

    async _fbWritePlayer(p) {
      if (!p) return;
      await this._fbSetDoc(["teams", this.fb.teamId, "players", p.id], {
        name: String(p.name || "").slice(0, 80),
        ntrp: String(p.ntrp || "4.0").slice(0, 10),
        ratingType: String(p.ratingType || "C").slice(0, 4),
        preferredCourt: String(p.preferredCourt || "Both").slice(0, 20),
        isCaptain: Boolean(p.isCaptain),
        active: p.active !== false,
        cityState: String(p.cityState || "").slice(0, 80),
        updatedAt: this.fb.serverTimestamp()
      });
      await this._fbSetDoc(["teams", this.fb.teamId, "player_contacts", p.id], {
        phone: String(p.phone || "").slice(0, 30),
        email: String(p.email || "").slice(0, 100),
        notes: String(p.notes || "").slice(0, 300),
        updatedAt: this.fb.serverTimestamp()
      });
      await this._fbSetDoc(["teams", this.fb.teamId, "player_phones", p.id], {
        phone: String(p.phone || "").slice(0, 30),
        updatedAt: this.fb.serverTimestamp()
      });
    }

    async _fbWriteMatch(m) {
      if (!m) return;
      await this._fbSetDoc(["teams", this.fb.teamId, "matches", m.id], {
        seasonId: String(m.seasonId || "").slice(0, 64),
        matchNumber: String(m.matchNumber || "").slice(0, 30),
        date: String(m.date || "").slice(0, 20),
        time: String(m.time || "").slice(0, 20),
        opponent: String(m.opponent || "").slice(0, 100),
        homeAway: m.homeAway === "Away" ? "Away" : "Home",
        location: String(m.location || "").slice(0, 120),
        address: String(m.address || "").slice(0, 160),
        opposingCaptainName: String(m.opposingCaptainName || "").slice(0, 80),
        status: ["scheduled", "completed", "rained_out"].includes(m.status) ? m.status : "scheduled",
        teamScore: String(m.teamScore || "").slice(0, 30),
        notes: String(m.notes || "").slice(0, 500),
        ballsAssignedTo: String(m.ballsAssignedTo || "").slice(0, 80),
        lineupPublished:
          m.status === "completed"
            ? true
            : Boolean(global.CourtSideModels.hasAnyLineupAssignment(m) && m.lineupPublished === true),
        captainChecklist: global.CourtSideModels.normalizeCaptainChecklist(m.captainChecklist),
        formatOverride: m.formatOverride || null,
        lineup: m.lineup || {},
        courtScores: m.courtScores || {},
        updatedAt: this.fb.serverTimestamp()
      });
      await this._fbSetDoc(["teams", this.fb.teamId, "match_contacts", m.id], {
        opposingCaptainPhone: String(m.opposingCaptainPhone || "").slice(0, 30),
        scoutingNotes: String(m.scoutingNotes || "").slice(0, 600),
        updatedAt: this.fb.serverTimestamp()
      });
    }

    async _fbPushEntireLocalStateToCloud() {
      if (this.state.team.captainPinHash) {
        this.state.team.pinSynced = true;
      }
      await this._fbWriteTeam();
      if (this.state.team.captainPinHash) {
        await this._fbSetDoc(["teams", this.fb.teamId, "captain_pins", this.state.team.captainPinHash], {
          active: true,
          updatedAt: this.fb.serverTimestamp()
        });
      }
      for (const s of this.state.seasons) {
        await this._fbSetDoc(["teams", this.fb.teamId, "seasons", s.id], {
          name: s.name,
          seasonType: s.seasonType || "spring",
          singlesCount: this._cleanCourtCount(s.singlesCount, 2),
          doublesCount: this._cleanCourtCount(s.doublesCount, 3),
          teamNumber: s.teamNumber || "",
          flight: s.flight || "",
          tennisLinkUrl: s.tennisLinkUrl || "",
          createdAt: this.fb.serverTimestamp(),
          updatedAt: this.fb.serverTimestamp()
        });
      }
      for (const p of this.state.players) {
        await this._fbWritePlayer(p);
      }
      for (const m of this.state.matches) {
        await this._fbWriteMatch(m);
      }
      for (const [key, av] of Object.entries(this.state.availability)) {
        await this._fbSetDoc(["teams", this.fb.teamId, "availability", key], {
          matchId: av.matchId,
          playerId: av.playerId,
          status: av.status,
          note: String(av.note || "").slice(0, 200),
          confirmed: Boolean(av.confirmed),
          updatedByUid: this.fb.auth.currentUser ? this.fb.auth.currentUser.uid : "",
          updatedAt: this.fb.serverTimestamp()
        });
      }
      for (const tpl of this.state.messageTemplates || []) {
        await this._fbWriteMessageTemplate(tpl);
      }
    }
  }

  global.CourtSideStore = CourtSideStore;
})(window);

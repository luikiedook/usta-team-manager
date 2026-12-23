(function (global) {
  "use strict";

  const LOCAL_DATA_KEY = "courtside_usta_state_v1";
  const LOCAL_SESSION_KEY = "courtside_usta_session_v1";
  const LOCAL_FB_CFG_KEY = "courtside_usta_firebase_cfg_v1";
  const FIREBASE_SDK_VER = "11.6.0";

  class CourtSideStore {
    constructor() {
      this.mode = "local"; // "local" | "firebase"
      this.state = null;
      this.listeners = new Set();
      this.fb = null; // { app, auth, db, teamId, unsubs: [] }
      this.firebaseError = null;
      this._memberSyncPromise = Promise.resolve();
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

    getDefaultTeamId() {
      const cfg = this.getSavedFirebaseConfig();
      if (cfg && cfg.defaultTeamId) return String(cfg.defaultTeamId).trim();
      if (cfg && cfg.projectId) return String(cfg.projectId).trim();
      return "demo-team";
    }

    getSession() {
      try {
        const raw = localStorage.getItem(LOCAL_SESSION_KEY);
        if (raw) return JSON.parse(raw);
      } catch (_) {}
      return { currentPlayerId: "", isCaptainUnlocked: false, teamCode: this.getDefaultTeamId() };
    }

    saveSession(session) {
      try {
        localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(session));
      } catch (_) {}
      if (this.mode === "firebase" && this.fb && this.fb.auth.currentUser) {
        const uid = this.fb.auth.currentUser.uid;
        const p = this._fbSetDoc(["teams", this.fb.teamId, "members", uid], {
          uid,
          playerId: String(session.currentPlayerId || "").slice(0, 64),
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

    hasLocalCache() {
      try {
        const raw = localStorage.getItem(LOCAL_DATA_KEY);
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
          name: "CourtSide USTA",
          homeFacility: "",
          activeSeasonId: "",
          tennisLinkUrl: global.CourtSideModels.DEFAULT_USTA_URL,
          captainPinHash: null,
          defaultPinHint: ""
        },
        seasons: [],
        players: [],
        matches: [],
        availability: {}
      };
    }

    async init() {
      const defaultTeamId = this.getDefaultTeamId();
      // Check optional URL ?team=<code>
      const urlParams = new URLSearchParams(global.location.search);
      const urlTeam = urlParams.get("team");
      const session = this.getSession();
      if (urlTeam && urlTeam.trim()) {
        session.teamCode = urlTeam.trim();
        this.saveSession(session);
      } else if (!session.teamCode || (session.teamCode === "demo-team" && defaultTeamId !== "demo-team")) {
        session.teamCode = defaultTeamId;
        this.saveSession(session);
      }

      const fbCfg = this.getSavedFirebaseConfig();
      const canTryFirebase = Boolean(fbCfg && /^https?:$/i.test(global.location.protocol));
      const hadCache = this.hasLocalCache();

      if (hadCache) {
        await this.loadLocalState();
      } else if (canTryFirebase) {
        // New device with Firebase configured: keep state empty while cloud loads (avoid flashing demo names)
        this.state = this.createEmptyState(session.teamCode || defaultTeamId);
      } else {
        await this.loadLocalState();
      }

      // If Firebase config is present and we're served over http(s), try connecting
      if (canTryFirebase) {
        try {
          await this.connectFirebase(fbCfg, session.teamCode || defaultTeamId);
        } catch (err) {
          console.warn("Firebase connection failed; staying in Local Demo Mode:", err);
          this.firebaseError = err && err.message ? err.message : String(err);
          this.mode = "local";
          if (!hadCache) {
            await this.loadLocalState();
          }
        }
      }

      this.notify();
      return this.state;
    }

    async loadLocalState() {
      let loaded = null;
      try {
        const raw = localStorage.getItem(LOCAL_DATA_KEY);
        if (raw) loaded = JSON.parse(raw);
      } catch (_) {}

      if (!loaded || !loaded.team || !Array.isArray(loaded.seasons)) {
        loaded = global.CourtSideModels.createDemoData();
      }
      if (!loaded.team.captainPinHash) {
        loaded.team.captainPinHash = await global.CourtSideModels.hashPin("1234");
      }
      const oldPlaceholder = "https://tennislink.usta.com/Leagues/Main/HomePage.aspx";
      const defaultUstaUrl = global.CourtSideModels.DEFAULT_USTA_URL;
      if (!loaded.team.tennisLinkUrl || loaded.team.tennisLinkUrl === oldPlaceholder) {
        loaded.team.tennisLinkUrl = defaultUstaUrl;
      }
      if (Array.isArray(loaded.seasons)) {
        loaded.seasons.forEach((s) => {
          if (!s.tennisLinkUrl || s.tennisLinkUrl === oldPlaceholder) {
            s.tennisLinkUrl = defaultUstaUrl;
          }
        });
      }
      this.state = loaded;
      this.persistLocal();
    }

    persistLocal() {
      try {
        localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(this.state));
      } catch (err) {
        console.warn("localStorage save failed:", err);
      }
    }

    async resetDemoData() {
      const demo = global.CourtSideModels.createDemoData();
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
      this.state.team = { ...this.state.team, ...patch };
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        await this._fbWriteTeam();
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

    async upsertSeason(season) {
      const idx = this.state.seasons.findIndex((s) => s.id === season.id);
      if (idx >= 0) {
        this.state.seasons[idx] = { ...this.state.seasons[idx], ...season };
      } else {
        this.state.seasons.push(season);
      }
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        await this._fbSetDoc(["teams", this.fb.teamId, "seasons", season.id], {
          name: season.name,
          seasonType: season.seasonType || "spring",
          singlesCount: Number(season.singlesCount) || 2,
          doublesCount: Number(season.doublesCount) || 3,
          teamNumber: season.teamNumber || "",
          flight: season.flight || "",
          tennisLinkUrl: season.tennisLinkUrl || "",
          createdAt: this.fb.serverTimestamp()
        });
      }
    }

    async upsertPlayer(player) {
      const idx = this.state.players.findIndex((p) => p.id === player.id);
      if (idx >= 0) {
        this.state.players[idx] = { ...this.state.players[idx], ...player };
      } else {
        this.state.players.push(player);
      }
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        await this._fbWritePlayer(this.state.players.find((p) => p.id === player.id));
      }
    }

    async deletePlayer(playerId) {
      this.state.players = this.state.players.filter((p) => p.id !== playerId);
      // Clean from lineups & availability
      this.state.matches.forEach((m) => {
        if (m.lineup) {
          Object.keys(m.lineup).forEach((slot) => {
            if (Array.isArray(m.lineup[slot])) {
              m.lineup[slot] = m.lineup[slot].map((pid) => (pid === playerId ? "" : pid));
            }
          });
        }
      });
      Object.keys(this.state.availability).forEach((k) => {
        if (k.endsWith(`_${playerId}`)) delete this.state.availability[k];
      });
      this.persistLocal();
      this.notify();
      if (this.mode === "firebase") {
        await this._fbDeleteDoc(["teams", this.fb.teamId, "players", playerId]);
        await this._fbDeleteDoc(["teams", this.fb.teamId, "player_contacts", playerId]);
      }
    }

    async replacePlayers(incomingPlayers) {
      const oldPlayerIds = this.state.players.map((p) => p.id);
      const oldIdSet = new Set(oldPlayerIds);
      const removedAvailKeys = [];
      const modifiedMatches = [];

      this.state.players = (incomingPlayers || []).slice();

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
        const ex = existingByName.get(key);
        if (ex) {
          const merged = {
            ...ex,
            name: inc.name || ex.name,
            ntrp: inc.ntrp || ex.ntrp || "4.0",
            ratingType: inc.ratingType || ex.ratingType || "C",
            isCaptain: Boolean(ex.isCaptain || inc.isCaptain),
            active: true,
            cityState: inc.cityState || ex.cityState || "",
            phone: inc.phone || ex.phone || "",
            email: inc.email || ex.email || ""
          };
          const idx = this.state.players.findIndex((p) => p.id === ex.id);
          if (idx >= 0) this.state.players[idx] = merged;
          touched.push(merged);
          updated += 1;
        } else {
          const created = { ...inc, active: true };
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
        await this._fbWriteMatch(this.state.matches.find((m) => m.id === match.id));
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

    // ---- Firebase Spark Modular SDK Integration ----

    async connectFirebase(config, teamId) {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-firestore.js`)
      ]);

      const app = appMod.getApps().length ? appMod.getApps()[0] : appMod.initializeApp(config);
      const auth = authMod.getAuth(app);
      const db = fsMod.getFirestore(app);

      if (typeof auth.authStateReady === "function") {
        await auth.authStateReady();
      }
      if (!auth.currentUser) {
        await authMod.signInAnonymously(auth);
      }

      const cleanTeamId = String(teamId || "my-usta-team")
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "-")
        .slice(0, 48) || "my-usta-team";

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
      if (config && config.measurementId) {
        import(`${base}/firebase-analytics.js`)
          .then(async (anMod) => {
            if (!this.fb || this.fb.app !== app) return;
            const supported = typeof anMod.isSupported === "function" ? await anMod.isSupported() : true;
            if (supported) {
              this.fb.analytics = anMod.getAnalytics(app);
              this.fb.logEventFn = anMod.logEvent;
            }
          })
          .catch((err) => {
            console.warn("Firebase Analytics unavailable (e.g. ad blocker):", err && err.message ? err.message : err);
          });
      }

      const teamRef = fsMod.doc(db, "teams", cleanTeamId);
      const teamSnap = await fsMod.getDoc(teamRef);
      const curUid = auth.currentUser.uid;

      if (!teamSnap.exists()) {
        // Bootstrap brand-new team in Firestore with starter template if state is empty
        if (!this.state || !this.state.seasons || !this.state.seasons.length) {
          this.state = global.CourtSideModels.createDemoData();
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
      const teamUnsub = fsMod.onSnapshot(teamRef, (snap) => {
        if (!snap.exists()) return;
        this.state.team = { ...this.state.team, defaultPinHint: "", ...snap.data(), id: cleanTeamId };
        this.persistLocal();
        this.notify();
      }, (err) => {
        console.warn("Firestore listener (team):", err.message);
      });
      this.fb.unsubs.push(teamUnsub);

      // Register member doc so Firestore rules recognize team membership
      const memberRef = fsMod.doc(db, "teams", cleanTeamId, "members", curUid);
      const session = this.getSession();
      await fsMod.setDoc(memberRef, {
        uid: curUid,
        playerId: session.currentPlayerId || "",
        joinedAt: fsMod.serverTimestamp()
      }, { merge: true });

      // Attach live snapshot listeners and track initial load so new devices don't flash empty/demo data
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

        const q = fsMod.collection(db, "teams", cleanTeamId, colName);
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
        const contactById = new Map(this.state.matches.map((m) => [m.id, { opposingCaptainPhone: m.opposingCaptainPhone }]));
        const items = [];
        snap.forEach((d) => {
          const prev = contactById.get(d.id) || {};
          items.push({ id: d.id, opposingCaptainPhone: prev.opposingCaptainPhone || "", ...d.data() });
        });
        items.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
        this.state.matches = items;
        this.persistLocal();
        this.notify();
      });

      attach("availability", (snap) => {
        const next = {};
        snap.forEach((d) => {
          next[d.id] = { ...d.data() };
        });
        this.state.availability = next;
        this.persistLocal();
        this.notify();
      });

      this._fbAttachCaptainContactListeners();

      // Wait for initial collection snapshots (capped at 6s so slow networks never hang)
      await Promise.race([
        Promise.all(initialPromises),
        new Promise((res) => setTimeout(res, 6000))
      ]);

      this.mode = "firebase";
      this.firebaseError = null;
      this.persistLocal();
      this.notify();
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
          return c ? { ...m, opposingCaptainPhone: c.opposingCaptainPhone || "" } : m;
        });
        this.persistLocal();
        this.notify();
      });
    }

    logAnalyticsEvent(eventName, params) {
      try {
        if (this.fb && this.fb.analytics && typeof this.fb.logEventFn === "function") {
          this.fb.logEventFn(this.fb.analytics, eventName, params || {});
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
        ownerUid: this.state.team.ownerUid || uid,
        captainUids: Array.isArray(this.state.team.captainUids) && this.state.team.captainUids.length
          ? this.state.team.captainUids
          : [uid],
        defaultPinHint: String(this.state.team.defaultPinHint || "").slice(0, 12),
        pinSynced: Boolean(this.state.team.pinSynced),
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
        formatOverride: m.formatOverride || null,
        lineup: m.lineup || {},
        courtScores: m.courtScores || {},
        updatedAt: this.fb.serverTimestamp()
      });
      await this._fbSetDoc(["teams", this.fb.teamId, "match_contacts", m.id], {
        opposingCaptainPhone: String(m.opposingCaptainPhone || "").slice(0, 30),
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
          singlesCount: Number(s.singlesCount) || 2,
          doublesCount: Number(s.doublesCount) || 3,
          teamNumber: s.teamNumber || "",
          flight: s.flight || "",
          tennisLinkUrl: s.tennisLinkUrl || "",
          createdAt: this.fb.serverTimestamp()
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
    }
  }

  global.CourtSideStore = CourtSideStore;
})(window);

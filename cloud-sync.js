(() => {
  "use strict";

  const CFG_KEY = "soc_daily_tracker_cloud_cfg_v1";
  const SESSION_KEY = "soc_daily_tracker_cloud_session_v1";
  const DEVICE_KEY = "soc_daily_tracker_device_id_v1";
  const PENDING_KEY = "soc_daily_tracker_pending_push_v1";

  // Pre-configured with your free Supabase project (publishable key is safe for client apps under RLS)
  const DEFAULT_CLOUD_CFG = {
    url: "https://ffryoxaezrmntfvzpisx.supabase.co",
    anonKey: "sb_publishable_5xdro0o3SeQ2T1eNZM4Uww_Q26gTsV1",
  };

  const SETUP_SQL = `-- Run once in Supabase -> SQL Editor -> New query
create table if not exists public.tracker_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  device_id text not null default ''
);

alter table public.tracker_state enable row level security;

revoke all on public.tracker_state from anon;
grant select, insert, update on public.tracker_state to authenticated;

drop policy if exists "Users read own tracker_state" on public.tracker_state;
create policy "Users read own tracker_state"
  on public.tracker_state for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own tracker_state" on public.tracker_state;
create policy "Users insert own tracker_state"
  on public.tracker_state for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update own tracker_state" on public.tracker_state;
create policy "Users update own tracker_state"
  on public.tracker_state for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

do $$
begin
  alter publication supabase_realtime add table public.tracker_state;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;`;

  function getOrCreateDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = "dev_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    if (val === null || val === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(val));
    }
  }

  function normalizeUrl(url) {
    return String(url || "").trim().replace(/\/+$/, "");
  }

  function toWsUrl(httpUrl, anonKey) {
    const u = new URL(httpUrl);
    u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
    u.pathname = "/realtime/v1/websocket";
    u.search = `apikey=${encodeURIComponent(anonKey)}&vsn=1.0.0`;
    return u.toString();
  }

  function createCloudSync(callbacks) {
    // callbacks: { getState, onRemoteState, onStatusChange, onToast }
    const deviceId = getOrCreateDeviceId();
    let cfg = loadJson(CFG_KEY, null);
    if (!cfg || !cfg.url || !cfg.anonKey) {
      cfg = { ...DEFAULT_CLOUD_CFG };
    }
    let session = loadJson(SESSION_KEY, null);
    let pendingPush = localStorage.getItem(PENDING_KEY) === "1";

    let ws = null;
    let heartbeatTimer = null;
    let reconnectTimer = null;
    let pushTimer = null;
    let autoPollTimer = null;
    let refSeq = 1;
    let reconnectAttempts = 0;
    let manualClose = false;
    let isSyncing = false;
    let status = session ? "connecting" : "local";
    let statusDetail = session ? "Connecting…" : "Local only";
    let lastSyncedAt = "";

    function emitStatus(nextStatus, detail) {
      status = nextStatus;
      statusDetail = detail || nextStatus;
      if (callbacks.onStatusChange) {
        callbacks.onStatusChange(getInfo());
      }
    }

    function getInfo() {
      return {
        configured: !!(cfg.url && cfg.anonKey),
        url: cfg.url || "",
        anonKey: cfg.anonKey || "",
        signedIn: !!(session && session.access_token && session.user),
        email: session?.user?.email || "",
        status,
        statusDetail,
        pendingPush,
        lastSyncedAt,
        deviceId,
        setupSql: SETUP_SQL,
      };
    }

    function saveConfig(url, anonKey) {
      cfg = { url: normalizeUrl(url), anonKey: String(anonKey || "").trim() };
      saveJson(CFG_KEY, cfg);
      emitStatus(session ? status : "local", session ? statusDetail : (cfg.url ? "Ready to sign in" : "Local only"));
    }

    function setSession(next) {
      if (!next) {
        session = null;
        saveJson(SESSION_KEY, null);
        return;
      }
      const expiresAt = next.expires_at
        ? next.expires_at * 1000
        : Date.now() + (Number(next.expires_in || 3600) * 1000);
      session = {
        access_token: next.access_token,
        refresh_token: next.refresh_token,
        expires_at_ms: expiresAt,
        user: next.user,
      };
      saveJson(SESSION_KEY, session);
    }

    function setPending(flag) {
      pendingPush = !!flag;
      if (pendingPush) localStorage.setItem(PENDING_KEY, "1");
      else localStorage.removeItem(PENDING_KEY);
    }

    async function apiFetch(path, options = {}, useAuth = false) {
      if (!cfg.url || !cfg.anonKey) {
        throw new Error("Enter your Supabase Project URL and Anon Key first.");
      }
      const headers = {
        apikey: cfg.anonKey,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      };
      if (useAuth) {
        const token = await ensureFreshToken();
        headers.Authorization = `Bearer ${token}`;
      }
      const resp = await fetch(`${cfg.url}${path}`, { ...options, headers });
      const text = await resp.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!resp.ok) {
        const msg =
          (data && typeof data === "object" && (data.msg || data.error_description || data.message || data.error)) ||
          `HTTP ${resp.status}`;
        const err = new Error(String(msg));
        err.status = resp.status;
        throw err;
      }
      return data;
    }

    async function refreshToken() {
      if (!session?.refresh_token) throw new Error("Session expired. Please sign in again.");
      const data = await apiFetch("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      setSession({ ...data, user: data.user || session.user });
      sendWsAccessToken();
      return session.access_token;
    }

    async function ensureFreshToken() {
      if (!session?.access_token) throw new Error("Not signed in.");
      if (Date.now() > (session.expires_at_ms || 0) - 60000) {
        return refreshToken();
      }
      return session.access_token;
    }

    async function signUp(email, password) {
      const data = await apiFetch("/auth/v1/signup", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!data?.access_token) {
        return { needsEmailConfirm: true };
      }
      setSession(data);
      await initialSyncAfterAuth();
      connectRealtime();
      return { needsEmailConfirm: false };
    }

    async function signIn(email, password) {
      const data = await apiFetch("/auth/v1/token?grant_type=password", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setSession(data);
      await initialSyncAfterAuth();
      connectRealtime();
      return { signedIn: true };
    }

    function signOut() {
      manualClose = true;
      closeRealtime();
      setSession(null);
      setPending(false);
      lastSyncedAt = "";
      emitStatus("local", "Local only");
    }

    async function fetchRemoteRow() {
      const rows = await apiFetch(
        `/rest/v1/tracker_state?user_id=eq.${encodeURIComponent(session.user.id)}&select=user_id,state,updated_at,device_id`,
        { method: "GET" },
        true
      );
      return Array.isArray(rows) && rows.length ? rows[0] : null;
    }

    async function pushNow(force = false) {
      if (!session?.user) return false;
      if (!navigator.onLine) {
        setPending(true);
        emitStatus("offline", "Offline — queued");
        return false;
      }
      if (isSyncing && !force) {
        setPending(true);
        return false;
      }
      isSyncing = true;
      emitStatus("syncing", "Syncing…");
      try {
        const localState = callbacks.getState();
        const nowIso = localState.lastUpdated || new Date().toISOString();
        const payload = {
          user_id: session.user.id,
          state: localState,
          updated_at: nowIso,
          device_id: deviceId,
        };
        await apiFetch("/rest/v1/tracker_state?on_conflict=user_id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(payload),
        }, true);
        setPending(false);
        lastSyncedAt = new Date().toISOString();
        emitStatus(ws && ws.readyState === WebSocket.OPEN ? "live" : "synced", ws && ws.readyState === WebSocket.OPEN ? "Live sync on" : "Synced");
        return true;
      } catch (err) {
        if (err.status === 401) {
          emitStatus("error", "Sign in again");
        } else {
          setPending(true);
          emitStatus("error", `Sync paused: ${err.message}`);
        }
        return false;
      } finally {
        isSyncing = false;
      }
    }

    function schedulePush() {
      if (!session?.user) return;
      setPending(true);
      clearTimeout(pushTimer);
      if (!navigator.onLine) {
        emitStatus("offline", "Offline — queued");
        return;
      }
      emitStatus("syncing", "Saving to cloud…");
      pushTimer = setTimeout(() => {
        pushNow();
      }, 350);
    }

    async function pullNow(forceApply = false) {
      if (!session?.user) return false;
      if (!navigator.onLine) {
        emitStatus("offline", "Offline");
        return false;
      }
      emitStatus("syncing", "Checking cloud…");
      try {
        const remote = await fetchRemoteRow();
        if (!remote || !remote.state) {
          // Nothing in cloud yet — push current local state up
          return await pushNow(true);
        }
        const localState = callbacks.getState();
        const localTs = Date.parse(localState.lastUpdated || "") || 0;
        const remoteTs = Date.parse(remote.updated_at || remote.state.lastUpdated || "") || 0;

        if (forceApply || remoteTs > localTs) {
          callbacks.onRemoteState(remote.state);
          setPending(false);
          lastSyncedAt = new Date().toISOString();
          emitStatus(ws && ws.readyState === WebSocket.OPEN ? "live" : "synced", ws && ws.readyState === WebSocket.OPEN ? "Live sync on" : "Synced");
          if (forceApply && callbacks.onToast) callbacks.onToast("Pulled latest from cloud!");
          return true;
        } else if (pendingPush || localTs > remoteTs) {
          return await pushNow(true);
        }
        lastSyncedAt = new Date().toISOString();
        emitStatus(ws && ws.readyState === WebSocket.OPEN ? "live" : "synced", ws && ws.readyState === WebSocket.OPEN ? "Live sync on" : "Synced");
        return true;
      } catch (err) {
        if (err.status === 401) {
          emitStatus("error", "Sign in again");
        } else {
          emitStatus("error", `Pull failed: ${err.message}`);
        }
        return false;
      }
    }

    async function initialSyncAfterAuth() {
      await pullNow(false);
    }

    function sendFrame(frame) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(frame));
      }
    }

    function sendWsAccessToken() {
      if (!session?.access_token) return;
      sendFrame({
        topic: "realtime:public:tracker_state",
        event: "access_token",
        payload: { access_token: session.access_token },
        ref: String(refSeq++),
      });
    }

    function closeRealtime() {
      clearInterval(heartbeatTimer);
      clearTimeout(reconnectTimer);
      heartbeatTimer = null;
      reconnectTimer = null;
      if (ws) {
        try { ws.close(); } catch {}
        ws = null;
      }
    }

    async function connectRealtime() {
      if (!session?.user || !cfg.url || !cfg.anonKey) return;
      if (!navigator.onLine) {
        emitStatus("offline", "Offline — queued");
        return;
      }
      manualClose = false;
      closeRealtime();

      let token;
      try {
        token = await ensureFreshToken();
      } catch {
        emitStatus("error", "Sign in again");
        return;
      }

      const wsUrl = toWsUrl(cfg.url, cfg.anonKey);
      const joinRef = String(refSeq++);
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.addEventListener("open", () => {
        reconnectAttempts = 0;
        sendFrame({
          topic: "realtime:public:tracker_state",
          event: "phx_join",
          payload: {
            config: {
              postgres_changes: [
                {
                  event: "*",
                  schema: "public",
                  table: "tracker_state",
                  filter: `user_id=eq.${session.user.id}`,
                },
              ],
            },
            access_token: token,
          },
          ref: joinRef,
          join_ref: joinRef,
        });

        heartbeatTimer = setInterval(() => {
          sendFrame({
            topic: "phoenix",
            event: "heartbeat",
            payload: {},
            ref: String(refSeq++),
          });
        }, 30000);
      });

      ws.addEventListener("message", (evt) => {
        let msg;
        try { msg = JSON.parse(evt.data); } catch { return; }

        if (msg.event === "phx_reply" && msg.topic === "realtime:public:tracker_state") {
          if (msg.payload?.status === "ok") {
            emitStatus("live", "Live sync on");
          } else {
            emitStatus("error", "Realtime join rejected — check SQL setup");
          }
          return;
        }

        if (msg.event === "postgres_changes") {
          const rec = msg.payload?.data?.record || msg.payload?.record;
          if (!rec || !rec.state) return;
          if (rec.device_id === deviceId) return; // ignore our own echo
          const localTs = Date.parse(callbacks.getState().lastUpdated || "") || 0;
          const remoteTs = Date.parse(rec.updated_at || rec.state.lastUpdated || "") || 0;
          if (remoteTs >= localTs) {
            callbacks.onRemoteState(rec.state);
            setPending(false);
            lastSyncedAt = new Date().toISOString();
            emitStatus("live", "Live sync on");
            if (callbacks.onToast) callbacks.onToast("Updated live from other device");
          }
        }
      });

      ws.addEventListener("close", () => {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        if (!manualClose && session?.user) {
          scheduleReconnect();
        }
      });

      ws.addEventListener("error", () => {
        // close event handles reconnect
      });
    }

    function scheduleReconnect() {
      if (manualClose || !session?.user) return;
      if (!navigator.onLine) {
        emitStatus("offline", "Offline — queued");
        return;
      }
      const delay = Math.min(30000, 1500 * Math.pow(1.6, reconnectAttempts++));
      emitStatus("connecting", "Reconnecting…");
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => connectRealtime(), delay);
    }

    async function init() {
      window.addEventListener("online", async () => {
        if (!session?.user) return;
        if (pendingPush) await pushNow(true);
        else await pullNow(false);
        connectRealtime();
      });
      window.addEventListener("offline", () => {
        if (session?.user) emitStatus("offline", pendingPush ? "Offline — queued" : "Offline");
      });
      const autoSyncCheck = () => {
        if (!session?.user || !navigator.onLine) return;
        if (pendingPush) pushNow(false);
        else pullNow(false);
        if (!ws || ws.readyState !== WebSocket.OPEN) connectRealtime();
      };
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") autoSyncCheck();
      });
      window.addEventListener("focus", autoSyncCheck);
      clearInterval(autoPollTimer);
      autoPollTimer = setInterval(() => {
        if (document.visibilityState === "visible") autoSyncCheck();
      }, 20000);

      if (session?.user && cfg.url && cfg.anonKey) {
        if (pendingPush) await pushNow(true);
        else await pullNow(false);
        connectRealtime();
      } else {
        emitStatus("local", cfg.url ? "Ready to sign in" : "Local only");
      }
    }

    return {
      init,
      getInfo,
      saveConfig,
      signUp,
      signIn,
      signOut,
      schedulePush,
      pushNow,
      pullNow,
    };
  }

  window.createCloudSync = createCloudSync;
})();

// Spotify 自動續播：朗讀前確認正在播放，朗讀結束後呼叫 Spotify 繼續播放
// Client ID 由每位使用者自己填，只存在自己手機
function spotifyClientId() {
  return (localStorage.getItem("spotify_client_id") || "").trim();
}
const SPOTIFY_REDIRECT_URI =
  "https://a980627a-byte.github.io/English-Pages/spotify-callback.html";
const SPOTIFY_SCOPES = "user-read-playback-state user-modify-playback-state";

const SpotifyResume = (() => {
  let wasPlaying = false;
  let lastPlayingAt = 0;
  let resumeLoopId = 0;

  function enabled() {
    return localStorage.getItem("spotify_resume_enabled") !== "0";
  }
  function setEnabled(on) {
    localStorage.setItem("spotify_resume_enabled", on ? "1" : "0");
  }
  function connected() {
    return Boolean(localStorage.getItem("spotify_refresh_token"));
  }

  function randomString(len) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => chars[b % chars.length]).join("");
  }
  async function sha256(text) {
    const data = new TextEncoder().encode(text);
    return crypto.subtle.digest("SHA-256", data);
  }
  function base64Url(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  }

  async function connect() {
    if (!spotifyClientId()) return false;
    const verifier = randomString(64);
    localStorage.setItem("spotify_code_verifier", verifier);
    const challenge = base64Url(await sha256(verifier));
    const params = new URLSearchParams({
      client_id: spotifyClientId(),
      response_type: "code",
      redirect_uri: SPOTIFY_REDIRECT_URI,
      scope: SPOTIFY_SCOPES,
      code_challenge_method: "S256",
      code_challenge: challenge,
    });
    location.href = `https://accounts.spotify.com/authorize?${params}`;
  }

  async function tokenRequest(body) {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: spotifyClientId(), ...body }),
    });
    if (!res.ok) throw new Error("spotify token failed");
    const data = await res.json();
    localStorage.setItem("spotify_access_token", data.access_token);
    localStorage.setItem(
      "spotify_token_expires_at",
      String(Date.now() + data.expires_in * 1000)
    );
    if (data.refresh_token) {
      localStorage.setItem("spotify_refresh_token", data.refresh_token);
    }
    return data.access_token;
  }

  async function handleCallback() {
    const code = new URLSearchParams(location.search).get("code");
    if (!code) return false;
    const verifier = localStorage.getItem("spotify_code_verifier") || "";
    await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      code_verifier: verifier,
    });
    localStorage.removeItem("spotify_code_verifier");
    return true;
  }

  async function accessToken() {
    const token = localStorage.getItem("spotify_access_token");
    const expiresAt = Number(localStorage.getItem("spotify_token_expires_at") || 0);
    if (token && Date.now() < expiresAt - 30000) return token;
    const refresh = localStorage.getItem("spotify_refresh_token");
    if (!refresh) return null;
    try {
      return await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refresh,
      });
    } catch {
      return null;
    }
  }

  async function api(path, method = "GET", body) {
    const token = await accessToken();
    if (!token) return null;
    return fetch(`https://api.spotify.com/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function playerState() {
    try {
      const res = await api("/me/player");
      if (!res || res.status === 204 || !res.ok) return null;
      const data = await res.json();
      return {
        playing: Boolean(data.is_playing),
        progress: typeof data.progress_ms === "number" ? data.progress_ms : null,
        trackId: data.item && data.item.id ? data.item.id : "",
        deviceActive: data.device ? data.device.is_active !== false : true,
      };
    } catch {
      return null;
    }
  }

  // 送一次續播。長朗讀把 Spotify 打斷太久時，裝置可能變成非作用中，
  // 直接 play 會失敗（沒有作用中裝置），這時改把播放轉回那台裝置並播放。
  async function resumeOnce() {
    try {
      const res = await api("/me/player/play", "PUT");
      if (res && (res.ok || res.status === 204)) return true;
    } catch {}
    try {
      const res = await api("/me/player/devices");
      if (!res || !res.ok) return false;
      const data = await res.json();
      const devices = (data.devices || []).filter((d) => d.id && !d.is_restricted);
      const device = devices.find((d) => d.is_active) || devices[0];
      if (!device) return false;
      const transfer = await api("/me/player", "PUT", {
        device_ids: [device.id],
        play: true,
      });
      return Boolean(transfer && (transfer.ok || transfer.status === 204));
    } catch {
      return false;
    }
  }

  function speechBusy() {
    return Boolean(
      window.speechSynthesis &&
      (window.speechSynthesis.speaking || window.speechSynthesis.pending)
    );
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 朗讀開始前呼叫：記住是否正在播放
  async function beforeSpeech() {
    resumeLoopId += 1; // 新朗讀開始，停掉上一輪的續播重試
    if (!enabled() || !connected()) { wasPlaying = false; return; }
    // 剛續播還沒恢復時，短時間內先沿用「有在播」的判斷，避免點太快被誤判
    if (Date.now() - lastPlayingAt < 15000) { wasPlaying = true; return; }
    wasPlaying = false;
    try {
      const res = await api("/me/player");
      if (!res || res.status === 204 || !res.ok) return;
      const data = await res.json();
      wasPlaying = Boolean(data.is_playing);
      if (wasPlaying) lastPlayingAt = Date.now();
    } catch {}
  }

  // 朗讀結束後呼叫：原本有在播才續播，一直重送直到真的播出來才停。
  // 不能只看 is_playing：長朗讀打斷音樂後，Spotify 雲端常還顯示播放中、
  // 但手機其實沒聲音，舊版一看「播放中」就停手，音樂就消失了。
  // 所以每次都先真的送續播，再確認播放進度有往前走，才算成功。
  // 若朗讀其實還沒唸完（結束事件太早觸發），先等它唸完再送，不提早放棄。
  async function afterSpeech() {
    if (!enabled() || !connected() || !wasPlaying) return;
    wasPlaying = false;
    const loopId = ++resumeLoopId;
    const hardDeadline = Date.now() + 180000;
    let deadline = Date.now() + 45000;
    while (loopId === resumeLoopId && enabled() && connected() && Date.now() < deadline) {
      if (speechBusy()) {
        deadline = Math.min(hardDeadline, Date.now() + 45000);
        await wait(500);
        continue;
      }
      await resumeOnce();
      if (loopId !== resumeLoopId) return;
      await wait(900);
      const first = await playerState();
      if (first && first.playing && first.deviceActive && first.progress !== null) {
        await wait(800);
        if (loopId !== resumeLoopId) return;
        if (speechBusy()) continue;
        const second = await playerState();
        const advanced = second && second.playing && second.deviceActive && (
          second.trackId !== first.trackId ||
          (second.progress !== null && second.progress - first.progress >= 300)
        );
        if (advanced) {
          lastPlayingAt = Date.now();
          return;
        }
      }
      await wait(700);
    }
  }

  // 朗讀一開始就先送續播指令排隊，唸完音樂馬上接回來
  async function resumeEarly() {
    if (!enabled() || !connected() || !wasPlaying) return;
    await resumeOnce();
  }

  return { enabled, setEnabled, connected, connect, handleCallback, beforeSpeech, afterSpeech, resumeEarly, clientId: spotifyClientId };
})();
window.SpotifyResume = SpotifyResume;

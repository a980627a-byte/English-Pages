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

  async function api(path, method = "GET") {
    const token = await accessToken();
    if (!token) return null;
    return fetch(`https://api.spotify.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  async function isPlaying() {
    try {
      const res = await api("/me/player");
      if (!res || res.status === 204 || !res.ok) return false;
      const data = await res.json();
      return Boolean(data.is_playing);
    } catch {
      return false;
    }
  }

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

  // 朗讀結束後呼叫：原本有在播才續播。提早送的指令若被長朗讀吃掉，
  // 就一直檢查、沒播就再送，直到真的播出來才停（短朗讀播了就直接停）。
  async function afterSpeech() {
    if (!enabled() || !connected() || !wasPlaying) return;
    wasPlaying = false;
    const loopId = ++resumeLoopId;
    const deadline = Date.now() + 30000;
    while (loopId === resumeLoopId && enabled() && connected() && Date.now() < deadline) {
      if (await isPlaying()) {
        lastPlayingAt = Date.now();
        return;
      }
      if (loopId !== resumeLoopId) return;
      try { await api("/me/player/play", "PUT"); } catch {}
      await new Promise((r) => setTimeout(r, 700));
    }
    if (loopId === resumeLoopId && await isPlaying()) lastPlayingAt = Date.now();
  }

  // 朗讀一開始就先送續播指令排隊，唸完音樂馬上接回來
  async function resumeEarly() {
    if (!enabled() || !connected() || !wasPlaying) return;
    try { await api("/me/player/play", "PUT"); } catch {}
  }

  return { enabled, setEnabled, connected, connect, handleCallback, beforeSpeech, afterSpeech, resumeEarly, clientId: spotifyClientId };
})();
window.SpotifyResume = SpotifyResume;

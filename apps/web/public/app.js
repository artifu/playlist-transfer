import { normalizeSpotifyInput, SpotifyInputError } from "./spotify-input.js?v=20261017-preview-input";

const input = document.querySelector("#playlist-input");
const form = document.querySelector("#transfer-form");
const analysisLimit = document.querySelector("#analysis-limit");
const previewButton = document.querySelector("#preview-button");
const analyzeButton = document.querySelector("#analyze-button");
const createButton = document.querySelector("#create-button");
const connectAppleButton = document.querySelector("#connect-apple");
const appleCard = document.querySelector("#apple-card");
const appleState = document.querySelector("#apple-state");
const progressCard = document.querySelector("#progress-card");
const progressPhase = document.querySelector("#progress-phase");
const progressPercent = document.querySelector("#progress-percent");
const progressBar = document.querySelector("#progress-bar");
const progressDetail = document.querySelector("#progress-detail");
const statusLine = document.querySelector("#status-line");
const inputFeedback = document.querySelector("#input-feedback");
const results = document.querySelector("#results");
const fallbackGuide = document.querySelector("#fallback-guide");
const actionStack = document.querySelector(".action-stack");
const toast = document.querySelector("#toast");
const STORED_TRANSFER_ID_KEY = "playlist-transfer:last-transfer-id";
const STORED_SESSION_ID_KEY = "playlist-transfer:anonymous-session-id";
const STORED_APPLE_USER_TOKEN_KEY = "playlist-transfer:apple-user-token";
const SESSION_HEADER = "X-PlaylistTransfer-Session";

const state = {
  appleSession: null,
  appleUserToken: null,
  busy: false,
  preview: null,
  previewInput: null,
  analysis: null,
  analysisInput: null,
  transferId: null,
  anonymousSessionId: null
};

const legalLinks = document.querySelector(".legal-links");
if (legalLinks) document.querySelector(".result-panel").append(legalLinks);

let toastTimer = null;
let musicKitLoadPromise = null;
let progressPulseTimer = null;
let displayedProgress = 0;
let formStartTracked = false;
let formStartSource = "unknown";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function duration(ms) {
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function elapsedMs(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function percent(value) {
  return typeof value === "number" ? Math.round(value * 100) + "%" : "";
}

function artistText(track) {
  return Array.isArray(track?.artists) ? track.artists.join(", ") : "";
}

function artworkHtml(source, size = "small") {
  const url = source?.albumImageUrl || source?.imageUrl;
  if (!url) return `<div class="sleeve ${esc(size)}"></div>`;
  return `<img class="artwork ${esc(size)}" src="${esc(url)}" alt="" loading="lazy" />`;
}

function applePillHtml() {
  return `<span class="service-pill apple" aria-label="Apple Music"><span aria-hidden="true">♪</span></span>`;
}

function destinationPlaylistName(data) {
  return `${data.playlist?.name || "Playlist"} (PlaylistXfer)`;
}

function isSingleTrack(data = state.analysis || state.preview) {
  return data?.playlist?.kind === "track";
}

function analyzedScopeText(data) {
  const analyzed = data.playlist?.analyzedTrackCount || data.items?.length || data.summary?.matchedCount || 0;
  const original = data.playlist?.originalTotalItems;

  if (data.playlist?.partialAnalysis && original) {
    return `${analyzed} of ${original} tracks`;
  }

  return `${analyzed} tracks`;
}

function revealResult() {
  requestAnimationFrame(() => {
    results.focus({ preventScroll: true });
    results.scrollIntoView({ block: "start", behavior: "instant" });
  });
}

function renderStartState({ hasInput = false } = {}) {
  results.className = "result-empty";
  results.innerHTML = hasInput
    ? `
      <p class="eyebrow">New Spotify link</p>
      <h2>Preview this link first.</h2>
      <p>We will detect whether it is a playlist or song, then find the Apple Music match.</p>
    `
    : `
      <p class="eyebrow">Spotify → Apple Music</p>
      <h1>Transfer Spotify playlists to Apple Music <span class="headline-tail">— seamlessly.</span></h1>
      <p>Preview every match, fix anything that looks wrong, then create your Apple Music playlist.</p>
      <button class="primary-action landing-start-action" type="button" data-start-transfer="true" data-analytics-cta="homepage_empty_state">Preview my playlist</button>
    `;
}

function renderStoredTransferPrompt() {
  results.className = "result-empty";
  results.innerHTML = `
    <p class="eyebrow">Saved playlist found</p>
    <h2>Keep working on this playlist?</h2>
    <p>We saved the last matches in this browser. Continue reviewing them, or paste a different Spotify playlist.</p>
    <div class="button-row">
      <button class="soft-action" type="button" data-restore-transfer="true">Continue playlist</button>
      <button class="soft-action" type="button" data-start-over="true">Use a new playlist</button>
    </div>
  `;
}

function showToast(message, kind = "info") {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.className = `toast visible ${kind}`;
  toastTimer = window.setTimeout(() => {
    toast.className = `toast ${kind}`;
  }, 2600);
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function previewFailureDetails(error) {
  if (error instanceof SpotifyInputError) {
    return {
      category: "client_validation",
      code: error.code,
      message: error.message,
      showFallback: false
    };
  }

  const message = errorMessage(error).toLowerCase();
  const status = Number(error?.status || 0);

  if (message.includes("redirect") || message.includes("spotify.link")) {
    return {
      category: "spotify_redirect",
      code: "spotify_redirect_failed",
      message: "Spotify's shortened share link did not open. Copy a fresh link from Spotify and try again.",
      showFallback: false
    };
  }

  if (message.includes("incomplete") || message.includes("no readable") || message.includes("could not read tracks")) {
    return {
      category: "spotify_content",
      code: "incomplete_preview",
      message: "Spotify opened the link but returned no readable songs. Local files and unavailable episodes cannot be transferred.",
      showFallback: false
    };
  }

  if (
    message.includes("private") ||
    message.includes("unavailable") ||
    message.includes("not find") ||
    message.includes("not found") ||
    message.includes("refused access")
  ) {
    return {
      category: "spotify_content",
      code: "private_or_unavailable",
      message: "Spotify could not open this content. Make sure the playlist is public, then copy a fresh share link.",
      showFallback: false
    };
  }

  if (message.includes("timed out") || message.includes("timeout") || message.includes("did not respond")) {
    return {
      category: "spotify_upstream",
      code: "upstream_timeout",
      message: "Spotify is taking too long to respond. Wait a moment, then try Preview again.",
      showFallback: false
    };
  }

  if (error instanceof TypeError || message.includes("network") || message.includes("failed to fetch")) {
    return {
      category: "network",
      code: "network",
      message: "The preview request could not reach PlaylistXfer. Check your connection and try again.",
      showFallback: false
    };
  }

  if (status >= 500 || message.includes("ingestion service")) {
    return {
      category: "spotify_upstream",
      code: "spotify_upstream",
      message: "Spotify preview is temporarily unavailable. Please try again in a moment.",
      showFallback: false
    };
  }

  return {
    category: "spotify_public_preview",
    code: "unknown",
    message: "We could not preview this Spotify link. Copy a fresh public playlist or song link and try again.",
    showFallback: false
  };
}

function summaryProperties(data = {}) {
  return {
    totalTracks: data.playlist?.originalTotalItems || data.playlist?.totalItems || data.items?.length || data.tracks?.length || 0,
    readableTracks: data.playlist?.analyzedTrackCount || data.items?.length || data.tracks?.length || 0,
    withIsrcCount: Array.isArray(data.tracks)
      ? data.tracks.filter((track) => track.isrc).length
      : undefined,
    readyCount: data.summary?.confidentMatchCount,
    reviewCount: data.summary?.needsReviewCount,
    missingCount: data.summary?.unmatchedCount,
    matchRate: data.summary?.matchRate,
    playlistSource: data.playlist?.source
  };
}

function analyticsContext(properties = {}) {
  return {
    path: window.location.pathname,
    host: window.location.host,
    analysisLimit: analysisLimit.value,
    ...properties
  };
}

function trackEvent(event, properties = {}) {
  window.PlaylistXferAnalytics?.track?.(event, analyticsContext(properties));

  try {
    void fetch("/api/events", {
      method: "POST",
      cache: "no-store",
      keepalive: true,
      headers: sessionHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        event,
        properties: analyticsContext(properties)
      })
    }).catch(() => {
      // Analytics should never interrupt the transfer flow.
    });
  } catch {
    // Ignore analytics failures; the transfer experience is more important.
  }
}

async function loadMusicKitScript() {
  if (window.MusicKit) return;
  if (musicKitLoadPromise) return musicKitLoadPromise;

  musicKitLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("MusicKit did not load. Refresh the page or try Safari/Chrome."));
    document.head.append(script);
  });

  return musicKitLoadPromise;
}

function setStatus(message, kind = "info") {
  const cleanMessage = String(message || "").trim();
  statusLine.hidden = !cleanMessage;
  statusLine.textContent = cleanMessage;
  statusLine.className = kind === "error" ? "status-line error" : "status-line";
}

function setInputFeedback(message, kind = "info") {
  const cleanMessage = String(message || "").trim();
  inputFeedback.hidden = !cleanMessage;
  inputFeedback.textContent = cleanMessage;
  inputFeedback.className = kind === "error" ? "input-feedback error" : "input-feedback";
  input.setAttribute("aria-invalid", kind === "error" ? "true" : "false");
}

function hasDeveloperToken() {
  return Boolean(state.appleSession?.hasDeveloperToken);
}

function appleSessionIsKnown() {
  return state.appleSession !== null;
}

function hasAppleMusicConnection() {
  return Boolean(state.appleSession?.hasDeveloperToken && state.appleSession?.hasUserToken);
}

function readStoredAppleUserToken() {
  try {
    return window.sessionStorage.getItem(STORED_APPLE_USER_TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function storeAppleUserToken(userToken) {
  state.appleUserToken = userToken || null;
  try {
    if (userToken) {
      window.sessionStorage.setItem(STORED_APPLE_USER_TOKEN_KEY, userToken);
    } else {
      window.sessionStorage.removeItem(STORED_APPLE_USER_TOKEN_KEY);
    }
  } catch {
    // Session storage is a convenience only; the in-memory token is enough for the current create flow.
  }
}

function canCreate() {
  const inputValue = input.value.trim();
  return Boolean(
    state.analysis &&
    state.analysisInput === inputValue &&
    !state.analysis.createdApplePlaylistId &&
    (state.analysis.summary?.confidentMatchCount ?? 0) > 0
  );
}

function refreshActions() {
  const inputValue = input.value.trim();
  const hasInput = Boolean(inputValue);
  const hasPreviewForInput = Boolean(
    (state.preview && state.previewInput === inputValue) ||
    (state.analysis && state.analysisInput === inputValue)
  );
  const reviewing = Boolean(state.analysis && state.analysisInput === inputValue);
  actionStack.hidden = state.busy || !hasPreviewForInput || Boolean(state.analysis?.createdApplePlaylistId);
  analyzeButton.hidden = reviewing;
  createButton.hidden = !reviewing;
  appleCard.hidden = true;
  input.disabled = state.busy;
  const firstGroup = results.querySelector(reviewing ? ".metric-grid" : ".group-section");
  if (!state.busy && firstGroup && hasPreviewForInput) firstGroup.before(actionStack, statusLine);
  else {
    const panel = document.querySelector(".result-panel");
    panel.insertBefore(actionStack, fallbackGuide);
    panel.insertBefore(statusLine, fallbackGuide);
  }
  previewButton.disabled = state.busy || !hasInput;
  analyzeButton.disabled = state.busy || !hasPreviewForInput || (appleSessionIsKnown() && !hasDeveloperToken());
  analyzeButton.classList.toggle("ready", !analyzeButton.disabled);
  createButton.disabled = state.busy || !canCreate();
  connectAppleButton.disabled = state.busy || (appleSessionIsKnown() && !hasDeveloperToken());
  analyzeButton.textContent = isSingleTrack() ? "Find on Apple Music" : "Match with Apple Music";
  createButton.textContent = isSingleTrack() ? "Create one-song Apple Music playlist" : "Create Apple Music playlist";
}

function renderAppleSession() {
  const session = state.appleSession;

  if (!session) {
    appleCard.className = "apple-card";
    appleState.textContent = "Not connected yet. We will ask only when you create the playlist.";
    connectAppleButton.textContent = "Connect Apple Music";
    refreshActions();
    return;
  }

  if (!session?.hasDeveloperToken) {
    appleCard.className = "apple-card blocked";
    appleState.textContent = "Apple Music matching is temporarily unavailable. Please try again later.";
    connectAppleButton.textContent = "Apple Music unavailable";
    refreshActions();
    return;
  }

  if (!session.hasUserToken) {
    appleCard.className = "apple-card";
    appleState.textContent = "Not connected yet. We will ask only when you create the playlist.";
    connectAppleButton.textContent = "Connect Apple Music";
    refreshActions();
    return;
  }

  appleCard.className = "apple-card connected";
  appleState.textContent = "Apple Music connected. You can create the playlist when you are ready.";
  connectAppleButton.textContent = "Disconnect Apple Music";
  refreshActions();
}

function createSessionId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

function anonymousSessionId() {
  try {
    const stored = window.localStorage.getItem(STORED_SESSION_ID_KEY);
    if (stored) return stored;

    const sessionId = createSessionId();
    window.localStorage.setItem(STORED_SESSION_ID_KEY, sessionId);
    return sessionId;
  } catch {
    if (!state.anonymousSessionId) state.anonymousSessionId = createSessionId();
    return state.anonymousSessionId;
  }
}

function sessionHeaders(headers = {}) {
  const nextHeaders = new Headers(headers);
  nextHeaders.set(SESSION_HEADER, anonymousSessionId());
  return nextHeaders;
}

async function apiFetch(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    ...options,
    headers: sessionHeaders(options.headers)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || "Request failed.");
    error.name = "ApiError";
    error.status = response.status;
    throw error;
  }
  return data;
}

async function postJson(path, body) {
  return apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

function readStoredTransferId() {
  try {
    return window.localStorage.getItem(STORED_TRANSFER_ID_KEY);
  } catch {
    return null;
  }
}

function rememberTransferId(transferId) {
  state.transferId = transferId || null;

  try {
    if (state.transferId) {
      window.localStorage.setItem(STORED_TRANSFER_ID_KEY, state.transferId);
    } else {
      window.localStorage.removeItem(STORED_TRANSFER_ID_KEY);
    }
  } catch {
    // localStorage may be blocked; the server-side transfer still works in-session.
  }
}

function clearStoredTransfer() {
  rememberTransferId(null);
}

function adoptAnalysis(data) {
  state.analysis = data;
  state.analysisInput = data.transfer?.input || input.value.trim() || null;
  rememberTransferId(data.transferId || data.transfer?.id || null);

  if (data.transfer?.input) {
    input.value = data.transfer.input;
  }

  if (data.transfer?.analysisLimit) {
    analysisLimit.value = String(data.transfer.analysisLimit);
  }
}

async function loadAppleSession() {
  try {
    state.appleSession = await apiFetch("/api/apple-music/session");
    const storedUserToken = readStoredAppleUserToken();
    if (storedUserToken && state.appleSession?.hasDeveloperToken && !state.appleSession?.hasUserToken) {
      state.appleUserToken = storedUserToken;
      state.appleSession = {
        ...state.appleSession,
        hasUserToken: true,
        userTokenSource: "runtime"
      };
    }
  } catch (error) {
    state.appleSession = {
      hasDeveloperToken: false,
      hasUserToken: false,
      userTokenSource: "none",
      storefront: "us",
      developerToken: ""
    };
    setStatus("Apple Music matching is temporarily unavailable. Please try again later.", "error");
  } finally {
    renderAppleSession();
  }
}

async function ensureAppleSession() {
  if (!state.appleSession) {
    await loadAppleSession();
  }

  return state.appleSession;
}

async function ensureDeveloperTokenForAnalysis() {
  await ensureAppleSession();

  if (!hasDeveloperToken()) {
    setStatus("Apple Music matching is temporarily unavailable. Please try again later.", "error");
    return false;
  }

  return true;
}

async function saveAppleUserToken(userToken) {
  storeAppleUserToken(userToken);
  state.appleSession = await postJson("/api/apple-music/user-token", {
    userToken,
    storefront: state.appleSession?.storefront || "us"
  });
  state.appleSession = {
    ...state.appleSession,
    hasUserToken: true,
    userTokenSource: "runtime"
  };
  renderAppleSession();
}

async function connectAppleMusic() {
  await ensureAppleSession();

  if (!state.appleSession?.developerToken) {
    setStatus("Apple Music matching is temporarily unavailable. Please try again later.", "error");
    return false;
  }

  const startedAt = performance.now();
  trackEvent("apple_connect_started", {
    hasDeveloperToken: true,
    appleConnected: hasAppleMusicConnection()
  });
  setBusy(true, "Opening Apple Music authorization...");

  try {
    await loadMusicKitScript();

    await MusicKit.configure({
      developerToken: state.appleSession.developerToken,
      app: {
        name: "PlaylistXfer",
        build: "web-mvp"
      },
      storefrontId: state.appleSession.storefront || "us",
      suppressErrorDialog: false
    });

    const music = MusicKit.getInstance();
    const authorizedToken = await music.authorize();
    const resolvedToken =
      authorizedToken ||
      music.musicUserToken ||
      music.api?.musicUserToken ||
      window.MusicKit?.getInstance?.()?.musicUserToken;

    if (!resolvedToken) {
      throw new Error("Apple authorization finished, but MusicKit did not return a user token.");
    }

    await saveAppleUserToken(resolvedToken);
    setStatus("Apple Music connected. Create can now write the playlist.", "success");
    showToast("Apple Music connected.", "success");
    trackEvent("apple_connect_succeeded", {
      durationMs: elapsedMs(startedAt),
      hasDeveloperToken: true,
      appleConnected: true
    });
    return true;
  } catch (error) {
    console.error(error);
    setStatus("Apple Music was not connected. Please try again.", "error");
    showToast("Apple Music was not connected.", "error");
    trackEvent("apple_connect_failed", {
      durationMs: elapsedMs(startedAt),
      errorCategory: "apple_authorization",
      errorMessage: errorMessage(error),
      hasDeveloperToken: true,
      appleConnected: false
    });
    return false;
  } finally {
    setBusy(false);
  }
}

async function disconnectAppleMusic() {
  storeAppleUserToken("");

  try {
    const music = window.MusicKit?.getInstance?.();
    if (music?.unauthorize) await music.unauthorize();
  } catch (error) {
    console.warn("apple_music_disconnect_warning", error);
  }

  state.appleSession = {
    ...(state.appleSession || {}),
    hasUserToken: false,
    userTokenSource: "none"
  };
  renderAppleSession();
  setStatus("Apple Music disconnected. We will ask again when you create a playlist.");
  showToast("Apple Music disconnected.", "info");
  trackEvent("apple_disconnect_succeeded", {
    hasDeveloperToken: hasDeveloperToken(),
    appleConnected: false
  });
}

function toggleAppleMusicConnection() {
  if (hasAppleMusicConnection()) {
    return disconnectAppleMusic();
  }

  return connectAppleMusic();
}

async function ensureAppleMusicForCreate() {
  await ensureAppleSession();
  if (hasAppleMusicConnection()) return true;
  setStatus("Connect Apple Music to create this playlist in your library.");
  return connectAppleMusic();
}

function setBusy(isBusy, message) {
  state.busy = isBusy;
  refreshActions();
  if (typeof message === "string") setStatus(message);
}

function clearProgressPulse() {
  window.clearInterval(progressPulseTimer);
  progressPulseTimer = null;
}

function workingCopy(kind) {
  if (kind === "preview") {
    return {
      eyebrow: "Step 1 of 3 - Preview",
      title: "Reading the Spotify link.",
      copy: "We are opening the link and loading the playlist before anything is moved.",
      steps: ["Read link", "Identify type", "Load details", "Ready to match"]
    };
  }

  if (kind === "create") {
    return {
      eyebrow: "Step 3 of 3 - Creating",
      title: "Creating your Apple Music playlist.",
      copy: "We are adding the ready tracks now. Keep this tab open until the receipt appears.",
      steps: ["Confirm access", "Create playlist", "Add tracks", "Build receipt"]
    };
  }

  return {
    eyebrow: "Step 2 of 3 - Matching",
    title: "Matching with Apple Music.",
    copy: "We are checking the playlist against Apple Music. Keep this tab open.",
    steps: ["Read playlist", "Search Apple Music", "Compare tracks", "Prepare results"]
  };
}

function optimisticJobFor(kind, elapsedSeconds) {
  const phaseSets = {
    preview: [
      { at: 0, progress: 8, phase: "Reading Spotify link", detail: "Loading the playlist." },
      { at: 4, progress: 22, phase: "Opening public playlist", detail: "Spotify can take a moment to return public tracks." },
      { at: 10, progress: 36, phase: "Loading track list", detail: "Still working. Keep this tab open." },
      { at: 20, progress: 48, phase: "Checking playlist data", detail: "Large playlists can take a little longer." }
    ],
    create: [
      { at: 0, progress: 8, phase: "Preparing Apple Music", detail: "Getting ready to create the playlist." },
      { at: 4, progress: 20, phase: "Starting playlist creation", detail: "Apple Music is receiving the ready tracks." },
      { at: 10, progress: 34, phase: "Adding tracks", detail: "This can take a moment for larger playlists." },
      { at: 20, progress: 46, phase: "Building receipt", detail: "Keep this tab open until the receipt appears." }
    ],
    analysis: [
      { at: 0, progress: 8, phase: "Starting the search", detail: "Preparing the playlist for Apple Music." },
      { at: 4, progress: 18, phase: "Searching Apple Music", detail: "Large playlists can take a minute." },
      { at: 10, progress: 30, phase: "Checking the catalog", detail: "Waiting for the first batch of match results." },
      { at: 20, progress: 42, phase: "Still matching", detail: "This is normal for larger playlists. Keep this tab open." }
    ]
  };
  const phases = phaseSets[kind] || phaseSets.analysis;
  const current = phases.reduce((active, phase) => elapsedSeconds >= phase.at ? phase : active, phases[0]);
  const gentleBump = Math.min(8, Math.floor(Math.max(0, elapsedSeconds - current.at) / 4));
  return {
    ...current,
    progress: Math.min(58, current.progress + gentleBump),
    indeterminate: true
  };
}

function startOptimisticProgress(options = {}) {
  const kind = options.kind || "analysis";
  const startedAt = performance.now();
  clearProgressPulse();

  const tick = () => {
    const elapsedSeconds = Math.floor((performance.now() - startedAt) / 1000);
    const job = optimisticJobFor(kind, elapsedSeconds);
    const renderedJob = setProgress(job);
    renderWorkingProgress(renderedJob, options);
  };

  tick();
  progressPulseTimer = window.setInterval(tick, 1100);
}

function setProgress(job) {
  const reportedProgress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  displayedProgress = Math.max(displayedProgress, reportedProgress);
  const renderedJob = { ...job, progress: displayedProgress };
  const progressLabel = renderedJob.indeterminate ? "Working" : `${displayedProgress}%`;
  progressCard.hidden = false;
  progressCard.classList.toggle("is-indeterminate", Boolean(renderedJob.indeterminate));
  progressCard.classList.toggle("is-active", displayedProgress < 100);
  progressPhase.textContent = renderedJob.phase || "Working";
  progressPercent.textContent = progressLabel;
  progressBar.style.width = renderedJob.indeterminate ? "100%" : `${displayedProgress}%`;
  progressDetail.textContent = renderedJob.detail
    ? renderedJob.detail
    : renderedJob.total
    ? `${renderedJob.completed} of ${renderedJob.total} tracks processed.`
    : "Preparing the playlist.";
  return renderedJob;
}

function resetProgress() {
  clearProgressPulse();
  displayedProgress = 0;
  progressCard.hidden = true;
  progressCard.classList.remove("is-active");
  progressCard.classList.remove("is-indeterminate");
  progressPhase.textContent = "Preparing";
  progressPercent.textContent = "0%";
  progressBar.style.width = "0%";
  progressDetail.textContent = "Waiting to start.";
}

function renderWorkingProgress(job, options = {}) {
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  const progressLabel = job.indeterminate ? "Working" : `${progress}%`;
  const copy = workingCopy(options.kind);
  const processed = job.detail
    ? esc(job.detail)
    : job.total
    ? `${esc(job.completed)} of ${esc(job.total)} tracks processed`
    : "Preparing the playlist";
  const thresholds = [10, 35, 70, 100];
  const steps = copy.steps.map((step, index) => (
    `<span class="${!job.indeterminate && progress >= thresholds[index] ? "done" : ""}">${esc(step)}</span>`
  )).join("");

  results.className = "screen working-screen";
  results.innerHTML = `
    <div class="screen-head">
      <p class="eyebrow">${esc(copy.eyebrow)}</p>
      <h2 class="screen-title">${esc(copy.title)}</h2>
      <p class="screen-copy">${esc(copy.copy)}</p>
    </div>
    <div class="working-card ${job.indeterminate ? "is-indeterminate" : ""}" role="status" aria-live="polite">
      <div class="working-orbit" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <div class="working-content">
        <div class="progress-head">
          <span>${esc(job.phase || "Working")}</span>
          <strong>${progressLabel}</strong>
        </div>
        <div class="progress-track progress-track-large">
          <div style="width: ${job.indeterminate ? 100 : progress}%"></div>
        </div>
        <p>${processed}</p>
      </div>
    </div>
    <div class="working-steps" aria-hidden="true">
      ${steps}
    </div>
  `;
}

async function startJob(path, body, options = {}) {
  if (!progressPulseTimer) startOptimisticProgress(options);
  const job = await postJson(path, body);
  clearProgressPulse();
  let renderedJob = setProgress(job);
  renderWorkingProgress(renderedJob, options);

  for (let pollCount = 0; pollCount < 900; pollCount += 1) {
    await new Promise((resolve) => setTimeout(resolve, 650));
    const current = await apiFetch(`/api/jobs/${encodeURIComponent(job.id)}`);
    renderedJob = setProgress(current);
    renderWorkingProgress(renderedJob, options);

    if (current.status === "complete") return current.result;
    if (current.status === "error") throw new Error(current.error || "Job failed.");
  }

  throw new Error("Timed out waiting for the transfer job.");
}

function partialNote(data) {
  if (!data.playlist?.partialAnalysis) return "";
  return `<div class="trust-note warn">This playlist has ${esc(data.playlist.originalTotalItems)} tracks we could read. We checked the first ${esc(data.playlist.analyzedTrackCount)}. Only those tracks can be added from this result.</div>`;
}

function rowsNote(total, rendered) {
  if (total <= rendered) return "";
  return `<div class="trust-note warn">Showing ${rendered} tracks here. ${total - rendered} more are included in the results.</div>`;
}

function statusLabel(statusValue) {
  if (statusValue === "matched") return "Matched";
  if (statusValue === "needs_review") return "Unsure";
  return "No match";
}

function toneForStatus(statusValue) {
  if (statusValue === "matched") return "ready";
  if (statusValue === "needs_review") return "review";
  return "missing";
}

function renderPreview(data) {
  const singleTrack = isSingleTrack(data);
  const renderedTracks = data.tracks.slice(0, 18);
  const playlistArtwork = {
    albumImageUrl: data.playlist.imageUrl || data.tracks.find((track) => track.albumImageUrl)?.albumImageUrl
  };
  const rows = renderedTracks.map((track, index) => `
    <div class="track-row">
      <div class="track-index">${String(index + 1).padStart(2, "0")}</div>
      ${artworkHtml(track)}
      <div class="track-body">
        <div class="track-title">${esc(track.name)}</div>
        <div class="track-meta">${esc(artistText(track))}${track.album ? " - " + esc(track.album) : ""}</div>
      </div>
      <div class="track-duration">${duration(track.durationMs)}</div>
    </div>
  `).join("");

  results.className = "screen";
  results.innerHTML = `
    <p class="eyebrow">Spotify preview</p>
    <div class="playlist-card">
      ${artworkHtml(playlistArtwork, "big")}
      <div>
        <p class="eyebrow">Spotify ${singleTrack ? "song" : "playlist"}</p>
        <h2 class="playlist-name">${esc(data.playlist.name)}</h2>
        <div class="playlist-meta">
          <span>${singleTrack ? "1 song" : `${data.tracks.length} tracks found`}</span>
        </div>
      </div>
    </div>
    <section class="group-section">
      <h3 class="group-title">${singleTrack ? "Spotify song" : "First tracks"}</h3>
      <div class="track-list">${rows}</div>
    </section>
    ${rowsNote(data.tracks.length, renderedTracks.length)}
  `;
}

function renderMetrics(data) {
  return `
    <div class="metric-grid">
      <div class="metric-card ready"><div class="metric-label">Matched</div><div class="metric-value">${esc(data.summary.confidentMatchCount)}</div></div>
      <div class="metric-card review"><div class="metric-label">Unsure</div><div class="metric-value">${esc(data.summary.needsReviewCount)}</div></div>
      <div class="metric-card missing"><div class="metric-label">No match</div><div class="metric-value">${esc(data.summary.unmatchedCount)}</div></div>
    </div>
  `;
}

function renderCandidateOptions(item) {
  const candidates = item.candidates ?? [];
  if (candidates.length <= 1) return "";

  return `
    <details class="candidate-options">
      <summary>Browse ${candidates.length - 1} other candidate${candidates.length === 2 ? "" : "s"}</summary>
      ${candidates.map((candidate, index) => `
        <div class="candidate-option">
          <div>
            <div class="track-title">${esc(candidate.name)}</div>
            <div class="track-meta">${esc(candidate.artistName)}${candidate.albumName ? " - " + esc(candidate.albumName) : ""}</div>
          </div>
          <button class="mini-action use-candidate" type="button" data-review-action="use-candidate" data-review-index="${item.index}" data-candidate-index="${index}">Use this</button>
        </div>
      `).join("")}
    </details>
  `;
}

function renderMatchRow(item) {
  const source = item.source;
  const candidate = item.appleCandidate;
  const tone = toneForStatus(item.status);
  const approveButton = candidate
    ? `<button class="mini-action approve" type="button" data-review-action="approve" data-review-index="${item.index}">Approve suggested</button>`
    : "";
  const reviewActions = item.status === "needs_review" || item.status === "unmatched"
    ? `<div class="review-actions">${approveButton}<button class="mini-action skip" type="button" data-review-action="skip" data-review-index="${item.index}">Skip track</button></div>${renderCandidateOptions(item)}`
    : "";
  const candidateHtml = candidate
    ? `<div class="candidate-card ${tone}">
        <div class="candidate-label">Apple Music candidate</div>
        <div class="track-title">${esc(candidate.name)}</div>
        <div class="track-meta">${esc(candidate.artistName)}${candidate.albumName ? " - " + esc(candidate.albumName) : ""}</div>
        <div class="track-meta mono">${esc(item.reason || "")}</div>
      </div>`
    : `<div class="candidate-card missing">
        <div class="candidate-label">No match found</div>
        <div class="track-meta">${esc(item.reason || "No candidate selected.")}</div>
      </div>`;

  return `
    <div class="track-row">
      <div class="track-index">${esc(item.index)}</div>
      ${artworkHtml(source)}
      <div class="track-body">
        <div class="track-title">${esc(source.name)}</div>
        <div class="track-meta">${esc(artistText(source))}${source.album ? " - " + esc(source.album) : ""}</div>
        <div class="status-pill ${esc(item.status)}">${statusLabel(item.status)}</div>
        ${candidateHtml}
        ${reviewActions}
      </div>
      <div class="confidence">${percent(item.confidence)}</div>
    </div>
  `;
}

function renderMatchGroup(label, items, tone, renderLimit) {
  if (!items.length) return "";
  const visible = items.slice(0, renderLimit);
  const hiddenCount = items.length - visible.length;
  const more = hiddenCount > 0
    ? `<div class="track-row"><div></div><div></div><div class="track-meta mono">+ ${hiddenCount} more ${esc(label.toLowerCase())} tracks in the results.</div><div></div></div>`
    : "";

  return `
    <section class="group-section ${tone}">
      <h3 class="group-title">${esc(label)} - ${items.length}</h3>
      <div class="track-list">${visible.map(renderMatchRow).join("")}${more}</div>
    </section>
  `;
}

function renderAnalysis(data) {
  const renderedItems = data.items.slice(0, 180);
  const review = renderedItems.filter((item) => item.status === "needs_review");
  const missing = renderedItems.filter((item) => item.status === "unmatched");
  const ready = renderedItems.filter((item) => item.status === "matched");
  const transferNote = data.summary.confidentMatchCount > 0
    ? `<div class="trust-note">Create will add ${data.summary.confidentMatchCount} matched tracks. Unsure tracks stay out unless you choose a match.</div>`
    : `<div class="trust-note warn">No tracks are matched yet. Choose a suggested match for any track you recognize, or try another playlist.</div>`;

  results.className = "screen";
  results.innerHTML = `
    <div class="screen-head">
      <p class="eyebrow">Step 2 of 3 - Matches</p>
      <h2 class="screen-title">${data.summary.confidentMatchCount} matches ready.</h2>
      <p class="screen-copy">We matched ${data.summary.confidentMatchCount} of ${data.items.length} tracks confidently. We are unsure about ${data.summary.needsReviewCount} ${data.summary.needsReviewCount === 1 ? "track" : "tracks"}. We did not find a match for ${data.summary.unmatchedCount}.</p>
    </div>
    ${renderMetrics(data)}
    ${partialNote(data)}
    ${transferNote}
    ${renderMatchGroup("Unsure", review, "review", 32)}
    ${renderMatchGroup("No match found", missing, "missing", 32)}
    ${renderMatchGroup("Matched", ready, "ready", 90)}
    ${rowsNote(data.items.length, renderedItems.length)}
  `;
}

function renderSuccess(data) {
  const notTransferred = data.summary.needsReviewCount + data.summary.unmatchedCount;
  const destinationName = destinationPlaylistName(data);
  const scope = analyzedScopeText(data);
  results.className = "screen";
  results.innerHTML = `
    <div class="success-hero">
      <div class="success-badge">Transfer complete</div>
      <h2 class="success-title">${esc(data.playlist.name)}</h2>
      <div class="success-subtitle">${applePillHtml()} Now in your Apple Music library</div>
    </div>
    <div class="metric-grid success-metrics">
      <div class="metric-card ready"><div class="metric-label">Transferred</div><div class="metric-value">${data.summary.confidentMatchCount}</div></div>
      <div class="metric-card review"><div class="metric-label">Unsure</div><div class="metric-value">${data.summary.needsReviewCount}</div></div>
      <div class="metric-card missing"><div class="metric-label">Not added</div><div class="metric-value">${notTransferred}</div></div>
    </div>
    <div class="receipt-card">
      <div class="receipt-line"><span>Playlist created</span><strong>${esc(destinationName)}</strong></div>
      <div class="receipt-line"><span>Tracks checked</span><strong>${esc(scope)}</strong></div>
      <div class="receipt-line"><span>Tracks transferred</span><strong>${data.summary.confidentMatchCount}</strong></div>
      <div class="receipt-line"><span>Still unsure</span><strong>${data.summary.needsReviewCount}</strong></div>
      <div class="receipt-line"><span>No match or skipped</span><strong>${data.summary.unmatchedCount}</strong></div>
      <div class="receipt-line"><span>Destination</span><strong>Apple Music</strong></div>
    </div>
    <div class="success-next-step">
      ${applePillHtml()}
      <div>
        <strong>Find it in Apple Music</strong>
        <p>Apple Music creates this as a private library playlist. Search your library for <span class="playlist-name-chip">${esc(destinationName)}</span>.</p>
      </div>
    </div>
    <div class="button-row">
      <button class="button-link copy-name-action" type="button" data-copy-playlist-name="${esc(destinationName)}">
        ${applePillHtml()} Copy exact playlist name
      </button>
      <button class="soft-action" type="button" data-start-over="true">Transfer another playlist</button>
    </div>
  `;
}

function errorCopy(error, kind) {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (lower.includes("apple music is not connected") || lower.includes("music user token")) {
    return {
      title: "Apple Music needs permission.",
      body: "Nothing was created yet. Connect Apple Music when you are ready to write this playlist into your library.",
      next: "Tap Create again and allow Apple Music access.",
      showFallback: false
    };
  }

  if (lower.includes("developer token")) {
    return {
      title: "Apple Music is temporarily unavailable.",
      body: "We could not search Apple Music right now.",
      next: "Please try again later.",
      showFallback: false
    };
  }

  if (lower.includes("spotify") || lower.includes("public") || kind === "preview") {
    return {
      title: "We could not read this Spotify link.",
      body: "This link may be private, unavailable, or not a supported Spotify playlist or song.",
      next: "Use the fallback guide below, then paste the new Spotify link here.",
      showFallback: true
    };
  }

  return {
    title: "Something interrupted this transfer.",
    body: "We could not complete this step. Please try again.",
    next: "Nothing was written unless you saw the transfer-complete receipt. You can safely retry.",
    showFallback: false
  };
}

function renderError(error, kind) {
  const copy = errorCopy(error, kind);
  results.className = "result-empty";
  results.innerHTML = `
    <p class="eyebrow">Needs attention</p>
    <h2>${esc(copy.title)}</h2>
    <p>${esc(copy.body)}</p>
    <p><strong>${esc(copy.next)}</strong></p>
  `;
  fallbackGuide.hidden = !copy.showFallback;
}

async function updateReviewDecision(index, action, candidateIndex = null) {
  if (!state.analysis || !state.transferId) {
    setStatus("Analyze the playlist again before reviewing tracks.", "error");
    clearStoredTransfer();
    return;
  }

  setBusy(true, "Saving review decision...");
  const startedAt = performance.now();

  try {
    const data = await apiFetch(
      `/api/transfers/${encodeURIComponent(state.transferId)}/items/${encodeURIComponent(index)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, candidateIndex })
      }
    );

    adoptAnalysis(data);
    renderAnalysis(data);
    refreshActions();

    if (action === "use-candidate") showToast("Candidate selected.", "success");
    if (action === "approve") showToast("Track approved.", "success");
    if (action === "skip") showToast("Track skipped.", "info");
    setStatus("Your choice is saved.");
    trackEvent("review_decision_succeeded", {
      ...summaryProperties(data),
      durationMs: elapsedMs(startedAt),
      reviewAction: action,
      itemIndex: index,
      candidateIndex
    });
  } catch (error) {
    setStatus("We could not save that choice. Please try again.", "error");
    showToast("Review was not saved.", "error");
    trackEvent("review_decision_failed", {
      durationMs: elapsedMs(startedAt),
      errorCategory: "review_decision",
      errorMessage: errorMessage(error),
      reviewAction: action,
      itemIndex: index,
      candidateIndex
    });
  } finally {
    setBusy(false);
  }
}

async function previewPlaylist() {
  if (state.busy) return;
  input.blur();
  const startedAt = performance.now();
  trackEvent("preview_started", { sourceSurface: formStartSource });

  const submittedInput = input.value;
  let normalizedInput;
  try {
    normalizedInput = normalizeSpotifyInput(input.value);
  } catch (error) {
    const failure = previewFailureDetails(error);
    setInputFeedback(failure.message, "error");
    setStatus("Fix the Spotify link above, then try Preview again.", "error");
    fallbackGuide.hidden = !failure.showFallback;
    trackEvent("preview_failed", {
      durationMs: elapsedMs(startedAt),
      errorCategory: failure.category,
      errorCode: failure.code,
      sourceSurface: formStartSource,
      inputKind: "invalid"
    });
    input.focus();
    refreshActions();
    return;
  }

  const value = normalizedInput.value;
  input.value = value;
  setInputFeedback("");
  fallbackGuide.hidden = true;
  resetProgress();
  setBusy(true, "Reading public Spotify link...");
  startOptimisticProgress({ kind: "preview" });
  revealResult();

  try {
    const data = await postJson("/api/spotify/public-playlist-preview", { input: value });
    state.preview = data;
    state.previewInput = value;
    state.analysis = null;
    state.analysisInput = null;
    clearStoredTransfer();
    resetProgress();
    renderPreview(data);
    revealResult();
    setStatus(isSingleTrack(data) ? "Song loaded. Next: find its Apple Music match." : "Playlist loaded. Next: analyze Apple Music matches.");
    trackEvent("preview_succeeded", {
      ...summaryProperties(data),
      durationMs: elapsedMs(startedAt),
      inputKind: normalizedInput.kind,
      sourceSurface: formStartSource
    });
  } catch (error) {
    const failure = previewFailureDetails(error);
    input.value = submittedInput;
    state.preview = null;
    state.previewInput = null;
    state.analysis = null;
    state.analysisInput = null;
    clearStoredTransfer();
    resetProgress();
    renderStartState({ hasInput: true });
    setInputFeedback(failure.message, "error");
    input.scrollIntoView({ block: "center" });
    setStatus("Preview did not complete. Nothing was moved; you can safely retry.", "error");
    fallbackGuide.hidden = !failure.showFallback;
    trackEvent("preview_failed", {
      durationMs: elapsedMs(startedAt),
      errorCategory: failure.category,
      errorCode: failure.code,
      inputKind: normalizedInput.kind,
      sourceSurface: formStartSource
    });
  } finally {
    setBusy(false);
  }
}

async function analyzeMatches() {
  if (state.busy) return;
  const value = input.value.trim();
  if (!value) return;

  fallbackGuide.hidden = true;
  setBusy(true, "Matching with Apple Music. Large playlists can take a minute.");
  startOptimisticProgress({ kind: "analysis" });
  revealResult();
  const startedAt = performance.now();
  trackEvent("analysis_started");

  try {
    if (!(await ensureDeveloperTokenForAnalysis())) {
      resetProgress();
      if (state.preview) renderPreview(state.preview);
      return;
    }

    const data = await startJob("/api/transfers/analyze-public-job", {
      input: value,
      limit: analysisLimit.value
    }, {
      kind: "analysis"
    });
    adoptAnalysis(data);
    renderAnalysis(data);
    resetProgress();
    revealResult();
    setStatus("Your matches are ready. Review them before creating your playlist.");
    trackEvent("analysis_succeeded", {
      ...summaryProperties(data),
      durationMs: elapsedMs(startedAt)
    });
  } catch (error) {
    resetProgress();
    setStatus("We could not finish matching this playlist.", "error");
    renderError(error, "analysis");
    trackEvent("analysis_failed", {
      durationMs: elapsedMs(startedAt),
      errorCategory: "apple_music_match",
      errorMessage: errorMessage(error)
    });
  } finally {
    setBusy(false);
  }
}

async function createPlaylist() {
  if (state.busy || !canCreate()) return;
  const value = input.value.trim();
  if (!value || !state.analysis) return;
  setBusy(true);
  const startedAt = performance.now();
  trackEvent("transfer_create_started", {
    ...summaryProperties(state.analysis),
    appleConnected: hasAppleMusicConnection()
  });

  if (!(await ensureAppleMusicForCreate())) {
    setBusy(false);
    renderAnalysis(state.analysis);
    refreshActions();
    revealResult();
    setStatus("Nothing was created. Your matches are saved. Tap Create to try again.");
    trackEvent("transfer_create_failed", {
      ...summaryProperties(state.analysis),
      durationMs: elapsedMs(startedAt),
      errorCategory: "apple_music_not_connected",
      errorMessage: "Apple Music connection skipped.",
      appleConnected: false
    });
    return;
  }

  fallbackGuide.hidden = true;
  setBusy(true, "Creating Apple Music playlist from ready tracks...");

  try {
    const appleCreatePayload = {
      userToken: state.appleUserToken || readStoredAppleUserToken(),
      storefront: state.appleSession?.storefront || "us"
    };
    const data = state.transferId
      ? await startJob(`/api/transfers/${encodeURIComponent(state.transferId)}/create-job`, appleCreatePayload, {
          kind: "create"
        })
      : await startJob("/api/transfers/create-public-job", {
          input: value,
          limit: analysisLimit.value,
          analysis: state.analysis,
          ...appleCreatePayload
        }, {
          kind: "create"
        });

    adoptAnalysis(data);
    renderSuccess(data);
    resetProgress();
    setStatus("Transfer complete.");
    showToast("Playlist created.", "success");
    trackEvent("transfer_create_succeeded", {
      ...summaryProperties(data),
      durationMs: elapsedMs(startedAt),
      appleConnected: true
    });
  } catch (error) {
    resetProgress();
    setStatus("We could not create the Apple Music playlist.", "error");
    renderAnalysis(state.analysis);
    revealResult();
    trackEvent("transfer_create_failed", {
      ...summaryProperties(state.analysis),
      durationMs: elapsedMs(startedAt),
      errorCategory: "apple_music_create",
      errorMessage: errorMessage(error),
      appleConnected: hasAppleMusicConnection()
    });
  } finally {
    setBusy(false);
  }
}

async function restoreStoredTransfer() {
  const transferId = readStoredTransferId();
  if (!transferId) return;

  try {
    setStatus("Restoring your saved transfer...");
    const data = await apiFetch(`/api/transfers/${encodeURIComponent(transferId)}`);
    adoptAnalysis(data);

    if (data.createdApplePlaylistId) {
      renderSuccess(data);
      setStatus("Restored your completed transfer receipt.");
    } else {
      renderAnalysis(data);
      setStatus("Restored your last transfer and saved choices.");
    }
  } catch (error) {
    clearStoredTransfer();
    renderStartState();
    setStatus("Previous transfer could not be restored. Start a new analysis when ready.");
  } finally {
    refreshActions();
  }
}

function startAnotherTransfer() {
  input.value = "";
  state.preview = null;
  state.previewInput = null;
  state.analysis = null;
  state.analysisInput = null;
  clearStoredTransfer();
  formStartTracked = false;
  formStartSource = "unknown";
  setInputFeedback("");
  fallbackGuide.hidden = true;
  resetProgress();
  renderStartState();
  setStatus("Paste a playlist or song link to begin.");
  refreshActions();
  input.focus();
}

async function initialize() {
  renderAppleSession();
  if (readStoredTransferId()) {
    renderStoredTransferPrompt();
    setStatus("");
  }
  refreshActions();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  previewPlaylist();
});

input.addEventListener("input", (event) => {
  const hasInput = Boolean(input.value.trim());
  if (hasInput && !formStartTracked) {
    formStartTracked = true;
    formStartSource = event.inputType === "insertFromPaste" ? "paste" : "typing";
    trackEvent("transfer_form_started", {
      sourceSurface: formStartSource
    });
  } else if (!hasInput) {
    formStartTracked = false;
    formStartSource = "unknown";
  }
  setInputFeedback("");
  state.preview = null;
  state.previewInput = null;
  state.analysis = null;
  state.analysisInput = null;
  clearStoredTransfer();
  fallbackGuide.hidden = true;
  resetProgress();
  renderStartState({ hasInput });
  setStatus(hasInput ? "New link ready. Select Preview to continue." : "Paste a playlist or song link to begin.");
  refreshActions();
});

analyzeButton.addEventListener("click", analyzeMatches);
createButton.addEventListener("click", createPlaylist);
connectAppleButton.addEventListener("click", toggleAppleMusicConnection);

results.addEventListener("click", async (event) => {
  const startTransfer = event.target instanceof Element ? event.target.closest("[data-start-transfer]") : null;
  if (startTransfer) {
    input.scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus({ preventScroll: true });
    return;
  }

  const restoreTransfer = event.target instanceof Element ? event.target.closest("[data-restore-transfer]") : null;
  if (restoreTransfer) {
    await restoreStoredTransfer();
    return;
  }

  const startOver = event.target instanceof Element ? event.target.closest("[data-start-over]") : null;
  if (startOver) {
    startAnotherTransfer();
    return;
  }

  const copyPlaylistName = event.target instanceof Element ? event.target.closest("[data-copy-playlist-name]") : null;
  if (copyPlaylistName) {
    const playlistName = copyPlaylistName.dataset.copyPlaylistName || "";
    try {
      await copyTextToClipboard(playlistName);
      showToast("Playlist name copied.", "success");
      setStatus("Playlist name copied. Search this exact name inside your Apple Music library.");
    } catch (error) {
      showToast("Could not copy playlist name.", "error");
      setStatus("We could not copy the playlist name. You can select it manually instead.", "error");
    }
    return;
  }

  const target = event.target instanceof Element ? event.target.closest("[data-review-action]") : null;
  if (!target) return;

  await updateReviewDecision(
    Number(target.dataset.reviewIndex),
    target.dataset.reviewAction,
    target.dataset.candidateIndex == null ? null : Number(target.dataset.candidateIndex)
  );
});

initialize();

import {
  createDirectMessage,
  createPresenceSubscribe,
  createTypingIndicator,
  deliveryStatusName,
  statusName,
} from "./protocol/packets.js";
import { createStore } from "./state/store.js";
import { WebTransportClient } from "./transport/webtransport-client.js";
import { renderApp } from "./ui/render.js";
import { createId } from "./utils/id.js";

const PROFILE_KEY = "quic-chat-profile-v1";
const CONTACTS_KEY = "quic-chat-contacts-v1";
const MAX_MEDIA_BYTES = 12 * 1024 * 1024;

const profile = getOrCreateProfile();
const initialContacts = loadContacts();
const initialState = {
  connection: "disconnected",
  sessionId: "",
  profile,
  contacts: initialContacts,
  activeContactId: "",
  messages: [],
  typing: [],
  searchQuery: "",
};

const store = createStore(initialState);
let typingTimer = null;
let typingActive = false;
let mediaRecorder = null;
let recordingStream = null;
let recordingChunks = [];

const client = new WebTransportClient({
  onStatusChange(status) {
    store.update({ connection: status });
    if (status === "disconnected" || status === "failed") {
      markContactsOffline();
    }
    if (status === "unsupported") {
      appendSystemMessage("This browser does not expose WebTransport. Use a Chromium-based browser.");
    }
    if (status === "failed") {
      appendSystemMessage("Connection failed. Check the gateway URL and local certificate.");
    }
  },
  onPacket(packet) {
    handlePacket(packet);
  },
});

const elements = {
  gatewayUrl: document.querySelector("#gatewayUrl"),
  connectionLabel: document.querySelector("#connectionLabel"),
  statusDot: document.querySelector("#statusDot"),
  ownUsername: document.querySelector("#ownUsername"),
  ownAvatar: document.querySelector("#ownAvatar"),
  copyUserIdButton: document.querySelector("#copyUserIdButton"),
  resetProfileButton: document.querySelector("#resetProfileButton"),
  addFriendForm: document.querySelector("#addFriendForm"),
  addFriendToggle: document.querySelector("#add-friend"),
  mobChatToggle: document.querySelector("#mob-chat"),
  friendId: document.querySelector("#friendId"),
  friendName: document.querySelector("#friendName"),
  searchInput: document.querySelector("#searchInput"),
  contactCount: document.querySelector("#contactCount"),
  contactList: document.querySelector("#contactList"),
  chatPanel: document.querySelector(".chat"),
  activeName: document.querySelector("#activeName"),
  activeStatus: document.querySelector("#activeStatus"),
  activeAvatar: document.querySelector("#activeAvatar"),
  messageList: document.querySelector("#messageList"),
  typingIndicator: document.querySelector("#typingIndicator"),
  messageForm: document.querySelector("#messageForm"),
  messageInput: document.querySelector("#messageInput"),
  mediaInput: document.querySelector("#mediaInput"),
  attachButton: document.querySelector("#attachButton"),
  recordButton: document.querySelector("#recordButton"),
  recordingStatus: document.querySelector("#recordingStatus"),
  stopRecordingButton: document.querySelector("#stopRecordingButton"),
};

elements.gatewayUrl.value = window.QUIC_CHAT_CONFIG?.gatewayUrl ?? elements.gatewayUrl.value;

store.subscribe((state) => renderApp(elements, state));
renderApp(elements, store.getState());

void connectProfile();

elements.addFriendForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const userId = elements.friendId.value.trim();
  if (!userId) {
    elements.friendId.focus();
    return;
  }
  if (userId === store.getState().profile?.userId) {
    appendSystemMessage("That is your own user ID.");
    return;
  }

  const displayName = elements.friendName.value.trim() || shortUserId(userId);
  upsertContact({ userId, name: displayName, avatarUrl: "", status: "offline" }, true);
  elements.friendId.value = "";
  elements.friendName.value = "";

  if (elements.addFriendToggle) {
    elements.addFriendToggle.checked = false;
  }

  await subscribePresence();
});

elements.contactList.addEventListener("click", (event) => {
  const item = event.target.closest(".conv");
  if (!item) return;
  selectContact(item.dataset.userId);
  if (elements.mobChatToggle && window.matchMedia("(max-width: 720px)").matches) {
    elements.mobChatToggle.checked = true;
  }
});

if (elements.searchInput) {
  elements.searchInput.addEventListener("input", () => {
    store.update({ searchQuery: elements.searchInput.value });
  });
}

elements.messageForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const state = store.getState();
  const contact = activeContact(state);
  const body = elements.messageInput.value.trim();
  if (!body) return;
  if (!contact) {
    appendSystemMessage("Add or choose a friend first.");
    return;
  }
  if (!client.connected && !(await connectProfile())) {
    return;
  }

  await sendTyping(false);
  await send(
    createDirectMessage({
      toUserId: contact.userId,
      body,
      sessionId: client.sessionId,
    }),
  );
  elements.messageInput.value = "";
});

elements.attachButton.addEventListener("click", () => {
  const contact = activeContact(store.getState());
  if (!contact) {
    appendSystemMessage("Select a chat before sending media.");
    return;
  }
  elements.mediaInput.click();
});

const currentVoice = { audio: null, voice: null };

elements.messageList.addEventListener("click", (event) => {
  const photo = event.target.closest("[data-action='lightbox']");
  if (photo) {
    event.preventDefault();
    const photoLinks = Array.from(
      elements.messageList.querySelectorAll("[data-action='lightbox']"),
    );
    const images = photoLinks.map((link) => {
      const img = link.querySelector("img");
      return {
        src: img?.src || link.getAttribute("href") || "",
        alt: img?.alt || "",
      };
    });
    const startIndex = Math.max(0, photoLinks.indexOf(photo));
    openLightbox(images, startIndex);
    return;
  }

  const playBtn = event.target.closest(".voice .play");
  if (playBtn) {
    event.preventDefault();
    const voice = playBtn.closest(".voice");
    const audio = voice?.querySelector("audio[data-role='audio']");
    if (!voice || !audio) return;
    toggleVoicePlayback(voice, audio);
  }
});

function toggleVoicePlayback(voice, audio) {
  if (currentVoice.audio && currentVoice.audio !== audio) {
    stopVoice(currentVoice.voice, currentVoice.audio);
  }

  if (audio.paused) {
    bindVoiceProgress(voice, audio);
    audio.play().then(() => {
      voice.classList.add("playing");
      currentVoice.audio = audio;
      currentVoice.voice = voice;
    }).catch((error) => {
      console.error("voice playback failed", error);
    });
  } else {
    audio.pause();
    voice.classList.remove("playing");
    if (currentVoice.audio === audio) {
      currentVoice.audio = null;
      currentVoice.voice = null;
    }
  }
}

function bindVoiceProgress(voice, audio) {
  if (audio.dataset.progressBound === "1") return;
  audio.dataset.progressBound = "1";

  const durEl = voice.querySelector("[data-role='dur']");
  const bars = voice.querySelectorAll(".wave span");

  const update = () => {
    const total = audio.duration;
    const elapsed = audio.currentTime || 0;
    if (Number.isFinite(total) && total > 0) {
      const remaining = Math.max(0, total - elapsed);
      if (durEl) durEl.textContent = formatVoiceTime(remaining);
      if (bars.length > 0) {
        const playedCount = Math.floor((elapsed / total) * bars.length);
        bars.forEach((bar, i) => {
          bar.classList.toggle("played", i < playedCount);
        });
      }
    } else if (durEl) {
      durEl.textContent = formatVoiceTime(elapsed);
    }
  };

  audio.addEventListener("timeupdate", update);
  audio.addEventListener("ended", () => {
    voice.classList.remove("playing");
    bars.forEach((b) => b.classList.remove("played"));
    if (durEl) {
      durEl.textContent = formatVoiceTime(
        Number.isFinite(audio.duration) ? audio.duration : 0,
      );
    }
    try { audio.currentTime = 0; } catch { /* noop */ }
    if (currentVoice.audio === audio) {
      currentVoice.audio = null;
      currentVoice.voice = null;
    }
  });
}

function stopVoice(voice, audio) {
  if (!audio) return;
  audio.pause();
  try { audio.currentTime = 0; } catch { /* noop */ }
  if (voice) {
    voice.classList.remove("playing");
    voice
      .querySelectorAll(".wave span")
      .forEach((b) => b.classList.remove("played"));
    const durEl = voice.querySelector("[data-role='dur']");
    if (durEl) {
      durEl.textContent = formatVoiceTime(
        Number.isFinite(audio.duration) ? audio.duration : 0,
      );
    }
  }
  if (currentVoice.audio === audio) {
    currentVoice.audio = null;
    currentVoice.voice = null;
  }
}

function formatVoiceTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

const lightboxState = { images: [], index: 0 };

function openLightbox(images, index = 0) {
  const list = Array.isArray(images)
    ? images
    : images
      ? [images]
      : [];
  if (list.length === 0) return;

  lightboxState.images = list;
  lightboxState.index = Math.min(Math.max(0, index), list.length - 1);

  ensureLightbox();
  updateLightboxView();
  document.getElementById("inline-lightbox").classList.add("open");
}

function ensureLightbox() {
  if (document.getElementById("inline-lightbox")) return;

  const lightbox = document.createElement("div");
  lightbox.id = "inline-lightbox";
  lightbox.className = "inline-lightbox";
  lightbox.innerHTML = `
    <div class="lb-bar">
      <span class="lb-counter">
        <span data-role="lb-current">1</span> / <span data-role="lb-total">1</span>
      </span>
      <button type="button" class="lb-close" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
    <button type="button" class="lb-nav lb-prev" aria-label="Previous image">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
           stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M15 6 9 12l6 6" />
      </svg>
    </button>
    <img alt="" data-role="lb-image" />
    <button type="button" class="lb-nav lb-next" aria-label="Next image">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
           stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 6 15 12l-6 6" />
      </svg>
    </button>
  `;
  document.body.appendChild(lightbox);

  lightbox.addEventListener("click", (event) => {
    if (event.target.closest(".lb-prev")) {
      navigateLightbox(-1);
      return;
    }
    if (event.target.closest(".lb-next")) {
      navigateLightbox(1);
      return;
    }
    if (
      event.target === lightbox ||
      event.target.closest(".lb-close") ||
      event.target.matches("img[data-role='lb-image']")
    ) {
      closeLightbox();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (!lightbox.classList.contains("open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeLightbox();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      navigateLightbox(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      navigateLightbox(1);
    }
  });
}

function navigateLightbox(delta) {
  const { images } = lightboxState;
  if (images.length === 0) return;
  lightboxState.index =
    (lightboxState.index + delta + images.length) % images.length;
  updateLightboxView();
}

function updateLightboxView() {
  const lightbox = document.getElementById("inline-lightbox");
  if (!lightbox) return;
  const { images, index } = lightboxState;
  const item = images[index];
  if (!item) return;

  const img = lightbox.querySelector("img[data-role='lb-image']");
  img.src = item.src;
  img.alt = item.alt || "";

  const current = lightbox.querySelector("[data-role='lb-current']");
  const total = lightbox.querySelector("[data-role='lb-total']");
  if (current) current.textContent = String(index + 1);
  if (total) total.textContent = String(images.length);

  const multi = images.length > 1;
  lightbox.classList.toggle("has-many", multi);
}

function closeLightbox() {
  const lightbox = document.getElementById("inline-lightbox");
  if (lightbox) lightbox.classList.remove("open");
}

elements.mediaInput.addEventListener("change", async () => {
  const files = Array.from(elements.mediaInput.files ?? []);
  elements.mediaInput.value = "";
  if (files.length === 0) return;
  await sendMediaFiles(files);
});

elements.recordButton.addEventListener("click", async () => {
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
    return;
  }
  await startRecording();
});

elements.stopRecordingButton.addEventListener("click", () => {
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
  }
});

elements.messageInput.addEventListener("input", () => {
  const contact = activeContact(store.getState());
  if (!client.connected || !contact) {
    return;
  }

  if (!typingActive) {
    typingActive = true;
    void sendTyping(true);
  }

  window.clearTimeout(typingTimer);
  typingTimer = window.setTimeout(() => {
    typingActive = false;
    void sendTyping(false);
  }, 900);
});

elements.copyUserIdButton.addEventListener("click", copyUserId);

elements.resetProfileButton.addEventListener("click", async () => {
  await client.close();
  localStorage.removeItem(CONTACTS_KEY);
  const profile = createProfile();
  saveProfile(profile);
  store.update({
    connection: "disconnected",
    sessionId: "",
    profile,
    contacts: [],
    activeContactId: "",
    messages: [],
    typing: [],
    searchQuery: "",
  });
  if (elements.searchInput) elements.searchInput.value = "";
  if (elements.mobChatToggle) elements.mobChatToggle.checked = false;
  await connectProfile();
});

async function connectProfile() {
  const state = store.getState();
  if (!state.profile) return false;
  if (client.connected) return true;

  const connected = await client.connect({
    url: elements.gatewayUrl.value.trim(),
    username: state.profile.username,
    userId: state.profile.userId,
    avatarUrl: state.profile.avatarUrl,
  });
  if (connected) {
    await subscribePresence();
  }
  return connected;
}

async function subscribePresence() {
  if (!client.connected) return;
  markContactsOffline();
  const userIds = store.getState().contacts.map((contact) => contact.userId);
  await send(createPresenceSubscribe({ userIds, sessionId: client.sessionId }));
}

async function send(packet) {
  try {
    await client.sendPacket(packet);
  } catch (error) {
    console.error("failed to send packet", error);
    appendSystemMessage("Packet send failed. Reconnect and try again.");
  }
}

async function sendMediaFiles(files) {
  const contact = activeContact(store.getState());
  if (!contact) {
    appendSystemMessage("Select a chat before sending files.");
    return;
  }

  const caption = elements.messageInput.value.trim();
  const groupId = files.length > 1 ? createId("g") : null;

  let sentAny = false;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const body = groupId
      ? encodeGroupBody(groupId, i, files.length, i === 0 ? caption : "")
      : i === 0
        ? caption
        : "";
    const sent = await sendMediaFile(file, body);
    sentAny = sentAny || sent;
  }

  if (sentAny) {
    elements.messageInput.value = "";
  }
}

const GROUP_BODY_RE = /^\[\[GROUP:([^:\]]+):(\d+):(\d+)\]\]([\s\S]*)$/;

function encodeGroupBody(groupId, index, total, caption) {
  return `[[GROUP:${groupId}:${index}:${total}]]${caption || ""}`;
}

function parseGroupBody(body) {
  if (!body) return null;
  const match = body.match(GROUP_BODY_RE);
  if (!match) return null;
  return {
    id: match[1],
    index: Number(match[2]),
    total: Number(match[3]),
    caption: match[4] || "",
  };
}

async function sendMediaFile(file, body = "") {
  const contact = activeContact(store.getState());
  if (!contact) {
    appendSystemMessage("Select a chat before sending files.");
    return false;
  }
  if (file.size > MAX_MEDIA_BYTES) {
    appendSystemMessage(`${file.name || "File"} is too large. Keep files under ${Math.floor(MAX_MEDIA_BYTES / 1024 / 1024)} MB.`);
    return false;
  }
  if (!client.connected && !(await connectProfile())) {
    return false;
  }

  const mediaData = new Uint8Array(await file.arrayBuffer());
  await send(
    createDirectMessage({
      toUserId: contact.userId,
      body,
      sessionId: client.sessionId,
      mediaData,
      mediaMimeType: file.type || "application/octet-stream",
      mediaFileName: file.name || "attachment",
    }),
  );
  return true;
}

async function startRecording() {
  const contact = activeContact(store.getState());
  if (!contact) {
    appendSystemMessage("Select a chat before recording audio.");
    return;
  }
  if (!("MediaRecorder" in window) || !navigator.mediaDevices?.getUserMedia) {
    appendSystemMessage("Audio recording is not available in this browser.");
    return;
  }

  try {
    recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordingChunks = [];
    mediaRecorder = new MediaRecorder(recordingStream);
    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        recordingChunks.push(event.data);
      }
    });
    mediaRecorder.addEventListener("stop", () => {
      void finishRecording();
    });
    mediaRecorder.start();
    setRecordingUI(true);
  } catch (error) {
    console.error("audio recording failed", error);
    appendSystemMessage("Microphone permission was not granted.");
    setRecordingUI(false);
    stopRecordingTracks();
  }
}

async function finishRecording() {
  setRecordingUI(false);

  const mimeType = mediaRecorder?.mimeType || "audio/webm";
  const blob = new Blob(recordingChunks, { type: mimeType });
  mediaRecorder = null;
  recordingChunks = [];
  stopRecordingTracks();

  if (blob.size === 0) return;
  const sent = await sendMediaFile(
    new File([blob], `voice-${Date.now()}.webm`, { type: mimeType }),
    elements.messageInput.value.trim(),
  );
  if (sent) {
    elements.messageInput.value = "";
  }
}

function setRecordingUI(isRecording) {
  elements.messageForm.classList.toggle("recording", isRecording);
  elements.recordButton.classList.toggle("recording", isRecording);
  elements.recordButton.hidden = isRecording;
  elements.recordButton.setAttribute("aria-label", isRecording ? "Recording audio" : "Record audio");
  elements.recordButton.title = isRecording ? "Recording audio" : "Record audio";
  elements.recordingStatus.hidden = !isRecording;
  elements.stopRecordingButton.hidden = !isRecording;
}

function stopRecordingTracks() {
  if (recordingStream) {
    for (const track of recordingStream.getTracks()) {
      track.stop();
    }
    recordingStream = null;
  }
}

async function sendTyping(isTyping) {
  const contact = activeContact(store.getState());
  if (!contact) return;
  await send(
    createTypingIndicator({
      toUserId: contact.userId,
      isTyping,
      sessionId: client.sessionId,
    }),
  );
}

function handlePacket(packet) {
  if (packet.payload.serverHello) {
    const hello = packet.payload.serverHello;
    store.update({
      sessionId: hello.sessionId,
      profile: {
        userId: hello.userId,
        username: hello.username || store.getState().profile?.username || "",
        avatarUrl: hello.avatarUrl || store.getState().profile?.avatarUrl || "",
      },
    });
    return;
  }

  if (packet.payload.directMessage) {
    handleDirectMessage(packet.payload.directMessage);
    return;
  }

  if (packet.payload.deliveryAck) {
    handleDeliveryAck(packet.payload.deliveryAck);
    return;
  }

  if (packet.payload.presenceUpdate) {
    handlePresence(packet.payload.presenceUpdate);
    return;
  }

  if (packet.payload.typingIndicator) {
    handleTyping(packet.payload.typingIndicator);
    return;
  }

  if (packet.payload.error) {
    appendSystemMessage(packet.payload.error.message || packet.payload.error.code);
  }
}

function handleDirectMessage(message) {
  const state = store.getState();
  const isOwn = message.fromUserId === state.profile?.userId;
  const peerUserId = isOwn ? message.toUserId : message.fromUserId;

  if (!isOwn) {
    upsertContact(
      {
        userId: message.fromUserId,
        name: message.fromUsername || shortUserId(message.fromUserId),
        avatarUrl: message.fromAvatarUrl,
        status: "online",
        unread: message.fromUserId !== state.activeContactId,
      },
      false,
    );
  }

  const groupMeta = parseGroupBody(message.body);
  const body = groupMeta ? groupMeta.caption : message.body;

  store.update({
    messages: [
      ...store.getState().messages,
      {
        id: message.messageId,
        peerUserId,
        senderId: message.fromUserId,
        senderName: isOwn ? state.profile.username : message.fromUsername,
        avatarUrl: message.fromAvatarUrl,
        body,
        media: createMedia(message),
        group: groupMeta
          ? {
              id: groupMeta.id,
              index: groupMeta.index,
              total: groupMeta.total,
            }
          : null,
        sentAt: message.sentAtUnixMs,
        isOwn,
      },
    ],
  });
}

function handleDeliveryAck(ack) {
  const status = deliveryStatusName(ack.status);
  if (status === "delivered") return;
  appendSystemMessage(ack.detail || `Message ${status}.`, ack.toUserId);
}

function createMedia(message) {
  if (!message.mediaData?.byteLength) {
    return null;
  }
  const mimeType = message.mediaMimeType || "application/octet-stream";
  const blob = new Blob([message.mediaData], { type: mimeType });
  return {
    url: URL.createObjectURL(blob),
    mimeType,
    fileName: message.mediaFileName || "attachment",
    size: message.mediaData.byteLength,
  };
}

function handlePresence(update) {
  const state = store.getState();
  if (update.userId === state.profile?.userId) {
    return;
  }

  upsertContact({
    userId: update.userId,
    name: update.username || shortUserId(update.userId),
    avatarUrl: update.avatarUrl,
    status: statusName(update.status),
  });
}

function handleTyping(update) {
  const state = store.getState();
  if (update.userId === state.profile?.userId) {
    return;
  }

  const key = update.userId;
  const next = state.typing.filter((entry) => entry.userId !== key);
  if (update.isTyping) {
    next.push({
      userId: update.userId,
      username: update.username,
    });
  }

  store.update({ typing: next });

  if (update.isTyping) {
    window.setTimeout(() => {
      const current = store.getState();
      store.update({
        typing: current.typing.filter((entry) => entry.userId !== key),
      });
    }, 1400);
  }
}

function appendSystemMessage(body, peerUserId = store.getState().activeContactId) {
  if (!body) return;
  const state = store.getState();
  store.update({
    messages: [
      ...state.messages,
      {
        id: createId(),
        peerUserId,
        type: "system",
        body,
        sentAt: Date.now(),
      },
    ],
  });
}

function upsertContact(contact, activate = false) {
  const state = store.getState();
  const existing = state.contacts.find((item) => item.userId === contact.userId);
  const activeContactId = activate ? contact.userId : state.activeContactId;
  const merged = {
    userId: contact.userId,
    name: contact.name || existing?.name || shortUserId(contact.userId),
    avatarUrl: contact.avatarUrl || existing?.avatarUrl || "",
    status: contact.status || existing?.status || "offline",
    unread: activate ? false : (contact.unread ?? existing?.unread ?? false),
  };
  const contacts = [...state.contacts.filter((item) => item.userId !== contact.userId), merged].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  saveContacts(contacts);
  store.update({
    contacts,
    activeContactId,
  });
}

function selectContact(userId) {
  const state = store.getState();
  const contacts = state.contacts.map((contact) =>
    contact.userId === userId ? { ...contact, unread: false } : contact,
  );
  saveContacts(contacts);
  store.update({ contacts, activeContactId: userId });
}

function markContactsOffline() {
  const state = store.getState();
  const contacts = state.contacts.map((contact) => ({
    ...contact,
    status: "offline",
  }));
  store.update({ contacts, typing: [] });
}

function activeContact(state) {
  return state.contacts.find((contact) => contact.userId === state.activeContactId);
}

async function copyUserId() {
  const userId = store.getState().profile?.userId;
  if (!userId) return;
  try {
    await navigator.clipboard.writeText(userId);
    appendSystemMessage("Your user ID was copied.");
  } catch {
    appendSystemMessage(userId);
  }
}

function getOrCreateProfile() {
  const existing = readJSON(PROFILE_KEY, null);
  if (existing?.userId) {
    return existing;
  }

  const profile = createProfile();
  saveProfile(profile);
  return profile;
}

function createProfile() {
  const userId = createId("user");
  const username = `User ${shortUserId(userId)}`;
  return {
    userId,
    username,
    avatarUrl: createCartoonAvatarUrl(userId),
  };
}

function saveProfile(profile) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

function loadContacts() {
  return readJSON(CONTACTS_KEY, []);
}

function saveContacts(contacts) {
  localStorage.setItem(CONTACTS_KEY, JSON.stringify(contacts));
}

function readJSON(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function shortUserId(userId) {
  return userId.replace(/^user_/, "").slice(0, 8) || "Friend";
}

function createCartoonAvatarUrl(username) {
  const seed = encodeURIComponent(`${username}-${createId("avatar")}`);
  return `https://api.dicebear.com/9.x/adventurer/svg?seed=${seed}&backgroundColor=b6e3f4,c0aede,d1d4f9,ffd5dc,ffdfbf`;
}

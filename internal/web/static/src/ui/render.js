export function renderApp(elements, state) {
  const contact = activeContact(state);

  document.body.dataset.mode = "chat";
  renderProfile(elements, state);
  renderContacts(elements, state);
  renderChat(elements, state, contact);
  renderMessages(elements, state, contact);
  renderTyping(elements, state, contact);
}

function renderProfile(elements, state) {
  const profile = state.profile;
  if (!profile) return;

  elements.ownUsername.textContent = profile.username;
  const avatar = avatarNode(
    profile.username,
    profile.avatarUrl,
    "ownAvatar",
    "avatar self-avatar",
  );
  elements.ownAvatar.replaceWith(avatar);
  elements.ownAvatar = avatar;

  elements.connectionLabel.textContent = state.connection;
  if (elements.statusDot) {
    elements.statusDot.dataset.status = state.connection;
  }
}

function renderContacts(elements, state) {
  elements.contactCount.textContent = String(state.contacts.length);

  const query = (state.searchQuery || "").trim().toLowerCase();
  const filtered = query
    ? state.contacts.filter(
        (contact) =>
          contact.name.toLowerCase().includes(query) ||
          contact.userId.toLowerCase().includes(query),
      )
    : state.contacts;

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "conv-empty";
    if (state.contacts.length === 0) {
      empty.innerHTML =
        "<strong>No friends yet</strong>Tap the + button to add a friend by their user ID.";
    } else {
      empty.innerHTML = `<strong>No matches</strong>Nothing matched "${escapeHtml(query)}".`;
    }
    elements.contactList.replaceChildren(empty);
    return;
  }

  elements.contactList.replaceChildren(
    ...filtered.map((contact) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `conv${contact.userId === state.activeContactId ? " active" : ""}${contact.unread ? " unread" : ""}`;
      item.dataset.userId = contact.userId;

      const isOnline = (contact.status ?? "offline") === "online";
      const lastMessage = lastMessageFor(state, contact.userId);
      const isTyping = state.typing.some(
        (entry) => entry.userId === contact.userId,
      );
      const previewText = isTyping
        ? "is typing..."
        : lastMessage
          ? messagePreview(lastMessage)
          : (contact.status ?? "offline");
      const previewClass = `conv-preview${isTyping ? " typing" : ""}`;
      const timeText = lastMessage ? formatTime(lastMessage.sentAt) : "";

      item.innerHTML = `
        <div class="conv-avatar">
          ${avatarMarkup(contact.name, contact.avatarUrl, "")}
          <span class="dot${isOnline ? " online" : ""}"></span>
        </div>
        <div class="conv-body">
          <div class="conv-name">${escapeHtml(contact.name)}</div>
          <div class="${previewClass}">${escapeHtml(previewText)}</div>
        </div>
        <div class="conv-meta">
          <span class="conv-time">${escapeHtml(timeText)}</span>
          ${contact.unread ? '<span class="unread-dot" aria-label="Unread"></span>' : ""}
        </div>
      `;
      return item;
    }),
  );
}

function renderChat(elements, state, contact) {
  const canChat = Boolean(contact && state.connection === "connected");
  const name = contact?.name ?? "Select a chat";
  const status = contact ? (contact.status ?? "offline") : "Choose a friend from the left";

  elements.chatPanel.classList.toggle("no-chat", !contact);
  elements.chatPanel.classList.toggle("has-chat", Boolean(contact));
  elements.activeName.textContent = name;
  elements.activeStatus.textContent = status;
  elements.activeStatus.dataset.status = contact
    ? (contact.status ?? "offline")
    : "offline";

  const avatar = avatarNode(
    name,
    contact?.avatarUrl ?? "",
    "activeAvatar",
    "avatar chat-user-avatar",
  );
  elements.activeAvatar.replaceWith(avatar);
  elements.activeAvatar = avatar;

  elements.messageInput.disabled = !canChat;
  elements.messageForm.querySelector(".send").disabled = !canChat;
  elements.attachButton.disabled = !canChat;
  elements.recordButton.disabled = !canChat;
  elements.messageInput.placeholder = contact
    ? `Message ${contact.name}`
    : "Choose a friend";
}

function renderMessages(elements, state, contact) {
  if (!contact) {
    const empty = document.createElement("div");
    empty.className = "messages-empty";
    empty.innerHTML =
      "<strong>Select a chat</strong>Choose a friend on the left to open the conversation.<ol><li>Copy your user ID from the bottom-left profile bar.</li><li>Share it with a friend and add their user ID with the + button.</li><li>Text, images, videos, audio files, and voice notes are sent live over WebTransport.</li></ol>";
    elements.messageList.replaceChildren(empty);
    return;
  }

  const visibleMessages = state.messages.filter(
    (message) => message.peerUserId === contact.userId,
  );

  if (visibleMessages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "messages-empty";
    empty.innerHTML = `<strong>No messages yet</strong>Say hi to ${escapeHtml(contact.name)} to break the ice.`;
    elements.messageList.replaceChildren(empty);
    return;
  }

  const groupedMessages = groupMessages(visibleMessages);

  elements.messageList.replaceChildren(
    ...groupedMessages.map((message) => {
      if (message.type === "system") {
        const notice = document.createElement("p");
        notice.className = "system-message";
        notice.textContent = message.body;
        return notice;
      }

      const article = document.createElement("article");
      article.className = `msg ${message.isOwn ? "out" : "in"}`;
      const avatarHtml = message.isOwn
        ? ""
        : avatarMarkup(
            message.senderName,
            message.avatarUrl,
            "msg-avatar",
          );

      const blocks = [];
      if (message.mediaList && message.mediaList.length > 0) {
        blocks.push(mediaBlock(message));
      }
      if (message.body) {
        blocks.push(`<div class="bubble">${escapeHtml(message.body)}</div>`);
      }

      article.innerHTML = `
        ${avatarHtml}
        <div class="msg-content">
          ${blocks.join("")}
          <span class="meta">${formatTime(message.sentAt)}</span>
        </div>
      `;
      return article;
    }),
  );

  elements.messageList.scrollTop = elements.messageList.scrollHeight;
  bindVoiceMetadata(elements.messageList);
}

/**
 * Collapse messages that share a `group.id` into a single message whose
 * `mediaList` is sorted by `group.index`. Non-grouped messages pass through.
 */
function groupMessages(messages) {
  const result = [];
  const buckets = new Map();

  for (const message of messages) {
    if (message.type === "system" || !message.media) {
      result.push(toRenderMessage(message));
      continue;
    }

    if (message.group?.id) {
      const existing = buckets.get(message.group.id);
      if (existing) {
        existing._items.push({
          index: message.group.index,
          media: message.media,
          body: message.body,
        });
        existing.sentAt = Math.min(existing.sentAt, message.sentAt);
      } else {
        const seed = {
          ...message,
          _items: [
            {
              index: message.group.index,
              media: message.media,
              body: message.body,
            },
          ],
          mediaList: [],
          body: "",
          groupSize: message.group.total,
        };
        buckets.set(message.group.id, seed);
        result.push(seed);
      }
    } else {
      result.push(toRenderMessage(message));
    }
  }

  for (const grouped of buckets.values()) {
    grouped._items.sort((a, b) => a.index - b.index);
    grouped.mediaList = grouped._items.map((item) => item.media);
    grouped.body = grouped._items.find((item) => item.body)?.body || "";
    delete grouped._items;
  }

  return result;
}

function toRenderMessage(message) {
  if (message.type === "system") return message;
  return {
    ...message,
    mediaList: message.media ? [message.media] : [],
  };
}

function renderTyping(elements, state, contact) {
  if (!contact) {
    elements.typingIndicator.textContent = "";
    return;
  }

  const typing = state.typing.find((entry) => entry.userId === contact.userId);
  elements.typingIndicator.textContent = typing
    ? `${typing.username || contact.name} is typing...`
    : "";
}

function activeContact(state) {
  return state.contacts.find((contact) => contact.userId === state.activeContactId);
}

function lastMessageFor(state, userId) {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const message = state.messages[i];
    if (message.peerUserId === userId && message.type !== "system") {
      return message;
    }
  }
  return null;
}

function messagePreview(message) {
  const prefix = message.isOwn ? "You: " : "";
  const body = (message.body ?? "").replace(/\s+/g, " ").trim();
  if (!message.media) return body ? `${prefix}${body}` : prefix.trim() || "Message";

  const label = mediaPreviewLabel(message.media);
  return body ? `${prefix}${label}: ${body}` : `${prefix}${label}`;
}

function mediaPreviewLabel(media) {
  if (media.mimeType.startsWith("image/")) return "Photo";
  if (media.mimeType.startsWith("video/")) return "Video";
  if (media.mimeType.startsWith("audio/")) return "Audio";
  return media.fileName ? `Document: ${media.fileName}` : "Document";
}

const VOICE_WAVE_PATTERN = [
  5, 9, 13, 18, 12, 7, 11, 17, 22, 16, 10, 6, 8, 13, 19, 24, 18, 12, 8, 5, 9,
  14, 19, 16, 11, 7, 10, 15, 20, 14, 9, 6, 8, 12, 17, 13, 8, 5,
];

function mediaBlock(message) {
  const list = message.mediaList || (message.media ? [message.media] : []);
  if (list.length === 0) return "";

  const allImages = list.every((m) => m?.mimeType?.startsWith("image/"));
  if (list.length > 1 && allImages) {
    return photoGridMarkup(list);
  }
  if (list.length === 1) {
    return singleMediaMarkup(list[0], message.id);
  }
  // Mixed types in one group → stack them.
  return list.map((m) => singleMediaMarkup(m, message.id)).join("");
}

function photoGridMarkup(images) {
  const total = images.length;
  const visible = total <= 4 ? total : 5;
  const overflow = Math.max(0, total - visible);

  const items = images
    .slice(0, visible)
    .map((media, index) => {
      const src = escapeHtml(media.url);
      const overlay =
        index === visible - 1 && overflow > 0
          ? `<span class="more">+${overflow}</span>`
          : "";
      return `
        <a
          class="photo"
          href="${src}"
          target="_blank"
          rel="noopener"
          data-action="lightbox"
        >
          <img src="${src}" alt="" loading="lazy" />
          ${overlay}
        </a>
      `;
    })
    .join("");

  const hiddenExtras = images
    .slice(visible)
    .map((media) => {
      const src = escapeHtml(media.url);
      return `
        <a
          class="photo-hidden"
          href="${src}"
          target="_blank"
          rel="noopener"
          data-action="lightbox"
          aria-hidden="true"
          tabindex="-1"
        ></a>
      `;
    })
    .join("");

  return `<div class="photos"><div class="photo-grid count-${visible}">${items}${hiddenExtras}</div></div>`;
}

function singleMediaMarkup(media, messageId) {
  if (!media) return "";
  const source = escapeHtml(media.url);
  const name = escapeHtml(media.fileName || "attachment");
  const mid = escapeHtml(messageId || "");

  if (media.mimeType.startsWith("image/")) {
    return `
      <a
        class="photo-msg"
        href="${source}"
        target="_blank"
        rel="noopener"
        data-action="lightbox"
        aria-label="Open ${name}"
      >
        <img src="${source}" alt="${name}" loading="lazy" />
      </a>
    `;
  }

  if (media.mimeType.startsWith("video/")) {
    return `
      <div class="video-msg">
        <video src="${source}" controls preload="metadata" playsinline></video>
      </div>
    `;
  }

  if (media.mimeType.startsWith("audio/")) {
    const bars = VOICE_WAVE_PATTERN
      .map((h) => `<span style="height:${h}px"></span>`)
      .join("");
    return `
      <div class="voice" data-message-id="${mid}">
        <button class="play" type="button" aria-label="Play voice message">
          <svg class="icon-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
          <svg class="icon-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
          </svg>
        </button>
        <div class="wave" aria-hidden="true">${bars}</div>
        <span class="dur" data-role="dur">--:--</span>
        <audio src="${source}" preload="metadata" data-role="audio"></audio>
      </div>
    `;
  }

  return `
    <a class="file-msg" href="${source}" download="${name}">
      <span class="file-icon" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </svg>
      </span>
      <span class="file-meta">
        <span class="file-name">${name}</span>
        <span class="file-size">${escapeHtml(formatSize(media.size))}</span>
      </span>
      <span class="file-download" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M12 4v12m0 0-4-4m4 4 4-4M4 20h16" />
        </svg>
      </span>
    </a>
  `;
}

function bindVoiceMetadata(root) {
  const audios = root.querySelectorAll(".voice audio[data-role='audio']");
  for (const audio of audios) {
    if (audio.dataset.bound === "1") continue;
    audio.dataset.bound = "1";
    const update = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const voice = audio.closest(".voice");
        const dur = voice?.querySelector("[data-role='dur']");
        if (dur) {
          dur.textContent = formatDuration(audio.duration);
        }
      }
    };
    audio.addEventListener("loadedmetadata", update);
    audio.addEventListener("durationchange", update);
    update();
  }
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function avatarNode(name, avatarUrl, id, className) {
  const wrapper = document.createElement(avatarUrl ? "img" : "span");
  wrapper.id = id;
  wrapper.className = className;
  if (avatarUrl) {
    wrapper.src = avatarUrl;
    wrapper.alt = "";
  } else {
    wrapper.textContent = initials(name);
  }
  return wrapper;
}

function avatarMarkup(name, avatarUrl, className) {
  const cls = className ? ` class="${className}"` : "";
  if (avatarUrl) {
    return `<img${cls} src="${escapeHtml(avatarUrl)}" alt="" />`;
  }
  return `<span${cls}>${initials(name)}</span>`;
}

function initials(value) {
  const words = String(value)
    .trim()
    .split(/\s|-/)
    .filter(Boolean);
  if (words.length === 0) return "Q";
  return words
    .slice(0, 2)
    .map((word) => word.at(0).toUpperCase())
    .join("");
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(value);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

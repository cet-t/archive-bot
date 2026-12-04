import { existsSync, readFileSync } from "node:fs";
import type {
  ArchiveData,
  ArchivedAttachment,
  ArchivedEmbed,
  ArchivedMessage,
  ArchivedReaction,
  SavedAsset,
} from "./types.ts";

export type ArchiveImageMode = "relative" | "inline";

export interface RenderArchiveHtmlOptions {
  imageMode?: ArchiveImageMode;
  maxInlineBytes?: number;
}

export interface RenderedArchiveHtml {
  html: string;
  byteLength: number;
  embeddedImageCount: number;
  omittedImageCount: number;
}

const DEFAULT_MAX_INLINE_BYTES = 8 * 1024 * 1024;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeHref(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatColor(color: number | null): string {
  if (color === null || color === undefined) {
    return "#5865f2";
  }
  return `#${color.toString(16).padStart(6, "0")}`;
}

class AssetResolver {
  private readonly mode: ArchiveImageMode;
  private readonly maxBytes: number;
  private usedBytes = 0;
  private readonly dataUriCache = new Map<string, string | null>();

  public embeddedImageCount = 0;
  public omittedImageCount = 0;

  constructor(options: RenderArchiveHtmlOptions) {
    this.mode = options.imageMode ?? "relative";
    this.maxBytes = options.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES;
  }

  public resolveSavedImage(asset: SavedAsset | null): string | null {
    if (!asset) {
      return null;
    }

    if (this.mode === "relative") {
      this.embeddedImageCount += 1;
      return asset.localPath;
    }

    if (this.dataUriCache.has(asset.absolutePath)) {
      const cached = this.dataUriCache.get(asset.absolutePath) ?? null;
      if (cached) {
        this.embeddedImageCount += 1;
      } else {
        this.omittedImageCount += 1;
      }
      return cached;
    }

    if (!existsSync(asset.absolutePath)) {
      this.dataUriCache.set(asset.absolutePath, null);
      this.omittedImageCount += 1;
      return null;
    }

    const estimated =
      Math.ceil((asset.size * 4) / 3) + asset.contentType.length + 32;
    if (this.usedBytes + estimated > this.maxBytes) {
      this.dataUriCache.set(asset.absolutePath, null);
      this.omittedImageCount += 1;
      return null;
    }

    const raw = readFileSync(asset.absolutePath);
    const base64 = Buffer.from(raw).toString("base64");
    const uri = `data:${asset.contentType};base64,${base64}`;
    this.usedBytes += uri.length;
    this.dataUriCache.set(asset.absolutePath, uri);
    this.embeddedImageCount += 1;
    return uri;
  }
}

function renderFormattedText(text: string): string {
  if (!text) {
    return "";
  }

  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const token = `\u0000PH${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let out = escapeHtml(text);

  out = out.replace(
    /```(?:[a-zA-Z0-9_+-]+\n)?([\s\S]*?)```/g,
    (_m, code: string) =>
      stash(
        `<pre class="code-block"><code>${code.replace(/\n$/, "")}</code></pre>`,
      ),
  );

  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code class="inline-code">${code}</code>`),
  );

  out = out.replace(
    /&lt;(a?):([a-zA-Z0-9_]+):(\d+)&gt;/g,
    (_m, animated: string, name: string, id: string) => {
      const ext = animated === "a" ? "gif" : "png";
      const src = `https://cdn.discordapp.com/emojis/${id}.${ext}?size=48`;
      return stash(
        `<img class="custom-emoji" src="${src}" alt=":${name}:" title=":${name}:" loading="lazy" />`,
      );
    },
  );

  out = out.replace(/(https?:\/\/[^\s<>"']+)/g, (rawUrl: string) => {
    const unescaped = rawUrl.replaceAll("&amp;", "&");
    const safe = sanitizeHref(unescaped);
    if (!safe) {
      return rawUrl;
    }
    return stash(
      `<a class="msg-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${rawUrl}</a>`,
    );
  });

  out = out.replace(
    /\|\|(.+?)\|\|/g,
    (_m, inner: string) => `<span class="spoiler" tabindex="0">${inner}</span>`,
  );

  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__(.+?)__/g, "<u>$1</u>");
  out = out.replace(/~~(.+?)~~/g, "<del>$1</del>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  out = out
    .split("\n")
    .map((line) =>
      line.startsWith("&gt; ")
        ? `<span class="blockquote">${line.slice(5)}</span>`
        : line,
    )
    .join("<br>");

  out = out.replace(
    /\u0000PH(\d+)\u0000/g,
    (_m, idx: string) => placeholders[Number(idx)] ?? "",
  );

  return out;
}

function renderAttachment(
  att: ArchivedAttachment,
  assets: AssetResolver,
): string {
  const safeName = escapeHtml(att.name);
  const safeHref = sanitizeHref(att.url);

  if (att.isImage) {
    const src = assets.resolveSavedImage(att.localAsset);
    if (src) {
      return `<figure class="att-image-wrap">
        <img class="att-image" src="${escapeHtml(src)}" alt="${safeName}" loading="lazy" data-lightbox="true" />
        <figcaption class="att-caption">${safeName} (${formatBytes(att.size)})</figcaption>
      </figure>`;
    }

    const fallbackLink = safeHref
      ? `<a class="msg-link" href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${safeName}</a>`
      : safeName;
    const localNote = att.localAsset
      ? ` — ローカル保存済み: <code>${escapeHtml(att.localAsset.localPath)}</code>`
      : "";
    return `<div class="att-file">
      <span class="att-icon">🖼️</span>
      <div class="att-meta">
        <div class="att-name">${fallbackLink}</div>
        <div class="att-size">${formatBytes(att.size)}${localNote}</div>
      </div>
    </div>`;
  }

  const fileLink = safeHref
    ? `<a class="msg-link" href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${safeName}</a>`
    : safeName;
  return `<div class="att-file">
    <span class="att-icon">📎</span>
    <div class="att-meta">
      <div class="att-name">${fileLink}</div>
      <div class="att-size">${formatBytes(att.size)}</div>
    </div>
  </div>`;
}

function renderEmbed(embed: ArchivedEmbed, assets: AssetResolver): string {
  const borderColor = formatColor(embed.color);
  const parts: string[] = [];

  if (embed.author) {
    const authorHref = sanitizeHref(embed.author.url);
    const authorName = escapeHtml(embed.author.name);
    parts.push(
      `<div class="embed-author">${
        authorHref
          ? `<a class="embed-author-link" href="${escapeHtml(authorHref)}" target="_blank" rel="noopener noreferrer">${authorName}</a>`
          : authorName
      }</div>`,
    );
  }

  if (embed.title) {
    const titleHref = sanitizeHref(embed.url);
    const titleHtml = renderFormattedText(embed.title);
    parts.push(
      `<div class="embed-title">${
        titleHref
          ? `<a class="msg-link" href="${escapeHtml(titleHref)}" target="_blank" rel="noopener noreferrer">${titleHtml}</a>`
          : titleHtml
      }</div>`,
    );
  }

  if (embed.description) {
    parts.push(
      `<div class="embed-desc">${renderFormattedText(embed.description)}</div>`,
    );
  }

  if (embed.fields.length > 0) {
    const fieldsHtml = embed.fields
      .map(
        (field) => `<div class="embed-field${field.inline ? " inline" : ""}">
          <div class="embed-field-name">${renderFormattedText(field.name)}</div>
          <div class="embed-field-val">${renderFormattedText(field.value)}</div>
        </div>`,
      )
      .join("");
    parts.push(`<div class="embed-fields">${fieldsHtml}</div>`);
  }

  const imageSrc =
    assets.resolveSavedImage(embed.imageAsset) ??
    (!embed.imageAsset ? sanitizeHref(embed.imageUrl) : null);
  if (imageSrc) {
    parts.push(
      `<img class="embed-image" src="${escapeHtml(imageSrc)}" alt="embed image" loading="lazy" data-lightbox="true" />`,
    );
  }

  const thumbSrc =
    assets.resolveSavedImage(embed.thumbnailAsset) ??
    (!embed.thumbnailAsset ? sanitizeHref(embed.thumbnailUrl) : null);
  const thumbHtml = thumbSrc
    ? `<img class="embed-thumb" src="${escapeHtml(thumbSrc)}" alt="thumbnail" loading="lazy" data-lightbox="true" />`
    : "";

  if (embed.footer || embed.timestamp) {
    const footerItems: string[] = [];
    if (embed.footer?.text) {
      footerItems.push(escapeHtml(embed.footer.text));
    }
    if (embed.timestamp) {
      footerItems.push(escapeHtml(formatDateTime(embed.timestamp)));
    }
    parts.push(`<div class="embed-footer">${footerItems.join(" • ")}</div>`);
  }

  return `<div class="embed" style="border-left-color:${borderColor}">
    <div class="embed-body">${parts.join("")}</div>
    ${thumbHtml}
  </div>`;
}

function renderReaction(reaction: ArchivedReaction): string {
  const usersTitle =
    reaction.users.length > 0
      ? reaction.users.map((u) => u.displayName).join(", ")
      : reaction.emojiName;
  const emojiHref = sanitizeHref(reaction.emojiUrl);
  const emojiHtml = emojiHref
    ? `<img class="reaction-emoji-img" src="${escapeHtml(emojiHref)}" alt="${escapeHtml(reaction.emojiName)}" loading="lazy" />`
    : `<span class="reaction-emoji">${escapeHtml(reaction.emojiName)}</span>`;

  return `<span class="reaction-pill" title="${escapeHtml(usersTitle)}">${emojiHtml}<span class="reaction-count">${reaction.count}</span></span>`;
}

function renderMessage(
  msg: ArchivedMessage,
  prev: ArchivedMessage | null,
  assets: AssetResolver,
): string {
  const isGrouped =
    prev !== null &&
    !msg.replyTo &&
    prev.author.id === msg.author.id &&
    msg.createdTimestamp - prev.createdTimestamp < 5 * 60 * 1000;

  const initial = escapeHtml((msg.author.displayName[0] ?? "?").toUpperCase());

  const replyHtml = msg.replyTo
    ? `<a class="reply-bar" href="#msg-${escapeHtml(msg.replyTo.messageId)}">
        <span class="reply-arrow">↱</span>
        <span class="reply-author">${escapeHtml(msg.replyTo.authorName ?? "不明なメッセージ")}</span>
        <span class="reply-preview">${escapeHtml(msg.replyTo.preview ?? "メッセージを表示")}</span>
      </a>`
    : "";

  const contentHtml = msg.resolvedContent
    ? `<div class="msg-text">${renderFormattedText(msg.resolvedContent)}${
        msg.editedAt ? ' <span class="edited-tag">(編集済み)</span>' : ""
      }</div>`
    : msg.editedAt
      ? '<div class="msg-text"><span class="edited-tag">(編集済み)</span></div>'
      : "";

  const attachmentsHtml =
    msg.attachments.length > 0
      ? `<div class="msg-attachments">${msg.attachments
          .map((att) => renderAttachment(att, assets))
          .join("")}</div>`
      : "";

  const embedsHtml =
    msg.embeds.length > 0
      ? `<div class="msg-embeds">${msg.embeds
          .map((embed) => renderEmbed(embed, assets))
          .join("")}</div>`
      : "";

  const stickersHtml =
    msg.stickers.length > 0
      ? `<div class="msg-stickers">${msg.stickers
          .map((sticker) => {
            const stickerSrc = sticker.isImage
              ? sanitizeHref(sticker.url)
              : null;
            return stickerSrc
              ? `<img class="sticker-img" src="${escapeHtml(stickerSrc)}" alt="${escapeHtml(sticker.name)}" title="${escapeHtml(sticker.name)}" loading="lazy" />`
              : `<span class="sticker-fallback">[スタンプ: ${escapeHtml(sticker.name)}]</span>`;
          })
          .join("")}</div>`
      : "";

  const reactionsHtml =
    msg.reactions.length > 0
      ? `<div class="msg-reactions">${msg.reactions
          .map((reaction) => renderReaction(reaction))
          .join("")}</div>`
      : "";

  const searchText = escapeHtml(
    `${msg.author.displayName} ${msg.author.username} ${msg.resolvedContent}`.toLowerCase(),
  );

  if (isGrouped) {
    return `<article class="msg grouped" id="msg-${escapeHtml(msg.id)}" data-search="${searchText}">
      <div class="msg-gutter"><span class="compact-time">${escapeHtml(formatTime(msg.createdAt))}</span></div>
      <div class="msg-main">
        ${contentHtml}${attachmentsHtml}${embedsHtml}${stickersHtml}${reactionsHtml}
      </div>
    </article>`;
  }

  const avatarSrc = sanitizeHref(msg.author.avatarUrl);
  const avatarHtml = avatarSrc
    ? `<img class="avatar" src="${escapeHtml(avatarSrc)}" alt="" loading="lazy" />`
    : `<div class="avatar avatar-fallback" aria-hidden="true">${initial}</div>`;

  const botBadge = msg.author.bot ? '<span class="bot-badge">BOT</span>' : "";

  return `<article class="msg" id="msg-${escapeHtml(msg.id)}" data-search="${searchText}">
    ${replyHtml}
    <div class="msg-row">
      <div class="msg-gutter">${avatarHtml}</div>
      <div class="msg-main">
        <div class="msg-header">
          <span class="author-name" title="${escapeHtml(msg.author.username)}">${escapeHtml(msg.author.displayName)}</span>
          ${botBadge}
          <time class="msg-time" datetime="${escapeHtml(msg.createdAt)}">${escapeHtml(formatDateTime(msg.createdAt))}</time>
        </div>
        ${contentHtml}${attachmentsHtml}${embedsHtml}${stickersHtml}${reactionsHtml}
      </div>
    </div>
  </article>`;
}

export function renderArchiveHtml(
  data: ArchiveData,
  options: RenderArchiveHtmlOptions = {},
): RenderedArchiveHtml {
  const assets = new AssetResolver(options);

  const messagesHtml =
    data.messages.length > 0
      ? data.messages
          .map((msg, idx) =>
            renderMessage(
              msg,
              idx > 0 ? (data.messages[idx - 1] ?? null) : null,
              assets,
            ),
          )
          .join("\n")
      : '<div class="empty-state">このチャンネルにはメッセージがありません。</div>';

  const title = `${data.channel.name} - VC Archive`;

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg-primary: #313338;
    --bg-secondary: #2b2d31;
    --bg-tertiary: #1e1f22;
    --bg-hover: #2e3035;
    --text-normal: #dbdee1;
    --text-strong: #f2f3f5;
    --text-muted: #949ba4;
    --accent: #5865f2;
    --link: #00a8fc;
    --border: #3f4147;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg-primary);
    color: var(--text-normal);
    font-family: "GG Sans", "Noto Sans JP", "Hiragino Sans", "Meiryo", system-ui, -apple-system, sans-serif;
    font-size: 15px;
    line-height: 1.45;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    padding: 12px 20px;
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }
  .channel-meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .channel-title {
    margin: 0;
    font-size: 18px;
    color: var(--text-strong);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .channel-sub {
    font-size: 12px;
    color: var(--text-muted);
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .search-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .search-input {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--text-strong);
    border-radius: 6px;
    padding: 7px 12px;
    font-size: 14px;
    min-width: 220px;
  }
  .search-input:focus {
    outline: 2px solid var(--accent);
    border-color: transparent;
  }
  .search-count {
    font-size: 12px;
    color: var(--text-muted);
    min-width: 64px;
  }
  .timeline {
    max-width: 980px;
    margin: 0 auto;
    padding: 16px 8px 48px;
  }
  .empty-state {
    text-align: center;
    color: var(--text-muted);
    padding: 48px 16px;
  }
  .msg {
    padding: 4px 16px;
    border-radius: 6px;
    transition: background-color 0.15s ease;
  }
  .msg:not(.grouped) {
    margin-top: 14px;
  }
  .msg:hover {
    background: var(--bg-hover);
  }
  .msg.highlight {
    background: rgba(88, 101, 242, 0.22);
  }
  .msg.hidden {
    display: none;
  }
  .msg-row,
  .msg.grouped {
    display: flex;
    gap: 14px;
    align-items: flex-start;
  }
  .msg-gutter {
    width: 40px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
  }
  .compact-time {
    font-size: 11px;
    color: var(--text-muted);
    opacity: 0;
    margin-top: 3px;
  }
  .msg.grouped:hover .compact-time {
    opacity: 1;
  }
  .avatar {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    object-fit: cover;
    background-color: var(--bg-tertiary);
    margin-top: 2px;
  }
  .avatar-fallback {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--accent);
    color: #fff;
    font-weight: 700;
    font-size: 16px;
  }
  .msg-main {
    min-width: 0;
    flex: 1;
  }
  .msg-header {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .author-name {
    font-weight: 600;
    color: var(--text-strong);
  }
  .bot-badge {
    background: var(--accent);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 3px;
    vertical-align: middle;
  }
  .msg-time {
    font-size: 12px;
    color: var(--text-muted);
  }
  .reply-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 4px 54px;
    font-size: 12px;
    color: var(--text-muted);
    text-decoration: none;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .reply-bar:hover {
    color: var(--text-strong);
  }
  .reply-author {
    font-weight: 600;
    color: var(--text-normal);
  }
  .msg-text {
    word-wrap: break-word;
    overflow-wrap: anywhere;
  }
  .edited-tag {
    font-size: 11px;
    color: var(--text-muted);
  }
  .msg-link {
    color: var(--link);
    text-decoration: none;
  }
  .msg-link:hover {
    text-decoration: underline;
  }
  .code-block {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px 12px;
    margin: 6px 0;
    overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
  }
  .inline-code {
    background: var(--bg-tertiary);
    padding: 2px 5px;
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
  }
  .blockquote {
    display: block;
    border-left: 3px solid var(--border);
    padding-left: 10px;
    margin: 2px 0;
    color: var(--text-normal);
  }
  .spoiler {
    background: var(--bg-tertiary);
    color: transparent;
    border-radius: 4px;
    padding: 0 4px;
    cursor: pointer;
    user-select: none;
  }
  .spoiler.revealed {
    background: rgba(255, 255, 255, 0.1);
    color: var(--text-normal);
    user-select: text;
  }
  .custom-emoji {
    display: inline-block;
    width: 22px;
    height: 22px;
    vertical-align: middle;
    object-fit: contain;
  }
  .msg-attachments {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 6px;
  }
  .att-image-wrap {
    margin: 0;
    max-width: 520px;
  }
  .att-image {
    display: block;
    max-width: 100%;
    max-height: 420px;
    border-radius: 8px;
    cursor: zoom-in;
    background: var(--bg-tertiary);
  }
  .att-caption {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 4px;
  }
  .att-file {
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    max-width: 480px;
  }
  .att-icon {
    font-size: 20px;
  }
  .att-name {
    font-size: 14px;
    word-break: break-all;
  }
  .att-size {
    font-size: 12px;
    color: var(--text-muted);
  }
  .msg-embeds {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 6px;
  }
  .embed {
    display: flex;
    gap: 14px;
    background: var(--bg-secondary);
    border-left: 4px solid var(--accent);
    border-radius: 4px;
    padding: 12px 14px;
    max-width: 560px;
  }
  .embed-body {
    flex: 1;
    min-width: 0;
  }
  .embed-author {
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 4px;
  }
  .embed-author-link {
    color: var(--text-strong);
    text-decoration: none;
  }
  .embed-title {
    font-weight: 700;
    color: var(--text-strong);
    margin-bottom: 6px;
  }
  .embed-desc {
    font-size: 14px;
    margin-bottom: 8px;
  }
  .embed-fields {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 8px;
    margin-bottom: 8px;
  }
  .embed-field:not(.inline) {
    grid-column: 1 / -1;
  }
  .embed-field-name {
    font-size: 13px;
    font-weight: 700;
    color: var(--text-strong);
    margin-bottom: 2px;
  }
  .embed-field-val {
    font-size: 13px;
  }
  .embed-image {
    display: block;
    max-width: 100%;
    max-height: 360px;
    border-radius: 6px;
    margin-top: 8px;
    cursor: zoom-in;
  }
  .embed-thumb {
    width: 80px;
    height: 80px;
    object-fit: cover;
    border-radius: 6px;
    flex-shrink: 0;
    cursor: zoom-in;
  }
  .embed-footer {
    font-size: 12px;
    color: var(--text-muted);
    margin-top: 6px;
  }
  .msg-stickers {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 6px;
  }
  .sticker-img {
    width: 140px;
    height: 140px;
    object-fit: contain;
  }
  .sticker-fallback {
    font-size: 13px;
    color: var(--text-muted);
  }
  .msg-reactions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  .reaction-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 2px 8px;
    font-size: 13px;
    cursor: default;
  }
  .reaction-emoji-img {
    display: inline-block;
    width: 16px;
    height: 16px;
    object-fit: contain;
  }
  .reaction-count {
    font-weight: 600;
    color: var(--text-normal);
  }
  .lightbox {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.85);
    display: none;
    align-items: center;
    justify-content: center;
    z-index: 100;
    padding: 24px;
    cursor: zoom-out;
  }
  .lightbox.open {
    display: flex;
  }
  .lightbox img {
    max-width: 95vw;
    max-height: 92vh;
    border-radius: 8px;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6);
  }
</style>
</head>
<body>
  <header class="topbar">
    <div class="channel-meta">
      <h1 class="channel-title">🔊 ${escapeHtml(data.channel.name)}</h1>
      <div class="channel-sub">
        <span>サーバー: ${escapeHtml(data.channel.guildName)}</span>
        <span>メッセージ: ${data.messageCount}件</span>
        <span>画像: ${data.imageCount}件</span>
        <span>リアクション: ${data.reactionCount}件</span>
        <span>保存日時: ${escapeHtml(formatDateTime(data.archivedAt))}</span>
      </div>
    </div>
    <div class="search-wrap">
      <input id="search" class="search-input" type="search" placeholder="メッセージを検索..." aria-label="メッセージを検索" />
      <span id="search-count" class="search-count"></span>
    </div>
  </header>

  <main class="timeline">
    ${messagesHtml}
  </main>

  <div id="lightbox" class="lightbox" role="dialog" aria-modal="true">
    <img id="lightbox-img" src="" alt="" />
  </div>

  <script>
    const searchInput = document.getElementById("search");
    const searchCount = document.getElementById("search-count");
    const messages = Array.from(document.querySelectorAll(".msg"));

    searchInput?.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      let shown = 0;
      for (const el of messages) {
        const text = el.getAttribute("data-search") || "";
        const match = !q || text.includes(q);
        el.classList.toggle("hidden", !match);
        if (match) shown++;
      }
      searchCount.textContent = q ? shown + " / " + messages.length : "";
    });

    document.addEventListener("click", (e) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;

      if (target.classList.contains("spoiler")) {
        target.classList.toggle("revealed");
        return;
      }

      if (target instanceof HTMLImageElement && target.dataset.lightbox === "true") {
        const lb = document.getElementById("lightbox");
        const lbImg = document.getElementById("lightbox-img");
        if (lb && lbImg instanceof HTMLImageElement) {
          lbImg.src = target.src;
          lbImg.alt = target.alt;
          lb.classList.add("open");
        }
        return;
      }

      const replyLink = target.closest(".reply-bar");
      if (replyLink instanceof HTMLAnchorElement) {
        const hash = replyLink.getAttribute("href");
        if (hash && hash.startsWith("#")) {
          const refEl = document.querySelector(hash);
          if (refEl) {
            refEl.classList.add("highlight");
            setTimeout(() => refEl.classList.remove("highlight"), 1500);
          }
        }
      }
    });

    const lightbox = document.getElementById("lightbox");
    lightbox?.addEventListener("click", () => lightbox.classList.remove("open"));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") lightbox?.classList.remove("open");
    });
  </script>
</body>
</html>`;

  return {
    html,
    byteLength: Buffer.byteLength(html, "utf8"),
    embeddedImageCount: assets.embeddedImageCount,
    omittedImageCount: assets.omittedImageCount,
  };
}

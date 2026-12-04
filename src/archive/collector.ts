import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  StickerFormatType,
  type Attachment,
  type Message,
  type MessageReaction,
  type VoiceChannel,
} from "discord.js";
import type {
  ArchiveData,
  ArchivedAttachment,
  ArchivedEmbed,
  ArchivedMessage,
  ArchivedReaction,
  ArchivedReactionUser,
  ArchivedReplyReference,
  ArchivedSticker,
  CollectedArchive,
  SavedAsset,
} from "./types.ts";

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".svg",
]);

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
};

const DISCORD_ATTACHMENT_HOSTS = new Set([
  "cdn.discordapp.com",
  "media.discordapp.net",
  "cdn.discord.com",
]);

export function sanitizeFileName(name: string, fallback = "file"): string {
  const s = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 80);
  return s || fallback;
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function isImageAttachment(attachment: Attachment): boolean {
  if (attachment.contentType?.toLowerCase().startsWith("image/")) {
    return true;
  }
  const ext = path.extname(attachment.name ?? "").toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Returns true if the URL points to a Discord channel attachment that will
 * become inaccessible once the VC/message is deleted (or signed URL expires).
 */
function isDiscordAttachmentUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      DISCORD_ATTACHMENT_HOSTS.has(parsed.hostname.toLowerCase()) &&
      parsed.pathname.startsWith("/attachments/")
    );
  } catch {
    return false;
  }
}

function inferExtension(
  url: string,
  contentType: string | null,
  preferredName?: string,
): string {
  if (contentType) {
    const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    const mapped = CONTENT_TYPE_TO_EXT[normalized];
    if (mapped) {
      return mapped;
    }
  }

  if (preferredName) {
    const ext = path.extname(preferredName).toLowerCase();
    if (ext && ext.length <= 10) {
      return ext;
    }
  }

  try {
    const pathname = new URL(url).pathname;
    const ext = path.extname(pathname).toLowerCase();
    if (ext && ext.length <= 10) {
      return ext;
    }
  } catch {}

  return ".png";
}

class AssetDownloader {
  private readonly cache = new Map<string, Promise<SavedAsset | null>>();
  private readonly usedNames = new Set<string>();
  private readonly assetsDir: string;
  private dirCreated = false;

  constructor(archiveDir: string) {
    this.assetsDir = path.join(archiveDir, "assets");
  }

  public download(url: string, baseName: string): Promise<SavedAsset | null> {
    const existing = this.cache.get(url);
    if (existing) {
      return existing;
    }

    const promise = this.fetchAndSave(url, baseName);
    this.cache.set(url, promise);
    return promise;
  }

  private allocateFileName(baseName: string, ext: string): string {
    const safeBase = sanitizeFileName(
      path.basename(baseName, path.extname(baseName)),
      "image",
    );
    let candidate = `${safeBase}${ext}`;
    let counter = 1;
    while (this.usedNames.has(candidate.toLowerCase())) {
      candidate = `${safeBase}_${counter}${ext}`;
      counter += 1;
    }
    this.usedNames.add(candidate.toLowerCase());
    return candidate;
  }

  private async fetchAndSave(
    url: string,
    baseName: string,
  ): Promise<SavedAsset | null> {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        console.warn(`Failed to download asset (${response.status}): ${url}`);
        return null;
      }

      const contentType =
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() || "application/octet-stream";
      const buffer = new Uint8Array(await response.arrayBuffer());
      const ext = inferExtension(url, contentType, baseName);
      const fileName = this.allocateFileName(baseName, ext);

      if (!this.dirCreated) {
        mkdirSync(this.assetsDir, { recursive: true });
        this.dirCreated = true;
      }

      const absolutePath = path.join(this.assetsDir, fileName);
      await Bun.write(absolutePath, buffer);

      return {
        url,
        localPath: `assets/${fileName}`,
        absolutePath,
        contentType,
        size: buffer.byteLength,
      };
    } catch (error) {
      console.warn(`Error downloading asset ${url}:`, error);
      return null;
    }
  }
}

async function fetchAllMessages(channel: VoiceChannel): Promise<Message[]> {
  const collected: Message[] = [];
  let before: string | undefined;

  while (true) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });

    if (batch.size === 0) {
      break;
    }

    for (const msg of batch.values()) {
      collected.push(msg);
    }

    before = batch.last()?.id;
    if (batch.size < 100 || !before) {
      break;
    }
  }

  collected.sort((a, b) => {
    if (a.createdTimestamp !== b.createdTimestamp) {
      return a.createdTimestamp - b.createdTimestamp;
    }
    return BigInt(a.id) < BigInt(b.id)
      ? -1
      : BigInt(a.id) > BigInt(b.id)
        ? 1
        : 0;
  });

  return collected;
}

async function fetchReactionUsers(
  reaction: MessageReaction,
  channel: VoiceChannel,
): Promise<ArchivedReactionUser[]> {
  const users: ArchivedReactionUser[] = [];
  let after: string | undefined;

  try {
    while (true) {
      const batch = await reaction.users.fetch({
        limit: 100,
        ...(after ? { after } : {}),
      });

      if (batch.size === 0) {
        break;
      }

      for (const user of batch.values()) {
        const member = channel.guild.members.cache.get(user.id);
        users.push({
          id: user.id,
          username: user.username,
          displayName: member?.displayName ?? user.displayName ?? user.username,
        });
      }

      after = batch.last()?.id;
      if (batch.size < 100 || !after) {
        break;
      }
    }
  } catch (error) {
    console.warn(
      `Failed to fetch reaction users for ${reaction.emoji.name}:`,
      error,
    );
  }

  return users;
}

function resolveMentions(msg: Message, channel: VoiceChannel): string {
  return msg.content
    .replace(/<@!?(\d+)>/g, (_match, id: string) => {
      const member =
        msg.mentions.members?.get(id) ?? channel.guild.members.cache.get(id);
      const user =
        msg.mentions.users.get(id) ?? channel.client.users.cache.get(id);
      const name = member?.displayName ?? user?.displayName ?? user?.username;
      return name ? `@${name}` : `@${id}`;
    })
    .replace(/<#(\d+)>/g, (_match, id: string) => {
      const mentioned =
        msg.mentions.channels.get(id) ?? channel.guild.channels.cache.get(id);
      const name = mentioned && "name" in mentioned ? mentioned.name : null;
      return name ? `#${name}` : `#${id}`;
    })
    .replace(/<@&(\d+)>/g, (_match, id: string) => {
      const role =
        msg.mentions.roles.get(id) ?? channel.guild.roles.cache.get(id);
      return role ? `@${role.name}` : `@&${id}`;
    });
}

function getReplyReference(
  msg: Message,
  messageMap: Map<string, Message>,
): ArchivedReplyReference | null {
  const refId = msg.reference?.messageId;
  if (!refId) {
    return null;
  }

  const target = messageMap.get(refId);
  if (!target) {
    return {
      messageId: refId,
      authorName: null,
      preview: null,
    };
  }

  const authorName =
    target.member?.displayName ??
    target.author.displayName ??
    target.author.username;
  const rawPreview =
    target.content.trim() ||
    (target.attachments.size > 0
      ? `[添付ファイル ${target.attachments.size}件]`
      : target.embeds.length > 0
        ? `[埋め込み ${target.embeds.length}件]`
        : "");

  return {
    messageId: refId,
    authorName,
    preview: rawPreview ? rawPreview.slice(0, 120) : null,
  };
}

export async function collectVoiceChannelArchive(
  channel: VoiceChannel,
  baseDir = "logs",
): Promise<CollectedArchive> {
  const now = new Date();
  const timestamp = formatTimestamp(now);
  const folderName = `${channel.id}_${timestamp}`;
  const archiveDir = path.resolve(baseDir, folderName);
  mkdirSync(archiveDir, { recursive: true });

  const downloader = new AssetDownloader(archiveDir);
  const rawMessages = await fetchAllMessages(channel);
  const messageMap = new Map(rawMessages.map((m) => [m.id, m]));

  const archivedMessages: ArchivedMessage[] = [];
  let imageCount = 0;
  let reactionCount = 0;

  for (const msg of rawMessages) {
    const avatarUrl = msg.author.displayAvatarURL({
      extension: "png",
      size: 64,
    });

    const attachments: ArchivedAttachment[] = [];
    let attachmentIndex = 0;
    for (const att of msg.attachments.values()) {
      const isImage = isImageAttachment(att);
      let localAsset: SavedAsset | null = null;
      if (isImage) {
        localAsset = await downloader.download(
          att.url,
          `${msg.id}_${attachmentIndex}_${att.name}`,
        );
        if (localAsset) {
          imageCount += 1;
        }
      }
      attachments.push({
        id: att.id,
        name: att.name,
        url: att.url,
        contentType: att.contentType,
        size: att.size,
        width: att.width,
        height: att.height,
        isImage,
        localAsset,
      });
      attachmentIndex += 1;
    }

    const embeds: ArchivedEmbed[] = [];
    let embedIndex = 0;
    for (const embed of msg.embeds) {
      const imageUrl = embed.image?.url ?? null;
      const thumbnailUrl = embed.thumbnail?.url ?? null;

      const imageAsset =
        imageUrl && isDiscordAttachmentUrl(imageUrl)
          ? await downloader.download(imageUrl, `${msg.id}_embed_${embedIndex}`)
          : null;
      if (imageAsset) {
        imageCount += 1;
      }

      const thumbnailAsset =
        thumbnailUrl && isDiscordAttachmentUrl(thumbnailUrl)
          ? await downloader.download(
              thumbnailUrl,
              `${msg.id}_embed_thumb_${embedIndex}`,
            )
          : null;
      if (thumbnailAsset) {
        imageCount += 1;
      }

      embeds.push({
        title: embed.title,
        description: embed.description,
        url: embed.url,
        color: embed.color,
        timestamp: embed.timestamp,
        author: embed.author
          ? {
              name: embed.author.name,
              url: embed.author.url ?? null,
              iconUrl: embed.author.iconURL ?? null,
            }
          : null,
        footer: embed.footer
          ? {
              text: embed.footer.text,
              iconUrl: embed.footer.iconURL ?? null,
            }
          : null,
        fields: embed.fields.map((field) => ({
          name: field.name,
          value: field.value,
          inline: Boolean(field.inline),
        })),
        imageUrl,
        imageAsset,
        thumbnailUrl,
        thumbnailAsset,
      });
      embedIndex += 1;
    }

    const stickers: ArchivedSticker[] = [];
    for (const sticker of msg.stickers.values()) {
      stickers.push({
        id: sticker.id,
        name: sticker.name,
        url: sticker.url,
        isImage: sticker.format !== StickerFormatType.Lottie,
      });
    }

    const reactions: ArchivedReaction[] = [];
    for (const reaction of msg.reactions.cache.values()) {
      const emojiUrl = reaction.emoji.imageURL({ size: 64 });
      const users = await fetchReactionUsers(reaction, channel);
      reactionCount += reaction.count;

      reactions.push({
        emojiId: reaction.emoji.id,
        emojiName: reaction.emoji.name ?? "?",
        animated: Boolean(reaction.emoji.animated),
        emojiUrl,
        count: reaction.count,
        users,
      });
    }

    archivedMessages.push({
      id: msg.id,
      createdAt: msg.createdAt.toISOString(),
      createdTimestamp: msg.createdTimestamp,
      editedAt: msg.editedAt ? msg.editedAt.toISOString() : null,
      author: {
        id: msg.author.id,
        username: msg.author.username,
        displayName:
          msg.member?.displayName ??
          msg.author.displayName ??
          msg.author.username,
        bot: msg.author.bot,
        avatarUrl,
      },
      content: msg.content,
      resolvedContent: resolveMentions(msg, channel),
      replyTo: getReplyReference(msg, messageMap),
      attachments,
      embeds,
      stickers,
      reactions,
    });
  }

  const data: ArchiveData = {
    archivedAt: now.toISOString(),
    channel: {
      id: channel.id,
      name: channel.name,
      guildId: channel.guild.id,
      guildName: channel.guild.name,
    },
    messageCount: archivedMessages.length,
    imageCount,
    reactionCount,
    messages: archivedMessages,
  };

  return {
    archiveDir,
    timestamp,
    data,
  };
}

export interface SavedAsset {
  url: string;
  localPath: string;
  absolutePath: string;
  contentType: string;
  size: number;
}

export interface ArchivedUser {
  id: string;
  username: string;
  displayName: string;
  bot: boolean;
  avatarUrl: string | null;
}

export interface ArchivedReactionUser {
  id: string;
  username: string;
  displayName: string;
}

export interface ArchivedReaction {
  emojiId: string | null;
  emojiName: string;
  animated: boolean;
  emojiUrl: string | null;
  count: number;
  users: ArchivedReactionUser[];
}

export interface ArchivedAttachment {
  id: string;
  name: string;
  url: string;
  contentType: string | null;
  size: number;
  width: number | null;
  height: number | null;
  isImage: boolean;
  localAsset: SavedAsset | null;
}

export interface ArchivedEmbedField {
  name: string;
  value: string;
  inline: boolean;
}

export interface ArchivedEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: number | null;
  timestamp: string | null;
  author: {
    name: string;
    url: string | null;
    iconUrl: string | null;
  } | null;
  footer: {
    text: string;
    iconUrl: string | null;
  } | null;
  fields: ArchivedEmbedField[];
  imageUrl: string | null;
  imageAsset: SavedAsset | null;
  thumbnailUrl: string | null;
  thumbnailAsset: SavedAsset | null;
}

export interface ArchivedSticker {
  id: string;
  name: string;
  url: string;
  isImage: boolean;
}

export interface ArchivedReplyReference {
  messageId: string;
  authorName: string | null;
  preview: string | null;
}

export interface ArchivedMessage {
  id: string;
  createdAt: string;
  createdTimestamp: number;
  editedAt: string | null;
  author: ArchivedUser;
  content: string;
  resolvedContent: string;
  replyTo: ArchivedReplyReference | null;
  attachments: ArchivedAttachment[];
  embeds: ArchivedEmbed[];
  stickers: ArchivedSticker[];
  reactions: ArchivedReaction[];
}

export interface ArchiveChannelInfo {
  id: string;
  name: string;
  guildId: string;
  guildName: string;
}

export interface ArchiveData {
  archivedAt: string;
  channel: ArchiveChannelInfo;
  messageCount: number;
  imageCount: number;
  reactionCount: number;
  messages: ArchivedMessage[];
}

export interface CollectedArchive {
  archiveDir: string;
  timestamp: string;
  data: ArchiveData;
}

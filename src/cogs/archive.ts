import path from "node:path";
import {
  AttachmentBuilder,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
  VoiceChannel,
} from "discord.js";

import { collectVoiceChannelArchive } from "../archive/collector.ts";
import { renderArchiveHtml } from "../archive/html.ts";
import type { SlashCommand } from "../bot.ts";

const MAX_DISCORD_UPLOAD_BYTES = Math.floor(9.5 * 1024 * 1024);

function hasPermissions(perm: Readonly<PermissionsBitField> | null): boolean {
  const requiredPerms = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.ReadMessageHistory,
  ] as const;

  return (
    perm != null &&
    requiredPerms.map((required) => perm.has(required)).includes(false)
  );
}

export const archive: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("archive")
    .setDescription("HTML")
    .addChannelOption((option) =>
      option
        .setName("vc_id")
        .setDescription("アーカイブ対象の VC")
        .addChannelTypes(ChannelType.GuildVoice)
        .setRequired(true),
    ),

  async execute(interaction) {
    const vc = interaction.options.getChannel("vc_id", true, [
      ChannelType.GuildVoice,
    ]);

    if (!(vc instanceof VoiceChannel)) {
      await interaction.reply({
        content: "チャンネル取得失敗",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const me = vc.guild.members.me;
    const perms = me ? vc.permissionsFor(me) : null;
    if (hasPermissions(perms)) {
      await interaction.reply({
        content: "権限不足",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();

    const collected = await collectVoiceChannelArchive(vc, "logs");

    const localPreview = renderArchiveHtml(collected.data, {
      imageMode: "relative",
    });
    const archivePath = path.join(collected.archiveDir, "archive.html");
    await Bun.write(archivePath, localPreview.html);

    const standalone = renderArchiveHtml(collected.data, {
      imageMode: "inline",
    });

    const attachmentName = `${vc.id}_${collected.timestamp}_archive.html`;
    let attachment: AttachmentBuilder;
    let extraNote = "";

    if (standalone.byteLength <= MAX_DISCORD_UPLOAD_BYTES) {
      attachment = new AttachmentBuilder(Buffer.from(standalone.html, "utf8"), {
        name: attachmentName,
      });
      if (standalone.omittedImageCount > 0) {
        extraNote = `\n容量上限（ローカルへは保存済み）`;
      }
    } else {
      attachment = new AttachmentBuilder(archivePath, {
        name: attachmentName,
      });
      extraNote = "\nファイルサイズ上限（ローカルへは保存済み）";
    }

    const relativeDir = path.relative(process.cwd(), collected.archiveDir);
    await interaction.editReply({
      content: [
        `アーカイブを作成しました: **${vc.name}**`,
        `- メッセージ: ${collected.data.messageCount}件 / リアクション: ${collected.data.reactionCount}件 / 保存画像: ${collected.data.imageCount}件`,
        `- ローカル保存先: \`${relativeDir}\`${extraNote}`,
      ].join("\n"),
      files: [attachment],
    });
  },
};

export const commands: SlashCommand[] = [archive];

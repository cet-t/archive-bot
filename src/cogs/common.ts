import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { SlashCommand } from "../bot.ts";

export const ping: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Respond with Pong and WebSocket latency."),

  async execute(interaction, bot) {
    const latency = bot.ws.ping;
    await interaction.reply({
      content: `Pong! ${latency} ms`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const commands: SlashCommand[] = [];

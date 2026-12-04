import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ActivityType,
  Client,
  Collection,
  Events,
  GatewayIntentBits,
  MessageFlags,
  type ChatInputCommandInteraction,
  type ClientOptions,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type SlashCommandBuilder,
  type SlashCommandOptionsOnlyBuilder,
  type SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";

export type SlashCommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder
  | RESTPostAPIChatInputApplicationCommandsJSONBody;

export interface SlashCommand {
  data: SlashCommandData;
  execute: (
    interaction: ChatInputCommandInteraction,
    bot: Bot,
  ) => Promise<void> | void;
}

export interface CogModule {
  setup?: (bot: Bot) => Promise<void> | void;
  default?: ((bot: Bot) => Promise<void> | void) | SlashCommand;
  commands?: SlashCommand[];
}

const ALL_INTENTS = Object.values(GatewayIntentBits).filter(
  (intent): intent is GatewayIntentBits => typeof intent === "number",
);

const COG_EXTENSIONS = new Set([".ts", ".mts", ".js", ".mjs"]);

function getCommandName(data: SlashCommandData): string {
  return data.name;
}

function serializeCommand(
  data: SlashCommandData,
): RESTPostAPIChatInputApplicationCommandsJSONBody {
  return "toJSON" in data ? data.toJSON() : data;
}

function isSlashCommand(value: unknown): value is SlashCommand {
  return (
    typeof value === "object" &&
    value !== null &&
    "data" in value &&
    "execute" in value &&
    typeof value.execute === "function"
  );
}

export class Bot extends Client {
  public readonly commands = new Collection<string, SlashCommand>();

  constructor(options?: Partial<ClientOptions>) {
    super({
      intents: ALL_INTENTS,
      ...options,
    });

    this.once(Events.ClientReady, async (readyClient) => {
      readyClient.user.setPresence({
        activities: [
          {
            name: "Loading...",
            type: ActivityType.Competing,
          },
        ],
        status: "idle",
      });

      await this.syncCommands();

      readyClient.user.setPresence({
        activities: [
          {
            name: "Running...",
            type: ActivityType.Competing,
          },
        ],
        status: "online",
      });
    });

    this.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) {
        return;
      }

      const command = this.commands.get(interaction.commandName);
      if (!command) {
        return;
      }

      try {
        await command.execute(interaction, this);
      } catch (error) {
        console.error(
          `Error executing command "${interaction.commandName}":`,
          error,
        );
        const reply = {
          content: "There was an error while executing this command.",
          flags: MessageFlags.Ephemeral,
        } as const;
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(reply);
        } else {
          await interaction.reply(reply);
        }
      }
    });
  }

  public registerCommand(command: SlashCommand): void {
    this.commands.set(getCommandName(command.data), command);
  }

  public static cogs(dir: string): string[] {
    const dirPath = path.resolve(dir);
    if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) {
      return [];
    }

    const cogs: string[] = [];
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        entry.name.startsWith("_") ||
        entry.name.endsWith(".d.ts")
      ) {
        continue;
      }

      if (!COG_EXTENSIONS.has(path.extname(entry.name))) {
        continue;
      }

      cogs.push(path.join(dirPath, entry.name));
    }

    return cogs;
  }

  public async setupCogs(cogDir = "src/cogs"): Promise<void> {
    for (const cogPath of Bot.cogs(cogDir)) {
      const mod = (await import(pathToFileURL(cogPath).href)) as CogModule;

      if (Array.isArray(mod.commands)) {
        for (const command of mod.commands) {
          this.registerCommand(command);
        }
      }

      if (typeof mod.setup === "function") {
        await mod.setup(this);
      } else if (typeof mod.default === "function") {
        await mod.default(this);
      } else if (isSlashCommand(mod.default)) {
        this.registerCommand(mod.default);
      }
    }
  }

  public async syncCommands(): Promise<void> {
    if (!this.application) {
      return;
    }

    const payload = [...this.commands.values()].map((command) =>
      serializeCommand(command.data),
    );
    await this.application.commands.set(payload);
  }

  private getToken(key: string): string {
    const token = Bun.env[key];
    if (!token) {
      console.error(`"${key}" not found.`);
      throw new Error(`Environment variable "${key}" is not set.`);
    }
    return token;
  }

  public async boot(key = "TOKEN"): Promise<void> {
    await this.login(this.getToken(key));
  }
}

import { Bot } from "./bot.ts";

export async function main(): Promise<void> {
  const bot = new Bot();
  await bot.setupCogs();
  await bot.boot();
}

if (import.meta.main) {
  await main();
}

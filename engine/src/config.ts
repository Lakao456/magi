// Where things live, and the numbers the guards use. Anything personal (a guard hook, house rules
// of your own) goes in <home>/config.json, never in this file.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './types.ts';

/** The data folder: database, journal, run folders, config. Keep it on a local disk that is not synced. */
export const officeHome = () => process.env.AGENT_OFFICE_HOME || join(homedir(), 'AgentOffice');
export const toolServerPath = () => fileURLToPath(new URL('../office-tool/server.mjs', import.meta.url));

export const DEFAULTS: Config = {
  maxConcurrent: { claude: 2, codex: 2 },
  vendorDailyCalls: { claude: 300, codex: 300 },
  callTimeoutMs: 15 * 60_000,
  roundCap: 3,
  chainLimit: 8,
  pairRate: { count: 12, windowMs: 10 * 60_000 },
  maxAttempts: 2,
  retryDelayMs: 20_000,
  questionSlaMs: 15 * 60_000,
  approvalWaitMs: 10 * 60_000,
  defaultModels: {
    claude: { model: 'sonnet', effort: 'medium' },
    codex: { model: 'gpt-6-luna', effort: 'medium' },
  },
  houseRules: [
    'Write in plain English and keep it short.',
    'Never open, print, copy or move login or token files.',
    'Never delete or overwrite a file you did not create without asking first.',
    'Nothing that costs money (image, video or audio generation, paid services) without the owner\'s yes.',
  ],
  extraRules: [],
  claudeSettings: null,
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Later layers win. Plain objects merge one level deep, so a config file can change one vendor's number. */
function merge(...layers: Array<Partial<Config>>): Config {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [k, v] of Object.entries(layer)) {
      if (v === undefined) continue;
      out[k] = isObj(v) && isObj(out[k]) && k !== 'claudeSettings' ? { ...(out[k] as object), ...v } : v;
    }
  }
  return out as unknown as Config;
}

export function loadConfig(home: string, over: Partial<Config> = {}): Config {
  let file: Partial<Config> = {};
  const path = join(home, 'config.json');
  if (existsSync(path)) {
    try { file = JSON.parse(readFileSync(path, 'utf8')); }
    catch (err) { throw new Error(`${path} is not valid JSON: ${err}`); }
  }
  return merge(DEFAULTS, file, over);
}

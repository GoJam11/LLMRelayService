import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export interface LrsProfile {
  url: string;
  token: string;
}

export interface LrsConfigFile {
  defaultProfile: string;
  profiles: Record<string, LrsProfile>;
}

export interface ResolvedConnection {
  url: string;
  token: string;
  profile: string;
  source: 'flags' | 'env' | 'profile' | 'mixed' | 'none';
}

export function getConfigPath(): string {
  const explicit = process.env.LRS_CONFIG_PATH?.trim();
  if (explicit) return explicit;
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, 'lrs', 'config.json');
  return join(homedir(), '.config', 'lrs', 'config.json');
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
}

export function loadConfigFile(configPath = getConfigPath()): LrsConfigFile {
  if (!existsSync(configPath)) {
    return { defaultProfile: 'default', profiles: {} };
  }
  try {
    const raw = readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LrsConfigFile>;
    const profiles: Record<string, LrsProfile> = {};
    if (parsed.profiles && typeof parsed.profiles === 'object') {
      for (const [name, entry] of Object.entries(parsed.profiles)) {
        if (entry && typeof entry === 'object' && typeof entry.url === 'string' && typeof entry.token === 'string') {
          profiles[name] = {
            url: normalizeBaseUrl(entry.url),
            token: entry.token,
          };
        }
      }
    }
    const defaultProfile =
      typeof parsed.defaultProfile === 'string' && parsed.defaultProfile.trim()
        ? parsed.defaultProfile.trim()
        : 'default';
    return { defaultProfile, profiles };
  } catch {
    return { defaultProfile: 'default', profiles: {} };
  }
}

export function saveConfigFile(config: LrsConfigFile, configPath = getConfigPath()): void {
  const dir = dirname(configPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Ignore on platforms where chmod is not supported.
  }
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Ignore on platforms where chmod is not supported.
  }
}

export function saveProfile(
  name: string,
  profile: LrsProfile,
  setDefault = true,
  configPath = getConfigPath(),
): LrsConfigFile {
  const config = loadConfigFile(configPath);
  const profileName = name.trim() || 'default';
  config.profiles[profileName] = {
    url: normalizeBaseUrl(profile.url),
    token: profile.token.trim(),
  };
  if (setDefault || !config.profiles[config.defaultProfile]) {
    config.defaultProfile = profileName;
  }
  saveConfigFile(config, configPath);
  return config;
}

export function setDefaultProfile(name: string, configPath = getConfigPath()): LrsConfigFile {
  const config = loadConfigFile(configPath);
  if (!config.profiles[name]) {
    throw new Error(`Profile "${name}" does not exist.`);
  }
  config.defaultProfile = name;
  saveConfigFile(config, configPath);
  return config;
}

export function removeProfile(name?: string, configPath = getConfigPath()): { removed: string; config: LrsConfigFile } {
  const config = loadConfigFile(configPath);
  const target = name?.trim() || config.defaultProfile;
  if (!config.profiles[target]) {
    throw new Error(`Profile "${target}" does not exist.`);
  }
  delete config.profiles[target];
  if (config.defaultProfile === target) {
    const remaining = Object.keys(config.profiles);
    config.defaultProfile = remaining[0] ?? 'default';
  }
  saveConfigFile(config, configPath);
  return { removed: target, config };
}

export function resolveConnection(
  flags: { url?: string; token?: string; profile?: string } = {},
  configPath = getConfigPath(),
): ResolvedConnection {
  const config = loadConfigFile(configPath);
  const profileName = flags.profile?.trim() || process.env.LRS_PROFILE?.trim() || config.defaultProfile || 'default';
  const profile = config.profiles[profileName];

  const flagUrl = flags.url?.trim();
  const envUrl = process.env.LRS_URL?.trim();
  const flagToken = flags.token?.trim();
  const envToken = process.env.LRS_API_KEY?.trim() || process.env.GATEWAY_API_KEY?.trim();

  const url = normalizeBaseUrl(flagUrl || envUrl || profile?.url || '');
  const token = flagToken || envToken || profile?.token || '';

  const urlSource = flagUrl ? 'flags' : envUrl ? 'env' : profile?.url ? 'profile' : 'none';
  const tokenSource = flagToken ? 'flags' : envToken ? 'env' : profile?.token ? 'profile' : 'none';

  let source: ResolvedConnection['source'] = 'none';
  if (urlSource === 'none' && tokenSource === 'none') {
    source = 'none';
  } else if (urlSource === tokenSource) {
    source = urlSource;
  } else if (urlSource === 'none') {
    source = tokenSource;
  } else if (tokenSource === 'none') {
    source = urlSource;
  } else {
    source = 'mixed';
  }

  return { url, token, profile: profileName, source };
}

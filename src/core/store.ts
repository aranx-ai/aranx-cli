import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from './errors.ts';

export type Env = Record<string, string | undefined>;

/** The config directory: ARANX_CONFIG_DIR, else $XDG_CONFIG_HOME/aranx, else the OS default. */
export function configDir(env: Env, platform: NodeJS.Platform = process.platform): string {
  if (env.ARANX_CONFIG_DIR) return env.ARANX_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'aranx');
  if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'aranx');
  return join(env.HOME || homedir(), '.config', 'aranx');
}

export function validateProfile(name: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new UsageError(`Invalid profile name "${name}". Use letters, digits, "-" and "_" only.`);
  }
  return name;
}

/** Creates the directory with mode 0700, and tightens it when it exists with looser modes. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const info = await stat(dir);
    if ((info.mode & 0o077) !== 0) await chmod(dir, 0o700);
  }
}

/** Reads a JSON file. Returns undefined when it does not exist. */
export async function readJson<T>(file: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${file} is not valid JSON. Fix or delete it.`);
  }
}

/**
 * Writes JSON with mode 0600 through a temporary file and a rename, so a reader never sees a
 * partial file and a crash never leaves a half-written credential.
 */
export async function writeJsonAtomic(file: string, value: unknown, dir: string): Promise<void> {
  await ensurePrivateDir(dir);
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  if (process.platform !== 'win32') await chmod(file, 0o600);
}

export async function removeFile(file: string): Promise<boolean> {
  try {
    await rm(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Profile settings (config.json)

export interface ProfileSettings {
  apiUrl?: string;
  website?: { id: string; name?: string; url?: string };
}

interface ConfigFile {
  profiles?: Record<string, ProfileSettings>;
}

export class ConfigStore {
  readonly file: string;
  constructor(readonly dir: string) {
    this.file = join(dir, 'config.json');
  }

  async getProfile(profile: string): Promise<ProfileSettings> {
    const config = (await readJson<ConfigFile>(this.file)) ?? {};
    return config.profiles?.[profile] ?? {};
  }

  async updateProfile(
    profile: string,
    update: (current: ProfileSettings) => ProfileSettings,
  ): Promise<ProfileSettings> {
    const config = (await readJson<ConfigFile>(this.file)) ?? {};
    const profiles = { ...(config.profiles ?? {}) };
    const next = update(profiles[profile] ?? {});
    profiles[profile] = next;
    await writeJsonAtomic(this.file, { ...config, profiles }, this.dir);
    return next;
  }

  /**
   * Removes the profile entry when it holds only what a login stored (the API URL). An entry
   * with other settings, such as a default website, stays. Returns true when it removed one.
   */
  async forgetLogin(profile: string): Promise<boolean> {
    const config = await readJson<ConfigFile>(this.file);
    const settings = config?.profiles?.[profile];
    if (!config || !settings) return false;
    if (Object.keys(settings).some((key) => key !== 'apiUrl')) return false;
    const { [profile]: _removed, ...profiles } = config.profiles ?? {};
    await writeJsonAtomic(this.file, { ...config, profiles }, this.dir);
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Credentials (credentials/<profile>.json)

export interface OAuthCredential {
  type: 'oauth';
  apiUrl: string;
  issuer: string;
  clientId: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope: string;
  /** Epoch milliseconds of the login that started the grant. */
  grantedAt: number;
}

export interface ApiKeyCredential {
  type: 'api-key';
  apiUrl: string;
  key: string;
  savedAt: number;
}

export type StoredCredential = OAuthCredential | ApiKeyCredential;

export class CredentialStore {
  readonly dir: string;
  constructor(configDirectory: string) {
    this.dir = join(configDirectory, 'credentials');
  }

  fileFor(profile: string): string {
    return join(this.dir, `${validateProfile(profile)}.json`);
  }

  lockFor(profile: string): string {
    return join(this.dir, `${validateProfile(profile)}.lock`);
  }

  async read(profile: string): Promise<StoredCredential | undefined> {
    return readJson<StoredCredential>(this.fileFor(profile));
  }

  async write(profile: string, credential: StoredCredential): Promise<void> {
    await writeJsonAtomic(this.fileFor(profile), credential, this.dir);
  }

  async remove(profile: string): Promise<boolean> {
    return removeFile(this.fileFor(profile));
  }
}

// ---------------------------------------------------------------------------------------------
// OAuth clients registered with dynamic client registration (oauth-clients.json)

export interface RegisteredClient {
  clientId: string;
  registeredAt: number;
  redirectUris: string[];
}

export class ClientStore {
  readonly file: string;
  constructor(readonly dir: string) {
    this.file = join(dir, 'oauth-clients.json');
  }

  async get(issuer: string): Promise<RegisteredClient | undefined> {
    const all = (await readJson<Record<string, RegisteredClient>>(this.file)) ?? {};
    return all[issuer];
  }

  async set(issuer: string, client: RegisteredClient | undefined): Promise<void> {
    const all = (await readJson<Record<string, RegisteredClient>>(this.file)) ?? {};
    if (client) all[issuer] = client;
    else delete all[issuer];
    await writeJsonAtomic(this.file, all, this.dir);
  }
}

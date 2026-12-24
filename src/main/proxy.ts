/** Turns the proxy settings into the rule the engine asks for every request. Pure, apart from the password file. */
import fs from 'node:fs';
import type { ProxyResolver } from '../http.ts';
import type { Settings } from '../app/settings.ts';

/**
 * The first usable entry of what Windows answers for a URL ("PROXY proxy.corp:8080; DIRECT"), as a proxy URL.
 * SOCKS proxies are not supported by the engine and are passed over.
 */
export function proxyFromPac(answer: string): string | null {
  for (const entry of answer.split(';')) {
    const [kind, address] = entry.trim().split(/\s+/);
    if (/^DIRECT$/i.test(kind)) return null;
    if (/^PROXY$/i.test(kind) && address) return `http://${address}`;
    if (/^HTTPS$/i.test(kind) && address) return `https://${address}`;
  }
  return null;
}

export function manualProxy(address: string, user: string, password: string): string | null {
  if (!address) return null;
  const host = address.replace(/^http:\/\//, '').replace(/\/$/, '');
  return user ? `http://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}` : `http://${host}`;
}

/** `system` answers like Chromium's resolveProxy. Null: always connect directly. */
export function proxyRule(s: Pick<Settings, 'proxyMode' | 'proxyUrl' | 'proxyUser'>, password: string, system: (url: string) => Promise<string>): ProxyResolver | null {
  if (s.proxyMode === 'none') return null;
  if (s.proxyMode === 'system') return async (url) => proxyFromPac(await system(url));
  const proxy = manualProxy(s.proxyUrl, s.proxyUser, password);
  return proxy ? () => Promise.resolve(proxy) : null;
}

/** Encryption by Windows for this user (Electron's safeStorage). */
export interface Vault {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

/** The proxy password, on disk only in encrypted form. */
export class ProxyPassword {
  value = '';
  private readonly file: string;
  private readonly vault: Vault;

  constructor(file: string, vault: Vault) {
    this.file = file;
    this.vault = vault;
    try {
      this.value = vault.decryptString(fs.readFileSync(file));
    } catch {
      /* none saved, or saved by another user: ask for it again */
    }
  }

  /** '' removes it. False when Windows cannot encrypt it: then it is not kept at all. */
  set(password: string): boolean {
    if (password === '') {
      fs.rmSync(this.file, { force: true });
      this.value = '';
      return true;
    }
    if (!this.vault.isEncryptionAvailable()) return false;
    fs.writeFileSync(this.file, this.vault.encryptString(password));
    this.value = password;
    return true;
  }
}

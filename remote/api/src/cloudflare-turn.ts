import type { CloudflareTurnConfig } from "./config";
import type { IceServer } from "./protocol";

const CREDENTIAL_TTL_SECONDS = 6 * 60 * 60;
const REFRESH_INTERVAL_MILLISECONDS = 60 * 60 * 1_000;
const REQUEST_TIMEOUT_MILLISECONDS = 5_000;
const MINIMUM_REMAINING_SECONDS = 60 * 60;
const ENDPOINT = "https://rtc.live.cloudflare.com/v1/turn/keys";
const MAXIMUM_TEXT_LENGTH = 4_096;

export const CLOUDFLARE_STUN_URL = "stun:stun.cloudflare.com:3478";
export const CLOUDFLARE_TURN_URLS = [
  "turn:turn.cloudflare.com:3478?transport=udp",
  "turns:turn.cloudflare.com:443?transport=tcp",
] as const;

export type CloudflareRelayState = "off" | "ready" | "failing";

export interface CloudflareCredential {
  username: string;
  credential: string;
}

interface Held extends CloudflareCredential {
  expiresAtSeconds: number;
}

export class CloudflareTurn {
  readonly #config: CloudflareTurnConfig | null;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #held: Held | null = null;
  #lastFailed = false;
  #refreshing: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(config: CloudflareTurnConfig | null, options: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => Date.now());
  }

  start(): void {
    if (!this.#config || this.#timer) return;
    void this.refresh();
    this.#timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MILLISECONDS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  current(): CloudflareCredential | null {
    const held = this.#held;
    if (!held) return null;
    return held.expiresAtSeconds - this.#now() / 1_000 > MINIMUM_REMAINING_SECONDS ? held : null;
  }

  state(): CloudflareRelayState {
    if (!this.#config) return "off";
    return this.current() ? "ready" : "failing";
  }

  iceServers(): IceServer[] | null {
    const held = this.current();
    if (!held) return null;
    return [
      { urls: CLOUDFLARE_STUN_URL },
      { urls: [...CLOUDFLARE_TURN_URLS], username: held.username, credential: held.credential },
    ];
  }

  refresh(): Promise<void> {
    if (!this.#config) return Promise.resolve();
    this.#refreshing ??= this.#request(this.#config).finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #request(config: CloudflareTurnConfig): Promise<void> {
    try {
      const response = await this.#fetch(
        `${ENDPOINT}/${encodeURIComponent(config.keyId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: CREDENTIAL_TTL_SECONDS }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
        },
      );
      if (!response.ok) throw new Error(`status ${response.status}`);
      const credential = readCredential(await response.json());
      if (!credential) throw new Error("bad answer");
      this.#held = { ...credential, expiresAtSeconds: this.#now() / 1_000 + CREDENTIAL_TTL_SECONDS };
      this.#lastFailed = false;
    } catch (error) {
      const reason =
        error instanceof Error && /^status \d+$|^bad answer$/u.test(error.message) ? error.message : "no answer";
      if (!this.#lastFailed) console.error(`CodeBot Cloudflare relay refresh failed: ${reason}.`);
      this.#lastFailed = true;
    }
  }
}

function readCredential(body: unknown): CloudflareCredential | null {
  if (typeof body !== "object" || body === null) return null;
  const servers = (body as { iceServers?: unknown }).iceServers;
  if (!Array.isArray(servers)) return null;
  for (const server of servers) {
    if (typeof server !== "object" || server === null) continue;
    const { username, credential } = server as { username?: unknown; credential?: unknown };
    if (isUsable(username) && isUsable(credential)) return { username, credential };
  }
  return null;
}

function isUsable(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAXIMUM_TEXT_LENGTH;
}

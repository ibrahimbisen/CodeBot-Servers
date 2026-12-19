import { describe, expect, test } from "bun:test";
import { exportJWK, generateKeyPair } from "jose";
import { CLOUDFLARE_STUN_URL, CloudflareTurn } from "../src/cloudflare-turn";
import { readCloudflareTurn } from "../src/config";
import type { RemoteTicketClaims } from "../src/protocol";
import { RemoteTokenService } from "../src/tokens";

const NOW = 1_800_000_000;
const SECRET_TOKEN = "test-api-token-value";
const SECRET_USER = "test-cloudflare-user";
const SECRET_CREDENTIAL = "test-cloudflare-credential";

const claims = {
  sessionId: "session-a",
  hostId: "host-a",
  sessionExpiresAt: NOW + 86_400,
} as RemoteTicketClaims;

const { publicKey } = await generateKeyPair("EdDSA", { extractable: true });
const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), alg: "EdDSA", use: "sig" }] });

function service(publicStunUrls: string[], cloudflare: CloudflareTurn | null = null) {
  return new RemoteTokenService(
    {
      ticketJwks: jwks,
      ticketJwksUrl: null,
      sessionSecret: "s".repeat(40),
      turnSecret: "t".repeat(40),
      turnHosts: ["turn.home.test"],
      turnPort: 3478,
      turnTlsPort: 5349,
      publicStunUrls,
      signalId: null,
    },
    undefined,
    cloudflare ? { cloudflareIceServers: () => cloudflare.iceServers() } : {},
  );
}

function answer(status: number, body: unknown) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

const goodBody = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
      username: SECRET_USER,
      credential: SECRET_CREDENTIAL,
    },
  ],
};

function cloudflare(fetcher: typeof fetch, clock = { now: NOW * 1_000 }) {
  return new CloudflareTurn({ keyId: "key-1", apiToken: SECRET_TOKEN }, { fetch: fetcher, now: () => clock.now });
}

describe("Cloudflare settings", () => {
  test("both or none", () => {
    expect(readCloudflareTurn(undefined, undefined)).toBeNull();
    expect(readCloudflareTurn("", " ")).toBeNull();
    expect(readCloudflareTurn("abc", "tok")).toEqual({ keyId: "abc", apiToken: "tok" });
    expect(() => readCloudflareTurn("abc", undefined)).toThrow(/together/u);
    expect(() => readCloudflareTurn(undefined, "tok")).toThrow(/together/u);
    expect(() => readCloudflareTurn("a/b", "tok")).toThrow(/bad value/u);
  });
});

describe("Cloudflare relay (1B) with a false Cloudflare", () => {
  test("a good answer: asks the right way, gives only the 3 addresses, leaves out the own relay", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const relay = cloudflare((async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer(201, goodBody);
    }) as unknown as typeof fetch);
    expect(relay.state()).toBe("failing");
    await relay.refresh();
    expect(relay.state()).toBe("ready");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/generate-ice-servers");
    expect(calls[0]?.init.method).toBe("POST");
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET_TOKEN}`);
    expect(calls[0]?.init.body).toBe('{"ttl":21600}');
    const list = service(["stun:a.test:3478"], relay).iceServers(claims, NOW);
    expect(list).toEqual([
      { urls: ["stun:a.test:3478"] },
      { urls: CLOUDFLARE_STUN_URL },
      {
        urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
        username: SECRET_USER,
        credential: SECRET_CREDENTIAL,
      },
    ]);
    expect(JSON.stringify(list)).not.toContain("turn.home.test");
  });
  test("the same stun address is not given twice", async () => {
    const relay = cloudflare((async () => answer(201, goodBody)) as unknown as typeof fetch);
    await relay.refresh();
    const list = service([CLOUDFLARE_STUN_URL], relay).iceServers(claims, NOW);
    expect(JSON.stringify(list).split(CLOUDFLARE_STUN_URL).length - 1).toBe(1);
  });
  test("401, broken text, wrong shape: failing, and the app list is exactly 1A", async () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    try {
      for (const make of [
        () => answer(401, { error: "no" }),
        () => answer(201, "{not json"),
        () => answer(201, { iceServers: [{ urls: "x" }] }),
      ]) {
        const relay = cloudflare((async () => make()) as unknown as typeof fetch);
        await relay.refresh();
        expect(relay.state()).toBe("failing");
        expect(service([], relay).iceServers(claims, NOW)).toEqual(service([]).iceServers(claims, NOW));
      }
    } finally {
      console.error = original;
    }
    expect(errors.join("\n")).not.toContain(SECRET_TOKEN);
    expect(errors.join("\n")).not.toContain(SECRET_CREDENTIAL);
  });
  test("a slow Cloudflare is cut after 5 seconds and never blocks a connecting person", async () => {
    const relay = cloudflare(
      ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as unknown as typeof fetch,
    );
    const started = Date.now();
    const pending = relay.refresh();
    expect(service([], relay).iceServers(claims, NOW)).toHaveLength(2);
    await pending;
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(relay.state()).toBe("failing");
  }, 12_000);
  test("a failed refresh keeps the last good answer until 1 hour is left, then falls back to 1A", async () => {
    const clock = { now: NOW * 1_000 };
    let good = true;
    const relay = cloudflare(
      (async () => (good ? answer(201, goodBody) : answer(500, {}))) as unknown as typeof fetch,
      clock,
    );
    await relay.refresh();
    good = false;
    clock.now += 3 * 3_600_000;
    await relay.refresh();
    expect(relay.state()).toBe("ready");
    clock.now += 2.5 * 3_600_000;
    expect(relay.state()).toBe("failing");
    expect(service([], relay).iceServers(claims, clock.now / 1_000)).toHaveLength(2);
    good = true;
    await relay.refresh();
    expect(relay.state()).toBe("ready");
  });
  test("not set: off, and it never calls out", async () => {
    let called = false;
    const relay = new CloudflareTurn(null, {
      fetch: (async () => {
        called = true;
        return answer(201, goodBody);
      }) as unknown as typeof fetch,
    });
    relay.start();
    await relay.refresh();
    expect(called).toBe(false);
    expect(relay.state()).toBe("off");
    expect(relay.iceServers()).toBeNull();
  });
});

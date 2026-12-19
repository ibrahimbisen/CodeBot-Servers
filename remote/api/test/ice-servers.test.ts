import { describe, expect, test } from "bun:test";
import { decodeSignalServerMessage } from "@codebot/contracts/signal-protocol/decode";
import { exportJWK, generateKeyPair } from "jose";
import { readPublicStunUrls } from "../src/config";
import type { RemoteTicketClaims } from "../src/protocol";
import { RemoteTokenService } from "../src/tokens";

const NOW = 1_800_000_000;

const claims = {
  sessionId: "session-a",
  hostId: "host-a",
  sessionExpiresAt: NOW + 86_400,
} as RemoteTicketClaims;

const { publicKey } = await generateKeyPair("EdDSA", { extractable: true });
const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), alg: "EdDSA", use: "sig" }] });

function service(publicStunUrls: string[]) {
  return new RemoteTokenService({
    ticketJwks: jwks,
    ticketJwksUrl: null,
    sessionSecret: "s".repeat(40),
    turnSecret: "t".repeat(40),
    turnHosts: ["turn.home.test"],
    turnPort: 3478,
    turnTlsPort: 5349,
    publicStunUrls,
    signalId: null,
  });
}

describe("PUBLIC_STUN_URLS", () => {
  test("empty means off", () => {
    expect(readPublicStunUrls(undefined)).toEqual([]);
    expect(readPublicStunUrls("  ")).toEqual([]);
  });
  test("takes up to 3 good entries", () => {
    expect(readPublicStunUrls("stun:a.test:3478, stun:b.test:19302 ,stun:c-1.test:1")).toEqual([
      "stun:a.test:3478",
      "stun:b.test:19302",
      "stun:c-1.test:1",
    ]);
  });
  test("a bad entry stops the start with a clear message", () => {
    for (const bad of [
      "turn:a.test:3478",
      "stun:a.test",
      "stun:a.test:99999",
      "stun:a.test:0",
      "a.test:3478",
      "stun:a b:1",
    ])
      expect(() => readPublicStunUrls(bad)).toThrow(/PUBLIC_STUN_URLS has a bad entry/u);
  });
  test("more than 3 stops the start", () => {
    expect(() => readPublicStunUrls("stun:a.test:1,stun:b.test:1,stun:c.test:1,stun:d.test:1")).toThrow(/more than 3/u);
  });
});

describe("iceServers with public STUN (1A)", () => {
  const own = (username: string) => [
    { urls: "stun:turn.home.test:3478" },
    {
      urls: [
        "turn:turn.home.test:3478?transport=udp",
        "turn:turn.home.test:3478?transport=tcp",
        "turns:turn.home.test:5349?transport=tcp",
      ],
      username,
      credential: expect.any(String),
    },
  ];
  test("off: exactly the present two entries", () => {
    expect(service([]).iceServers(claims, NOW)).toEqual(own(`${NOW + 3_600}:session-a`));
  });
  test("on: the list first, then the present two entries", () => {
    const list = service(["stun:stun.cloudflare.com:3478"]).iceServers(claims, NOW);
    expect(list[0]).toEqual({ urls: ["stun:stun.cloudflare.com:3478"] });
    expect(list.slice(1)).toEqual(own(`${NOW + 3_600}:session-a`));
  });
  test("3 entries stay in one list entry", () => {
    const urls = ["stun:a.test:1", "stun:b.test:2", "stun:c.test:3"];
    expect(service(urls).iceServers(claims, NOW)[0]).toEqual({ urls });
  });
});

describe("old apps accept the new list", () => {
  test("the shared decoder (Mac and phone) takes urls as a list and as a text", () => {
    const list = service(["stun:stun.cloudflare.com:3478", "stun:b.test:3478"]).iceServers(claims, NOW);
    const message = decodeSignalServerMessage(
      JSON.parse(
        JSON.stringify({
          type: "ready",
          version: 1,
          connectionId: "c1",
          resumeToken: "r1",
          iceServers: list,
        }),
      ),
    );
    expect(message).toMatchObject({ type: "ready" });
    const decoded = (message as { iceServers: Array<{ urls: string | string[] }> }).iceServers;
    expect(decoded).toHaveLength(3);
    expect(decoded[0]?.urls).toEqual(["stun:stun.cloudflare.com:3478", "stun:b.test:3478"]);
    expect(decoded[1]?.urls).toBe("stun:turn.home.test:3478");
    expect(Array.isArray(decoded[2]?.urls)).toBe(true);
  });
});

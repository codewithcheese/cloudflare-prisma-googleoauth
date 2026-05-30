import { describe, it, expect } from "vitest";
import { parseCookies, serializeCookie, expireCookie } from "../src/cookies";
import { buildAuthUrl } from "../src/google";

describe("cookies", () => {
  it("parses a Cookie header into a map", () => {
    expect(parseCookies("session=abc; oauth_state=xyz")).toEqual({
      session: "abc",
      oauth_state: "xyz",
    });
  });

  it("returns {} for a null header", () => {
    expect(parseCookies(null)).toEqual({});
  });

  it("url-decodes values", () => {
    expect(parseCookies("a=hello%20world")).toEqual({ a: "hello world" });
  });

  it("serializes a secure, httpOnly cookie by default", () => {
    const c = serializeCookie("session", "abc", { maxAge: 60 });
    expect(c).toContain("session=abc");
    expect(c).toContain("Max-Age=60");
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Secure");
    expect(c).toContain("SameSite=Lax");
  });

  it("expireCookie sets Max-Age=0", () => {
    expect(expireCookie("session")).toContain("Max-Age=0");
  });
});

describe("google.buildAuthUrl", () => {
  it("builds a Google authorize URL with the expected params", () => {
    const url = new URL(
      buildAuthUrl({
        clientId: "cid",
        redirectUri: "https://app.example/auth/callback",
        state: "the-state",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example/auth/callback",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("state")).toBe("the-state");
  });
});

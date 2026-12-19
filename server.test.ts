import test from "node:test";
import assert from "node:assert/strict";
import {
  createStaffBearerToken,
  normalizeServerAudioMime,
  normalizeServerImageMime,
  resolveServerConfig,
  validateBase64Payload,
  verifyStaffBearerToken,
} from "./server";

test("uses CLI --port and --host flags when provided", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts", "--port", "3000", "--host", "0.0.0.0"],
    { PORT: "8080", NGINX_PORT: "8080", NODE_ENV: "development" }
  );
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.host, "0.0.0.0");
  assert.equal(cfg.hmrEnabled, true);
});

test("supports --port= and --host= equals syntax", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts", "--port=4100", "--host=127.0.0.1"],
    {}
  );
  assert.equal(cfg.port, 4100);
  assert.equal(cfg.host, "127.0.0.1");
});

test("avoids colliding with NGINX_PORT in development mode", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts"],
    {
      PORT: "8080",
      NGINX_PORT: "8080",
      DEFAULT_APP_PORT: "3000",
      NODE_ENV: "development",
    }
  );
  assert.equal(cfg.port, 3000);
});

test("uses PORT in production mode even when set to 8080", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts"],
    {
      PORT: "8080",
      NGINX_PORT: "8080",
      DEFAULT_APP_PORT: "3000",
      NODE_ENV: "production",
    }
  );
  assert.equal(cfg.port, 8080);
});

test("disables HMR when DISABLE_HMR=true", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts"],
    { DISABLE_HMR: "true" }
  );
  assert.equal(cfg.hmrEnabled, false);
});

test("validates audio/image MIME types and base64 payloads strictly", () => {
  assert.equal(normalizeServerAudioMime("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(normalizeServerAudioMime("audio/x-m4a"), "audio/mp4");
  assert.equal(normalizeServerAudioMime("application/javascript"), null);

  assert.equal(normalizeServerImageMime("image/jpg"), "image/jpeg");
  assert.equal(normalizeServerImageMime("image/png"), "image/png");
  assert.equal(normalizeServerImageMime("image/svg+xml"), null);

  const ok = validateBase64Payload("data:image/png;base64,SGVsbG8=", 1024);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.data, "SGVsbG8=");

  const bad = validateBase64Payload("not-valid-base64!!!", 1024);
  assert.equal(bad.ok, false);
});

test("signs and verifies HMAC-SHA256 staff Bearer tokens and rejects tampered tokens", () => {
  const { token, expiresAt } = createStaffBearerToken({
    role: "er_staff",
    staffId: "HOSP-ER-108",
    displayName: "Attending ER Physician",
    facilityName: "Care-Preempt Partner ER · Sector 1",
    isDemoSession: false,
  });
  assert.ok(Date.parse(expiresAt) > Date.now());

  const verified = verifyStaffBearerToken(token);
  assert.ok(verified);
  assert.equal(verified?.role, "er_staff");
  assert.equal(verified?.staffId, "HOSP-ER-108");
  assert.equal(verified?.isDemoSession, false);

  // Tampered signature must be rejected
  const [payloadPart, sigPart] = token.split(".");
  const tamperedSig = `${payloadPart}.${sigPart.slice(0, -2)}AA`;
  assert.equal(verifyStaffBearerToken(tamperedSig), null);

  // Tampered payload role escalation must be rejected
  const forgedPayload = Buffer.from(
    JSON.stringify({ ...verified, role: "platform_admin" }),
    "utf8"
  ).toString("base64url");
  assert.equal(verifyStaffBearerToken(`${forgedPayload}.${sigPart}`), null);

  // Malformed tokens must be rejected
  assert.equal(verifyStaffBearerToken(""), null);
  assert.equal(verifyStaffBearerToken("not-a-valid-token"), null);
});

test("binds 0.0.0.0 and honors PORT in Cloud Run even when HOST=127.0.0.1 or NODE_ENV is unset", () => {
  const cfg = resolveServerConfig(
    ["node", "server.ts"],
    {
      K_SERVICE: "care-preempt",
      PORT: "3000",
      NGINX_PORT: "3000",
      HOST: "127.0.0.1",
    }
  );
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.host, "0.0.0.0");
});


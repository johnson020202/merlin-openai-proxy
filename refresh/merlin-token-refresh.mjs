#!/usr/bin/env node

import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_CHAT_URL = "https://www.getmerlin.in/chat";
const KV_KEY = "MERLIN_AUTH_TOKEN";

const env = process.env;
const profileDir = env.MERLIN_PROFILE_DIR || path.join(homedir(), ".cache", "getmerlin2api", "merlin-profile");
const chatUrl = env.MERLIN_CHAT_URL || DEFAULT_CHAT_URL;
const headless = env.MERLIN_HEADLESS !== "false";
const loginTimeoutMs = Number(env.MERLIN_LOGIN_TIMEOUT_MS || 180000);
const accountId = requiredEnv("CLOUDFLARE_ACCOUNT_ID");
const cloudflareApiToken = requiredEnv("CLOUDFLARE_API_TOKEN");
const kvNamespaceId = requiredEnv("CLOUDFLARE_KV_NAMESPACE_ID");

await mkdir(profileDir, { recursive: true });

const { chromium } = await import("playwright");
const browserContext = await chromium.launchPersistentContext(profileDir, {
  headless,
  viewport: { width: 1280, height: 900 }
});

try {
  const page = browserContext.pages()[0] || await browserContext.newPage();
  const tokenPromise = waitForMerlinBearer(page, loginTimeoutMs);

  await page.goto(chatUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(3000);

  const token = await tokenPromise;
  const tokenInfo = decodeJwtInfo(token);
  await validateMerlinToken(token);
  await writeCloudflareKv(token);

  console.log(JSON.stringify({
    ok: true,
    wrote: `Cloudflare KV ${kvNamespaceId}/${KV_KEY}`,
    tokenExpiresAt: tokenInfo.expIso,
    tokenTtlSeconds: tokenInfo.ttlSeconds,
    profileDir
  }, null, 2));
} finally {
  await browserContext.close();
}

function requiredEnv(name) {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function waitForMerlinBearer(page, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for a Merlin authenticated request. Run once with MERLIN_HEADLESS=false and log in."));
    }, timeoutMs);

    const onRequest = (request) => {
      const url = request.url();
      if (!/getmerlin\.in\/arcane\/api\//.test(url)) return;

      const auth = request.headers().authorization;
      if (!auth || !auth.startsWith("Bearer ")) return;

      cleanup();
      resolve(auth.replace(/^Bearer\s+/i, ""));
    };

    const cleanup = () => {
      clearTimeout(timer);
      page.off("request", onRequest);
    };

    page.on("request", onRequest);
  });
}

async function validateMerlinToken(token) {
  const response = await fetch("https://www.getmerlin.in/arcane/api/v1/user/status", {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "x-merlin-version": "web-merlin"
    }
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Merlin token validation failed: HTTP ${response.status} ${detail.slice(0, 300)}`);
  }
}

async function writeCloudflareKv(token) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${kvNamespaceId}/values/${encodeURIComponent(KV_KEY)}`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${cloudflareApiToken}`,
      "content-type": "text/plain"
    },
    body: token
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Cloudflare KV update failed: HTTP ${response.status} ${detail.slice(0, 500)}`);
  }

  const result = await response.json().catch(() => null);
  if (result && result.success === false) {
    throw new Error(`Cloudflare KV update failed: ${JSON.stringify(result.errors || result)}`);
  }
}

function decodeJwtInfo(token) {
  const parts = token.split(".");
  if (parts.length < 2) return { expIso: null, ttlSeconds: null };

  const payload = JSON.parse(Buffer.from(base64UrlToBase64(parts[1]), "base64").toString("utf8"));
  const exp = typeof payload.exp === "number" ? payload.exp : null;
  return {
    expIso: exp ? new Date(exp * 1000).toISOString() : null,
    ttlSeconds: exp ? Math.max(0, exp - Math.floor(Date.now() / 1000)) : null
  };
}

function base64UrlToBase64(value) {
  const padded = value + "=".repeat((4 - value.length % 4) % 4);
  return padded.replace(/-/g, "+").replace(/_/g, "/");
}

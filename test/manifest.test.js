import { test } from "node:test";
import assert from "node:assert";
import { readFile } from "node:fs/promises";

const manifest = JSON.parse(
  await readFile(new URL("../manifest.json", import.meta.url), "utf8"),
);

test("Socket Mode is on and no request URL is configured", () => {
  assert.strictEqual(manifest.settings.socket_mode_enabled, true);
  assert.ok(!("request_url" in manifest.settings.event_subscriptions));
});

test("subscribes to channel messages and Home opens", () => {
  assert.deepStrictEqual(manifest.settings.event_subscriptions.bot_events, [
    "message.channels",
    "app_home_opened",
  ]);
  assert.ok(!("user_events" in manifest.settings.event_subscriptions));
});

test("requests exactly the three bot scopes and no user scopes", () => {
  const bot = [...manifest.oauth_config.scopes.bot].sort();
  assert.deepStrictEqual(bot, ["channels:history", "chat:write", "reactions:write"]);
  assert.ok(!("user" in manifest.oauth_config.scopes));
});

test("the interactive Home tab is on and Messages is off", () => {
  const { app_home } = manifest.features;
  assert.strictEqual(app_home.home_tab_enabled, true);
  assert.deepStrictEqual(manifest.settings.interactivity, {is_enabled: true});
  assert.strictEqual(app_home.messages_tab_enabled, false);
});

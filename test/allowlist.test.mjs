// Milestone 4: the allowlist helpers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { addAllowedId, isTelegramUserId, matchAllowMessage, newAllowCode, parseAllowedIds } from "../src/allowlist.mjs";

const msg = (over = {}, from = {}) => ({
  update_id: 1,
  message: { message_id: 5, date: 1, text: "K7PQ2M", from: { id: 55512345, is_bot: false, first_name: "Sal", username: "sal", ...from }, chat: { id: 55512345, type: "private" }, ...over },
});

test("user IDs and the .env list", () => {
  assert.equal(isTelegramUserId("55512345"), true);
  for (const bad of ["", "0", "-100123456", "12ab", "1".repeat(17), 55512345, " 55512345"]) assert.equal(isTelegramUserId(bad), false, String(bad));
  assert.deepEqual(parseAllowedIds(undefined), []);
  assert.deepEqual(parseAllowedIds(""), []);
  assert.deepEqual(parseAllowedIds("55512345, 66612345,55512345"), ["55512345", "66612345"]);
  assert.throws(() => parseAllowedIds("55512345,*"), /isn't a Telegram user ID/);
  assert.throws(() => parseAllowedIds("55512345,"), /isn't a Telegram user ID/);
  assert.deepEqual(addAllowedId(["55512345"], "66612345"), ["55512345", "66612345"]);
  assert.deepEqual(addAllowedId(["55512345"], "55512345"), ["55512345"]);
  assert.throws(() => addAllowedId([], "abc"), /Not a Telegram user ID/);
});

test("one-time codes: 6 easy characters, different each time", () => {
  const codes = new Set(Array.from({ length: 200 }, newAllowCode));
  assert.ok(codes.size > 195);
  for (const c of codes) assert.match(c, /^[A-HJ-NP-Z2-9]{6}$/);
});

test("only the code, from a person, in a private chat, counts", () => {
  const code = "K7PQ2M";
  assert.deepEqual(matchAllowMessage(msg(), code), { id: "55512345", firstName: "Sal", username: "sal", chatId: 55512345 });
  assert.ok(matchAllowMessage(msg({ text: "  k7pq2m " }), code), "case and spaces don't matter");
  assert.ok(matchAllowMessage(msg({ text: "/allow K7PQ2M" }), code));
  assert.ok(matchAllowMessage(msg({ text: "/allow@example_test_bot K7PQ2M" }), code));
  assert.equal(matchAllowMessage(msg({}, { username: undefined }), code).username, null);
});

test("everything else is ignored", () => {
  const code = "K7PQ2M";
  const ignored = [
    msg({ text: "/start" }),
    msg({ text: "K7PQ2N" }),
    msg({ text: "K7PQ2M please" }),
    msg({ text: undefined }),
    msg({}, { is_bot: true }),
    msg({ chat: { id: -100123, type: "group" } }),
    msg({ chat: { id: 99912345, type: "private" } }),
    msg({ forward_origin: { type: "user" } }),
    msg({ forward_date: 1 }),
    { update_id: 2, edited_message: msg().message },
    { update_id: 3, channel_post: { text: code, chat: { id: -1001, type: "channel" } } },
    {},
    null,
  ];
  for (const u of ignored) assert.equal(matchAllowMessage(u, code), null, JSON.stringify(u));
});

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

const [visibility, readService, managementService, route] = await Promise.all([
    read("src/services/notifications/visibility.service.js"),
    read("src/services/notifications/read.service.js"),
    read("src/services/notifications/management.service.js"),
    read("src/routes/notifications.route.js"),
]);

test("notification visibility starts at the authenticated account creation time", () => {
    assert.match(visibility, /export const resolveNotificationUser = async/);
    assert.match(visibility, /\.from\("user"\)/);
    assert.match(visibility, /user\.created_at/);
    assert.match(visibility, /\.gte\("created_at", user\.created_at\)/);
    assert.match(visibility, /user_id\.eq\.\$\{Number\(user\.user_id\)\},user_id\.is\.null/);
});

test("guest notifications remain limited to public records", () => {
    assert.match(visibility, /if \(!user\) \{\s*return query\.is\("user_id", null\);/);
    assert.match(visibility, /if \(!user\?\.user_id\) return null/);
});

test("every read and management path uses the shared visibility scope", () => {
    assert.match(readService, /applyNotificationVisibility\(/);
    assert.match(managementService, /applyNotificationVisibility\(/);
    assert.match(readService, /resolveNotificationUser\(user\)/);
    assert.match(managementService, /resolveNotificationUser\(user\)/);
    assert.match(managementService, /getVisibleNotificationIds\(notificationUser\)/g);
    assert.match(readService, /getVisibleNotificationIds\(notificationUser\)/);
});

test("notification endpoints use optional authentication for device-scoped public access", () => {
    assert.match(route, /import \{optionalProtect\}/);
    assert.doesNotMatch(route, /import \{protect\}/);
});

import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {once} from "node:events";
import test from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import axios from "axios";

process.env.SUPABASE_URL = "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "mock";
process.env.SECRET_KEY_JWT = "mock-session";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;
const {supabase} = await import("../../src/config/supabase.js");
const {default: routes} = await import("../../src/routes/auth.route.js");
const {globalError} = await import("../../src/middlewares/error.middleware.js");
const {deletePatientAccount} = await import("../../src/services/auth/account.service.js");
const {cancelUserAppointment} = await import("../../src/services/appointments/status.service.js");
const {updateUserAppointment} = await import("../../src/services/appointments/update.service.js");
const {sendNotificationToUser} = await import("../../src/services/notification.service.js");
const {processDoctorBookingNotificationOutbox} = await import("../../src/services/doctors/bookingNotificationOutbox.service.js");
const {registerDevice} = await import("../../src/services/device/management.service.js");
const {register} = await import("../../src/services/auth/register.service.js");
const {getAppointments, getUserAppointments, getDoctorAppointments} =
    await import("../../src/services/appointments/read.service.js");
const {statisticsDashboard} = await import("../../src/services/dashboard/read.service.js");
const credentials = {phone_number: "700000000", current_password: "sample-pass"};
const account = {
    user_id: 12, role: "user", phone_number: "967700000000", is_active: "active",
    phone_verified: true, password: await bcrypt.hash(credentials.current_password, 4),
};

function mockDb(t, rows = {}, rpc = () => assert.fail("Unexpected RPC")) {
    t.mock.method(supabase, "rpc", rpc);
    t.mock.method(supabase, "from", (table) => {
        const filters = [];
        let changes;
        const result = () => (rows[table] || []).filter((row) =>
            filters.every((predicate) => predicate(row)));
        const list = () => ({data: result(), count: result().length});
        return {
            select() { return this; },
            eq(key, value) { filters.push((row) => row[key] === value); return this; },
            in(key, values) { filters.push((row) => values.includes(row[key])); return this; },
            gte(key, value) { filters.push((row) => row[key] >= value); return this; },
            order() { return this; },
            range: list,
            then(resolve) { resolve(list()); },
            limit() { return {data: result()}; },
            maybeSingle() { return {data: result()[0]}; },
            update(value) { changes = value; return this; },
            insert(value) {
                const row = Array.isArray(value) ? value[0] : value;
                if (table === "user") {
                    assert.equal(row.user_id, undefined);
                    row.user_id = 13;
                }
                rows[table].push(row);
                return this;
            },
            single() {
                const row = result()[0];
                if (row && changes) Object.assign(row, changes);
                return {data: row};
            },
        };
    });
}

for (const role of ["doctor", "reception", "admin"]) {
    test("blocks staff role " + role, async (t) => {
        mockDb(t, {user: [{...account, role}]});
        await assert.rejects(deletePatientAccount({...account, role}, credentials), {statusCode: 403});
    });
}
for (const table of ["doctor", "reception_doctors"]) {
    test("blocks inconsistent user linked to " + table, async (t) => {
        mockDb(t, {user: [account], [table]: [account]});
        await assert.rejects(deletePatientAccount(account, credentials), {statusCode: 403});
    });
}

test("mismatched phone and password yield identical errors without calling RPC", async (t) => {
    mockDb(t);
    for (const invalid of [{phone_number: "700000001"}, {current_password: "wrong"}]) {
        await assert.rejects(deletePatientAccount(account, {...credentials, ...invalid}), {
            statusCode: 400, message: "تعذر التحقق من رقم الهاتف وكلمة المرور",
        });
    }
});

test("protected deletion, CSRF, public reauthentication, cookie clearing and JWT revocation", async (t) => {
    const rows = {user: [account]};
    mockDb(t, rows, (name, args) => {
        assert.equal(name, "delete_patient_account");
        assert.equal(args.p_user_id, account.user_id);
        assert.deepEqual(Object.keys(args), ["p_user_id"]);
        rows.user = [];
        return {data: {success: true, detached_appointments: 1, cancelled_appointments: 0}};
    });
    const app = express();
    app.use(express.json(), cookieParser(), routes, globalError);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const url = "http://127.0.0.1:" + server.address().port;
    const cookie = "token=" + jwt.sign({user_id: account.user_id}, process.env.SECRET_KEY_JWT);
    const request = (body, headers = {}, method = "DELETE") => fetch(url + "/account" +
        (method === "POST" ? "/delete-with-credentials" : ""), {
        method, headers: {"Content-Type": "application/json", "X-Confirm-Deletion": "1", ...headers},
        body: JSON.stringify(body),
    });
    assert.equal((await request(credentials)).status, 401);
    assert.equal((await request(credentials, {cookie, "X-Confirm-Deletion": ""})).status, 403);
    assert.equal((await request({...credentials, user_id: 99}, {cookie})).status, 400);
    const response = await request(credentials, {cookie});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).success, true);
    assert.match(response.headers.get("set-cookie"), /token=;.*HttpOnly/);
    assert.equal((await fetch(url + "/me", {headers: {cookie}})).status, 401);
    rows.user = [account];
    assert.equal((await request(credentials, {}, "POST")).status, 200);
    assert.equal((await request({...credentials, phone_number: "700000001"}, {}, "POST")).status, 400);
    assert.equal((await request(credentials, {}, "POST")).status, 429);
    assert.equal(supabase.rpc.mock.calls.length, 2);
});

test("a missing deletion RPC is reported without retrying the legacy overload or clearing the session", async (t) => {
    const rows = {user: [account]};
    mockDb(t, rows, () => ({error: {code: "PGRST202", message: "internal database metadata"}}));
    const logs = t.mock.method(console, "error", () => {});
    const app = express();
    // Use a distinct synthetic client. The previous test exhausts its IP quota.
    app.set("trust proxy", "loopback");
    app.use(express.json(), cookieParser(), routes, globalError);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const cookie = "token=" + jwt.sign({user_id: account.user_id}, process.env.SECRET_KEY_JWT);
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/account", {
        method: "DELETE", headers: {cookie, "Content-Type": "application/json", "X-Confirm-Deletion": "1",
            "X-Forwarded-For": "192.0.2.10"},
        body: JSON.stringify(credentials),
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
    const body = await response.json();
    assert.equal(body.code, "ACCOUNT_DELETION_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(body), /metadata|PGRST202/);
    assert.deepEqual(JSON.parse(logs.mock.calls[0].arguments[0]), {
        event: "account_deletion_unavailable", code: "PGRST202",
    });
    assert.equal(supabase.rpc.mock.calls.length, 1);
    assert.equal(rows.user.length, 1);
});

test("a constraint rejecting detachment is a definite failure", async (t) => {
    mockDb(t, {user: [account]}, () => ({error: {code: "23503"}}));
    await assert.rejects(deletePatientAccount(account, credentials), {statusCode: 409});
});

test("RPC rejection or malformed response never reports success", async (t) => {
    let reply;
    mockDb(t, {user: [account]}, () => reply);
    for (const [message, statusCode] of [["ACCOUNT_INVALID_DATA", 400], ["ACCOUNT_NOT_FOUND", 401],
        ["ACCOUNT_DELETE_FORBIDDEN", 403], ["unknown", 503]]) {
        reply = {error: {message}};
        await assert.rejects(deletePatientAccount(account, credentials), {statusCode});
    }
    reply = {data: [{success: true}]};
    await assert.rejects(deletePatientAccount(account, credentials), {statusCode: 503});
});

test("late patient writes cannot reach a detached or newly approved appointment", async (t) => {
    const row = {appointment_id: 1, user_id: 12, status: "pending", notes: "initial"};
    mockDb(t, {appointment: [row]});
    for (const write of [cancelUserAppointment, updateUserAppointment]) {
        for (const change of [{status: "approved"}, {user_id: null}]) {
            Object.assign(row, {status: "pending", user_id: 12});
            const pending = write({id: 1, userId: 12, user: account, body: {notes: "new"}});
            await Promise.resolve();
            Object.assign(row, change);
            await assert.rejects(pending);
            assert.equal(row.notes, "initial");
            assert.notEqual(row.status, "cancelled");
        }
    }
});

test("null recipients, deleted users and revoked SMS/Push leases are skipped", async (t) => {
    const tasks = ["sms", "push"].map((channel) => ({
        channel, user_id: 12, outbox_id: 3, notification_data: {_lease_token: "old"},
    }));
    mockDb(t, {user_devices: [{user_id: 12, is_active: true, expo_push_token: "test"}]}, () => ({data: tasks}));
    const sms = t.mock.method(axios, "post", () => assert.fail("SMS sent"));
    const push = t.mock.method(globalThis, "fetch", () => assert.fail("Push sent"));
    await sendNotificationToUser({userId: null, type: "appointment"});
    await sendNotificationToUser({userId: 12, type: "appointment"});
    assert.deepEqual(await processDoctorBookingNotificationOutbox(), {claimed: 2, sent: 0, failed: 0});
    assert.equal(sms.mock.calls.length + push.mock.calls.length, 0);
});

test("registration after deletion creates a new owner and a fresh device binding", async (t) => {
    const rows = {user: [], user_devices: []};
    mockDb(t, rows);
    t.mock.method(axios, "post", async () => ({data: {}}));
    await register({phone_number: credentials.phone_number, password: credentials.current_password,
        email: "patient@example.invalid"});
    assert.equal(rows.user[0].role, "user");
    assert.notEqual(rows.user[0].user_id, account.user_id);
    const {device} = await registerDevice(rows.user[0].user_id, {expo_push_token: "old-device"});
    assert.equal(device.user_id, 13);
});

test("detached appointments remain in staff scopes and approved totals but not in a new account", async (t) => {
    const row = {appointment_id: 9, user_id: null, schedule_id: 3, doctor_id: 4,
        status: "approved", total_amount: 70, discount_amount: 30, created_at: new Date().toISOString()};
    const reception = {user_id: 20, role: "reception", is_active: "active", can_access_all_appointments: false};
    mockDb(t, {
        appointment: [row], doctor: [{doctor_id: 4, user_id: 21}],
        doctor_schedule: [{doctor_id: 4, schedule_id: 3}], user: [reception],
        reception_doctors: [{user_id: 20, doctor_id: 4}],
    }, () => ({error: {code: "PGRST202"}}));
    const args = {queryParams: {}, from: 0, to: 9};
    for (const user of [reception, {role: "admin"}]) {
        assert.deepEqual((await getAppointments({...args, user})).appointments, [row]);
    }
    assert.deepEqual((await getDoctorAppointments({...args, userId: 21})).appointments, [row]);
    assert.deepEqual((await getUserAppointments({...args, userId: 13, user: {role: "user"}})).appointments, []);
    const {results} = await statisticsDashboard();
    assert.equal(results.totalRevenue, 70);
    assert.equal(results.acceptedAppointments, 1);
    assert.equal(results.numberAppointments, 1);
});

test("manual SQL contract preserves approved visits, payments and public notices", async () => {
    const sql = await readFile(new URL("../../supabase/manual/patient_account_deletion.sql", import.meta.url), "utf8");
    const body = sql.split("$delete$")[1];
    assert.match(body, /status = 'pending'\s+AND appointment_date >= .*Asia\/Aden/);
    assert.match(body, /SET user_id = NULL WHERE user_id = p_user_id/);
    assert.doesNotMatch(body, /DELETE FROM public\.appointment|total_amount|doctor_fee|discount_amount|payment_receipt|COMMIT/i);
    for (const table of ["notifications", "user_devices", "doctor_booking_notification_outbox"]) {
        assert.ok(body.includes("DELETE FROM public." + table + " WHERE user_id = p_user_id"));
    }
    assert.match(body, /DELETE FROM public.notification_reads/);
    assert.match(sql, /WHERE cancelled.user_id IS NOT NULL/);
    assert.match(sql, /APPOINTMENT_USER_UNAVAILABLE/);
});

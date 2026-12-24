import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import test from "node:test";
import axios from "axios";
import bcrypt from "bcrypt";
import sharp from "sharp";

process.env.SUPABASE_URL = "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "local-stub";
process.env.SECRET_KEY_JWT = randomBytes(32).toString("hex");
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;
const {supabase} = await import("../../src/config/supabase.js");
const {register} = await import("../../src/services/auth/register.service.js");
const {verifyPhoneOTP} = await import("../../src/services/auth/otp.service.js");
const {login} = await import("../../src/services/auth/login.service.js");
const {createSendToken} = await import("../../src/services/auth/auth.helpers.js");
const {logout} = await import("../../src/controller/auth/login.controller.js");
const {changeMyPassword} = await import("../../src/services/users/management.service.js");
const {forgetPassword, verifyPasswordResetCode, resetPassword} = await import("../../src/controller/auth/password.controller.js");
const {createAppointmentForUser} = await import("../../src/services/appointments/create.service.js");
const {sendPushNotification} = await import("../../src/services/notification.service.js");
const {globalError} = await import("../../src/middlewares/error.middleware.js");

// In-memory PostgREST subset. Every provider and write is local to this test.
function accounts(t) {
    let row;
    let code;
    t.mock.method(axios, "post", async (_, body) => {
        code = body.message.match(/\d{6}/)[0];
        return {data: {}};
    });
    t.mock.method(supabase, "from", (table) => {
        assert.equal(table, "user");
        const filters = [];
        let update;
        const execute = () => {
            if (!row || !filters.every((check) => check(row))) return {data: null};
            Object.assign(row, update);
            return {data: {...row}};
        };
        return {
            select() { return this; },
            eq(k, v) { filters.push((r) => r[k] === v); return this; },
            gt(k, v) { filters.push((r) => new Date(r[k]) > new Date(v)); return this; },
            insert([data]) { row = {user_id: 2, ...data}; return this; },
            update(data) { update = data; return this; },
            then(resolve) { resolve(execute()); },
            single: execute,
            maybeSingle: execute,
        };
    });
    t.mock.method(supabase, "rpc", async (name, args) => {
        assert.equal(name, "complete_password_reset");
        assert.equal(row.password_reset_verified, true);
        assert.equal(row.user_id, args.p_user_id);
        row.password_reset_code = null;
        row.password_reset_verified = false;
        row.password = args.p_password_hash;
        return {error: null};
    });
    return () => code;
}

function response() {
    return {
        cookie(key, value, options) { this.stored = {key, value, options}; },
        clearCookie(key) { this.cleared = key; },
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; },
    };
}

test("registration, SMS activation, login, password change, reset proof and logout", async (t) => {
    const otp = accounts(t);
    const phone_number = "700000000";
    const password = randomBytes(12).toString("hex");
    const account = {full_name: "Test patient", phone_number, password, gender: "ذكر", date_of_birth: "1990-01-01"};
    assert.equal(await register(account), true);
    assert.equal(await register(account), false);
    await verifyPhoneOTP({phone_number, otp: otp()});
    const user = await login({login: phone_number, password});
    const res = response();
    createSendToken({...user, password_reset_code: "private", phone_otp: "private"}, 200, res);
    assert.equal(res.stored.options.httpOnly, true);
    assert.equal(res.body.user.user_id, 2);
    assert.doesNotMatch(JSON.stringify(res.body), /otp|password|private/);
    await changeMyPassword(2, {current_password: password, new_password: password + "a"});
    assert.equal((await login({login: phone_number, password: password + "a"})).user_id, 2);

    const fail = (error) => { throw error; };
    await forgetPassword({body: {phone_number}}, res, fail);
    await verifyPasswordResetCode({body: {phone_number, resetCode: otp()}}, res, fail);
    const {key, value, options} = res.stored;
    assert.equal(key, "reset_proof");
    assert.ok(options.httpOnly && options.maxAge <= 600000);
    assert.ok(!JSON.stringify(res.body).includes(value));
    const body = {phone_number, newPassword: password + "b"};
    await assert.rejects(resetPassword({body, cookies: {}}, res, fail), {statusCode: 400});
    const request = {body, cookies: {[key]: value}};
    await resetPassword(request, res, fail);
    assert.equal(res.cleared, key);
    await assert.rejects(resetPassword(request, res, fail), {statusCode: 400});
    const updated = await login({login: phone_number, password: body.newPassword});
    assert.ok(await bcrypt.compare(body.newPassword, updated.password));
    await logout({}, res, fail);
    assert.equal(res.cleared, "token");
});

test("storage and booking contracts preserve receipts when commit outcome is unknown", async (t) => {
    const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const schedule = {
        doctor_id: 1, max_patients: 1, status: "active", doctor: {status: "active"},
        day_of_week: new Date(date).toLocaleDateString("ar-SA", {weekday: "long", timeZone: "UTC"}),
    };
    let count = 0;
    t.mock.method(supabase, "from", (table) => ({
        select() { return this; }, eq() { return this; }, in() { return {count}; },
        single() { return {data: table === "doctor_schedule" ? schedule : null}; },
        maybeSingle() { return {data: null}; },
    }));
    const removed = [];
    const storage = supabase.storage;
    t.mock.method(storage, "from", (bucket) => {
        assert.equal(bucket, "payment-receipts");
        return {
            upload: async (name, bytes, options) => {
                assert.equal(options.cacheControl, "0");
                assert.equal((await sharp(bytes).metadata()).format, "webp");
                return {};
            },
            remove: async ([name]) => {removed.push(name); return {};},
        };
    });
    let result = {data: {appointment_id: 12}, status: 200};
    t.mock.method(supabase, "rpc", async (name) => {
        assert.equal(name, "create_appointment_with_booking_lock");
        return result;
    });
    const buffer = await sharp({create: {width: 10, height: 10, channels: 3, background: "white"}}).png().toBuffer();
    const request = {body: {appointment_date: date, doctor_id: 1, schedule_id: 1}, file: {buffer}, userId: 2};
    assert.equal((await createAppointmentForUser(request)).appointment_id, 12);
    count = 1;
    await assert.rejects(createAppointmentForUser(request), {statusCode: 400});
    count = 0;
    result = {error: {message: "DOCTOR_BOOKING_CLOSED"}, status: 400};
    await assert.rejects(createAppointmentForUser(request), {statusCode: 400});
    assert.equal(removed.length, 1);
    result = {error: {message: "timeout"}, status: 0};
    await assert.rejects(createAppointmentForUser(request), {statusCode: 503});
    assert.equal(removed.length, 1);
    await assert.rejects(createAppointmentForUser({...request, file: {buffer: Buffer.from("invalid")}}));
    assert.equal(supabase.rpc.mock.callCount(), 3);
});

test("private pushes omit patient content and expire unregistered addresses", async (t) => {
    const invalid = [];
    t.mock.method(supabase, "from", () => ({
        update({is_active}) {
            assert.equal(is_active, false);
            return {in: (_, tokens) => {invalid.push(...tokens); return {};}};
        },
    }));
    t.mock.method(globalThis, "fetch", async (_, options) => {
        const messages = JSON.parse(options.body);
        assert.equal(messages.length, 1);
        assert.equal(messages[0].channelId, "default");
        assert.doesNotMatch(options.body, /private|appointment_id/);
        return {ok: true, json: async () => ({data: [{status: "error", details: {error: "DeviceNotRegistered"}}]})};
    });
    const token = "ExpoPushToken[synthetic]";
    await sendPushNotification({tokens: [token, token, "ExponentPushToken[dev-test]"], privateDelivery: true,
        data: {appointment_id: 1}, title: "private", message: "private"});
    assert.deepEqual(invalid, [token]);
});

test("production errors never include untrusted diagnostics", () => {
    const res = response();
    globalError(new Error("private"), {}, res, () => {});
    assert.equal(res.code, 500);
    assert.doesNotMatch(JSON.stringify(res.body), /private|stack/);
});

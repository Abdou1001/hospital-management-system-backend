import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import sharp from "sharp";

process.env.SUPABASE_URL = "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "local-stub";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const {supabase} = await import("../../src/config/supabase.js");
const {register} = await import("../../src/services/auth/register.service.js");
const {createAppointmentForUser} = await import("../../src/services/appointments/create.service.js");

const account = {
    full_name: "Test patient", phone_number: "700000000", gender: "ذكر",
    date_of_birth: "1990-01-01", password: "local-test",
};
const disconnected = {status: 0, data: null, error: {message: "fetch failed"}};
const busy = {status: 503, data: null, error: {code: "PGRST001"}};

function registration(t, firstResult, committed = false) {
    let row;
    let inserts = 0;
    const sms = t.mock.method(axios, "post", async () => ({data: {}}));
    t.mock.method(supabase, "from", () => {
        const filters = [];
        return {
            select() { return this; },
            eq(key, value) { filters.push([key, value]); return this; },
            maybeSingle() {
                return {data: row && filters.every(([k, v]) => row[k] === v) ? row : null};
            },
            insert([data]) {
                inserts++;
                if (committed || inserts > 1) row = {...data, user_id: 11};
                return {select: () => ({single: () => inserts === 1 ? firstResult : {data: row}})};
            },
        };
    });
    return () => ({inserts, messages: sms.mock.callCount()});
}

test("registration retries a rejected database connection and sends one code", async (t) => {
    const counts = registration(t, busy);
    assert.equal(await register(account), true);
    assert.deepEqual(counts(), {inserts: 2, messages: 1});
});

test("a lost registration response is confirmed without inserting twice", async (t) => {
    const counts = registration(t, disconnected, true);
    assert.equal(await register(account), true);
    assert.deepEqual(counts(), {inserts: 1, messages: 1});
});

test("an unconfirmed account cannot trigger another insert or SMS", async (t) => {
    const counts = registration(t, disconnected);
    await assert.rejects(register(account), {statusCode: 503});
    assert.deepEqual(counts(), {inserts: 1, messages: 0});
});

async function booking(t, firstResult, committed = false) {
    const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const schedule = {
        doctor_id: 1, max_patients: 3, status: "active", doctor: {status: "active"},
        day_of_week: new Date(date).toLocaleDateString("ar-SA", {weekday: "long", timeZone: "UTC"}),
    };
    let row;
    t.mock.method(supabase, "from", (table) => {
        const filters = {};
        return {
            select() { return this; },
            eq(k, v) { filters[k] = v; return this; },
            in() { return {count: 0}; },
            single() { return {data: table === "doctor_schedule" ? schedule : null}; },
            maybeSingle() {
                assert.equal(filters.user_id, 2);
                assert.ok(filters.payment_receipt);
                return {data: row && row.payment_receipt === filters.payment_receipt ? row : null};
            },
        };
    });
    const upload = t.mock.fn(async () => ({}));
    const remove = t.mock.fn(async () => ({}));
    t.mock.method(supabase.storage, "from", () => ({upload, remove}));
    let attempts = 0;
    const rpc = t.mock.method(supabase, "rpc", async (_, {p_appointment}) => {
        attempts++;
        if (committed || attempts > 1) row = {...p_appointment, appointment_id: 32};
        return attempts === 1 ? firstResult : {data: row, status: 200};
    });
    const buffer = await sharp({create: {width: 10, height: 10, channels: 3, background: "white"}}).png().toBuffer();
    const create = () => createAppointmentForUser({
        body: {schedule_id: 1, appointment_date: date}, file: {buffer}, userId: 2,
    });
    const counts = () => [upload, rpc, remove].map((fn) => fn.mock.callCount());
    return {create, counts};
}

test("a rolled-back booking can retry once without uploading a second receipt", async (t) => {
    const {create, counts} = await booking(t, {status: 500, error: {code: "40001"}});
    assert.equal((await create()).appointment_id, 32);
    assert.deepEqual(counts(), [1, 2, 0]);
});

test("a lost booking response is matched to this user's exact receipt", async (t) => {
    const {create, counts} = await booking(t, disconnected, true);
    assert.equal((await create()).appointment_id, 32);
    assert.deepEqual(counts(), [1, 1, 0]);
});

test("an unresolved booking is neither repeated nor stripped of its receipt", async (t) => {
    const {create, counts} = await booking(t, disconnected);
    await assert.rejects(create(), {statusCode: 503});
    assert.deepEqual(counts(), [1, 1, 0]);
});

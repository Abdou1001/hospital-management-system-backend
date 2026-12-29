import assert from "node:assert/strict";
import test from "node:test";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const {supabase} = await import("../../src/config/supabase.js");
const appointmentsRouter = (await import("../../src/routes/appointments.route.js")).default;
const {updateBookingSettingsSchema} = await import(
    "../../src/validations/appointments.validation.js"
);
const {
    getBookingSettings,
    updateBookingNumberStart,
} = await import("../../src/services/appointments/bookingSettings.service.js");
const {createAppointmentForUser} = await import(
    "../../src/services/appointments/create.service.js"
);

test("updateBookingSettingsSchema accepts positive integers and rejects invalid values", () => {
    assert.deepEqual(
        updateBookingSettingsSchema.parse({booking_number_start: 5}),
        {booking_number_start: 5},
    );
    assert.deepEqual(
        updateBookingSettingsSchema.parse({booking_number_start: "12"}),
        {booking_number_start: 12},
    );

    const invalidInputs = [
        {},
        {booking_number_start: 0},
        {booking_number_start: -3},
        {booking_number_start: 2.5},
        {booking_number_start: "abc"},
        {booking_number_start: ""},
        {booking_number_start: null},
        {booking_number_start: true},
        {booking_number_start: false},
        {booking_number_start: 1000001},
        {booking_number_start: 5, extra: "field"},
    ];

    for (const input of invalidInputs) {
        assert.equal(
            updateBookingSettingsSchema.safeParse(input).success,
            false,
            `Expected rejection for ${JSON.stringify(input)}`,
        );
    }
});

test("getBookingSettings returns the global settings row and handles missing/error states", async (t) => {
    const row = {
        id: 1,
        booking_number_start: 5,
        updated_at: "2026-12-29T10:00:00.000Z",
    };

    t.mock.method(supabase, "from", (table) => {
        assert.equal(table, "booking_settings");
        return {
            select() { return this; },
            eq(col, val) {
                assert.equal(col, "id");
                assert.equal(val, 1);
                return this;
            },
            maybeSingle() {
                return {data: row, error: null};
            },
        };
    });

    assert.deepEqual(await getBookingSettings(), row);

    t.mock.method(supabase, "from", () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle() { return {data: null, error: null}; },
    }));

    await assert.rejects(() => getBookingSettings(), {statusCode: 404});

    t.mock.method(supabase, "from", () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle() { return {data: null, error: {message: "db error"}}; },
    }));

    await assert.rejects(() => getBookingSettings(), {statusCode: 500});
});

test("updateBookingNumberStart updates only booking_settings id=1 without touching appointments", async (t) => {
    const touchedTables = [];
    let updatedPayload;

    t.mock.method(supabase, "from", (table) => {
        touchedTables.push(table);
        return {
            update(payload) {
                updatedPayload = payload;
                return this;
            },
            eq(col, val) {
                assert.equal(col, "id");
                assert.equal(val, 1);
                return this;
            },
            select() { return this; },
            maybeSingle() {
                return {
                    data: {
                        id: 1,
                        booking_number_start: updatedPayload.booking_number_start,
                        updated_at: updatedPayload.updated_at,
                    },
                    error: null,
                };
            },
        };
    });

    const result = await updateBookingNumberStart(25);

    assert.deepEqual(touchedTables, ["booking_settings"]);
    assert.equal(result.id, 1);
    assert.equal(result.booking_number_start, 25);
    assert.ok(result.updated_at);
});

test("booking-settings routes are registered before /:id and restricted to admin", () => {
    const routeLayers = appointmentsRouter.stack.filter((layer) => layer.route);
    const paths = routeLayers.map((layer) => ({
        path: layer.route.path,
        methods: Object.keys(layer.route.methods),
        stackLength: layer.route.stack.length,
    }));

    const bookingSettingsGetIndex = paths.findIndex(
        (r) => r.path === "/booking-settings" && r.methods.includes("get"),
    );
    const bookingSettingsPatchIndex = paths.findIndex(
        (r) => r.path === "/booking-settings" && r.methods.includes("patch"),
    );
    const paramIdIndex = paths.findIndex((r) => r.path === "/:id");

    assert.ok(bookingSettingsGetIndex !== -1);
    assert.ok(bookingSettingsPatchIndex !== -1);
    assert.ok(bookingSettingsGetIndex < paramIdIndex);
    assert.ok(bookingSettingsPatchIndex < paramIdIndex);

    const getLayer = routeLayers[bookingSettingsGetIndex].route;
    const patchLayer = routeLayers[bookingSettingsPatchIndex].route;

    // protect + allowedTo("admin") + controller
    assert.equal(getLayer.stack.length, 3);
    // protect + allowedTo("admin") + validate + controller
    assert.equal(patchLayer.stack.length, 4);

    // Ensure non-admin roles (user, reception, doctor) are rejected by allowedTo("admin")
    const adminGuard = getLayer.stack[1].handle;
    let capturedError;
    adminGuard({user: {role: "reception"}}, {}, (err) => {
        capturedError = err;
    });
    assert.equal(capturedError?.statusCode, 403);

    let adminAllowed = false;
    adminGuard({user: {role: "admin"}}, {}, (err) => {
        adminAllowed = !err;
    });
    assert.equal(adminAllowed, true);
});

test("createAppointmentForUser maps BOOKING_SETTINGS_NOT_FOUND to 500 without leaking DB details", async (t) => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const matchingDay = new Date(tomorrow).toLocaleDateString("ar-SA", {
        weekday: "long",
        timeZone: "UTC",
    });

    t.mock.method(supabase, "from", (table) => ({
        select() { return this; },
        eq() { return this; },
        in() { return {count: 0, error: null}; },
        single() {
            return {
                data: table === "doctor_schedule"
                    ? {
                        schedule_id: 10,
                        doctor_id: 3,
                        max_patients: 5,
                        status: "active",
                        day_of_week: matchingDay,
                        doctor: {doctor_id: 3, status: "active", is_hidden: false},
                    }
                    : null,
                error: null,
            };
        },
    }));

    t.mock.method(supabase, "rpc", async () => ({
        data: null,
        status: 400,
        error: {message: "BOOKING_SETTINGS_NOT_FOUND"},
    }));

    await assert.rejects(
        () =>
            createAppointmentForUser({
                body: {
                    schedule_id: 10,
                    patient_name: "أحمد محمد",
                    patient_phone: "967777777777",
                    patient_age: 30,
                    patient_gender: "ذكر",
                    appointment_date: tomorrow,
                },
                userId: 5,
            }),
        (error) => error.statusCode === 500 && !error.message.includes("BOOKING_SETTINGS_NOT_FOUND"),
    );
});

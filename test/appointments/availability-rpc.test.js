import assert from "node:assert/strict";
import test from "node:test";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const {supabase} = await import("../../src/config/supabase.js");
const appointmentsRouter = (await import("../../src/routes/appointments.route.js")).default;
const {getAvailableAppointmentSlotsSchema} = await import(
    "../../src/validations/appointments.validation.js"
);
const {getAvailableAppointmentSlots} = await import(
    "../../src/services/appointments/availability.service.js"
);
const {getAvailableAppointmentSlotsInfo} = await import(
    "../../src/controller/appointments/availability.controller.js"
);

test("1. returns 7 available seats when max_patients is 20 with 5 pending and 8 approved", async (t) => {
    let rpcName;
    let rpcParams;

    t.mock.method(supabase, "rpc", async (fn, params) => {
        rpcName = fn;
        rpcParams = params;
        return {
            data: {
                schedule_id: 12,
                appointment_date: "2026-12-30",
                max_patients: 20,
                pending_count: 5,
                approved_count: 8,
                booked_count: 13,
                available_seats: 7,
                is_full: false,
            },
            error: null,
        };
    });

    const result = await getAvailableAppointmentSlots({
        scheduleId: 12,
        appointmentDate: "2026-12-30",
    });

    assert.equal(rpcName, "get_available_appointment_slots");
    assert.deepEqual(rpcParams, {
        p_schedule_id: 12,
        p_appointment_date: "2026-12-30",
    });
    assert.deepEqual(result, {
        schedule_id: 12,
        appointment_date: "2026-12-30",
        max_patients: 20,
        pending_count: 5,
        approved_count: 8,
        booked_count: 13,
        available_seats: 7,
        is_full: false,
    });
});

test("2. returns 0 available seats and is_full=true when schedule is full", async (t) => {
    t.mock.method(supabase, "rpc", async () => ({
        data: [
            {
                schedule_id: 12,
                appointment_date: "2026-12-30",
                max_patients: 20,
                pending_count: 12,
                approved_count: 8,
                booked_count: 20,
                available_seats: 0,
                is_full: true,
            },
        ],
        error: null,
    }));

    let statusCode;
    let jsonBody;
    const req = {
        validatedQuery: {schedule_id: 12, appointment_date: "2026-12-30"},
    };
    const res = {
        status(code) {
            statusCode = code;
            return this;
        },
        json(body) {
            jsonBody = body;
            return this;
        },
    };

    await getAvailableAppointmentSlotsInfo(req, res, () => {});

    assert.equal(statusCode, 200);
    assert.equal(jsonBody.status, "success");
    assert.equal(jsonBody.results.available_seats, 0);
    assert.equal(jsonBody.results.is_full, true);
});

test("3. passes through RPC counts where rejected and cancelled appointments do not count", async (t) => {
    // Only pending (2) + approved (3) = 5 booked out of 20 -> 15 available,
    // even if rejected/cancelled rows exist in the database.
    t.mock.method(supabase, "rpc", async () => ({
        data: {
            schedule_id: 12,
            appointment_date: "2026-12-30",
            max_patients: 20,
            pending_count: 2,
            approved_count: 3,
            booked_count: 5,
            available_seats: 15,
            is_full: false,
        },
        error: null,
    }));

    const result = await getAvailableAppointmentSlots({
        scheduleId: 12,
        appointmentDate: "2026-12-30",
    });

    assert.equal(result.booked_count, 5);
    assert.equal(result.available_seats, 15);
});

test("4. rejects invalid appointment_date formats and non-existent calendar dates", () => {
    const invalidDates = [
        "2026/12/30",
        "30-12-2026",
        "2026-02-30",
        "2026-13-01",
        "not-a-date",
        "",
        undefined,
    ];

    for (const appointment_date of invalidDates) {
        const parsed = getAvailableAppointmentSlotsSchema.safeParse({
            schedule_id: "12",
            appointment_date,
        });
        assert.equal(
            parsed.success,
            false,
            `Expected rejection for date ${String(appointment_date)}`,
        );
    }
});

test("5. rejects invalid schedule_id values", () => {
    const invalidScheduleIds = ["0", "-5", "3.5", "abc", "", null, true, undefined];

    for (const schedule_id of invalidScheduleIds) {
        const parsed = getAvailableAppointmentSlotsSchema.safeParse({
            schedule_id,
            appointment_date: "2026-12-30",
        });
        assert.equal(
            parsed.success,
            false,
            `Expected rejection for schedule_id ${String(schedule_id)}`,
        );
    }

    const valid = getAvailableAppointmentSlotsSchema.safeParse({
        schedule_id: "12",
        appointment_date: "2026-12-30",
    });
    assert.equal(valid.success, true);
    assert.equal(valid.data.schedule_id, 12);
});

test("6. throws 404 when schedule is not found (empty RPC result or SCHEDULE_NOT_FOUND)", async (t) => {
    t.mock.method(supabase, "rpc", async () => ({
        data: [],
        error: null,
    }));

    await assert.rejects(
        () =>
            getAvailableAppointmentSlots({
                scheduleId: 99999,
                appointmentDate: "2026-12-30",
            }),
        (err) => err.statusCode === 404,
    );

    t.mock.method(supabase, "rpc", async () => ({
        data: null,
        error: {message: "APPOINTMENT_SCHEDULE_NOT_FOUND"},
    }));

    await assert.rejects(
        () =>
            getAvailableAppointmentSlots({
                scheduleId: 99999,
                appointmentDate: "2026-12-30",
            }),
        (err) => err.statusCode === 404,
    );
});

test("7. throws 500 without leaking DB details when RPC fails", async (t) => {
    t.mock.method(supabase, "rpc", async () => ({
        data: null,
        error: {code: "PGRST202", message: "function public.get_available_appointment_slots does not exist"},
    }));

    await assert.rejects(
        () =>
            getAvailableAppointmentSlots({
                scheduleId: 12,
                appointmentDate: "2026-12-30",
            }),
        (err) =>
            err.statusCode === 500 &&
            !err.message.includes("PGRST202") &&
            !err.message.includes("get_available_appointment_slots"),
    );
});

test("GET /availability is registered before /:id and protected by protect", () => {
    const routeLayers = appointmentsRouter.stack.filter((layer) => layer.route);
    const availabilityIndex = routeLayers.findIndex(
        (layer) =>
            layer.route.path === "/availability" &&
            Object.keys(layer.route.methods).includes("get"),
    );
    const paramIdIndex = routeLayers.findIndex((layer) => layer.route.path === "/:id");

    assert.ok(availabilityIndex !== -1);
    assert.ok(availabilityIndex < paramIdIndex);
    // protect + validateQuery + controller
    assert.equal(routeLayers[availabilityIndex].route.stack.length, 3);
});

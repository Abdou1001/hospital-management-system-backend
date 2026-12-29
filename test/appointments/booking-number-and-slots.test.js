import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const {supabase} = await import("../../src/config/supabase.js");
const {insertAppointmentSchema} = await import(
    "../../src/validations/appointments.validation.js"
);
const {
    OCCUPIED_APPOINTMENT_STATUSES,
    calculateAvailableSlots,
    formatAppointment,
    formatAppointments,
    selectStatment,
} = await import("../../src/services/appointments/appointment.helpers.js");
const {createAppointmentForUser} = await import(
    "../../src/services/appointments/create.service.js"
);
const {getDoctorSchedulesInfo} = await import(
    "../../src/services/doctorsSchedules/read.service.js"
);

const bookingMigrationSql = await readFile(
    new URL(
        "../../supabase/migrations/20261229000000_booking_number_generation.sql",
        import.meta.url,
    ),
    "utf8",
);

const getTomorrowDate = () => {
    const tomorrow = new Date(Date.now() + 86400000);
    return tomorrow.toISOString().slice(0, 10);
};

const getArabicDayForDate = (dateStr) =>
    new Date(dateStr).toLocaleDateString("ar-SA", {
        weekday: "long",
        timeZone: "UTC",
    });

test("booking number migration calculates per-schedule-date sequence inside FOR UPDATE transaction", () => {
    assert.match(bookingMigrationSql, /FROM public\.doctor_schedule AS schedule[\s\S]*FOR UPDATE;/);
    assert.match(bookingMigrationSql, /FROM public\.booking_settings AS bs\s+WHERE bs\.id = 1/);
    assert.match(
        bookingMigrationSql,
        /GREATEST\(\s*COALESCE\(MAX\(appointment\.booking_number\), v_booking_number_start - 1\),\s*v_booking_number_start - 1\s*\) \+ 1/,
    );
    assert.match(
        bookingMigrationSql,
        /WHERE appointment\.schedule_id = \(p_appointment ->> 'schedule_id'\)::bigint\s+AND appointment\.appointment_date = v_appointment_date\s+AND appointment\.booking_number IS NOT NULL;/,
    );
    // Cancelled and rejected appointments must remain in MAX(booking_number) so numbers are never reused.
    const maxBookingBlock = bookingMigrationSql.slice(
        bookingMigrationSql.indexOf("INTO v_booking_number"),
        bookingMigrationSql.indexOf("INSERT INTO public.appointment"),
    );
    assert.doesNotMatch(maxBookingBlock, /status\s+IN/i);
    assert.match(bookingMigrationSql, /booking_number,\s*status/);
});

test("rejects client-supplied booking_number in appointment creation payload", () => {
    const parsed = insertAppointmentSchema.safeParse({
        schedule_id: 10,
        patient_name: "أحمد محمد",
        patient_phone: "967777777777",
        patient_age: 30,
        patient_gender: "ذكر",
        appointment_date: getTomorrowDate(),
        booking_number: 99,
    });

    assert.equal(parsed.success, false);
});

test("maps booking_number unique index conflict to 409 without leaking internal DB details", async (t) => {
    const date = getTomorrowDate();
    const schedule = {
        schedule_id: 10,
        doctor_id: 3,
        max_patients: 5,
        status: "active",
        day_of_week: getArabicDayForDate(date),
        doctor: {
            doctor_id: 3,
            status: "active",
            is_hidden: false,
        },
    };

    t.mock.method(supabase, "from", (table) => ({
        select() { return this; },
        eq() { return this; },
        in() { return {count: 0, error: null}; },
        single() {
            return {data: table === "doctor_schedule" ? schedule : null, error: null};
        },
    }));

    t.mock.method(supabase, "rpc", async () => ({
        data: null,
        status: 409,
        error: {
            code: "23505",
            message: 'duplicate key value violates unique constraint "uq_appointment_schedule_date_booking_number"',
        },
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
                    appointment_date: date,
                },
                userId: 5,
            }),
        (error) =>
            error.statusCode === 409 &&
            !error.message.includes("uq_appointment_schedule_date_booking_number"),
    );
});

test("preserves original created_at and booking_number in appointment responses", async () => {
    assert.match(selectStatment, /^\s*\*,/m);

    const originalCreatedAt = "2026-12-29T00:12:00.000Z";
    const appointment = {
        appointment_id: 77,
        appointment_date: "2026-12-30",
        created_at: originalCreatedAt,
        booking_number: 5,
        payment_receipt: null,
        doctor_schedule: {
            schedule_id: 10,
            doctor_id: 3,
            doctor: {
                doctor_id: 3,
                full_name: "د. علي",
                gender: "ذكر",
                path_image: null,
            },
        },
    };

    await formatAppointment(appointment);
    assert.equal(appointment.created_at, originalCreatedAt);
    assert.equal(appointment.booking_number, 5);

    const list = [{...appointment}];
    await formatAppointments(list);
    assert.equal(list[0].created_at, originalCreatedAt);
    assert.equal(list[0].booking_number, 5);
});

test("calculateAvailableSlots enforces occupied statuses, non-negative floor, and availability flag", () => {
    assert.deepEqual(OCCUPIED_APPOINTMENT_STATUSES, ["pending", "approved"]);

    assert.deepEqual(
        calculateAvailableSlots({maxPatients: 10, activeAppointmentsCount: 3}),
        {
            max_patients: 10,
            active_appointments_count: 3,
            available_slots: 7,
            is_available: true,
        },
    );

    assert.deepEqual(
        calculateAvailableSlots({maxPatients: 10, activeAppointmentsCount: 10}),
        {
            max_patients: 10,
            active_appointments_count: 10,
            available_slots: 0,
            is_available: false,
        },
    );

    // Never return a negative count even if active count exceeds max_patients.
    assert.deepEqual(
        calculateAvailableSlots({maxPatients: 5, activeAppointmentsCount: 8}),
        {
            max_patients: 5,
            active_appointments_count: 8,
            available_slots: 0,
            is_available: false,
        },
    );

    // Closed doctor/schedule forces available_slots to 0 while reporting active count.
    assert.deepEqual(
        calculateAvailableSlots({
            maxPatients: 10,
            activeAppointmentsCount: 2,
            isScheduleAvailable: false,
        }),
        {
            max_patients: 10,
            active_appointments_count: 2,
            available_slots: 0,
            is_available: false,
        },
    );
});

test("getDoctorSchedulesInfo returns available slots for exact doctor, schedule, and date", async (t) => {
    const date = getTomorrowDate();
    const matchingDay = getArabicDayForDate(date);
    const otherDay = matchingDay === "السبت" ? "الاحد" : "السبت";
    const capturedFilters = {};

    const schedules = [
        {
            schedule_id: 101,
            doctor_id: 7,
            day_of_week: matchingDay,
            shift_type: "صباحية",
            start_time: "08:00:00",
            end_time: "12:00:00",
            max_patients: 5,
            status: "active",
        },
        {
            schedule_id: 102,
            doctor_id: 7,
            day_of_week: matchingDay,
            shift_type: "مسائية",
            start_time: "16:00:00",
            end_time: "20:00:00",
            max_patients: 3,
            status: "active",
        },
        {
            schedule_id: 103,
            doctor_id: 7,
            day_of_week: otherDay,
            shift_type: "صباحية",
            start_time: "08:00:00",
            end_time: "12:00:00",
            max_patients: 4,
            status: "active",
        },
    ];

    t.mock.method(supabase, "from", (table) => {
        const filters = {};
        return {
            select() { return this; },
            eq(key, value) {
                filters[key] = value;
                return this;
            },
            in(key, value) {
                filters[key] = value;
                return this;
            },
            maybeSingle() {
                if (table === "doctor") {
                    return {
                        data: {
                            doctor_id: 7,
                            status: "active",
                            is_hidden: false,
                            is_booking_open: true,
                            booking_reopen_at: null,
                        },
                        error: null,
                    };
                }
                return {data: null, error: null};
            },
            then(resolve) {
                if (table === "doctor_schedule") {
                    return resolve({data: [...schedules], error: null});
                }
                if (table === "appointment") {
                    Object.assign(capturedFilters, filters);
                    return resolve({
                        data: [
                            {schedule_id: 101},
                            {schedule_id: 101},
                            {schedule_id: 102},
                            {schedule_id: 102},
                            {schedule_id: 102},
                        ],
                        error: null,
                    });
                }
                return resolve({data: [], error: null});
            },
        };
    });

    const response = await getDoctorSchedulesInfo("7", {appointment_date: date});

    assert.equal(capturedFilters.doctor_id, 7);
    assert.equal(capturedFilters.appointment_date, date);
    assert.deepEqual(capturedFilters.status, ["pending", "approved"]);

    const morning = response.results.find((s) => s.schedule_id === 101);
    const evening = response.results.find((s) => s.schedule_id === 102);
    const wrongDay = response.results.find((s) => s.schedule_id === 103);

    assert.equal(morning.max_patients, 5);
    assert.equal(morning.active_appointments_count, 2);
    assert.equal(morning.available_slots, 3);
    assert.equal(morning.is_available, true);

    assert.equal(evening.max_patients, 3);
    assert.equal(evening.active_appointments_count, 3);
    assert.equal(evening.available_slots, 0);
    assert.equal(evening.is_available, false);

    assert.equal(wrongDay.available_slots, 0);
    assert.equal(wrongDay.is_available, false);
});

test("getDoctorSchedulesInfo returns zero available_slots when doctor booking is closed", async (t) => {
    const date = getTomorrowDate();
    const matchingDay = getArabicDayForDate(date);

    t.mock.method(supabase, "from", (table) => ({
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        maybeSingle() {
            return {
                data: {
                    doctor_id: 7,
                    status: "active",
                    is_hidden: false,
                    is_booking_open: false,
                    booking_reopen_at: null,
                },
                error: null,
            };
        },
        then(resolve) {
            if (table === "doctor_schedule") {
                return resolve({
                    data: [
                        {
                            schedule_id: 101,
                            doctor_id: 7,
                            day_of_week: matchingDay,
                            shift_type: "صباحية",
                            start_time: "08:00:00",
                            end_time: "12:00:00",
                            max_patients: 5,
                            status: "active",
                        },
                    ],
                    error: null,
                });
            }
            return resolve({data: [{schedule_id: 101}], error: null});
        },
    }));

    const response = await getDoctorSchedulesInfo("7", {
        appointment_date: date,
        schedule_id: "101",
    });

    assert.equal(response.results.length, 1);
    assert.equal(response.results[0].max_patients, 5);
    assert.equal(response.results[0].active_appointments_count, 1);
    assert.equal(response.results[0].available_slots, 0);
    assert.equal(response.results[0].is_available, false);
});

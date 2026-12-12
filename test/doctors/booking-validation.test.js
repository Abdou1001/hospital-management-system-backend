import assert from "node:assert/strict";
import test from "node:test";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

const {toggleDoctorBookingSchema} = await import(
    "../../src/validations/doctors.validation.js"
);

const getAdenCalendarDate = (daysFromToday = 0) => {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Aden",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        })
            .formatToParts(new Date())
            .filter(({type}) => type !== "literal")
            .map(({type, value}) => [type, value]),
    );
    const date = new Date(Date.UTC(parts.year, Number(parts.month) - 1, parts.day));
    date.setUTCDate(date.getUTCDate() + daysFromToday);

    return date.toISOString().slice(0, 10);
};

test("accepts an empty indefinite closure request and a valid calendar date", () => {
    assert.equal(toggleDoctorBookingSchema.safeParse({}).success, true);
    assert.equal(
        toggleDoctorBookingSchema.safeParse({
            booking_reopen_date: getAdenCalendarDate(1),
        }).success,
        true,
    );
});

test("rejects malformed calendar dates and unsupported booking fields", () => {
    assert.equal(
        toggleDoctorBookingSchema.safeParse({
            booking_reopen_date: "2026-02-30",
        }).success,
        false,
    );
    assert.equal(
        toggleDoctorBookingSchema.safeParse({doctor_id: 99}).success,
        false,
    );
});

test("rejects a booking suspension date in the past", () => {
    const result = toggleDoctorBookingSchema.safeParse({
        booking_reopen_date: "2020-01-01",
    });

    assert.equal(result.success, false);
    assert.equal(
        result.error.issues[0].message,
        "تاريخ إعادة فتح الحجوزات لا يمكن أن يكون في الماضي.",
    );
});

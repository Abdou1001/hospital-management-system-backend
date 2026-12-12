import assert from "node:assert/strict";
import test from "node:test";
import {
    applyEffectiveDoctorBookingState,
    isDoctorBookingEffectivelyOpen,
} from "../../src/services/doctors/booking.service.js";

test("treats an elapsed temporary suspension as effectively open", () => {
    const now = new Date();
    const elapsedReopenAt = new Date(now.getTime() - 1000).toISOString();
    const doctor = {
        is_booking_open: false,
        booking_reopen_at: elapsedReopenAt,
    };

    assert.equal(
        isDoctorBookingEffectivelyOpen(doctor, now),
        true,
    );
    assert.equal(applyEffectiveDoctorBookingState(doctor).is_booking_open, true);
    assert.equal(doctor.booking_reopen_at, null);
});

test("keeps indefinite and unexpired suspensions closed", () => {
    const now = new Date();
    const futureReopenAt = new Date(now.getTime() + 1000).toISOString();

    assert.equal(
        isDoctorBookingEffectivelyOpen(
            {is_booking_open: false, booking_reopen_at: null},
            now,
        ),
        false,
    );
    assert.equal(
        isDoctorBookingEffectivelyOpen(
            {
                is_booking_open: false,
                booking_reopen_at: futureReopenAt,
            },
            now,
        ),
        false,
    );
});

import assert from "node:assert/strict";
import test from "node:test";
import {
    insertAppointmentSchema,
    updateAppointmentSchema,
} from "../../src/validations/appointments.validation.js";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

const {assertScheduleDoctorMatch, selectStatment} = await import(
    "../../src/services/appointments/appointment.helpers.js"
);

const appointmentPayload = {
    schedule_id: 10,
    patient_name: "أحمد محمد",
    patient_phone: "967777777777",
    patient_age: 30,
    patient_gender: "ذكر",
    appointment_date: "2026-11-25",
};

test("creates an appointment without a department and accepts an optional doctor assertion", () => {
    const validResult = insertAppointmentSchema.safeParse(appointmentPayload);
    assert.equal(validResult.success, true);
    assert.equal(validResult.data.doctor_id, undefined);

    const withDoctor = insertAppointmentSchema.safeParse({
        ...appointmentPayload,
        doctor_id: "3",
    });
    assert.equal(withDoctor.success, true);
    assert.equal(withDoctor.data.doctor_id, 3);

    const invalidDoctor = insertAppointmentSchema.safeParse({
        ...appointmentPayload,
        doctor_id: "3.5",
    });
    assert.equal(invalidDoctor.success, false);

    const removedDepartment = insertAppointmentSchema.safeParse({
        ...appointmentPayload,
        depart_id: 3,
    });
    assert.equal(removedDepartment.success, false);
});

test("validates the existing patient-editable fields on appointment updates", () => {
    const validResult = updateAppointmentSchema.safeParse({
        patient_name: "محمد أحمد",
        patient_phone: "967711111111",
        patient_age: 31,
        patient_gender: "ذكر",
        notes: "ملاحظة",
    });

    assert.equal(validResult.success, true);

    const invalidPhone = updateAppointmentSchema.safeParse({
        patient_phone: "invalid",
    });
    assert.equal(invalidPhone.success, false);
});

test("rejects a doctor assertion that does not match the selected schedule", () => {
    assert.doesNotThrow(() =>
        assertScheduleDoctorMatch({doctor_id: 3, schedule: {doctor_id: 3}}),
    );
    assert.doesNotThrow(() =>
        assertScheduleDoctorMatch({doctor_id: undefined, schedule: {doctor_id: 3}}),
    );
    assert.throws(
        () => assertScheduleDoctorMatch({doctor_id: 4, schedule: {doctor_id: 3}}),
        (error) => error.statusCode === 400,
    );
});

test("includes the existing doctor gender field in appointment responses", () => {
    assert.match(
        selectStatment,
        /doctor \(\s*doctor_id,\s*full_name,\s*gender,\s*path_image/s,
    );
});

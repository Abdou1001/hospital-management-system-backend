import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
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
const {changeAppointmentStatus} = await import(
    "../../src/services/appointments/status.service.js"
);
const {supabase} = await import("../../src/config/supabase.js");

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

test("approves without issuing an empty admin-notes update after the lock RPC", async () => {
    const originalFrom = supabase.from;
    const originalRpc = supabase.rpc;
    const pendingAppointment = {
        appointment_id: 42,
        appointment_date: "2026-11-25",
        doctor_id: 3,
        status: "pending",
        user_id: 9,
        doctor_schedule: null,
        payment_receipt: null,
    };
    const approvedAppointment = {...pendingAppointment, status: "approved"};
    let appointmentSelectCount = 0;
    let updateCalled = false;
    let rpcArgs;

    supabase.from = (table) => {
        if (table === "appointment") {
            return {
                select() {
                    return this;
                },
                eq() {
                    return this;
                },
                update() {
                    updateCalled = true;
                    return this;
                },
                async single() {
                    appointmentSelectCount += 1;
                    return {
                        data: appointmentSelectCount === 1
                            ? pendingAppointment
                            : approvedAppointment,
                        error: null,
                    };
                },
            };
        }

        if (table === "user") {
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle() { return {data: {user_id: 1}}; },
            };
        }

        if (table === "notifications") {
            return {
                insert() {
                    return this;
                },
                select() {
                    return this;
                },
                async single() {
                    return {data: {notification_id: 1}, error: null};
                },
            };
        }

        if (table === "user_devices") {
            return {
                select() {
                    return this;
                },
                eq() {
                    return this;
                },
                then(resolve) {
                    return resolve({data: [], error: null});
                },
            };
        }

        throw new Error(`Unexpected table: ${table}`);
    };
    supabase.rpc = async (name, args) => {
        rpcArgs = {name, args};
        return {data: 42, error: null};
    };

    try {
        const appointment = await changeAppointmentStatus({
            id: 42,
            status: "approved",
            admin_notes: undefined,
            user: {user_id: 1, role: "admin"},
        });

        assert.equal(appointment.status, "approved");
        assert.equal(updateCalled, false);
        assert.deepEqual(rpcArgs, {
            name: "approve_appointment_with_lock",
            args: {p_appointment_id: 42, p_actor_user_id: 1},
        });
    } finally {
        supabase.from = originalFrom;
        supabase.rpc = originalRpc;
    }
});

test("reconciles an already approved appointment without a second RPC or notification", async () => {
    const originalFrom = supabase.from;
    const originalRpc = supabase.rpc;
    const appointment = {
        appointment_id: 42,
        appointment_date: "2026-11-25",
        doctor_id: 3,
        status: "approved",
        user_id: 9,
        doctor_schedule: null,
        payment_receipt: null,
    };
    let rpcCalled = false;

    supabase.from = (table) => {
        if (table !== "appointment") throw new Error(`Unexpected table: ${table}`);

        return {
            select() {
                return this;
            },
            eq() {
                return this;
            },
            async single() {
                return {data: appointment, error: null};
            },
        };
    };
    supabase.rpc = async () => {
        rpcCalled = true;
        return {data: null, error: null};
    };

    try {
        const result = await changeAppointmentStatus({
            id: 42,
            status: "approved",
            user: {user_id: 1, role: "admin"},
        });

        assert.equal(result.status, "approved");
        assert.equal(rpcCalled, false);
    } finally {
        supabase.from = originalFrom;
        supabase.rpc = originalRpc;
    }
});

test("rejects through the status RPC and returns its JSON object without a second appointment query", async () => {
    const originalFrom = supabase.from;
    const originalRpc = supabase.rpc;
    const rejectedAppointment = {
        appointment_id: 42,
        appointment_date: "2026-11-25",
        doctor_id: 3,
        status: "rejected",
        user_id: 9,
        admin_notes: "سبب الرفض",
        doctor_schedule: null,
        payment_receipt: null,
    };
    let rpcArgs;
    let appointmentQueryCount = 0;

    supabase.from = (table) => {
        if (table === "appointment") {
            appointmentQueryCount += 1;
            throw new Error("The rejection path must use the RPC result directly");
        }

        if (table === "user") {
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle() { return {data: {user_id: 1}}; },
            };
        }

        if (table === "notifications") {
            return {
                insert() {
                    return this;
                },
                select() {
                    return this;
                },
                async single() {
                    return {data: {notification_id: 1}, error: null};
                },
            };
        }

        if (table === "user_devices") {
            return {
                select() {
                    return this;
                },
                eq() {
                    return this;
                },
                then(resolve) {
                    return resolve({data: [], error: null});
                },
            };
        }

        throw new Error(`Unexpected table: ${table}`);
    };
    supabase.rpc = async (name, args) => {
        rpcArgs = {name, args};
        return {data: rejectedAppointment, error: null};
    };

    try {
        const appointment = await changeAppointmentStatus({
            id: 42,
            status: "rejected",
            admin_notes: "سبب الرفض",
            user: {user_id: 1, role: "admin"},
        });

        assert.equal(appointment.status, "rejected");
        assert.equal(appointmentQueryCount, 0);
        assert.deepEqual(rpcArgs, {
            name: "change_appointment_status_with_reception_access",
            args: {
                p_appointment_id: 42,
                p_actor_user_id: 1,
                p_status: "rejected",
                p_admin_note: "سبب الرفض",
            },
        });
    } finally {
        supabase.from = originalFrom;
        supabase.rpc = originalRpc;
    }
});

test("keeps the approval lock RPC aligned with doctor-scoped Reception access", async () => {
    const migration = await readFile(
        new URL(
            "../../supabase/migrations/20261217000000_align_appointment_approval_reception_access.sql",
            import.meta.url,
        ),
        "utf8",
    );

    assert.match(migration, /FROM public\.reception_doctors/);
    assert.match(migration, /doctor_id = v_appointment\.doctor_id/);
    assert.doesNotMatch(migration, /v_appointment\.depart_id/);
});

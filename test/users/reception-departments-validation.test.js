import assert from "node:assert/strict";
import test from "node:test";
import {updateReceptionDoctorsSchema} from "../../src/validations/users.validation.js";

test("accepts an empty or unique positive Reception doctor assignment list", () => {
    assert.equal(
        updateReceptionDoctorsSchema.safeParse({
            doctor_ids: [],
            can_access_all_appointments: true,
        }).success,
        true,
    );
    assert.equal(
        updateReceptionDoctorsSchema.safeParse({
            doctor_ids: [2, "3"],
            can_access_all_appointments: false,
        })
            .success,
        true,
    );
});

test("rejects duplicate and invalid Reception doctor IDs", () => {
    const duplicateDoctors = updateReceptionDoctorsSchema.safeParse({
        doctor_ids: [2, 2],
        can_access_all_appointments: false,
    });
    assert.equal(duplicateDoctors.success, false);
    assert.equal(
        duplicateDoctors.error.issues[0].message,
        "لا يمكن تكرار الأطباء المحددين.",
    );

    assert.equal(
        updateReceptionDoctorsSchema.safeParse({
            doctor_ids: [0],
            can_access_all_appointments: false,
        }).success,
        false,
    );
    assert.equal(
        updateReceptionDoctorsSchema.safeParse({
            doctor_ids: [1.5],
            can_access_all_appointments: false,
        }).success,
        false,
    );

    assert.equal(
        updateReceptionDoctorsSchema.safeParse({
            doctor_ids: [1],
            can_access_all_appointments: true,
        }).success,
        false,
    );
});

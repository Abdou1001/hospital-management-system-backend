import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.SECRET_KEY_JWT = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";

const {paginateQuery} = await import("../../src/utils/pagination.js");
const {createSendToken} = await import("../../src/services/auth/auth.helpers.js");
const {supabase} = await import("../../src/config/supabase.js");
const {hashOTP} = await import("../../src/utils/otp.js");
const {verifyPhoneOTP} = await import("../../src/services/auth/otp.service.js");

test("enforces bounded positive pagination values", () => {
    assert.deepEqual(paginateQuery({page: "2", limit: "100"}), {
        page: 2,
        limit: 100,
        from: 100,
        to: 199,
    });

    for (const query of [{limit: "0"}, {limit: "101"}, {page: "-1"}, {page: "1.5"}]) {
        assert.throws(() => paginateQuery(query), (error) => error.statusCode === 400);
    }
});

test("requires secure authentication cookies in production without breaking development", () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const response = {
        cookieOptions: null,
        cookie(name, value, options) {
            this.cookieOptions = options;
            return this;
        },
        status() {
            return this;
        },
        json() {},
    };

    try {
        process.env.NODE_ENV = "production";
        createSendToken({user_id: 1, role: "user", password: "hash"}, 200, response);
        assert.equal(response.cookieOptions.secure, true);
        assert.equal(response.cookieOptions.httpOnly, true);

        process.env.NODE_ENV = "development";
        createSendToken({user_id: 2, role: "user", password: "hash"}, 200, response);
        assert.equal(response.cookieOptions.secure, false);
    } finally {
        process.env.NODE_ENV = originalNodeEnv;
    }
});

test("does not retain raw OTP diagnostic logging and defines atomic security RPCs", async () => {
    const [passwordSource, phoneSource, otpSource, migration] = await Promise.all([
        readFile(new URL("../../src/services/auth/password.service.js", import.meta.url), "utf8"),
        readFile(new URL("../../src/services/auth/phone.service.js", import.meta.url), "utf8"),
        readFile(new URL("../../src/services/auth/otp.service.js", import.meta.url), "utf8"),
        readFile(new URL("../../supabase/migrations/20261128000001_production_security_and_appointment_approval.sql", import.meta.url), "utf8"),
    ]);

    assert.doesNotMatch(passwordSource, /console\.log\(otp\)/);
    assert.doesNotMatch(phoneSource, /console\.log\(otp\)/);
    assert.doesNotMatch(otpSource, /Date\.now\(\) > user\.phone_otp_expires/);
    assert.match(migration, /complete_password_reset/);
    assert.match(migration, /verify_phone_change/);
    assert.match(migration, /approve_appointment_with_lock/);
    assert.match(migration, /FOR UPDATE/);
});

test("rejects a phone OTP with an expired ISO timestamp before activating the account", async () => {
    const originalFrom = supabase.from;
    let updateCalled = false;

    supabase.from = () => ({
        select() {
            return this;
        },
        eq() {
            return this;
        },
        async single() {
            return {
                data: {
                    user_id: 7,
                    phone_verified: false,
                    phone_otp: hashOTP("123456"),
                    phone_otp_expires: "2020-01-01T00:00:00.000Z",
                },
                error: null,
            };
        },
        update() {
            updateCalled = true;
            return this;
        },
    });

    try {
        await assert.rejects(
            () => verifyPhoneOTP({phone_number: "777654321", otp: "123456"}),
            (error) => error.statusCode === 400 && error.message === "انتهت صلاحية رمز التحقق",
        );
        assert.equal(updateCalled, false);
    } finally {
        supabase.from = originalFrom;
    }
});

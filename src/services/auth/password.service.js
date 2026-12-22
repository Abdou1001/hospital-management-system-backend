import {randomBytes} from "node:crypto";
import bcrypt from "bcrypt";

import {supabase} from "../../config/supabase.js";

import ApiError from "../../utils/ApiError.js";
import {normalizeYemenPhone} from "../../utils/phone.js";
import {generateOTPData, hashOTP} from "../../utils/otp.js";

import {sendOTP} from "../whatsapp.service.js";

/**
 * Request a password reset.
 *
 * Finds a verified user, generates a reset OTP,
 * saves its hash, and sends the code via SMS.
 *
 * @param {object} data - Registered phone number.
 * @returns {Promise<void>}
 */
export const forgetPassword = async ({phone_number}) => {
    // 1. Normalize phone number
    const phone = normalizeYemenPhone(phone_number);

    // 2. Find the registered user
    const {data: user, error} = await supabase
        .from("user")
        .select("*")
        .eq("phone_number", phone)
        .single();

    if (!user || error) {
        throw new ApiError("رقم الهاتف غير موجود", 404);
    }

    // 3. Require phone verification
    if (!user.phone_verified) {
        throw new ApiError("الحساب غير مفعل، يرجى تفعيل رقم الهاتف أولاً", 400);
    }

    // 4. Generate a password reset OTP
    const {otp, hashedOTP, expires} = generateOTPData();

    // 5. Save reset code and expiration
    const {error: updateError} = await supabase
        .from("user")
        .update({
            password_reset_code: hashedOTP,
            password_reset_expires: expires,
            password_reset_verified: false,
        })
        .eq("user_id", user.user_id);

    if (updateError) {
        throw new ApiError("حدث خطأ أثناء إنشاء رمز التحقق", 500);
    }

    // 6. Send reset OTP through SMS
    try {
        await sendOTP(phone, otp, user.user_id, "password_reset_code");
    } catch {
        // Clear reset data if SMS delivery fails
        await supabase
            .from("user")
            .update({
                password_reset_code: null,
                password_reset_expires: null,
                password_reset_verified: false,
            })
            .eq("user_id", user.user_id)
            .eq("password_reset_code", hashedOTP);

        throw new ApiError(
            "فشل إرسال رمز التحقق برسالة نصية، حاول مرة أخرى",
            500,
        );
    }

};

/**
 * Verify the password reset code.
 *
 * Checks the submitted code against its stored hash
 * and expiration date.
 *
 * @param {object} data - Phone number and reset code.
 * @returns {Promise<string>} Single-use proof for the requesting client.
 */
export const verifyPasswordResetCode = async ({phone_number, resetCode}) => {
    // 1. Normalize phone number
    const phone = normalizeYemenPhone(phone_number);

    // 2. Hash the submitted reset code
    const hashedPasswordResetCode = hashOTP(resetCode);

    // 3. Find user with valid reset credentials
    const {data: user, error} = await supabase
        .from("user")
        .select("*")
        .eq("phone_number", phone)
        .eq("password_reset_code", hashedPasswordResetCode)
        .gt("password_reset_expires", new Date().toISOString())
        .single();

    if (!user || error) {
        throw new ApiError(
            "رمز التحقق غير صالح أو انتهت صلاحيته، حاول مرة أخرى",
            400,
        );
    }

    // Exchange the OTP for an opaque, client-bound proof. A newer OTP or a
    // concurrent verification must not be overwritten by this request.
    const proof = randomBytes(32).toString("hex");
    const {data: verified, error: updateError} = await supabase.from("user")
        .update({password_reset_verified: true, password_reset_code: hashOTP(proof)})
        .eq("user_id", user.user_id)
        .eq("password_reset_code", hashedPasswordResetCode)
        .gt("password_reset_expires", new Date().toISOString())
        .select("user_id").maybeSingle();

    if (updateError) throw new ApiError("تعذر التحقق من الرمز", 503);
    if (!verified) throw new ApiError("رمز التحقق غير صالح أو انتهت صلاحيته", 400);
    return proof;
};

/**
 * Reset the user's password.
 *
 * Requires a previously verified reset request,
 * hashes the new password, and clears reset credentials.
 *
 * @param {object} data - Phone number and new password.
 * @returns {Promise<void>}
 */
export const resetPassword = async ({phone_number, newPassword}, proof) => {
    const invalid = "انتهت صلاحية طلب الاستعادة، أعد التحقق من رقم الهاتف";
    if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) throw new ApiError(invalid, 400);
    // 1. Normalize phone number
    const phone = normalizeYemenPhone(phone_number);

    // Require the same client before deriving the new password hash.
    const {data: user, error} = await supabase.from("user")
        .select("user_id")
        .eq("phone_number", phone)
        .eq("password_reset_code", hashOTP(proof))
        .eq("password_reset_verified", true)
        .gt("password_reset_expires", new Date().toISOString())
        .maybeSingle();

    if (error) throw new ApiError("تعذر التحقق من طلب الاستعادة", 503);
    if (!user) throw new ApiError(invalid, 400);

    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // 4. Atomically validate expiry and consume the one-time reset state.
    const {error: resetError} = await supabase.rpc("complete_password_reset", {
        p_user_id: user.user_id,
        p_password_hash: hashedPassword,
    });

    if (resetError?.message?.includes("PASSWORD_RESET_EXPIRED")) {
        throw new ApiError("رمز التحقق غير صالح أو انتهت صلاحيته، حاول مرة أخرى", 400);
    }

    if (resetError?.message?.includes("USER_NOT_FOUND")) {
        throw new ApiError("المستخدم غير موجود، حاول مرة أخرى", 404);
    }

    if (resetError?.message?.includes("PASSWORD_HASH_INVALID")) {
        throw new ApiError("كلمة المرور الجديدة غير صالحة", 400);
    }

    if (resetError) {
        throw new ApiError(
            "حدث خطأ أثناء تغيير كلمة المرور، حاول مرة أخرى",
            500,
        );
    }
};

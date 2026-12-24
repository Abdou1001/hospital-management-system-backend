import bcrypt from "bcrypt";

import {supabase} from "../../config/supabase.js";

import {runDatabaseWrite} from "../../utils/databaseWrite.js";
import ApiError from "../../utils/ApiError.js";
import {normalizeYemenPhone} from "../../utils/phone.js";
import {generateOTPData} from "../../utils/otp.js";

import {sendOTP} from "../whatsapp.service.js";

/**
 * Register a user or resend verification OTP.
 *
 * Creates a new account when the phone number is unused.
 * For existing unverified accounts, updates and resends OTP.
 *
 * @param {object} userData - Registration details.
 * @returns {Promise<boolean>} True if a new user was created.
 */
export const register = async ({
    full_name,
    email,
    password,
    date_of_birth,
    gender,
    phone_number,
}) => {
    const phone = normalizeYemenPhone(phone_number);
    const {data: existingUser, error: lookupError} = await supabase
        .from("user")
        .select("user_id,phone_verified")
        .eq("phone_number", phone)
        .maybeSingle();

    if (lookupError) throw new ApiError("تعذر التحقق من الحساب", 503);
    if (existingUser?.phone_verified) {
        throw new ApiError("رقم الهاتف مسجل بالفعل، يمكنك تسجيل الدخول", 409);
    }

    const {otp, hashedOTP, expires} = generateOTPData();
    const details = {
        full_name,
        email: email?.trim().toLowerCase() || null,
        gender,
        date_of_birth,
        password: await bcrypt.hash(password, 12),
        phone_otp: hashedOTP,
        phone_otp_expires: expires,
    };

    const {data, error, status} = await runDatabaseWrite(() => {
        const users = supabase.from("user");
        if (existingUser) {
            // Do not edit an account verified by a concurrent request.
            return users.update(details)
                .eq("user_id", existingUser.user_id)
                .eq("role", "user").eq("is_active", "active").eq("phone_verified", false)
                .select("user_id").maybeSingle();
        }
        return users.insert([{
            ...details,
            phone_number: phone,
            phone_verified: false,
            role: "user",
            is_active: "active",
            created_at: new Date(),
        }]).select("user_id").single();
    });

    let userId = data?.user_id;
    if (status === 0 || status >= 500 || (!error && !userId)) {
        // A dropped response can follow a commit. Match this exact registration
        // attempt without putting password or OTP hashes in a request URL.
        const {data: saved, error: readError} = await supabase
            .from("user")
            .select("user_id,password,phone_otp")
            .eq("phone_number", phone)
            .eq("role", "user").eq("is_active", "active").eq("phone_verified", false)
            .maybeSingle();
        if (readError || !saved?.user_id || saved.password !== details.password ||
            saved.phone_otp !== hashedOTP || (existingUser && saved.user_id !== existingUser.user_id)) {
            throw new ApiError("تعذر تأكيد تسجيل الحساب", 503);
        }
        userId = saved.user_id;
    } else if (error) {
        if (existingUser) throw new ApiError("حدث خطأ أثناء إنشاء رمز التحقق", 500);
        throw new ApiError("حدث خطأ أثناء إنشاء الحساب، حاول مرة أخرى", 400);
    }

    await sendOTP(phone, otp, userId);
    return !existingUser;
};

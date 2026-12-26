import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";
import bcrypt from "bcrypt";
import {normalizeYemenPhone} from "../../utils/phone.js";
import {CACHE_KEYS} from "../../config/cache.js";
import {deleteCache, deleteByPattern} from "../cache.service.js";

const forbidden = "الحذف الذاتي متاح للمرضى فقط. يرجى التواصل مع إدارة المستشفى لطلب حذف الحساب والبيانات.";
const invalidCredentials = "تعذر التحقق من رقم الهاتف وكلمة المرور";
// Match the cost of registration even for an unknown phone on the public form.
const dummyHash = "$2b$12$" + ".".repeat(53);

export const canDeleteAccount = async (user) => {
    if (user.role !== "user" || user.is_active !== "active" || !user.phone_verified) return false;

    const links = await Promise.all(["doctor", "reception_doctors"].map((table) =>
        supabase.from(table).select("user_id").eq("user_id", user.user_id).limit(1),
    ));
    if (links.some(({error}) => error)) throw new ApiError("تعذر التحقق من صلاحية الحذف", 503);
    return links.every(({data}) => data?.length === 0);
};

// The public form grants no session. An existing session always fixes the target.
export const deletePatientAccount = async (session, {phone_number, current_password}) => {
    const phone = normalizeYemenPhone(phone_number);

    // A logged-in request is always bound to the authenticated user ID. The
    // submitted phone number is only used to re-check that it matches; it can
    // never select a different account. The public form resolves the account
    // by the submitted phone number after the same strict credential check.
    let query = supabase.from("user")
        .select("user_id,phone_number,password,role,is_active,phone_verified");
    query = session?.user_id
        ? query.eq("user_id", session.user_id)
        : query.eq("phone_number", phone);

    const {data: user, error: queryError} = await query.maybeSingle();
    if (queryError) throw new ApiError("تعذر التحقق من الحساب", 503);

    const matches = await bcrypt.compare(current_password, user?.password || dummyHash);
    if (!user || !matches || normalizeYemenPhone(user.phone_number) !== phone)
        throw new ApiError(invalidCredentials, 400);
    if (!(await canDeleteAccount(user))) throw new ApiError(forbidden, 403);

    const {data, error: rpcError} = await supabase.rpc("delete_patient_account", {
        p_user_id: user.user_id,
    });
    if (rpcError?.message?.includes("ACCOUNT_DELETE_FORBIDDEN")) throw new ApiError(forbidden, 403);
    if (rpcError?.message?.includes("ACCOUNT_INVALID_DATA")) throw new ApiError(invalidCredentials, 400);
    if (rpcError?.message?.includes("ACCOUNT_NOT_FOUND")) throw new ApiError("يرجى تسجيل الدخول مجددًا", 401);
    // These failures reject the transaction. Distinguish them from a lost reply.
    if (["PGRST202", "PGRST203", "42883", "42501", "42P01", "42703"].includes(rpcError?.code)) {
        console.error(JSON.stringify({event: "account_deletion_unavailable", code: rpcError.code}));
        const unavailable = new ApiError("خدمة حذف الحساب غير متاحة حاليًا", 503);
        unavailable.code = "ACCOUNT_DELETION_UNAVAILABLE";
        throw unavailable;
    }
    if (rpcError?.code === "23503" || rpcError?.code === "23502")
        throw new ApiError("تعذر فصل البيانات المرتبطة بالحساب. يرجى التواصل مع دعم المستشفى.", 409);
    if (rpcError || Array.isArray(data) || data?.success !== true)
        throw new ApiError("تعذر تأكيد حذف الحساب، يرجى التحقق من حالة الحساب", 503);

    await Promise.allSettled([
        deleteCache(CACHE_KEYS.DASHBOARD),
        deleteByPattern(CACHE_KEYS.APPOINTMENTS_CHART + ":*"),
        deleteByPattern("appointments:reception:*"),
    ]);
};

/**
 * Get the currently authenticated user's profile.
 *
 * Retrieves only profile fields, excluding passwords
 * and sensitive verification information.
 *
 * @param {number} userId - Authenticated user ID.
 * @returns {Promise<object>} User profile.
 */

export const getMe = async (userId) => {
    // 1. Fetch the current user's profile
    const {data: user, error} = await supabase
        .from("user")
        .select(
            `
            user_id,
            full_name,
            email,
            date_of_birth,
            gender,
            phone_number,
            role,
            is_active,
            created_at
        `,
        )
        .eq("user_id", userId)
        .single();

    // 2. Handle missing user or database error
    if (!user || error) {
        throw new ApiError("المستخدم غير موجود", 404);
    }

    // 3. Return profile data
    return user;
};

import bcrypt from "bcrypt";
import {supabase} from "../../config/supabase.js";
import {deleteByPattern} from "../cache.service.js";
import ApiError from "../../utils/ApiError.js";

const selectedColumns = `user_id,full_name,email,role,date_of_birth,gender,phone_number,created_at,is_active,can_access_all_appointments`;

const mapReceptionDoctorRpcError = (error) => {
    if (error.message.includes("USER_NOT_FOUND"))
        throw new ApiError("المستخدم غير موجود.", 404);

    if (error.message.includes("USER_NOT_RECEPTION")) {
        throw new ApiError(
            "لا يمكن منح صلاحيات الأطباء إلا لموظفي الاستقبال.",
            400,
        );
    }

    if (error.message.includes("INVALID_DOCTORS"))
        throw new ApiError("أحد الأطباء المحددين غير موجود أو غير متاح.", 400);

    throw new ApiError("حدث خطأ أثناء تحديث صلاحيات الأطباء.", 500);
};

const invalidateReceptionAppointmentCache = async () =>
    deleteByPattern("appointments:reception:*");

/** Updates a user record from the administration routes. */
export const updateUser = async (id, {full_name, date_of_birth, gender, email}) => {
    const {data: user, error} = await supabase
        .from("user")
        .update({full_name, date_of_birth, gender, email})
        .eq("user_id", id)
        .select(selectedColumns)
        .single();

    if (error || !user) {
        throw new ApiError("حدث خطأ أثناء تحديث المستخدم", 400);
    }

    return user;
};

/** Toggles a user's account status while preventing self-deactivation. */
export const changeUserStatus = async (id, actorId) => {
    const {data: currentUser, error} = await supabase
        .from("user")
        .select("user_id,is_active")
        .eq("user_id", id)
        .single();

    if (!currentUser || error) {
        throw new ApiError("المستخدم غير موجود", 404);
    }
    if (actorId == id) {
        throw new ApiError("لا يمكنك توقيف حسابك", 400);
    }

    const {data: user, error: updateError} = await supabase
        .from("user")
        .update({
            is_active: currentUser.is_active === "active" ? "inactive" : "active",
        })
        .eq("user_id", id)
        .select(selectedColumns)
        .single();

    if (!user || updateError) {
        throw new ApiError("حدث خطأ أثناء تغيير حالة المستخدم", 400);
    }

    return user;
};

/**
 * Changes a user's role while preventing protected Doctor-role changes.
 *
 * Delegates target-role protection and Reception doctor cleanup to the
 * transactional PostgreSQL RPC, avoiding a separate pre-read of the user.
 *
 * @param {number|string} id - Target user ID.
 * @param {string} role - Requested non-Doctor role.
 * @param {number|string} actorId - Authenticated Admin user ID.
 * @returns {Promise<object>} Updated user with the existing selected columns.
 * @throws {ApiError} When the change is forbidden or the target user is absent.
 */
export const changeUserRole = async (id, role, actorId) => {
    // 1. Preserve the existing restriction against self-role changes.
    if (actorId == id) {
        throw new ApiError("لا يمكنك تغيير صلاحيتك", 400);
    }

    // 2. Let the locked PostgreSQL row enforce Doctor protections atomically.
    const {error: roleError} = await supabase.rpc(
        "change_user_role_and_clear_reception_doctors",
        {p_user_id: Number(id), p_role: role},
    );

    if (roleError) {
        if (roleError.message.includes("DOCTOR_ROLE_PROTECTED")) {
            throw new ApiError(
                "لا يمكن تغيير صلاحية الطبيب أو تحويل أي مستخدم إلى طبيب من إدارة المستخدمين.",
                403,
            );
        }

        if (roleError.message.includes("USER_NOT_FOUND"))
            throw new ApiError("المستخدم غير موجود", 404);

        throw new ApiError("حدث خطأ أثناء تغيير صلاحية المستخدم", 400);
    }

    // 3. Return the standard selected user representation after the RPC commits.
    const {data: user, error} = await supabase
        .from("user")
        .select(selectedColumns)
        .eq("user_id", id)
        .single();

    if (!user || error) {
        throw new ApiError("حدث خطأ أثناء تغيير صلاحية المستخدم", 400);
    }

    await invalidateReceptionAppointmentCache();

    return user;
};

/** Atomically converts a user to Reception and replaces doctor access. */
export const assignReceptionRole = async (id, doctor_ids, can_access_all_appointments, actorId) => {
    if (actorId == id) {
        throw new ApiError("لا يمكنك تغيير صلاحيتك", 400);
    }

    const {error} = await supabase.rpc("assign_reception_role_with_doctors", {
        p_user_id: Number(id),
        p_doctor_ids: doctor_ids,
        p_can_access_all_appointments: can_access_all_appointments,
    });

    if (error) {
        if (error.message.includes("DOCTOR_ROLE_PROTECTED")) {
            throw new ApiError(
                "لا يمكن تغيير صلاحية الطبيب أو تحويل أي مستخدم إلى طبيب من إدارة المستخدمين.",
                403,
            );
        }
        if (error.message.includes("USER_NOT_FOUND"))
            throw new ApiError("المستخدم غير موجود", 404);
        if (error.message.includes("INVALID_DOCTORS"))
            throw new ApiError("أحد الأطباء المحددين غير موجود أو غير متاح.", 400);
        throw new ApiError("حدث خطأ أثناء تعيين موظف الاستقبال", 400);
    }

    const {data: user, error: userError} = await supabase
        .from("user")
        .select(selectedColumns)
        .eq("user_id", id)
        .single();

    if (!user || userError) {
        throw new ApiError("حدث خطأ أثناء تعيين موظف الاستقبال", 400);
    }

    await invalidateReceptionAppointmentCache();

    return user;
};

/** Retrieves the doctor assignments and all-appointments flag for a Reception employee. */
export const getReceptionDoctors = async (userId) => {
    const {data: user, error: userError} = await supabase
        .from("user")
        .select("user_id,role,can_access_all_appointments")
        .eq("user_id", userId)
        .single();

    if (!user || userError) throw new ApiError("المستخدم غير موجود.", 404);

    if (user.role !== "reception") {
        throw new ApiError(
            "لا يمكن منح صلاحيات الأطباء إلا لموظفي الاستقبال.",
            400,
        );
    }

    const {data: doctors, error} = await supabase
        .from("reception_doctors")
        .select("doctor_id")
        .eq("user_id", userId);

    if (error)
        throw new ApiError("حدث خطأ أثناء جلب صلاحيات الأطباء.", 500);

    return {
        doctor_ids: doctors?.map((doctor) => doctor.doctor_id) || [],
        can_access_all_appointments: user.can_access_all_appointments,
    };
};


/**
 * Replaces a Reception employee's doctor assignments and all-appointments access.
 *
 * Only users with the "reception" role can receive
 * doctor permissions.
 *
 * @param {number} userId - Target user ID.
 * @param {number[]} doctor_ids - Doctor IDs.
 * @returns {Promise<object>} Updated assignment scope.
 */
export const updateReceptionDoctors = async (
    userId,
    doctor_ids,
    can_access_all_appointments,
) => {
    // 1. Verify the target user exists
    const { data: user, error: userError } = await supabase
        .from("user")
        .select("user_id, role")
        .eq("user_id", userId)
        .maybeSingle();

    if (userError) {
        throw new ApiError(
            "حدث خطأ أثناء التحقق من بيانات المستخدم.",
            500
        );
    }

    if (!user) {
        throw new ApiError("المستخدم غير موجود.", 404);
    }

    // 2. Only Reception employees can receive doctor access.
    if (user.role !== "reception") {
        throw new ApiError(
            "لا يمكن منح صلاحيات الأطباء إلا لموظفي الاستقبال.",
            400
        );
    }

    // 3. Validate doctor IDs
    if (
        !Array.isArray(doctor_ids) ||
        doctor_ids.some(
            (id) => !Number.isSafeInteger(id) || id <= 0
        ) ||
        new Set(doctor_ids).size !== doctor_ids.length
    ) {
        throw new ApiError(
            "قائمة الأطباء غير صالحة. يرجى اختيار أطباء صحيحين دون تكرار.",
            400
        );
    }

    // 4. Replace assignments inside a database transaction
    const { error } = await supabase.rpc(
        "replace_reception_doctors",
        {
            p_user_id: Number(userId),
            p_doctor_ids: doctor_ids,
            p_can_access_all_appointments: can_access_all_appointments,
        }
    );

    if (error) {
        // Log the actual database error for debugging
        console.error("Reception Doctors RPC Error:", {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
        });

        mapReceptionDoctorRpcError(error);
    }

    await invalidateReceptionAppointmentCache();

    // 5. Return the latest assignment scope
    return getReceptionDoctors(userId);
};

/** Updates the authenticated user's profile fields. */
export const updateMyProfile = async (
    userId,
    {full_name, date_of_birth, gender, emali},
) => {
    const {data: user, error} = await supabase
        .from("user")
        .update({full_name, date_of_birth, gender, emali})
        .eq("user_id", userId)
        .select(selectedColumns)
        .single();

    if (!user || error) {
        throw new ApiError("حدث خطأ أثناء تحديث الملف الشخصي", 400);
    }

    return user;
};

/** Changes the authenticated user's password after verifying the current password. */
export const changeMyPassword = async (userId, {current_password, new_password}) => {
    const {data: user, error} = await supabase
        .from("user")
        .select("*")
        .eq("user_id", userId)
        .single();

    if (!user || error) {
        throw new ApiError("المستخدم غير موجود", 404);
    }

    const correctPassword = await bcrypt.compare(current_password, user.password);

    if (!correctPassword) {
        throw new ApiError("كلمة المرور الحالية غير صحيحة", 400);
    }

    const hashedPassword = await bcrypt.hash(new_password, 12);
    const {error: updateError} = await supabase
        .from("user")
        .update({
            password: hashedPassword,
            password_changed_at: new Date(),
            password_reset_code: null,
            password_reset_expires: null,
            password_reset_verified: false,
        })
        .eq("user_id", userId);

    if (updateError) {
        throw new ApiError("حدث خطأ أثناء تغيير كلمة المرور", 500);
    }
};

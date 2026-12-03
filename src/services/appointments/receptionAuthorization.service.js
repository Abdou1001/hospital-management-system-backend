import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";

const RECEPTION_ACCESS_MESSAGE = "ليس لديك صلاحية الوصول إلى حجوزات هذا الطبيب.";

/**
 * Resolves current Reception access directly from the database.
 * This intentionally does not trust access data from the JWT or Redis.
 */
export const getReceptionAccess = async (userId) => {
    const {data: user, error: userError} = await supabase
        .from("user")
        .select("role,is_active,can_access_all_appointments")
        .eq("user_id", userId)
        .maybeSingle();

    if (userError)
        throw new ApiError("حدث خطأ أثناء التحقق من صلاحيات الاستقبال.", 500);

    if (!user || user.role !== "reception" || user.is_active !== "active")
        return {canAccessAll: false, doctorIds: []};

    if (user.can_access_all_appointments)
        return {canAccessAll: true, doctorIds: null};

    const {data: receptionDepartments, error} = await supabase
        .from("reception_doctors")
        .select("doctor_id")
        .eq("user_id", userId);

    if (error)
        throw new ApiError("حدث خطأ أثناء التحقق من صلاحيات الاستقبال.", 500);

    return {
        canAccessAll: false,
        doctorIds: receptionDepartments?.map((doctor) => doctor.doctor_id) || [],
    };
};

/**
 * Applies an already-resolved Reception doctor filter to a Supabase query builder.
 */
export const restrictAppointmentsForReception = (query, access) => {
    if (access === null || access.canAccessAll) return query;

    // Doctor IDs are positive, so -1 deterministically returns no rows when none are assigned.
    return query.in(
        "doctor_id",
        access.doctorIds.length > 0 ? access.doctorIds : [-1],
    );
};

/**
 * Resolves current Reception scope; non-Reception roles are unrestricted here.
 */
export const getAuthorizedReceptionAccess = async (user) => {
    if (user.role !== "reception") return null;

    return getReceptionAccess(user.user_id);
};

/**
 * Prevents Reception employees from managing appointments outside their current doctor scope.
 */
export const assertReceptionAppointmentAccess = async (appointment, user) => {
    if (user.role !== "reception") return;

    const access = await getReceptionAccess(user.user_id);

    if (!access.canAccessAll && !access.doctorIds.includes(appointment.doctor_id))
        throw new ApiError(RECEPTION_ACCESS_MESSAGE, 403);
};

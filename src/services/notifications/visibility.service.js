import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";

/**
 * Adds the only notification visibility rule used by list, detail and
 * management operations. Dates are compared by PostgreSQL as timestamptz.
 */
export const applyNotificationVisibility = (query, user) => {
    if (!user?.user_id || !user.created_at) {
        throw new ApiError("تعذر التحقق من بيانات حساب المستخدم", 401);
    }

    return query
        .or(`user_id.eq.${Number(user.user_id)},user_id.is.null`)
        .gte("created_at", user.created_at);
};

/** Returns only IDs, used by bulk operations without an N+1 query. */
export const getVisibleNotificationIds = async (user) => {
    const {data, error} = await applyNotificationVisibility(
        supabase.from("notifications").select("notification_id"),
        user,
    );

    if (error) {
        throw new ApiError("حدث خطأ أثناء جلب الإشعارات", 500);
    }

    return data?.map((notification) => notification.notification_id) || [];
};

import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";

/**
 * Adds the only notification visibility rule used by list, detail and
 * management operations. Dates are compared by PostgreSQL as timestamptz.
 */
export const resolveNotificationUser = async (user) => {
    // optionalProtect deliberately leaves req.user empty for guests. Guests
    // have a valid, narrower notification scope and need no account lookup.
    if (!user?.user_id) return null;

    if (user.created_at) return user;

    const {data: account, error} = await supabase
        .from("user")
        .select("user_id, created_at")
        .eq("user_id", user.user_id)
        .maybeSingle();

    if (error || !account?.created_at) {
        throw new ApiError("تعذر التحقق من تاريخ إنشاء الحساب", 500);
    }

    return {...user, created_at: account.created_at};
};

export const applyNotificationVisibility = (query, user) => {
    if (!user) {
        return query.is("user_id", null);
    }

    if (!user.user_id || !user.created_at) {
        throw new ApiError("تعذر تجهيز نطاق الإشعارات", 500);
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

import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";
import {paginationResult} from "../../utils/pagination.js";
import {
    applyNotificationVisibility,
    getVisibleNotificationIds,
    resolveNotificationUser,
} from "./visibility.service.js";

/**
 * Retrieves notifications visible to a device and their read state.
 *
 * @param {object} user - Authenticated database user.
 * @param {string|undefined} deviceId - Device identifier header.
 * @param {object} queryParams - Pagination query parameters.
 * @returns {Promise<{pagination: object, unreadCount: number, results: object[]}>}
 */
export const getNotifications = async (user, deviceId, queryParams) => {
    if (!deviceId) {
        throw new ApiError("Device ID مطلوب", 400);
    }

    const notificationUser = await resolveNotificationUser(user);

    const page = queryParams.page * 1 || 1;
    const limit = queryParams.limit * 1 || 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const notificationsQuery = applyNotificationVisibility(
        supabase
            .from("notifications")
            .select("*", {count: "exact"})
            .order("created_at", {ascending: false})
            .range(from, to),
        notificationUser,
    );

    const {data: notifications, error: notificationsError, count} =
        await notificationsQuery;

    if (notificationsError) {
        throw new ApiError("حدث خطأ أثناء جلب الإشعارات", 500);
    }

    const visibleNotificationIds = await getVisibleNotificationIds(notificationUser);
    const notificationIds = notifications?.map((notification) => notification.notification_id) || [];
    let reads = [];

    const readIds = [...new Set([...notificationIds, ...visibleNotificationIds])];

    if (readIds.length > 0) {
        const {data, error: readsError} = await supabase
            .from("notification_reads")
            .select("notification_id, read_at, is_deleted")
            .eq("device_id", deviceId)
            .in("notification_id", readIds);

        if (readsError) {
            throw new ApiError("حدث خطأ أثناء جلب حالة قراءة الإشعارات", 500);
        }

        reads = data || [];
    }

    const readMap = new Map(reads.map((read) => [read.notification_id, read]));
    const results =
        notifications
            ?.map((notification) => {
                const read = readMap.get(notification.notification_id);

                return {
                    ...notification,
                    is_read: !!read,
                    read_at: read?.read_at || null,
                };
            })
            .filter((notification) => {
                const read = readMap.get(notification.notification_id);
                return !read?.is_deleted;
            }) || [];

    const visibleReadMap = new Map(
        reads
            .filter((read) => visibleNotificationIds.includes(read.notification_id))
            .map((read) => [read.notification_id, read]),
    );
    const visibleResultsCount = visibleNotificationIds.filter(
        (id) => !visibleReadMap.get(id)?.is_deleted,
    ).length;
    const unreadCount = visibleNotificationIds.filter(
        (id) => !visibleReadMap.has(id),
    ).length;

    return {
        pagination: paginationResult(page, limit, visibleResultsCount),
        unreadCount,
        results,
    };
};

/**
 * Retrieves one notification visible to a device and its read state.
 *
 * @param {string} id - Notification ID.
 * @param {object} user - Authenticated database user.
 * @param {string|undefined} deviceId - Device identifier header.
 * @returns {Promise<object>} Notification result.
 */
export const getOneNotification = async (id, user, deviceId) => {
    if (!deviceId) {
        throw new ApiError("Device ID مطلوب", 400);
    }

    const notificationUser = await resolveNotificationUser(user);

    const query = applyNotificationVisibility(
        supabase
            .from("notifications")
            .select("*")
            .eq("notification_id", id),
        notificationUser,
    );

    const {data: notification, error} = await query.maybeSingle();

    if (error || !notification) {
        throw new ApiError("الإشعار غير موجود", 404);
    }

    const {data: read, error: readError} = await supabase
        .from("notification_reads")
        .select("read_at, is_deleted")
        .eq("notification_id", id)
        .eq("device_id", deviceId)
        .maybeSingle();

    if (readError) {
        throw new ApiError("حدث خطأ أثناء جلب حالة الإشعار", 500);
    }

    if (read?.is_deleted) {
        throw new ApiError("الإشعار غير موجود", 404);
    }

    return {
        ...notification,
        is_read: !!read,
        read_at: read?.read_at || null,
    };
};

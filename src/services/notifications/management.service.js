import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";
import {
    applyNotificationVisibility,
    getVisibleNotificationIds,
    resolveNotificationUser,
} from "./visibility.service.js";

/** Marks one accessible notification as read for the current device. */
export const markNotificationAsRead = async (id, user, deviceId) => {
    if (!deviceId) throw new ApiError("Device ID مطلوب", 400);
    const notificationUser = await resolveNotificationUser(user);

    const query = applyNotificationVisibility(
        supabase
            .from("notifications")
            .select("notification_id")
            .eq("notification_id", id),
        notificationUser,
    );

    const {data: notification, error: notificationError} =
        await query.maybeSingle();

    if (notificationError || !notification) {
        throw new ApiError("الإشعار غير موجود", 404);
    }

    const {data: read, error} = await supabase
        .from("notification_reads")
        .upsert(
            {
                notification_id: Number(id),
                device_id: Number(deviceId),
                read_at: new Date().toISOString(),
                is_deleted: false,
            },
            {onConflict: "notification_id,device_id"},
        )
        .select("*")
        .single();

    if (error) {
        throw new ApiError("حدث خطأ أثناء تحديد الإشعار كمقروء", 500);
    }

    return read;
};

/** Marks every accessible notification as read for the current device. */
export const markAllNotificationsAsRead = async (user, deviceId) => {
    if (!deviceId) throw new ApiError("Device ID مطلوب", 400);
    const notificationUser = await resolveNotificationUser(user);

    const notificationIds = await getVisibleNotificationIds(notificationUser);
    if (!notificationIds.length) return false;

    const reads = notificationIds.map((notificationId) => ({
        notification_id: notificationId,
        device_id: Number(deviceId),
        read_at: new Date().toISOString(),
        is_deleted: false,
    }));
    const {error: readsError} = await supabase
        .from("notification_reads")
        .upsert(reads, {onConflict: "notification_id,device_id"});

    if (readsError) {
        throw new ApiError("حدث خطأ أثناء تحديد جميع الإشعارات كمقروءة", 500);
    }

    return true;
};

/** Hides one accessible notification for the current device only. */
export const deleteNotification = async (id, user, deviceId) => {
    if (!deviceId) throw new ApiError("Device ID مطلوب", 400);
    const notificationUser = await resolveNotificationUser(user);

    const query = applyNotificationVisibility(
        supabase
            .from("notifications")
            .select("notification_id")
            .eq("notification_id", id),
        notificationUser,
    );

    const {data: notification, error: notificationError} =
        await query.maybeSingle();

    if (notificationError || !notification) {
        throw new ApiError("الإشعار غير موجود", 404);
    }

    const {data: deletedNotification, error} = await supabase
        .from("notification_reads")
        .upsert(
            {
                notification_id: Number(id),
                device_id: Number(deviceId),
                is_deleted: true,
            },
            {onConflict: "notification_id,device_id"},
        )
        .select("*")
        .single();

    if (error) throw new ApiError("حدث خطأ أثناء حذف الإشعار", 500);

    return deletedNotification;
};

/** Hides every accessible notification for the current device only. */
export const deleteAllNotifications = async (user, deviceId) => {
    if (!deviceId) throw new ApiError("Device ID مطلوب", 400);
    const notificationUser = await resolveNotificationUser(user);

    const notificationIds = await getVisibleNotificationIds(notificationUser);
    if (!notificationIds.length) return false;

    const deletedNotifications = notificationIds.map((notificationId) => ({
        notification_id: notificationId,
        device_id: Number(deviceId),
        is_deleted: true,
    }));
    const {error: deleteError} = await supabase
        .from("notification_reads")
        .upsert(deletedNotifications, {onConflict: "notification_id,device_id"});

    if (deleteError) {
        throw new ApiError("حدث خطأ أثناء حذف جميع الإشعارات", 500);
    }

    return true;
};

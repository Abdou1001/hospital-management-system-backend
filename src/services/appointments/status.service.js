import {supabase} from "../../config/supabase.js";
import {sendNotificationToUser} from "../notification.service.js";
import ApiError from "../../utils/ApiError.js";
import {
    formatAppointment,
    invalidateAppointmentCache,
    selectStatment,
} from "./appointment.helpers.js";
import {assertReceptionAppointmentAccess} from "./receptionAuthorization.service.js";

const invalidateAppointmentCacheSafely = async (appointmentDate) => {
    try {
        await invalidateAppointmentCache(appointmentDate);
    } catch (error) {
        console.error("هناك مشكلة في حذف كاش الحجوزات:", error);
    }
};

const notifyAppointmentStatusChange = async (appointment, status) => {
    if (!appointment.user_id || appointment.status !== status) return;
    try {
        await sendNotificationToUser({
            userId: appointment.user_id,
            title:
                status === "approved"
                    ? "تم قبول حجزك مع الطبيب"
                    : status === "rejected"
                      ? "تم رفض حجزك"
                      : status === "cancelled"
                        ? "تم إلغاء حجزك"
                        : "تم تحديث حالة حجزك",
            message:
                status === "approved"
                    ? "تم تأكيد موعدك مع الطبيب، احضر سند الدفع لتأكيد الدفع عند الاستقبال"
                    : status === "rejected"
                      ? "نعتذر، تم رفض حجزك. يرجى مراجعة تفاصيل الموعد، وحافظ على سند الدفع حتى تستطيع إعادة الحجز أو الحضور لاسترجاع المبلغ"
                      : status === "cancelled"
                        ? "تم إلغاء موعدك، يرجى مراجعة تفاصيل الحجز"
                        : "تم تحديث حالة حجزك",
            type: "appointment",
            data: {
                appointment_id: appointment.appointment_id,
                status,
            },
        });
    } catch (error) {
        console.error("هناك مشكلة في ارسال الاشعارات:", error);
    }
};

/** Changes an appointment status after Reception doctor authorization. */
export const changeAppointmentStatus = async ({id, status, admin_notes, user}) => {
    const allowedStatuses = ["pending", "approved", "rejected", "cancelled"];

    if (!allowedStatuses.includes(status))
        throw new ApiError("حالة الحجز غير صحيحة", 400);

    if (status !== "approved") {
        const {data: changedAppointment, error: statusError} = await supabase.rpc(
            "change_appointment_status_with_reception_access",
            {
                p_appointment_id: Number(id),
                p_actor_user_id: user.user_id,
                p_status: status,
                p_admin_note: admin_notes ?? null,
            },
        );

        if (statusError) {
            console.error("فشل RPC تحديث حالة الحجز:", {
                appointmentId: Number(id),
                actorUserId: user.user_id,
                status,
                code: statusError.code,
                message: statusError.message,
                details: statusError.details,
                hint: statusError.hint,
            });
        }

        if (statusError?.message?.includes("APPOINTMENT_ACCESS_DENIED"))
            throw new ApiError("ليس لديك صلاحية لإدارة هذا الحجز", 403);
        if (statusError?.message?.includes("APPOINTMENT_NOT_FOUND"))
            throw new ApiError("الحجز غير موجود", 404);
        if (statusError?.message?.includes("APPOINTMENT_NOT_PENDING"))
            throw new ApiError("لا يمكن رفض حجز تمت مراجعته", 400);
        if (statusError?.message?.includes("APPOINTMENT_INVALID_STATUS"))
            throw new ApiError("حالة الحجز غير صحيحة", 400);
        if (statusError?.message?.includes("APPOINTMENT_INVALID_DATA"))
            throw new ApiError("بيانات تحديث الحجز غير صحيحة", 400);
        if (
            statusError?.message?.includes("APPOINTMENT_INVALID_TRANSITION") ||
            statusError?.message?.includes("APPOINTMENT_STATUS_UNCHANGED") ||
            statusError?.message?.includes("APPOINTMENT_STATUS_CHANGED") ||
            statusError?.message?.includes("APPOINTMENT_CHANGED_RETRY") ||
            statusError?.message?.includes("APPOINTMENT_CANCELLED")
        )
            throw new ApiError("لا يمكن تحديث حالة الحجز الحالية", 400);
        if (statusError?.code === "PGRST202")
            throw new ApiError("خدمة تحديث حالة الحجز غير مهيأة", 500);
        if (statusError)
            throw new ApiError("حدث خطأ أثناء تحديث حالة الحجز", 500);
        if (!changedAppointment || Array.isArray(changedAppointment))
            throw new ApiError("لم يتم تحديث حالة الحجز", 500);

        await invalidateAppointmentCacheSafely(changedAppointment.appointment_date);
        await notifyAppointmentStatusChange(changedAppointment, status);
        await formatAppointment(changedAppointment);

        return changedAppointment;
    }

    const {data: appointment, error} = await supabase
        .from("appointment")
        .select(selectStatment)
        .eq("appointment_id", id)
        .single();

    if (!appointment || error) throw new ApiError("الحجز غير موجود", 404);

    await assertReceptionAppointmentAccess(appointment, user);

    if (appointment.status === "cancelled")
        throw new ApiError("لا يمكن تعديل حالة حجز ملغي", 400);
    if (appointment.status === status) {
        // Approval is idempotent so a client that lost the successful response
        // can reconcile its cache without sending a second notification.
        if (status === "approved") {
            await invalidateAppointmentCacheSafely(appointment.appointment_date);
            await formatAppointment(appointment);
            return appointment;
        }

        throw new ApiError("الحجز بهذه الحالة بالفعل", 400);
    }

    if (status === "approved") {
        // 1. Authorize and transition the pending reservation under PostgreSQL row locks.
        const {error: approvalError} = await supabase.rpc(
            "approve_appointment_with_lock",
            {
                p_appointment_id: Number(id),
                p_actor_user_id: user.user_id,
            },
        );

        if (approvalError?.message?.includes("APPOINTMENT_ACCESS_DENIED"))
            throw new ApiError("ليس لديك صلاحية لإدارة هذا الحجز", 403);
        if (approvalError?.message?.includes("APPOINTMENT_NOT_FOUND"))
            throw new ApiError("الحجز غير موجود", 404);
        if (approvalError?.message?.includes("APPOINTMENT_NOT_PENDING")) {
            // Another authorized device may have completed the same approval
            // after the initial read. Return that successful final state only
            // when it is actually approved; never notify again from this path.
            const {data: currentAppointment, error: currentAppointmentError} =
                await supabase
                    .from("appointment")
                    .select(selectStatment)
                    .eq("appointment_id", id)
                    .single();

            if (!currentAppointment || currentAppointmentError)
                throw new ApiError("حدث خطأ أثناء التحقق من حالة الحجز", 500);

            await assertReceptionAppointmentAccess(currentAppointment, user);

            if (currentAppointment.status === "approved") {
                await invalidateAppointmentCacheSafely(
                    currentAppointment.appointment_date,
                );
                await formatAppointment(currentAppointment);
                return currentAppointment;
            }

            throw new ApiError("لا يمكن اعتماد حجز تمت مراجعته", 400);
        }
        if (approvalError?.message?.includes("APPOINTMENT_SCHEDULE_UNAVAILABLE"))
            throw new ApiError("هذا الدوام غير متاح حالياً", 400);
        if (approvalError)
            throw new ApiError("حدث خطأ أثناء اعتماد الحجز، حاول مرة أخرى", 500);
    }

    // Persist approval notes only after the protected approval transition succeeds.
    let changedAppointment;
    let changeError;

    if (status === "approved" && admin_notes !== undefined) {
        ({data: changedAppointment, error: changeError} = await supabase
            .from("appointment")
            .update({admin_notes})
            .eq("appointment_id", id)
            .eq("status", status)
            .select(selectStatment)
            .single());
    } else {
        ({data: changedAppointment, error: changeError} = await supabase
            .from("appointment")
            .select(selectStatment)
            .eq("appointment_id", id)
            .single());
    }

    if (!changedAppointment || changeError)
        throw new ApiError("حدث خطأ أثناء تحديث حالة الحجز", 400);

    await invalidateAppointmentCacheSafely(
        changedAppointment?.appointment_date || appointment?.appointment_date,
    );

    await notifyAppointmentStatusChange(changedAppointment, status);

    await formatAppointment(changedAppointment);

    return changedAppointment;
};

/** Cancels a user's appointment after Reception doctor authorization. */
export const cancelUserAppointment = async ({id, userId, user}) => {
    const {data: appointment, error} = await supabase
        .from("appointment")
        .select(selectStatment)
        .eq("appointment_id", id)
        .eq("user_id", userId)
        .single();

    if (!appointment || error) throw new ApiError("الحجز غير موجود", 404);

    await assertReceptionAppointmentAccess(appointment, user);

    if (
        appointment.status === "approved" ||
        appointment.status === "rejected"
    ) {
        throw new ApiError("لا يمكن تعديل الحجز بعد مراجعته", 400);
    }

    if (appointment.status === "cancelled")
        throw new ApiError("تم إلغاء الحجز مسبقاً", 400);

    const {data: cancelledAppointment, error: cancelError} = await supabase
        .from("appointment")
        .update({status: "cancelled"})
        .eq("appointment_id", id)
        .eq("user_id", userId)
        .eq("status", "pending")
        .select(selectStatment)
        .single();

    if (!cancelledAppointment || cancelError)
        throw new ApiError("حدث خطأ أثناء إلغاء الحجز", 400);

    await invalidateAppointmentCacheSafely(
        cancelledAppointment?.appointment_date || appointment?.appointment_date,
    );

    return cancelledAppointment;
};

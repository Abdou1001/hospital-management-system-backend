import {supabase} from "../../config/supabase.js";
import {CACHE_KEYS} from "../../config/cache.js";
import {STORAGE_BUCKETS} from "../../config/storage.js";
import {deleteByPattern, deleteCache} from "../cache.service.js";
import {
    rollbackUploadedImage,
    uploadAndProcessImage,
} from "../imageUpload.service.js";
import ApiError from "../../utils/ApiError.js";
import {runDatabaseWrite} from "../../utils/databaseWrite.js";
import {validateAppointmentBookingWindow} from "./bookingWindow.service.js";
import {
    assertScheduleDoctorMatch,
    getScheduleForAppointment,
    validateAppointmentDetails,
} from "./appointment.helpers.js";

/**
 * Creates an appointment through the database booking-lock transaction.
 *
 * Locks the Doctor resolved from the schedule so a newly created appointment
 * cannot race a Doctor booking suspension.
 *
 * @param {object} appointmentData - Fully validated appointment fields.
 * @returns {Promise<object>} Created appointment record.
 * @throws {ApiError} When booking is currently suspended or insertion fails.
 */
const createAppointmentWithBookingLock = async (appointmentData) => {
    const execute = () => supabase.rpc(
        "create_appointment_with_booking_lock",
        {p_appointment: appointmentData},
    );
    let result = await runDatabaseWrite(execute);
    let {data, error, status} = result;

    if (error?.message?.includes("APPOINTMENT_USER_UNAVAILABLE")) {
        // The account lock can race account cleanup. Re-read the account and
        // retry once when it is still active before expiring the session.
        const {data: account, error: accountError} = await supabase
            .from("user")
            .select("user_id,is_active")
            .eq("user_id", appointmentData.user_id)
            .maybeSingle();
        if (!accountError && account?.is_active === "active") {
            result = await runDatabaseWrite(execute);
            ({data, error, status} = result);
        }
        if (error?.message?.includes("APPOINTMENT_USER_UNAVAILABLE")) {
            throw new ApiError("الحساب غير متاح، يرجى تسجيل الدخول مجددًا", 401);
        }
    }

    if (error?.message?.includes("DOCTOR_BOOKING_CLOSED")) {
        throw new ApiError("حجوزات هذا الطبيب متوقفة حاليًا.", 400);
    }

    if (error?.message?.includes("APPOINTMENT_CAPACITY_REACHED")) {
        throw new ApiError("تم الوصول إلى الحد الأقصى للحجوزات لهذا الدوام", 400);
    }

    if (error?.message?.includes("APPOINTMENT_DUPLICATE")) {
        throw new ApiError("يوجد طلب حجز مسبق بنفس البيانات", 400);
    }

    if (error?.message?.includes("APPOINTMENT_SCHEDULE_UNAVAILABLE")) {
        throw new ApiError("هذا الدوام غير متاح حالياً", 400);
    }

    if (error?.message?.includes("APPOINTMENT_DOCTOR_UNAVAILABLE")) {
        throw new ApiError("الطبيب لا يستقبل الحجوزات حالياً", 400);
    }

    if (error?.message?.includes("APPOINTMENT_DOCTOR_MISMATCH")) {
        throw new ApiError("الطبيب المحدد لا يتوافق مع الدوام.", 400);
    }

    if (error?.message?.includes("BOOKING_SETTINGS_NOT_FOUND")) {
        throw new ApiError("إعدادات ترقيم الحجوزات غير مهيأة", 500);
    }

    if (
        error?.code === "23505" &&
        error?.message?.includes("uq_appointment_schedule_date_booking_number")
    ) {
        throw new ApiError("حدث تعارض أثناء تخصيص رقم الحجز، يرجى المحاولة مرة أخرى", 409);
    }

    const created = Array.isArray(data) ? data[0] : data;
    if (status === 0 || status >= 500 || (!error && !created)) {
        // The upload has a unique server-generated filename for this request.
        // Never infer success from an older booking with the same patient details.
        if (appointmentData.payment_receipt) {
            const {data: saved, error: lookupError} = await supabase
                .from("appointment")
                .select("*")
                .eq("user_id", appointmentData.user_id)
                .eq("payment_receipt", appointmentData.payment_receipt)
                .eq("schedule_id", appointmentData.schedule_id)
                .eq("appointment_date", appointmentData.appointment_date)
                .maybeSingle();
            if (!lookupError && saved?.appointment_id) return saved;
        }
        throw new ApiError("تعذر تأكيد نتيجة الحجز، تحقق من حجوزاتي قبل إعادة المحاولة", 503);
    }
    if (error) throw new ApiError("حدث خطأ أثناء إنشاء الحجز", 400);
    return created;
};

/**
 * Creates an appointment after validating its booking window and schedule.
 *
 * Performs the final availability check and insert through a locked PostgreSQL
 * transaction after image processing, preserving the existing rollback behavior.
 *
 * @param {object} payload - Appointment request data and authenticated user context.
 * @param {object} payload.body - Validated appointment body.
 * @param {number} payload.userId - Authenticated patient user ID.
 * @param {object|undefined} payload.file - Optional payment receipt upload.
 * @returns {Promise<object>} Created appointment.
 */
export const createAppointmentForUser = async ({body, userId, file}) => {
    const {
        schedule_id,
        doctor_id,
        patient_name,
        patient_phone,
        patient_age,
        patient_gender,
        notes,
        appointment_date,
    } = body;
    let payment_receipt = null;
    let appointment;

    try {
        validateAppointmentBookingWindow(appointment_date);

        const schedule = await getScheduleForAppointment(schedule_id);

        assertScheduleDoctorMatch({doctor_id, schedule});

        await validateAppointmentDetails({
            schedule,
            schedule_id,
            patient_name,
            patient_phone,
            appointment_date,
        });

        payment_receipt = await uploadAndProcessImage(
            STORAGE_BUCKETS.PAYMENT_RECEIPTS,
            file,
        );

        appointment = await createAppointmentWithBookingLock({
            user_id: userId,
            schedule_id,
            // The database resolves and stores the doctor from the locked schedule.
            ...(doctor_id ? {doctor_id} : {}),
            patient_name,
            patient_phone,
            patient_age,
            patient_gender,
            notes: notes || null,
            payment_receipt,
            appointment_date,
        });

    } catch (error) {
        // A timeout may occur after commit. Never delete evidence for an
        // unconfirmed booking. Reconcile unreferenced receipts separately.
        if (payment_receipt && error instanceof ApiError && error.statusCode < 500) {
            await rollbackUploadedImage(STORAGE_BUCKETS.PAYMENT_RECEIPTS, payment_receipt);
        }
        throw error;
    }

    const currentYear = new Date().getFullYear();
    const years = new Set([currentYear, new Date(appointment_date).getFullYear()]);
    await Promise.allSettled([
        ...Array.from(years, (year) => deleteByPattern(`${CACHE_KEYS.APPOINTMENTS_CHART}:${year}:*`)),
        deleteCache(CACHE_KEYS.DASHBOARD),
    ]);
    return appointment;
};

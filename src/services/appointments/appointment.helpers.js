import {supabase} from "../../config/supabase.js";
import {CACHE_KEYS} from "../../config/cache.js";
import {STORAGE_BUCKETS} from "../../config/storage.js";
import {deleteByPattern, deleteCache} from "../cache.service.js";
import {
    createSignedImageUrl,
    getPublicImageUrl,
} from "../storage.service.js";
import ApiError from "../../utils/ApiError.js";
import normalizeArabicDay from "../../utils/normalizeArabicDay.js";

export const selectStatment = `
    *,
    doctor_schedule (
        schedule_id,
        doctor_id,
        doctor (
            doctor_id,
            full_name,
            gender,
            path_image
        )
    )
`;

export const formatAppointment = async (appointment) => {
    if (appointment.doctor_schedule?.doctor?.path_image) {
        appointment.doctor_schedule.doctor.path_image = getPublicImageUrl(
            STORAGE_BUCKETS.DOCTORS,
            appointment.doctor_schedule.doctor.path_image,
        );
    }

    if (appointment.payment_receipt) {
        try {
            appointment.payment_receipt = await createSignedImageUrl(
                STORAGE_BUCKETS.PAYMENT_RECEIPTS,
                appointment.payment_receipt,
            );
        } catch {
            appointment.payment_receipt = null;
        }
    }
};

export const formatAppointments = async (appointments) =>
    Promise.all(appointments.map(formatAppointment));

export const invalidateAppointmentCache = async (appointmentDate) => {
    const appointmentYear = appointmentDate
        ? new Date(appointmentDate).getFullYear()
        : new Date().getFullYear();

    await deleteByPattern(`${CACHE_KEYS.APPOINTMENTS_CHART}:${appointmentYear}:*`);
    await deleteCache(CACHE_KEYS.DASHBOARD);
};

export const getScheduleForAppointment = async (schedule_id) => {
    const {data: schedule, error: scheduleError} = await supabase
        .from("doctor_schedule")
        .select(`*,doctor (doctor_id,full_name,consultation_fee,status,is_hidden)`)
        .eq("schedule_id", schedule_id)
        .single();

    if (!schedule || scheduleError) throw new ApiError("الدوام غير موجود", 404);
    if (schedule.status != "active") throw new ApiError("هذا الدوام غير متاح حالياً", 400);
    if (schedule.doctor.is_hidden) throw new ApiError("الطبيب غير متاح للحجز", 400);
    if (schedule.doctor.status !== "active") throw new ApiError("الطبيب لا يستقبل الحجوزات حالياً", 400);

    return schedule;
};

/** Ensures an optional client doctor assertion matches the selected schedule. */
export const assertScheduleDoctorMatch = ({doctor_id, schedule}) => {
    if (doctor_id && doctor_id !== schedule.doctor_id) {
        throw new ApiError("الطبيب المحدد لا يتوافق مع الدوام.", 400);
    }
};

export const OCCUPIED_APPOINTMENT_STATUSES = ["pending", "approved"];

/**
 * Checks whether a schedule's Arabic weekday matches the given appointment date.
 *
 * @param {string} scheduleDayOfWeek - Stored Arabic day of week on the schedule.
 * @param {string} appointmentDate - Calendar date in YYYY-MM-DD format.
 * @returns {boolean} True when the calendar date falls on the schedule's weekday.
 */
export const isScheduleDayMatchingDate = (scheduleDayOfWeek, appointmentDate) => {
    const appointmentDay = new Date(appointmentDate).toLocaleDateString(
        "ar-SA",
        {weekday: "long", timeZone: "UTC"},
    );

    return (
        normalizeArabicDay(appointmentDay) ===
        normalizeArabicDay(scheduleDayOfWeek)
    );
};

/**
 * Calculates remaining booking slots for a schedule on a specific date.
 *
 * Never returns a negative count and enforces schedule/doctor availability.
 *
 * @param {object} params - Capacity inputs.
 * @param {number} params.maxPatients - Schedule maximum patient capacity.
 * @param {number} params.activeAppointmentsCount - Occupied (pending/approved) count.
 * @param {boolean} [params.isScheduleAvailable=true] - Whether booking rules allow new bookings.
 * @returns {{max_patients: number, active_appointments_count: number, available_slots: number, is_available: boolean}}
 */
export const calculateAvailableSlots = ({
    maxPatients,
    activeAppointmentsCount,
    isScheduleAvailable = true,
}) => {
    const normalizedMax = Math.max(0, Number(maxPatients) || 0);
    const normalizedActive = Math.max(0, Number(activeAppointmentsCount) || 0);
    const remaining = Math.max(0, normalizedMax - normalizedActive);
    const availableSlots = isScheduleAvailable ? remaining : 0;

    return {
        max_patients: normalizedMax,
        active_appointments_count: normalizedActive,
        available_slots: availableSlots,
        is_available: availableSlots > 0,
    };
};

export const validateAppointmentDetails = async ({
    schedule,
    schedule_id,
    patient_name,
    patient_phone,
    appointment_date,
    appointmentId,
}) => {
    if (!isScheduleDayMatchingDate(schedule.day_of_week, appointment_date)) {
        throw new ApiError("الطبيب لا يداوم في هذا اليوم", 400);
    }

    let duplicateQuery = supabase
        .from("appointment")
        .select("appointment_id")
        .eq("schedule_id", schedule_id)
        .eq("appointment_date", appointment_date)
        .eq("patient_phone", patient_phone)
        .eq("patient_name", patient_name)
        .in("status", ["pending", "approved"]);

    if (appointmentId)
        duplicateQuery = duplicateQuery.neq("appointment_id", appointmentId);

    const {data: existingAppointment} = await duplicateQuery.single();

    if (existingAppointment)
        throw new ApiError("يوجد طلب حجز مسبق بنفس البيانات", 400);

    let countQuery = supabase
        .from("appointment")
        .select("*", {count: "exact", head: true})
        .eq("schedule_id", schedule_id)
        .eq("appointment_date", appointment_date)
        .in("status", OCCUPIED_APPOINTMENT_STATUSES);

    if (appointmentId)
        countQuery = countQuery.neq("appointment_id", appointmentId);

    const {count, error: countError} = await countQuery;

    if (countError)
        throw new ApiError("حدث خطأ أثناء التحقق من عدد الحجوزات", 500);

    if (count >= schedule.max_patients)
        throw new ApiError("تم الوصول إلى الحد الأقصى للحجوزات لهذا الدوام", 400);
};

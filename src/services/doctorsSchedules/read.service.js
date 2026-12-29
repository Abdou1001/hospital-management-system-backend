import {supabase} from "../../config/supabase.js";
import {CACHE_KEYS, CACHE_TTL} from "../../config/cache.js";
import {STORAGE_BUCKETS} from "../../config/storage.js";
import ApiError from "../../utils/ApiError.js";
import {paginationResult} from "../../utils/pagination.js";
import {getCache, setCache} from "../cache.service.js";
import {getPublicImageUrl} from "../storage.service.js";
import {getLinkedDoctor} from "../doctors/access.service.js";
import {isDoctorBookingEffectivelyOpen} from "../doctors/booking.service.js";
import {validateAppointmentBookingWindow} from "../appointments/bookingWindow.service.js";
import {
    OCCUPIED_APPOINTMENT_STATUSES,
    calculateAvailableSlots,
    isScheduleDayMatchingDate,
} from "../appointments/appointment.helpers.js";

const daysOrder = {
    "السبت": 1,
    "الاحد": 2,
    "الاثنين": 3,
    "الثلاثاء": 4,
    "الاربعاء": 5,
    "الخميس": 6,
    "الجمعة": 7,
};

/** Retrieves paginated schedules with the existing filters and doctor search. */
export const getDoctorsSchedulesInfo = async (queryParams) => {
    const {
        doctor_id,
        shift_type,
        status,
        start_time,
        end_time,
        keyword = "",
    } = queryParams;
    const page = queryParams.page * 1 || 1;
    const limit = queryParams.limit * 1 || 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const cacheKey = `doctor-schedules:page=${page}:limit=${limit}:doctor=${doctor_id || "all"}:keyword=${keyword}:shift=${shift_type || "all"}:status=${status || "all"}:start=${start_time || "all"}:end=${end_time || "all"}`;
    const cachedSchedules = await getCache(cacheKey);

    if (cachedSchedules) {
        cachedSchedules.results.forEach((schedule) => {
            schedule.doctor.path_image = getPublicImageUrl(
                STORAGE_BUCKETS.DOCTORS,
                schedule.doctor.path_image,
            );
        });

        return {
            message: "تم جلب البيانات من Redis",
            pagination: cachedSchedules.pagination,
            results: cachedSchedules.results,
            count: cachedSchedules.count,
        };
    }

    let query = supabase.from("doctor_schedule").select("*, doctor (*)", {
        count: "exact",
    });

    if (keyword) {
        const {data: doctors} = await supabase
            .from("doctor")
            .select("doctor_id")
            .ilike("full_name", `%${keyword}%`);
        const doctorIds = doctors?.map((doctor) => doctor.doctor_id) || [];

        if (doctorIds.length === 0) {
            const pagination = paginationResult(page, limit, 0);
            await setCache(
                cacheKey,
                {pagination, results: [], count: 0},
                CACHE_TTL.DOCTOR_SCHEDULES,
            );
            return {message: "تم جلب البيانات بنجاح", pagination, results: [], count: 0};
        }

        query = query.in("doctor_id", doctorIds);
    }

    if (doctor_id) query = query.eq("doctor_id", doctor_id);
    if (shift_type) query = query.eq("shift_type", shift_type);
    if (status) query = query.eq("status", status);
    if (start_time) query = query.gte("start_time", start_time);
    if (end_time) query = query.lte("end_time", end_time);

    const {data, error, count} = await query.range(from, to);

    if (!data || error) {
        throw new ApiError("حدث خطأ أثناء جلب الأوقات", 500);
    }

    // Sort the selected page by weekday, then by the schedule start time.
    data.sort((a, b) => {
        const dayCompare = daysOrder[a.day_of_week] - daysOrder[b.day_of_week];
        return dayCompare !== 0
            ? dayCompare
            : a.start_time.localeCompare(b.start_time);
    });

    const pagination = paginationResult(page, limit, count);
    await setCache(
        cacheKey,
        {pagination, results: data, count},
        CACHE_TTL.DOCTOR_SCHEDULES,
    );

    data.forEach((schedule) => {
        schedule.doctor.path_image = getPublicImageUrl(
            STORAGE_BUCKETS.DOCTORS,
            schedule.doctor.path_image,
        );
    });

    return {message: "تم جلب البيانات بنجاح", pagination, results: data, count};
};

/**
 * Parses a positive integer identifier from route or query parameters.
 *
 * @param {string|number} value - Raw parameter value.
 * @param {string} errorMessage - Localized validation message.
 * @returns {number} Validated positive integer.
 */
const parsePositiveId = (value, errorMessage) => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new ApiError(errorMessage, 400);
    }
    return parsed;
};

/**
 * Sorts schedules in-place by Arabic weekday order then start time.
 *
 * @param {object[]} schedules - Schedule records.
 * @returns {object[]} Sorted schedule records.
 */
const sortDoctorSchedules = (schedules) =>
    schedules.sort((a, b) => {
        const dayCompare = daysOrder[a.day_of_week] - daysOrder[b.day_of_week];
        return dayCompare !== 0
            ? dayCompare
            : a.start_time.localeCompare(b.start_time);
    });

/**
 * Retrieves schedules with live slot availability for a doctor on a given date.
 *
 * @param {number} doctorId - Validated doctor ID.
 * @param {object} queryParams - Query parameters including appointment_date and optional schedule_id.
 * @returns {Promise<{message: string, results: object[]}>}
 */
const getDoctorSchedulesWithAvailability = async (doctorId, queryParams) => {
    const {appointment_date, schedule_id} = queryParams;

    validateAppointmentBookingWindow(appointment_date);

    const requestedScheduleId = schedule_id !== undefined && schedule_id !== ""
        ? parsePositiveId(schedule_id, "معرف الدوام غير صالح")
        : null;

    const {data: doctor, error: doctorError} = await supabase
        .from("doctor")
        .select("doctor_id, status, is_hidden, is_booking_open, booking_reopen_at")
        .eq("doctor_id", doctorId)
        .maybeSingle();

    if (doctorError) {
        throw new ApiError("حدث خطأ أثناء جلب بيانات الطبيب", 500);
    }

    if (!doctor) {
        throw new ApiError("الطبيب غير موجود", 404);
    }

    let schedulesQuery = supabase
        .from("doctor_schedule")
        .select("*")
        .eq("doctor_id", doctorId);

    if (requestedScheduleId !== null) {
        schedulesQuery = schedulesQuery.eq("schedule_id", requestedScheduleId);
    }

    const {data: schedules, error: schedulesError} = await schedulesQuery;

    if (schedulesError) {
        throw new ApiError("حدث خطأ أثناء جلب أوقات دوام الطبيب", 500);
    }

    if (requestedScheduleId !== null && schedules.length === 0) {
        throw new ApiError("الدوام غير موجود", 404);
    }

    const countsByScheduleId = new Map();

    if (schedules.length > 0) {
        const scheduleIds = schedules.map((schedule) => schedule.schedule_id);
        const {data: activeAppointments, error: countError} = await supabase
            .from("appointment")
            .select("schedule_id")
            .eq("doctor_id", doctorId)
            .eq("appointment_date", appointment_date)
            .in("schedule_id", scheduleIds)
            .in("status", OCCUPIED_APPOINTMENT_STATUSES);

        if (countError) {
            throw new ApiError("حدث خطأ أثناء التحقق من عدد الحجوزات", 500);
        }

        for (const row of activeAppointments || []) {
            countsByScheduleId.set(
                row.schedule_id,
                (countsByScheduleId.get(row.schedule_id) || 0) + 1,
            );
        }
    }

    const isDoctorAvailable =
        doctor.status === "active" &&
        !doctor.is_hidden &&
        isDoctorBookingEffectivelyOpen(doctor);

    sortDoctorSchedules(schedules);

    const enrichedSchedules = schedules.map((schedule) => {
        const isScheduleAvailable =
            isDoctorAvailable &&
            schedule.status === "active" &&
            isScheduleDayMatchingDate(schedule.day_of_week, appointment_date);

        return {
            ...schedule,
            appointment_date,
            ...calculateAvailableSlots({
                maxPatients: schedule.max_patients,
                activeAppointmentsCount: countsByScheduleId.get(schedule.schedule_id) || 0,
                isScheduleAvailable,
            }),
        };
    });

    return {
        message: enrichedSchedules.length
            ? "تم جلب أوقات دوام الطبيب بنجاح"
            : "لا توجد أوقات دوام لهذا الطبيب",
        results: enrichedSchedules,
    };
};

/**
 * Retrieves and orders all schedules belonging to one doctor.
 *
 * When `appointment_date` is provided, bypasses the static Redis cache and
 * computes live remaining booking slots per schedule for that date.
 *
 * @param {string|number} id - Doctor ID.
 * @param {object} [queryParams={}] - Optional query filters (`appointment_date`, `schedule_id`).
 * @returns {Promise<{message: string, results: object[]}>}
 */
export const getDoctorSchedulesInfo = async (id, queryParams = {}) => {
    if (queryParams?.appointment_date !== undefined && queryParams.appointment_date !== "") {
        const doctorId = parsePositiveId(id, "معرف الطبيب غير صالح");
        return getDoctorSchedulesWithAvailability(doctorId, queryParams);
    }

    const cacheKey = CACHE_KEYS.DOCTOR_SCHEDULE(id);
    const cachedSchedules = await getCache(cacheKey);

    if (cachedSchedules) {
        return {message: "تم جلب البيانات من Redis", results: cachedSchedules};
    }

    const {data: schedules, error} = await supabase
        .from("doctor_schedule")
        .select("*")
        .eq("doctor_id", id);

    if (error) {
        throw new ApiError("حدث خطأ أثناء جلب أوقات دوام الطبيب", 500);
    }

    sortDoctorSchedules(schedules);

    await setCache(cacheKey, schedules, CACHE_TTL.DOCTOR_SCHEDULE);

    return {
        message: schedules.length
            ? "تم جلب أوقات دوام الطبيب بنجاح"
            : "لا توجد أوقات دوام لهذا الطبيب",
        results: schedules,
    };
};

/**
 * Retrieves schedules belonging to the authenticated doctor's linked record.
 *
 * The doctor ID is resolved from the authenticated user rather than request
 * input, so a Doctor-role account cannot read another doctor's schedules.
 *
 * @param {number} userId - Authenticated doctor user ID.
 * @returns {Promise<object>} Existing schedule response for the linked doctor.
 */
export const getDoctorSchedulesForUser = async (userId) => {
    // 1. Resolve the authorized doctor from the authenticated account.
    const doctor = await getLinkedDoctor(userId);

    // 2. Reuse the existing per-doctor schedule response and ordering.
    return getDoctorSchedulesInfo(doctor.doctor_id);
};

import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";

/**
 * Fetches live available appointment slots for a schedule and date via PostgreSQL RPC.
 *
 * Delegates capacity counting (`pending` and `approved` only) to the database
 * function `get_available_appointment_slots` without caching or querying raw rows.
 *
 * @param {object} params - Query parameters.
 * @param {number} params.scheduleId - Positive schedule identifier.
 * @param {string} params.appointmentDate - Calendar date in `YYYY-MM-DD` format.
 * @returns {Promise<object>} Slot availability summary from PostgreSQL RPC.
 * @throws {ApiError} 404 when the schedule does not exist, 500 when the RPC fails.
 */
export const getAvailableAppointmentSlots = async ({
    scheduleId,
    appointmentDate,
}) => {
    const {data, error} = await supabase.rpc("get_available_appointment_slots", {
        p_schedule_id: scheduleId,
        p_appointment_date: appointmentDate,
    });

    if (error) {
        if (error.message?.includes("SCHEDULE_NOT_FOUND")) {
            throw new ApiError("الدوام غير موجود", 404);
        }
        throw new ApiError("حدث خطأ أثناء جلب المقاعد المتاحة", 500);
    }

    const slots = Array.isArray(data) ? data[0] : data;
    if (!slots) {
        throw new ApiError("الدوام غير موجود", 404);
    }

    return slots;
};

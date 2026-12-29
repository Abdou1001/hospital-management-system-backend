import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";

const BOOKING_SETTINGS_ID = 1;
const BOOKING_SETTINGS_SELECT = "id, booking_number_start, updated_at";

/**
 * Retrieves the global booking counter settings record (`id = 1`).
 *
 * @returns {Promise<{id: number, booking_number_start: number, updated_at: string}>}
 * @throws {ApiError} When the settings row is missing or the query fails.
 */
export const getBookingSettings = async () => {
    const {data, error} = await supabase
        .from("booking_settings")
        .select(BOOKING_SETTINGS_SELECT)
        .eq("id", BOOKING_SETTINGS_ID)
        .maybeSingle();

    if (error) {
        throw new ApiError("حدث خطأ أثناء جلب إعدادات الترقيم", 500);
    }

    if (!data) {
        throw new ApiError("إعدادات الترقيم غير موجودة", 404);
    }

    return data;
};

/**
 * Updates the global starting booking number for future appointments only.
 *
 * Existing appointment records keep their stored `booking_number` snapshot
 * and are never renumbered.
 *
 * @param {number} bookingNumberStart - Positive integer starting number.
 * @returns {Promise<{id: number, booking_number_start: number, updated_at: string}>}
 * @throws {ApiError} When the settings row is missing or the update fails.
 */
export const updateBookingNumberStart = async (bookingNumberStart) => {
    const {data, error} = await supabase
        .from("booking_settings")
        .update({
            booking_number_start: bookingNumberStart,
            updated_at: new Date().toISOString(),
        })
        .eq("id", BOOKING_SETTINGS_ID)
        .select(BOOKING_SETTINGS_SELECT)
        .maybeSingle();

    if (error) {
        throw new ApiError("حدث خطأ أثناء تحديث رقم بداية الحجوزات", 500);
    }

    if (!data) {
        throw new ApiError("إعدادات الترقيم غير موجودة", 404);
    }

    return data;
};

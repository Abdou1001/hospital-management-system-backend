import AsyncHandler from "express-async-handler";
import {
    getBookingSettings,
    updateBookingNumberStart,
} from "../../services/appointments/bookingSettings.service.js";

/**
 * Get the current global booking counter settings.
 *
 * @route GET /api/appointments/booking-settings
 * @access Private (Admin)
 */
export const getBookingSettingsInfo = AsyncHandler(async (req, res) => {
    const settings = await getBookingSettings();

    res.status(200).json({
        status: "success",
        message: "تم جلب إعدادات الترقيم بنجاح",
        results: settings,
    });
});

/**
 * Update the global starting booking number for future appointments.
 *
 * @route PATCH /api/appointments/booking-settings
 * @access Private (Admin)
 */
export const updateBookingNumberStartInfo = AsyncHandler(async (req, res) => {
    const settings = await updateBookingNumberStart(
        req.body.booking_number_start,
    );

    res.status(200).json({
        status: "success",
        message: "تم تحديث رقم بداية الحجوزات بنجاح",
        results: settings,
    });
});

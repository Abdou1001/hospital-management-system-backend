import AsyncHandler from "express-async-handler";
import {getAvailableAppointmentSlots} from "../../services/appointments/availability.service.js";

/**
 * Get available appointment slots for a schedule on a specific date.
 *
 * @route GET /api/appointments/availability
 * @access Private (User)
 */
export const getAvailableAppointmentSlotsInfo = AsyncHandler(async (req, res) => {
    const {schedule_id, appointment_date} = req.validatedQuery || req.query;
    const results = await getAvailableAppointmentSlots({
        scheduleId: Number(schedule_id),
        appointmentDate: appointment_date,
    });

    res.status(200).json({
        status: "success",
        message: "تم جلب المقاعد المتاحة بنجاح",
        results,
    });
});

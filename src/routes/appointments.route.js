import express from "express";
import {validate, validateQuery} from "../middlewares/validation.middleware.js";
import {allowedTo, protect} from "../middlewares/auth.middleware.js";
import {getAppointmentsInfo, getMyAppointments, getOneAppointmentInfo, getPendingAppointments} from "../controller/appointments/read.controller.js";
import {createAppointment} from "../controller/appointments/create.controller.js";
import {updateAppointment} from "../controller/appointments/update.controller.js";
import {cancelAppointment, changeAppointmentsStatus} from "../controller/appointments/status.controller.js";
import {
    getBookingSettingsInfo,
    updateBookingNumberStartInfo,
} from "../controller/appointments/bookingSettings.controller.js";
import {getAvailableAppointmentSlotsInfo} from "../controller/appointments/availability.controller.js";
import {
    changeAppointmentsStatusSchema,
    getAvailableAppointmentSlotsSchema,
    insertAppointmentSchema,
    updateAppointmentSchema,
    updateBookingSettingsSchema,
} from "../validations/appointments.validation.js";
import {uploadSingleImage} from "../middlewares/upload.middleware.js";
import {appointmentCreateRateLimit} from "../middlewares/rateLimit.middleware.js";

// api/appointments/{router}

const router = express.Router();

router
    .get("/", protect, allowedTo("admin", "reception"), getAppointmentsInfo)
    .post(
        "/",
        protect,
        appointmentCreateRateLimit,
        uploadSingleImage("payment_receipt"),
        validate(insertAppointmentSchema),
        createAppointment,
    )

    .get("/my-appointments", protect, getMyAppointments)

    .get(
        "/pending",
        protect,
        allowedTo("admin", "reception"),
        getPendingAppointments,
    )

    .get(
        "/booking-settings",
        protect,
        allowedTo("admin"),
        getBookingSettingsInfo,
    )
    .patch(
        "/booking-settings",
        protect,
        allowedTo("admin"),
        validate(updateBookingSettingsSchema),
        updateBookingNumberStartInfo,
    )

    .get(
        "/availability",
        protect,
        validateQuery(getAvailableAppointmentSlotsSchema),
        getAvailableAppointmentSlotsInfo,
    )

    .get(
        "/:id",
        protect,
        allowedTo("admin", "reception"),
        getOneAppointmentInfo,
    )
    .put(
        "/:id",
        protect,
        uploadSingleImage("payment_receipt"),
        validate(updateAppointmentSchema),
        updateAppointment,
    )
    .patch(
        "/:id/status",
        protect,
        allowedTo("admin", "reception"),
        validate(changeAppointmentsStatusSchema),
        changeAppointmentsStatus,
    )
    .patch("/:id/cancel", protect, cancelAppointment);

export default router;

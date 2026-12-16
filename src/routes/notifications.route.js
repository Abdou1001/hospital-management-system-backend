import express from "express";

import {protect} from "../middlewares/auth.middleware.js";

import {
    getNotifications,
    getOneNotification,
} from "../controller/notifications/read.controller.js";
import {
    markNotificationAsRead,
    markAllNotificationsAsRead,
    deleteNotification,
    deleteAllNotifications,
} from "../controller/notifications/management.controller.js";

const router = express.Router();

router
    .get("/", protect, getNotifications)

    .patch("/read-all", protect, markAllNotificationsAsRead)

    .delete("/", protect, deleteAllNotifications)

    .get("/:id", protect, getOneNotification)

    .patch("/:id/read", protect, markNotificationAsRead)

    .delete("/:id", protect, deleteNotification);

export default router;

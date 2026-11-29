import "dotenv/config";
import app from "./app.js";
import {closeRedis} from "./config/redis.js";
import {startNotificationJobs} from "./jobs/notification.job.js";
import {startAppointmentNotificationJobs} from "./jobs/appointmentReminder.job.js";
import {startDoctorBookingNotificationJob} from "./jobs/doctorBookingNotification.job.js";

const PORT = process.env.PORT || 5175;
let isShuttingDown = false;
let scheduledTasks = [];

const server = app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);

    scheduledTasks = [
        startNotificationJobs(),
        startAppointmentNotificationJobs(),
        startDoctorBookingNotificationJob(),
    ];
});

/**
 * Stops request acceptance, scheduled jobs, and Redis before process exit.
 *
 * @param {string} signal - Shutdown signal or failure source.
 * @param {number} exitCode - Process exit status.
 * @returns {Promise<void>}
 */
const shutdown = async (signal, exitCode = 0) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.error(`Shutting down after ${signal}`);

    scheduledTasks.forEach((task) => task?.stop?.());

    server.close(async () => {
        try {
            await closeRedis();
        } finally {
            process.exit(exitCode);
        }
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", (err) => {
    console.error(`unhandledRejection => ${err.name} || ${err.message}`);
    shutdown("unhandledRejection", 1);
});

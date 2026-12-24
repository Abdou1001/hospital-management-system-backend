import express from "express";
import dotenv from "dotenv";

// Middlewares
import ApiError from "./utils/ApiError.js";
import {globalError} from "./middlewares/error.middleware.js";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import compression from "compression";
import hpp from "hpp";

// Routes
import { apiRateLimit } from "./middlewares/rateLimit.middleware.js";
import AuthRoutes from "./routes/auth.route.js";
import HospitalRoutes from "./routes/hospital.route.js";
import DepartmentsRoutes from "./routes/departments.route.js";
import DoctorsRoutes from "./routes/doctors.route.js";
import AdsRoutes from "./routes/ads.route.js";
import UsersRoutes from "./routes/users.route.js";
import AppointmentsRoutes from "./routes/appointments.route.js";
import DoctorDepartmentsRoutes from "./routes/doctorDepartments.route.js";
import DoctorScheduleRoutes from "./routes/doctorSchedule.route.js";
import bankAccountsRoute from "./routes/bankAccounts.route.js";
import notificationsRouter from "./routes/notifications.route.js";
import devicesRouter from "./routes/devices.route.js";
import dashboardRouter from "./routes/dashboard.route.js";
import healthRouter from "./routes/health.route.js";

// .env configurtion
dotenv.config();

// Use Express
const app = express();

// Express interprets strings as address ranges, even when the value is a hop count.
const trustedProxy = process.env.TRUST_PROXY?.trim() || "loopback";
app.set("trust proxy", /^\d+$/.test(trustedProxy) ? Number(trustedProxy) : trustedProxy);
// Express generates the ETag from the final response body and automatically
// returns 304 for a matching If-None-Match request. Strong tags ensure local
// clients only reuse an identical representation.
app.set("etag", "strong");

/**
 * Adds a non-sensitive request identifier and logs only failed or slow requests.
 *
 * @param {object} req - Express request.
 * @param {object} res - Express response.
 * @param {Function} next - Express continuation callback.
 * @returns {void}
 */
const requestObservability = (req, res, next) => {
    const startedAt = performance.now();
    req.requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", req.requestId);

    res.on("finish", () => {
        const durationMs = Math.round(performance.now() - startedAt);

        if (res.statusCode >= 500 || durationMs >= 1000) {
            console.error(JSON.stringify({
                event: "http_request",
                request_id: req.requestId,
                method: req.method,
                route: req.route?.path,
                status_code: res.statusCode,
                duration_ms: durationMs,
            }));
        }
    });

    next();
};

app.use(requestObservability);

// Security Headers
app.use(helmet());

// CORS configuration
const allowedOrigins = [
    ...(process.env.NODE_ENV === "production" ? [] : ["http://localhost:3000", "http://localhost:5173"]),
    "https://front-end-pi-plum.vercel.app",
    ...(process.env.WEB_ORIGINS || "").split(",").map((url) => url.trim()).filter(Boolean),
];

// Vercel creates a different hostname for each preview deployment. Keep the
// allow-list narrow to this project's production domain and preview aliases.
const isAllowedOrigin = (origin) => {
    if (!origin) return true;
    if (allowedOrigins.includes(origin)) return true;

    try {
        const {protocol, hostname} = new URL(origin);
        return protocol === "https:" && /^front(?:-[a-z0-9-]+)?-abdou1001s-projects\.vercel\.app$/i.test(hostname);
    } catch {
        return false;
    }
};

app.use(
    cors({
        origin: (origin, callback) => {
            if (isAllowedOrigin(origin)) return callback(null, true);
            return callback(new ApiError("مصدر الطلب غير مسموح", 403));
        },
        credentials: true,
        exposedHeaders: ["ETag"],
    }),
);

// API data can be stored by the client, but must always be revalidated and
// never be served by a shared cache across authenticated users.
app.use("/api", (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD") {
        res.setHeader("Cache-Control", "private, no-cache");
    }
    next();
});

// Native clients omit Origin. Block cross-site writes even for simple form posts.
app.use("/api", (req, res, next) => {
    const origin = req.get("Origin");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        (!isAllowedOrigin(origin) || (!origin && req.get("Sec-Fetch-Site") === "cross-site"))) {
        return next(new ApiError("مصدر الطلب غير مسموح", 403));
    }
    if (/^\/(auth|users|appointments|devices|notifications|dashboard)(?:\/|$)/i.test(req.path)) {
        res.setHeader("Cache-Control", "private, no-store");
    }
    next();
});

// Parse JSON requests
app.use(express.json({
    limit: "100kb",
}));

// Parse URL-encoded form data
app.use(express.urlencoded({
    extended: true,
    limit: "20kb",
}));

// To put token in cookie
app.use(cookieParser());

// compressoin JSON size
app.use(compression());

// prevent from HTTP Parameter Pollution
app.use(hpp());

// Rate Limit لجميع API
app.use("/api", apiRateLimit);

// Health endpoints are intentionally outside API rate limiting for orchestrators.
app.use(healthRouter);

// ========== Routes ============
// Auth
app.use("/api/auth", AuthRoutes);
// Hospital
app.use("/api/hospital", HospitalRoutes);
// Departments
app.use("/api/departments", DepartmentsRoutes);
// Doctors
app.use("/api/doctors", DoctorsRoutes);
// Ads
app.use("/api/Ads", AdsRoutes);
// Users
app.use("/api/users", UsersRoutes);
// appointments
app.use("/api/appointments", AppointmentsRoutes);
// doctor-departments
app.use("/api/doctor-departments", DoctorDepartmentsRoutes);
// doctor-departments
app.use("/api/doctor-schedule", DoctorScheduleRoutes);
// bank-accounts
app.use("/api/bank-accounts", bankAccountsRoute);
// notifications
app.use("/api/notifications", notificationsRouter);
// devices
app.use("/api/devices", devicesRouter);
// dashboard
app.use("/api/dashboard", dashboardRouter);

// 404 handler
app.all("/{*any}", (req, res, next) => {
    next(new ApiError("الرابط المطلوب غير موجود", 404));
});

// error handler
app.use(globalError);

export default app;

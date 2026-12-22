import ApiError from "../utils/ApiError.js";
import {getAuthenticationCookieOptions} from "../services/auth/auth.helpers.js";


// @Desc Handle invalid token
const handleJwtInvalidSignature = () =>
    new ApiError("التوكن غير صالح، يرجى تسجيل الدخول مرة أخرى.", 401);


// @Desc Handle expired token
const handleJwtExpired = () =>
    new ApiError("انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجددًا.", 401);


// @Desc Handle zod validation errors
const handleZodError = (err) => ({
    status: "fail",

    errors: err.issues.map((issue) => ({
        field: issue.path[0],
        message: issue.message,
    })),
});


// @Desc Global error middleware
export const globalError = (err, req, res, next) => {

    if (err.name === "JsonWebTokenError")
        err = handleJwtInvalidSignature();

    if (err.name === "TokenExpiredError")
        err = handleJwtExpired();

    if (res.headersSent) return next(err);
    if (err.name === "MulterError")
        err = new ApiError("ملف غير صالح أو يتجاوز الحجم المسموح", 400);
    const statusCode = Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode : 500;

    if (statusCode === 401 && req.cookies?.token && !req.user &&
        (req.path === "/api/auth/me" || req.path.startsWith("/api/auth/account"))) {
        const {maxAge, ...options} = getAuthenticationCookieOptions();
        res.clearCookie("token", options);
    }

    if (err.name === "ZodError")
        return res.status(400).json(handleZodError(err));

    if (err instanceof ApiError && err.code === "ACCOUNT_DELETION_UNAVAILABLE") {
        return res.status(503).json({status: "error", code: err.code, message: err.message});
    }

    if (process.env.NODE_ENV !== "production" && process.env.MODE_DEV === "development") {

        return res.status(statusCode).json({
            status: err.status || "error",
            message: err.message || "حدث خطأ في السيرفر",
            stack: err.stack,
        });

    }

    res.status(statusCode).json({
        status: err.status || "error",
        message: err instanceof ApiError && statusCode < 500
            ? err.message : statusCode < 500 ? "بيانات الطلب غير صالحة" : "تعذر إتمام الطلب، يرجى المحاولة لاحقًا",
    });

};

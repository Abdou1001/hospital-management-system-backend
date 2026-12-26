import {createHash} from "node:crypto";
import rateLimit, {ipKeyGenerator} from "express-rate-limit";

import {redis} from "../config/redis.js";
import ApiError from "../utils/ApiError.js";
import {normalizeYemenPhone} from "../utils/phone.js";

const OTP_WINDOW_MS = 5 * 60 * 1000;
const OTP_MAX_REQUESTS = 3;
const OTP_RATE_LIMIT_MESSAGE = {
    status: "fail",
    message:
        "تم طلب رمز تحقق عدة مرات، يرجى الانتظار 5 دقائق قبل إعادة المحاولة.",
};
const OTP_RATE_LIMIT_KEY_PREFIX = "rate-limit:otp:";
const hasRedisConfiguration = Boolean(
    process.env.REDIS_URL || process.env.REDIS_HOST,
);
const localOtpCounters = new Map();

const getOtpSubject = (req) => {
    const phoneNumber = req.body?.phone_number || req.user?.new_phone_number ||
        req.user?.phone_number;

    if (phoneNumber) return `phone:${normalizeYemenPhone(phoneNumber)}`;
    if (req.user?.user_id) return `user:${req.user.user_id}`;

    return `ip:${ipKeyGenerator(req.ip)}`;
};

const getOtpRateLimitKey = (req) => createHash("sha256")
    .update(getOtpSubject(req))
    .digest("hex");

const getIpRateLimitKey = (req) => createHash("sha256")
    .update(`ip:${ipKeyGenerator(req.ip)}`)
    .digest("hex");

const incrementLocalOtpCounter = (key) => {
    const now = Date.now();
    const current = localOtpCounters.get(key);

    if (!current || current.resetTime <= now) {
        if (current) clearTimeout(current.timer);
        const resetTime = now + OTP_WINDOW_MS;
        const counter = {totalHits: 1, resetTime};
        const timer = setTimeout(() => {
            if (localOtpCounters.get(key) === counter) localOtpCounters.delete(key);
        }, OTP_WINDOW_MS);
        timer.unref?.();
        counter.timer = timer;
        localOtpCounters.set(key, counter);
        return counter;
    }

    current.totalHits += 1;
    return current;
};

const incrementOtpCounter = async (key) => {
    // Local development and tests can run without Redis. Production with Redis
    // configured fails closed below if the shared counter is unavailable.
    if (!hasRedisConfiguration) return incrementLocalOtpCounter(key);

    const redisKey = `${OTP_RATE_LIMIT_KEY_PREFIX}${key}`;
    const replies = await redis.multi()
        .incr(redisKey)
        .pexpire(redisKey, OTP_WINDOW_MS, "NX")
        .pttl(redisKey)
        .exec();
    const totalHits = Number(replies?.[0]?.[1]);
    const remainingMs = Number(replies?.[2]?.[1]);

    if (!Number.isSafeInteger(totalHits) || remainingMs < 0) {
        throw new Error("Invalid OTP rate-limit response");
    }

    return {
        totalHits,
        resetTime: Date.now() + remainingMs,
    };
};

const rejectOtpRequest = (res, resetTime) => {
    const retryAfter = Math.max(
        1,
        Math.ceil((resetTime - Date.now()) / 1000),
    );
    res.setHeader("Retry-After", retryAfter);
    return res.status(429).json(OTP_RATE_LIMIT_MESSAGE);
};

const otpIpRateLimit = rateLimit({
    windowMs: OTP_WINDOW_MS,
    max: OTP_MAX_REQUESTS,
    message: OTP_RATE_LIMIT_MESSAGE,
    standardHeaders: true,
    legacyHeaders: false,
});

/**
 * @Desc Limits OTP requests by both client IP and destination account.
 * @Route Middleware
 * @Access Public / Private
 */
export const otpRateLimit = (req, res, next) => {
    return otpIpRateLimit(req, res, async (error) => {
        if (error) return next(error);

        try {
            // Keep the IP counter shared between all server instances. This
            // prevents one device from rotating phone numbers to drain SMS.
            const ipCounter = await incrementOtpCounter(getIpRateLimitKey(req));
            if (ipCounter.totalHits > OTP_MAX_REQUESTS) {
                return rejectOtpRequest(res, ipCounter.resetTime);
            }

            // Keep a separate counter for the destination phone/account. This
            // prevents the same number from being targeted through many IPs.
            const phoneCounter = await incrementOtpCounter(getOtpRateLimitKey(req));
            if (phoneCounter.totalHits > OTP_MAX_REQUESTS) {
                return rejectOtpRequest(res, phoneCounter.resetTime);
            }

            return next();
        } catch (error) {
            // Never send a paid OTP when the shared limiter cannot be checked.
            console.error("OTP rate-limit storage error:", error.message);
            return next(
                new ApiError(
                    "تعذر التحقق من حد إرسال رموز التحقق، حاول لاحقًا",
                    503,
                ),
            );
        }
    });
};

// @Desc Limit authentication requests
export const authRateLimit = rateLimit({
    // 10 minutes
    windowMs: 10 * 60 * 1000,

    // Maximum requests
    max: 5,

    message: {
        status: "fail",
        message:
            "تم تجاوز عدد المحاولات المسموح بها، يرجى المحاولة مرة أخرى بعد 10 دقيقة.",
    },

    standardHeaders: true,
    legacyHeaders: false,
});

export const deleteAccountRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: {status: "fail", message: "محاولات كثيرة، يرجى المحاولة بعد 15 دقيقة."},
});

// @Desc Limit appointment creation attempts per client IP
export const appointmentCreateRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: {
        status: "fail",
        message: "تم تجاوز الحد المسموح لإنشاء الحجوزات، حاول لاحقاً",
    },
    standardHeaders: true,
    legacyHeaders: false,
});

// For APIs
export const apiRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,

    max: 200,

    standardHeaders: true,
    legacyHeaders: false,

    message: {
        status: "fail",
        message: "طلبات كثيرة جدًا، يرجى المحاولة لاحقًا.",
    },
});

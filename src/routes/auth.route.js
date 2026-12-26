import express from "express";
import {
    adminLogin,
    login,
    logout,
} from "../controller/auth/login.controller.js";
import {
    register,
} from "../controller/auth/register.controller.js";
import {
    resendOTP,
    verifyPhoneOTP,
} from "../controller/auth/otp.controller.js";
import {getMe, deleteMyAccount, getAccountEligibility} from "../controller/auth/account.controller.js";
import ApiError from "../utils/ApiError.js";
import {
    changePhoneNumber,
    resendChangePhoneOTP,
    verifyChangePhoneNumber,
} from "../controller/auth/phone.controller.js";
import {
    forgetPassword,
    resetPassword,
    verifyPasswordResetCode,
} from "../controller/auth/password.controller.js";
import {
    loginSchema,
    deleteMyAccountSchema,
    registerSchema,
    forgotPasswordSchema,
    verifyPasswordResetCodeSchema,
    resetPasswordSchema,
    verifyPhoneOTPSchema,
    changePhoneNumberSchema,
    resendChangePhoneOTPSchema,
    verifyChangePhoneNumberSchema,
    resendOTPSchema,
} from "../validations/auth.validation.js";
import {validate} from "../middlewares/validation.middleware.js";
import {
    authRateLimit,
    deleteAccountRateLimit,
    otpRateLimit,
} from "../middlewares/rateLimit.middleware.js";
import {protect, optionalProtect, allowedTo} from "../middlewares/auth.middleware.js";

// api/auth/{router}

const router = express.Router();

// Login
router.post("/login", authRateLimit, validate(loginSchema), login);
// Login
router.post("/adminlogin", authRateLimit, validate(loginSchema), adminLogin);

// Register
router.post(
    "/register",
    authRateLimit,
    otpRateLimit,
    validate(registerSchema),
    register,
);

// Verify Phone
router.post(
    "/verify-phone",
    authRateLimit,
    validate(verifyPhoneOTPSchema),
    verifyPhoneOTP,
);

// Resend OTP
router.post("/resend-otp", otpRateLimit, validate(resendOTPSchema), resendOTP);

// Logout
router.post("/logout", logout);

router.get("/me", protect, getMe);

// Require a non-simple request via the same-origin Next rewrite or native client.
const confirmDeletion = (req, res, next) => {
    const site = req.get("Sec-Fetch-Site");
    if (!req.is("application/json") || req.get("X-Confirm-Deletion") !== "1" ||
        (site && site !== "same-origin"))
        return next(new ApiError("طلب حذف غير صالح", 403));
    next();
};

router.get("/account/eligibility", protect, getAccountEligibility);
router.delete("/account", protect, allowedTo("user"), deleteAccountRateLimit, confirmDeletion,
    validate(deleteMyAccountSchema), deleteMyAccount);
router.post("/account/delete-with-credentials", deleteAccountRateLimit, confirmDeletion,
    optionalProtect, validate(deleteMyAccountSchema), deleteMyAccount);

// Change Phone Number
router.post(
    "/change-phone",
    protect,
    authRateLimit,
    otpRateLimit,
    validate(changePhoneNumberSchema),
    changePhoneNumber,
);

router.post(
    "/verify-change-phone",
    protect,
    authRateLimit,
    validate(verifyChangePhoneNumberSchema),
    verifyChangePhoneNumber,
);

router.post(
    "/resend-change-phone-otp",
    protect,
    otpRateLimit,
    validate(resendChangePhoneOTPSchema),
    resendChangePhoneOTP,
);

// Forget Password
router.post(
    "/forget-password",
    otpRateLimit,
    validate(forgotPasswordSchema),
    forgetPassword,
);

router.post(
    "/verify-reset-code",
    authRateLimit,
    validate(verifyPasswordResetCodeSchema),
    verifyPasswordResetCode,
);

router.post(
    "/reset-password",
    authRateLimit,
    validate(resetPasswordSchema),
    resetPassword,
);
export default router;

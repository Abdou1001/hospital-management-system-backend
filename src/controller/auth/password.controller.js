import {
    forgetPassword as forgetPasswordService,
    resetPassword as resetPasswordService,
    verifyPasswordResetCode as verifyPasswordResetCodeService,
} from "../../services/auth/password.service.js";
import {getAuthenticationCookieOptions} from "../../services/auth/auth.helpers.js";
import AsyncHandler from "express-async-handler";

/** Sends a password-reset OTP to a verified account. */
export const forgetPassword = AsyncHandler(async (req, res) => {
    await forgetPasswordService(req.body);
    res.status(200).json({
        status: "success",
        message: "تم إرسال رمز التحقق برسالة نصية إلى رقم هاتفك",
    });
});

/** Verifies the submitted password-reset OTP. */
export const verifyPasswordResetCode = AsyncHandler(async (req, res) => {
    const proof = await verifyPasswordResetCodeService(req.body);
    res.cookie("reset_proof", proof, {
        ...getAuthenticationCookieOptions(),
        path: "/api/auth/reset-password",
        maxAge: 10 * 60 * 1000,
    });
    res.status(200).json({
        status: "success",
        message: "تم التحقق من رمز الاستعادة بنجاح",
    });
});

/** Sets a new password after reset-code verification. */
export const resetPassword = AsyncHandler(async (req, res) => {
    await resetPasswordService(req.body, req.cookies?.reset_proof);
    const {maxAge, ...options} = getAuthenticationCookieOptions();
    res.clearCookie("reset_proof", {...options, path: "/api/auth/reset-password"});
    res.status(200).json({
        status: "success",
        message: "تم تغيير كلمة المرور بنجاح",
    });
});

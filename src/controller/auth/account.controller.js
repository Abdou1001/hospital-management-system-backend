import {getMe as getMeService, canDeleteAccount, deletePatientAccount} from "../../services/auth/account.service.js";
import {getAuthenticationCookieOptions} from "../../services/auth/auth.helpers.js";
import AsyncHandler from "express-async-handler";

// @Route GET /api/auth/account/eligibility (Private)
export const getAccountEligibility = AsyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store").json({eligible: await canDeleteAccount(req.user)});
});

// @Route DELETE /api/auth/account or POST /api/auth/account/delete-with-credentials
export const deleteMyAccount = AsyncHandler(async (req, res) => {
    await deletePatientAccount(req.user, req.body);
    const {maxAge, ...options} = getAuthenticationCookieOptions();
    res.clearCookie("token", options);
    res.set("Cache-Control", "no-store").status(200).json({success: true, message: "تم حذف حسابك بنجاح"});
});

/** Returns the authenticated user's profile details. */
export const getMe = AsyncHandler(async (req, res) => {
    const user = await getMeService(req.user.user_id);
    res.status(200).json({
        status: "success",
        message: "تم جلب بيانات المستخدم بنجاح",
        user,
    });
});

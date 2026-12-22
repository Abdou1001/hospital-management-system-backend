import jwt from "jsonwebtoken";

/**
 * Generate a signed JWT token.
 *
 * @param {object} payload - User ID and role.
 * @returns {string} Signed JWT.
 */
const createToken = (payload) => {
    return jwt.sign(payload, process.env.SECRET_KEY_JWT, {
        expiresIn: process.env.JWT_EXPIRES_IN,
    });
};

/**
 * Builds cookie settings that remain usable locally while requiring HTTPS in production.
 *
 * @returns {object} Express cookie options.
 */
export const getAuthenticationCookieOptions = () => {
    const requestedSameSite = (process.env.COOKIE_SAME_SITE || "lax").toLowerCase();
    const sameSite = ["lax", "strict", "none"].includes(requestedSameSite)
        ? requestedSameSite
        : "lax";
    const secure = process.env.NODE_ENV === "production" || sameSite === "none";

    return {
        httpOnly: true,
        secure,
        sameSite,
        path: "/",
        ...(process.env.COOKIE_DOMAIN ? {domain: process.env.COOKIE_DOMAIN} : {}),
        maxAge: 7 * 24 * 60 * 60 * 1000,
    };
};

/**
 * Create an authentication cookie and send the login response.
 *
 * @param {object} user - Authenticated user record.
 * @param {number} statusCode - HTTP status code.
 * @param {object} res - Express response object.
 */
export const createSendToken = (user, statusCode, res) => {
    // 1. Generate authentication token
    const token = createToken({
        user_id: user.user_id,
        role: user.role,
    });

    // Only expose profile fields, even when authentication reads the entire row.
    const {
        user_id, full_name, phone_number, email, role, is_active, phone_verified,
        date_of_birth, gender, created_at, can_access_all_appointments,
    } = user;

    // 3. Set authentication cookie
    res.cookie("token", token, getAuthenticationCookieOptions());

    // 4. Return the authenticated user
    res.status(statusCode).json({
        status: "success",
        message: "تم تسجيل الدخول بنجاح",
        user: {
            user_id, full_name, phone_number, email, role, is_active, phone_verified,
            date_of_birth, gender, created_at, can_access_all_appointments,
        },
    });
};

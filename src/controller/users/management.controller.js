import AsyncHandler from "express-async-handler";
import {
    changeMyPassword as changeMyPasswordService,
    assignReceptionRole as assignReceptionRoleService,
    changeUserRole as changeUserRoleService,
    changeUserStatus as changeUserStatusService,
    getReceptionDoctors as getReceptionDoctorsService,
    updateMyProfile as updateMyProfileService,
    updateReceptionDoctors as updateReceptionDoctorsService,
    updateUser as updateUserService,
} from "../../services/users/management.service.js";

/**
 * Update a user from the administration routes.
 *
 * @route PUT /api/users/:id
 * @access Private (Admin)
 */
export const updateUser = AsyncHandler(async (req, res) => {
    const user = await updateUserService(req.params.id, req.body);

    res.status(200).json({
        status: "success",
        message: "تم تعديل البيانات بنجاح",
        results: user,
    });
});

/**
 * Toggle a user's account status.
 *
 * @route PATCH /api/users/:id/status
 * @access Private (Admin)
 */
export const changeUserStatus = AsyncHandler(async (req, res) => {
    const user = await changeUserStatusService(req.params.id, req.user.user_id);

    res.status(200).json({
        status: "success",
        message: "تم تعديل حالة المتسخدم بنجاح",
        results: user,
    });
});

/**
 * Change a user's role.
 *
 * @route PATCH /api/users/:id/role
 * @access Private (Admin)
 */
export const changeUserRole = AsyncHandler(async (req, res) => {
    const user = await changeUserRoleService(
        req.params.id,
        req.body.role,
        req.user.user_id,
    );

    res.status(200).json({
        status: "success",
        message: "تم تعديل دور المستخدم بنجاح",
        results: user,
    });
});

/**
 * Atomically make a user a Reception employee and assign their doctors.
 *
 * @route PUT /api/users/:id/reception-role
 * @access Private (Admin)
 */
export const assignReceptionRole = AsyncHandler(async (req, res) => {
    const user = await assignReceptionRoleService(
        req.params.id,
        req.body.doctor_ids,
        req.body.can_access_all_appointments,
        req.user.user_id,
    );

    res.status(200).json({
        status: "success",
        message: "تم تعيين موظف الاستقبال وصلاحيات أطبائه بنجاح",
        results: user,
    });
});

/**
 * Get a Reception employee's assigned doctors and all-appointments access.
 *
 * @route GET /api/users/:id/reception-doctors
 * @access Private (Admin)
 */
export const getReceptionDoctors = AsyncHandler(async (req, res) => {
    const doctors = await getReceptionDoctorsService(req.params.id);

    res.status(200).json({
        status: "success",
        message: "تم جلب صلاحيات الأطباء بنجاح",
        results: doctors,
    });
});

/**
 * Atomically replace a Reception employee's doctor assignments.
 *
 * @route PUT /api/users/:id/reception-doctors
 * @access Private (Admin)
 */
export const updateReceptionDoctors = AsyncHandler(async (req, res) => {
    const doctors = await updateReceptionDoctorsService(
        req.params.id,
        req.body.doctor_ids,
        req.body.can_access_all_appointments,
    );

    res.status(200).json({
        status: "success",
        message: "تم تحديث صلاحيات الأطباء بنجاح",
        results: doctors,
    });
});

/**
 * Update the authenticated user's profile.
 *
 * @route PUT /api/users/profile
 * @access Private
 */
export const updateMyProfile = AsyncHandler(async (req, res) => {
    const user = await updateMyProfileService(req.user.user_id, req.body);

    res.status(200).json({
        status: "success",
        message: "تم تحديث الملف الشخصي بنجاح",
        results: user,
    });
});

/**
 * Change the authenticated user's password.
 *
 * @route PATCH /api/users/change-password
 * @access Private
 */
export const changeMyPassword = AsyncHandler(async (req, res) => {
    await changeMyPasswordService(req.user.user_id, req.body);

    res.status(200).json({
        status: "success",
        message: "تم تغيير كلمة المرور بنجاح",
    });
});

import express from "express";
import {validate} from "../middlewares/validation.middleware.js";
import {allowedTo, protect} from "../middlewares/auth.middleware.js";
import {
    getMyProfile,
    getOneUserInfo,
    getUsersInfo,
} from "../controller/users/read.controller.js";
import {
    changeMyPassword,
    assignReceptionRole,
    changeUserRole,
    changeUserStatus,
    getReceptionDepartments,
    updateMyProfile,
    updateReceptionDepartments,
    updateUser,
} from "../controller/users/management.controller.js";
import {
    changePasswordSchema,
    assignReceptionRoleSchema,
    changeUserRoleSchema,
    updateMyProfileSchema,
    updateReceptionDepartmentsSchema,
    updateUserSchema,
} from "../validations/users.validation.js";

// api/users/{router}

const router = express.Router();

router
    .get("/", protect, allowedTo("admin"), getUsersInfo)

    .get("/profile", protect, getMyProfile)
    .put("/profile", protect, validate(updateMyProfileSchema), updateMyProfile)
    .patch(
        "/change-password",
        protect,
        validate(changePasswordSchema),
        changeMyPassword,
    )

    .get("/:id", protect, allowedTo("admin"), getOneUserInfo)
    .put(
        "/:id",
        protect,
        allowedTo("admin"),
        validate(updateUserSchema),
        updateUser,
    )
    .patch("/:id/status", protect, allowedTo("admin"), changeUserStatus)
    .patch(
        "/:id/role",
        protect,
        allowedTo("admin"),
        validate(changeUserRoleSchema),
        changeUserRole,
    )
    .put(
        "/:id/reception-role",
        protect,
        allowedTo("admin"),
        validate(assignReceptionRoleSchema),
        assignReceptionRole,
    )
    .get(
        "/:id/reception-departments",
        protect,
        allowedTo("admin"),
        getReceptionDepartments,
    )
    .put(
        "/:id/reception-departments",
        protect,
        allowedTo("admin"),
        validate(updateReceptionDepartmentsSchema),
        updateReceptionDepartments,
    );

export default router;

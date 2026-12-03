import {z} from "zod";

/* =========================
   Update My Profile
========================= */

export const updateMyProfileSchema = z
    .object({
        full_name: z
            .string()
            .trim()
            .min(3, "الاسم قصير جدًا")
            .max(50, "الاسم طويل جدًا")
            .optional(),

        date_of_birth: z.coerce
            .date({
                invalid_type_error: "تاريخ الميلاد غير صالح",
            })
            .refine(
                (date) => date <= new Date(),
                "لا يمكن أن يكون تاريخ الميلاد في المستقبل",
            )
            .refine((date) => {
                const today = new Date();

                let age = today.getFullYear() - date.getFullYear();

                const monthDiff = today.getMonth() - date.getMonth();

                if (
                    monthDiff < 0 ||
                    (monthDiff === 0 && today.getDate() < date.getDate())
                ) {
                    age--;
                }

                return age >= 18;
            }, "يجب ألا يقل العمر عن 18 سنة"),

        gender: z.enum(["ذكر", "أنثى"], {
            error: () => ({
                message: "الجنس غير صالح",
            }),
        }),

        email: z
            .string()
            .trim()
            .email("البريد الإلكتروني غير صالح")
            .optional()
            .or(z.literal("")),
    })
    .refine((data) => Object.keys(data).length > 0, {
        message: "يجب إرسال حقل واحد على الأقل للتعديل",
    });

/* =========================
   Update User
========================= */

export const updateUserSchema = updateMyProfileSchema;

/* =========================
   Change User Role
========================= */

export const changeUserRoleSchema = z.object({
    role: z.enum(["admin", "reception", "user", "doctor"], {
        error: () => ({
            message: "الصلاحية غير صالحة",
        }),
    }).refine(
        (role) => role !== "doctor",
        "لا يمكن تغيير صلاحية الطبيب أو تحويل أي مستخدم إلى طبيب من إدارة المستخدمين.",
    ),
});

/* =========================
   Reception Doctors
========================= */

export const updateReceptionDoctorsSchema = z
    .object({
        doctor_ids: z.array(
            z.coerce
                .number("معرف القسم غير صالح")
                .int("معرف القسم غير صالح")
                .positive("معرف القسم غير صالح"),
        ),
        can_access_all_appointments: z.boolean(),
    })
    .superRefine((data, ctx) => {
        if (new Set(data.doctor_ids).size !== data.doctor_ids.length) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["doctor_ids"],
                message: "لا يمكن تكرار الأطباء المحددين.",
            });
        }

        if (
            data.can_access_all_appointments &&
            data.doctor_ids.length > 0
        ) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["doctor_ids"],
                message: "لا ترسل أطباء محددين عند تفعيل الوصول الشامل.",
            });
        }
    });

/** Validates an atomic User-to-Reception conversion and doctor assignment. */
export const assignReceptionRoleSchema = updateReceptionDoctorsSchema;

/* =========================
   Change Password
========================= */

export const changePasswordSchema = z
    .object({
        current_password: z.string("كلمة المرور الحالية مطلوبة"),

        new_password: z
            .string("كلمة المرور الجديدة مطلوبة")
            .min(6, "كلمة المرور قصيرة جدًا"),

        confirm_password: z.string("تأكيد كلمة المرور مطلوب"),
    })

    .refine((data) => data.new_password === data.confirm_password, {
        path: ["confirm_password"],
        message: "تأكيد كلمة المرور غير متطابق",
    })

    .refine((data) => data.current_password !== data.new_password, {
        path: ["new_password"],
        message: "كلمة المرور الجديدة يجب أن تكون مختلفة عن الحالية",
    });

import {z} from "zod";



/* =========================
   Base Appointment Schema
========================= */

const appointmentObject = z.object({
    schedule_id: z.coerce
        .number("الدوام مطلوب")
        .int("معرف الدوام غير صالح")
        .positive("معرف الدوام غير صالح"),

    doctor_id: z.coerce
        .number("معرف الطبيب غير صالح")
        .int("معرف الطبيب غير صالح")
        .positive("معرف الطبيب غير صالح")
        .optional(),

    patient_name: z
        .string( "اسم المريض مطلوب")
        .trim()
        .min(3, "اسم المريض قصير جدًا")
        .max(100, "اسم المريض طويل جدًا"),

    patient_phone: z
        .string( "رقم الهاتف مطلوب")
        .trim()
        .regex(/^[0-9]{6,15}$/, "رقم الهاتف غير صالح"),

    patient_age: z.coerce
        .number( "العمر مطلوب")
        .int("العمر غير صالح")
        .min(1, "العمر غير صالح")
        .max(120, "العمر غير صالح"),

    patient_gender: z.enum(["ذكر", "أنثى"], {
        error: () => ({
            message: "الجنس غير صالح",
        }),
    }),

    notes: z.string().trim().max(500, "الملاحظات طويلة جدًا").optional(),

    appointment_date: z
        .string( "تاريخ الموعد مطلوب"),
}).strict();

/* =========================
   Insert Appointment Validation
========================= */

export const insertAppointmentSchema = appointmentObject;

/* =========================
   Update Appointment Validation
========================= */

const patientPersonalInformationObject = appointmentObject
    .pick({
        patient_name: true,
        patient_phone: true,
        patient_age: true,
        patient_gender: true,
        notes: true,
    })
    .partial()
    .passthrough();

export const updateAppointmentSchema = patientPersonalInformationObject
    .superRefine((data, ctx) => {
        if (Object.keys(data).length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "يجب إرسال حقل واحد على الأقل للتعديل",
            });
        }

    });

/* =========================
   Change Appointment Status
========================= */

export const changeAppointmentsStatusSchema = z.object({
    status: z.enum(["pending", "approved", "rejected", "cancelled"], {
        error: () => ({
            message: "حالة الحجز غير صالحة",
        }),
    }),

    admin_notes: z.string().max(100, "ملاحظات الإدارة طويلة جدًا").optional(),
});

/* =========================
   Update Booking Settings
========================= */

export const updateBookingSettingsSchema = z
    .object({
        booking_number_start: z.preprocess(
            (value) =>
                typeof value === "boolean" || value === null || value === ""
                    ? undefined
                    : value,
            z.coerce
                .number("رقم بداية الحجوزات مطلوب")
                .int("رقم بداية الحجوزات يجب أن يكون عدداً صحيحاً")
                .min(1, "رقم بداية الحجوزات يجب أن يكون 1 على الأقل")
                .max(1000000, "رقم بداية الحجوزات كبير جداً"),
        ),
    })
    .strict();

/* =========================
   Availability Query Validation
========================= */

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const isValidCalendarDate = (value) => {
    const match = CALENDAR_DATE_PATTERN.exec(value);
    if (!match) return false;

    const [, year, month, day] = match.map(Number);
    const utcDate = new Date(Date.UTC(year, month - 1, day));

    return (
        utcDate.getUTCFullYear() === year &&
        utcDate.getUTCMonth() === month - 1 &&
        utcDate.getUTCDate() === day
    );
};

export const getAvailableAppointmentSlotsSchema = z
    .object({
        schedule_id: z.preprocess(
            (value) =>
                typeof value === "boolean" || value === null || value === ""
                    ? undefined
                    : value,
            z.coerce
                .number("معرف الدوام مطلوب")
                .int("معرف الدوام يجب أن يكون عدداً صحيحاً")
                .positive("معرف الدوام يجب أن يكون أكبر من صفر"),
        ),
        appointment_date: z
            .string("تاريخ الموعد مطلوب")
            .trim()
            .refine(
                isValidCalendarDate,
                "تاريخ الموعد غير صالح، يجب أن يكون بصيغة YYYY-MM-DD",
            ),
    })
    .strict();
